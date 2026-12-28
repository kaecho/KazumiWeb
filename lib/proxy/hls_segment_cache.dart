import 'dart:async';
import 'dart:collection';
import 'dart:typed_data';

import 'package:kazumi_web/logger.dart';

/// 一个已完整拉取并缓存的分片。
class CachedSegment {
  CachedSegment({
    required this.bytes,
    required this.contentType,
    DateTime? cachedAt,
  }) : cachedAt = cachedAt ?? DateTime.now();

  final Uint8List bytes;
  final String contentType;
  final DateTime cachedAt;

  int get length => bytes.length;
}

/// 拉取一个分片并返回可缓存结果；返回 null 表示不缓存（非 200、m3u8、过大等）。
typedef SegmentFetcher = Future<CachedSegment?> Function(
    String token, Uri url);

/// HLS 分片服务端预取 + 内存缓存。
///
/// 背景：HLS.js 默认顺序请求分片（同一时刻只拉一个），DM84 等源的分片
/// 单请求 TTFB 约 0.5~1.5s、且分片大小波动大（0.7~2MB）。客户端顺序
/// 拉取时每片都要重新等上游，缓冲很容易被吃空而卡顿。
///
/// 这里在服务端做“读前预取”：
/// - 收到 media playlist 时预取前 [prefetchAhead] 个分片；
/// - 客户端请求第 i 片时，后台并行预取 i+1..i+prefetchAhead 片；
/// - 客户端请求命中缓存时直接返回（支持 `Range: bytes=0-`，返回 206）；
/// - 未命中且正在预取时等待预取完成；预取失败则回退到原有流式转发。
///
/// 缓存按 session 隔离、LRU 淘汰，并受 [maxBytes] / [maxSegmentsPerSession]
/// / [ttl] 约束，避免长时间播放累积内存。
class HlsSegmentCache {
  HlsSegmentCache({
    required SegmentFetcher fetcher,
    this.maxBytes = 48 * 1024 * 1024,
    this.maxSegmentsPerSession = 10,
    this.prefetchAhead = 2,
    this.ttl = const Duration(minutes: 3),
    this.maxConcurrentPrefetches = 2,
    DateTime Function()? now,
  })  : _fetcher = fetcher,
        _now = now ?? DateTime.now;

  final SegmentFetcher _fetcher;
  final DateTime Function() _now;

  final int maxBytes;
  final int maxSegmentsPerSession;
  final int prefetchAhead;
  final Duration ttl;
  final int maxConcurrentPrefetches;

  bool get cacheEnabled => maxBytes > 0 && maxSegmentsPerSession > 0;
  bool get prefetchEnabled => cacheEnabled && prefetchAhead > 0;

  final Map<String, List<String>> _playlists = {};
  final Map<String, Map<String, int>> _playlistIndex = {};

  // key = token + '\u0000' + url；LinkedHashMap 插入顺序即 LRU 顺序。
  final LinkedHashMap<String, _CacheEntry> _entries = LinkedHashMap();

  final Map<String, Future<CachedSegment?>> _inflight = {};
  final Queue<_PrefetchTask> _queue = Queue();
  int _activePrefetches = 0;

  /// 注册一条 media playlist 的分片顺序；对 VOD 自动预取开头分片。
  void registerPlaylist(
    String token,
    List<String> segmentUrls, {
    bool isVod = true,
  }) {
    final urls = segmentUrls.map(_canonical).toList(growable: false);
    _playlists[token] = urls;
    _playlistIndex[token] = {
      for (var i = 0; i < urls.length; i++) urls[i]: i,
    };
    if (!prefetchEnabled || !isVod || urls.isEmpty) return;
    _schedulePrefetch(token, urls.take(prefetchAhead));
  }

  /// 该 URL 是否是当前 session 已注册的 media playlist 分片。
  bool isKnownSegment(String token, String url) =>
      _playlistIndex[token]?.containsKey(_canonical(url)) ?? false;

  /// 取缓存；命中时更新 LRU 顺序。
  CachedSegment? getCached(String token, String url) {
    _pruneExpired();
    final key = _key(token, _canonical(url));
    final entry = _entries.remove(key);
    if (entry == null) return null;
    entry.lastAccess = _now();
    _entries[key] = entry;
    return entry.segment;
  }

  /// 取缓存；如果该分片正在预取，最多等待 [waitTimeout] 后返回结果。
  Future<CachedSegment?> lookup(
    String token,
    String url, {
    Duration waitTimeout = const Duration(seconds: 8),
  }) async {
    final canonical = _canonical(url);
    final cached = getCached(token, canonical);
    if (cached != null) return cached;

    final future = _inflight[_key(token, canonical)];
    if (future == null) return null;
    try {
      await future.timeout(waitTimeout);
    } on TimeoutException {
      return null;
    } catch (_) {
      return null;
    }
    return getCached(token, canonical);
  }

  /// 客户端请求某个分片后，预取它后面的若干分片。
  void onSegmentRequested(String token, String url) {
    if (!prefetchEnabled) return;
    final canonical = _canonical(url);
    final urls = _playlists[token];
    final index = _playlistIndex[token]?[canonical];
    if (urls == null || index == null) return;
    final from = index + 1;
    final next = index + prefetchAhead + 1;
    final to = next > urls.length ? urls.length : next;
    if (from >= to) return;
    _schedulePrefetch(token, urls.sublist(from, to));
  }

  /// 显式预取一组 URL（例如合并分片时预取下一个虚拟分片包含的原始分片）。
  void prefetchUrls(String token, Iterable<String> urls) {
    if (!prefetchEnabled) return;
    _schedulePrefetch(token, urls);
  }

  /// 确保某个分片在缓存中：命中直接返回；正在预取则等待；否则立即拉取。
  Future<CachedSegment?> ensureCached(
    String token,
    String url, {
    Duration waitTimeout = const Duration(seconds: 12),
  }) async {
    final canonical = _canonical(url);
    final cached = getCached(token, canonical);
    if (cached != null) return cached;

    final key = _key(token, canonical);
    final existing = _inflight[key];
    if (existing != null) {
      try {
        return await existing.timeout(waitTimeout);
      } on TimeoutException {
        return null;
      } catch (_) {
        return null;
      }
    }

    final task = _PrefetchTask(key: key, token: token, url: canonical);
    _queue.removeWhere((t) => t.key == key);
    final future = _runTask(task);
    _inflight[key] = future;
    future.whenComplete(() {
      _inflight.remove(key);
    });
    try {
      return await future.timeout(waitTimeout);
    } on TimeoutException {
      return null;
    } catch (_) {
      return null;
    }
  }

  /// 仅供测试/诊断：当前缓存字节数与分片数。
  int get cachedBytes =>
      _entries.values.fold(0, (sum, entry) => sum + entry.segment.length);
  int get cachedCount => _entries.length;
  bool isInflight(String token, String url) =>
      _inflight.containsKey(_key(token, _canonical(url)));

  void clear() {
    _playlists.clear();
    _playlistIndex.clear();
    _entries.clear();
    _inflight.clear();
    _queue.clear();
  }

  void _schedulePrefetch(String token, Iterable<String> urls) {
    if (!prefetchEnabled) return;
    for (final url in urls) {
      final canonical = _canonical(url);
      final key = _key(token, canonical);
      if (_entries.containsKey(key) ||
          _inflight.containsKey(key) ||
          _queue.any((t) => t.key == key)) {
        continue;
      }
      _queue.add(_PrefetchTask(key: key, token: token, url: canonical));
    }
    _pump();
  }

  void _pump() {
    while (_activePrefetches < maxConcurrentPrefetches && _queue.isNotEmpty) {
      final task = _queue.removeFirst();
      if (_entries.containsKey(task.key) || _inflight.containsKey(task.key)) {
        continue;
      }
      _activePrefetches++;
      final future = _runTask(task);
      _inflight[task.key] = future;
      future.whenComplete(() {
        _inflight.remove(task.key);
        _activePrefetches--;
        _pump();
      });
    }
  }

  Future<CachedSegment?> _runTask(_PrefetchTask task) async {
    try {
      final segment = await _fetcher(task.token, Uri.parse(task.url));
      if (segment != null && segment.bytes.isNotEmpty) {
        _store(task, segment);
      }
      return segment;
    } catch (e) {
      logWarn('HlsSegmentCache: prefetch failed for ${task.url}: $e');
      return null;
    } finally {
      _inflight.remove(task.key);
    }
  }

  void _store(_PrefetchTask task, CachedSegment segment) {
    if (!cacheEnabled) return;
    final entry = _CacheEntry(
      token: task.token,
      url: task.url,
      segment: CachedSegment(
        bytes: segment.bytes,
        contentType: segment.contentType,
        cachedAt: _now(),
      ),
      lastAccess: _now(),
    );
    _entries.remove(task.key);
    _entries[task.key] = entry;
    _enforceLimits();
  }

  void _enforceLimits() {
    _pruneExpired();

    // 单 session 上限：移除该 session 最久未访问的分片。
    final bySession = <String, List<String>>{};
    for (final entry in _entries.entries) {
      bySession.putIfAbsent(entry.value.token, () => []).add(entry.key);
    }
    for (final keys in bySession.values) {
      var overflow = keys.length - maxSegmentsPerSession;
      for (final key in keys) {
        if (overflow <= 0) break;
        _entries.remove(key);
        overflow--;
      }
    }

    // 全局字节上限：移除全局最久未访问的分片。
    var total = cachedBytes;
    while (total > maxBytes && _entries.isNotEmpty) {
      final oldest = _entries.keys.first;
      final removed = _entries.remove(oldest);
      total -= removed?.segment.length ?? 0;
    }
  }

  void _pruneExpired() {
    if (_entries.isEmpty) return;
    final cutoff = _now().subtract(ttl);
    final expired = <String>[];
    for (final entry in _entries.entries) {
      if (entry.value.segment.cachedAt.isBefore(cutoff)) {
        expired.add(entry.key);
      }
    }
    for (final key in expired) {
      _entries.remove(key);
    }
  }

  static String _key(String token, String url) => '$token\u0000$url';

  static String _canonical(String url) {
    try {
      return Uri.parse(url).toString();
    } catch (_) {
      return url;
    }
  }
}

class _PrefetchTask {
  _PrefetchTask({required this.key, required this.token, required this.url});
  final String key;
  final String token;
  final String url;
}

class _CacheEntry {
  _CacheEntry({
    required this.token,
    required this.url,
    required this.segment,
    required this.lastAccess,
  });
  final String token;
  final String url;
  final CachedSegment segment;
  DateTime lastAccess;
}

/// 解析单个字节区间 `Range: bytes=start-end`。
/// 返回 null 表示非法/不可满足；[totalLength] 必须大于 0。
ByteRange? parseByteRangeHeader(String? header, int totalLength) {
  if (header == null || totalLength <= 0) return null;
  final trimmed = header.trim();
  if (!trimmed.startsWith('bytes=')) return null;
  // 只处理单区间；HLS.js 使用 `bytes=0-`。
  final spec = trimmed.substring('bytes='.length).split(',').first.trim();
  final dash = spec.indexOf('-');
  if (dash < 0) return null;
  final startText = spec.substring(0, dash).trim();
  final endText = spec.substring(dash + 1).trim();
  if (startText.isEmpty && endText.isEmpty) return null;
  if (startText.isEmpty) {
    // 后缀区间：bytes=-N
    final suffix = int.tryParse(endText);
    if (suffix == null || suffix <= 0) return null;
    final start = suffix >= totalLength ? 0 : totalLength - suffix;
    return ByteRange(start, totalLength - 1);
  }
  final start = int.tryParse(startText);
  if (start == null || start < 0 || start >= totalLength) return null;
  if (endText.isEmpty) return ByteRange(start, totalLength - 1);
  final parsedEnd = int.tryParse(endText);
  if (parsedEnd == null || parsedEnd < start) return null;
  final end = parsedEnd >= totalLength ? totalLength - 1 : parsedEnd;
  return ByteRange(start, end);
}

class ByteRange {
  ByteRange(this.start, this.end);
  final int start;
  final int end;
  int get length => end - start + 1;
}
