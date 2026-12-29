import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

import 'package:shelf/shelf.dart';

import 'package:kazumi_web/proxy/hls_segment_cache.dart';
import 'package:kazumi_web/proxy/hls_segment_coalescer.dart';
import 'package:kazumi_web/proxy/m3u8_rewriter.dart';
import 'package:kazumi_web/proxy/proxy_session_store.dart';
import 'package:kazumi_web/logger.dart';
import 'package:kazumi_web/utils/m3u8_ad_filter.dart';
import 'package:kazumi_web/utils/m3u8_parser.dart';
import 'package:kazumi_web/services/network/proxy_utils.dart';
import 'package:kazumi_web/services/storage/storage.dart';

/// 处理 `/proxy/<token>` 与 `/proxy/<token>/<encodedSubUrl>` 的请求。
///
/// 设计：
/// - 浏览器请求 token 的根路径时，目标 URL 取 session.originalUrl
/// - 请求带子路径时，子路径是 base64url 编码的绝对 URL（由 m3u8 重写产出）
/// - 服务端用宿主的 HTTP client 拉取目标，注入 Referer/UA，透传 Range
/// - 若响应是 m3u8 文本，重写内部 URI 后再返回；否则原样转发
class VideoProxyHandler {
  VideoProxyHandler({required this.sessionStore, HttpClient? httpClient})
      : _httpClient = httpClient ?? HttpClient() {
    _httpClient.autoUncompress = false;
    _httpClient.connectionTimeout = const Duration(seconds: 15);
    // 与 NetworkConfig 一致：被中间设备半关闭的 keep-alive 连接复用后会
    // 中途断流（实测分片被截断到 4~20KB），缩短空闲存活期止损。
    _httpClient.idleTimeout = const Duration(seconds: 3);
    // findProxy 每次建连时调用，动态读设置——用户在 web 端切 proxyEnable
    // 后无需重建 handler 即生效，行为与 DioFactory 系一致。
    _httpClient.findProxy = (_) => _proxyDirective();
    _httpClient.badCertificateCallback =
        (cert, host, port) => _proxyDirective() != 'DIRECT';

    final prefetchAhead = _envInt('KAZUMI_WEB_SEGMENT_PREFETCH_AHEAD', 2);
    final cacheMb = _envInt('KAZUMI_WEB_SEGMENT_CACHE_MB', 48);
    final perSession = _envInt('KAZUMI_WEB_SEGMENT_CACHE_PER_SESSION', 16);
    final ttlSec = _envInt('KAZUMI_WEB_SEGMENT_CACHE_TTL_SECONDS', 180);
    final concurrency = _envInt('KAZUMI_WEB_SEGMENT_PREFETCH_CONCURRENCY', 2);
    _coalesceSeconds = _envInt('KAZUMI_WEB_SEGMENT_COALESCE_SECONDS', 8);
    _segmentCache = HlsSegmentCache(
      fetcher: _fetchSegmentForCache,
      maxBytes: cacheMb > 0 ? cacheMb * 1024 * 1024 : 0,
      maxSegmentsPerSession: perSession,
      prefetchAhead: prefetchAhead,
      ttl: Duration(seconds: ttlSec > 0 ? ttlSec : 180),
      maxConcurrentPrefetches: concurrency > 0 ? concurrency : 2,
    );
    logInfo(
        'VideoProxyHandler: segment prefetch ahead=$prefetchAhead cache=${cacheMb}MB perSession=$perSession coalesce=${_coalesceSeconds}s');
  }

  static int _envInt(String name, int fallback) {
    final raw = Platform.environment[name];
    if (raw == null || raw.trim().isEmpty) return fallback;
    return int.tryParse(raw.trim()) ?? fallback;
  }

  static String _proxyDirective() {
    // findProxy 内抛出的异常会变成连接失败，设置不可用时按直连兜底。
    try {
      final bool enable = GStorage.getSetting(SettingsKeys.proxyEnable);
      if (!enable) return 'DIRECT';
      final parsed =
          ProxyUtils.parseProxyUrl(GStorage.getSetting(SettingsKeys.proxyUrl));
      if (parsed == null) return 'DIRECT';
      return 'PROXY ${parsed.$1}:${parsed.$2}';
    } catch (_) {
      return 'DIRECT';
    }
  }

  final ProxySessionStore sessionStore;
  final HttpClient _httpClient;
  late final HlsSegmentCache _segmentCache;
  late final int _coalesceSeconds;
  final Map<String, _VirtualPlaylist> _virtualPlaylists = {};

  /// 上游响应头必须在此时限内到达，防止被掐死的连接无限挂起
  /// （挂起的请求不进访问日志，是排查上的盲区）。
  static const Duration _headerTimeout = Duration(seconds: 20);

  /// 流式转发时，上游两个数据块之间的最大间隔。超过即判定断流。
  static const Duration _bodyStallTimeout = Duration(seconds: 15);

  /// 瞬时网络错误（握手 RST 等）的最大尝试次数，仅对 GET/HEAD 生效。
  static const int _maxAttempts = 3;

  /// 单个预取分片的大小上限；超过则放弃缓存、回退流式转发，避免异常大文件占内存。
  static const int _maxPrefetchSegmentBytes = 32 * 1024 * 1024;

  /// `/proxy/<token>` 路径前缀，外部构造代理 URL 时用作根。
  static const String pathPrefix = '/proxy';

  static String buildRootUrl(String token) => '$pathPrefix/$token';

  static String buildSubUrl(String token, String absoluteTargetUrl) {
    final encoded = base64Url.encode(utf8.encode(absoluteTargetUrl));
    return '$pathPrefix/$token/$encoded';
  }

  Future<Response> handle(Request request, String token,
      [String? subPath]) async {
    final session = sessionStore.lookup(token);
    if (session == null) {
      return Response(
        410,
        body: 'session expired or unknown',
        headers: {'content-type': 'text/plain; charset=utf-8'},
      );
    }

    if ((subPath == null || subPath.isEmpty) &&
        session.localPlaylist != null) {
      return _rewritePlaylistText(
        session.localPlaylist!,
        Uri.parse('https://local.invalid/'),
        token,
        adBlocker: session.adBlocker,
      );
    }

    // 合并后的虚拟分片：~v0、~v1 ...（'~' 不是 base64url 字符，不会与普通子路径冲突）
    if (subPath != null && subPath.startsWith('~v')) {
      return _handleVirtualSegment(request, token, subPath);
    }

    final String targetUrl;
    if (subPath == null || subPath.isEmpty) {
      targetUrl = session.originalUrl;
    } else {
      final decoded = _tryDecodeSubPath(subPath);
      if (decoded == null) {
        return Response(400, body: 'invalid sub url');
      }
      targetUrl = decoded;
    }

    Uri targetUri;
    try {
      targetUri = Uri.parse(targetUrl);
    } catch (_) {
      return Response(400, body: 'invalid target url');
    }

    try {
      final segmentKey = targetUri.toString();
      final cached = await _segmentCache.lookup(token, segmentKey);
      if (cached != null) {
        _segmentCache.onSegmentRequested(token, segmentKey);
        return _cachedSegmentResponse(request, cached);
      }
      // 未命中：如果这是 media playlist 里的分片，后台预取后续分片；
      // 当前分片仍走原有流式转发，避免把整个分片等完才开始响应。
      _segmentCache.onSegmentRequested(token, segmentKey);
      return await _proxy(
        request: request,
        targetUri: targetUri,
        session: session,
        token: token,
      );
    } on TimeoutException {
      return Response(504, body: 'upstream timeout');
    } catch (e, st) {
      logError('VideoProxyHandler: proxy failed for $targetUri', e, st);
      return Response.internalServerError(body: 'proxy error: $e');
    }
  }

  Future<Response> _proxy({
    required Request request,
    required Uri targetUri,
    required ProxySession session,
    required String token,
  }) async {
    final upstreamResponse = await _openUpstream(
      method: request.method.toUpperCase(),
      targetUri: targetUri,
      session: session,
      range: request.headers['range'],
    );

    final contentType =
        upstreamResponse.headers.contentType?.mimeType.toLowerCase() ?? '';
    final isM3u8 = contentType.contains('mpegurl') ||
        contentType.contains('m3u8') ||
        targetUri.path.toLowerCase().endsWith('.m3u8');

    if (isM3u8) {
      return _rewriteM3u8Response(
        upstreamResponse: upstreamResponse,
        targetUri: targetUri,
        token: token,
        adBlocker: session.adBlocker,
      );
    }

    return _streamingResponse(upstreamResponse, targetUri);
  }

  /// 打开上游请求并处理瞬时 TLS/网络错误重试。`_proxy` 与分片预取共用。
  Future<HttpClientResponse> _openUpstream({
    required String method,
    required Uri targetUri,
    required ProxySession session,
    String? range,
  }) async {
    // 运营商级干扰会间歇性 RST 视频床的 TLS 握手（实测同一分片
    // 第一次握手被掐、紧接着重试即成功）。GET/HEAD 幂等，安全重试。
    final canRetry = method == 'GET' || method == 'HEAD';
    for (var attempt = 1;; attempt++) {
      try {
        final upstreamRequest = await _httpClient.openUrl(method, targetUri);

        if (session.userAgent.isNotEmpty) {
          upstreamRequest.headers
              .set(HttpHeaders.userAgentHeader, session.userAgent);
        }
        if (session.referer.isNotEmpty) {
          upstreamRequest.headers.set('referer', session.referer);
        }
        // 透传 Range，让浏览器 video 元素拖动条工作
        if (range != null && range.isNotEmpty) {
          upstreamRequest.headers.set('range', range);
        }
        upstreamRequest.headers.set('accept', '*/*');
        // autoUncompress=false 是为了让 Range 字节原样透传；但 HttpClient 默认
        // 会带 Accept-Encoding: gzip，上游若压缩 m3u8/分片，未解压的字节会被
        // 当成文本/媒体转发（DM84 的 m3u8 就被 gzip 过）。显式要求不压缩；
        // m3u8 路径另有 gzip/deflate 兜底解压，防止上游忽略该头。
        upstreamRequest.headers
            .set(HttpHeaders.acceptEncodingHeader, 'identity');

        upstreamRequest.followRedirects = true;
        upstreamRequest.maxRedirects = 5;

        return await upstreamRequest.close().timeout(_headerTimeout);
      } catch (e) {
        final transient = e is HandshakeException ||
            e is SocketException ||
            e is TimeoutException ||
            e is HttpException;
        if (!canRetry || !transient || attempt >= _maxAttempts) rethrow;
        logWarn(
            'VideoProxyHandler: transient failure for ${targetUri.host}, retrying ($attempt/$_maxAttempts) ($e)');
        await Future.delayed(Duration(milliseconds: 300 * attempt));
      }
    }
  }

  /// 为预取缓存完整拉取一个 HLS 分片。返回 null 表示不缓存（非 200、
  /// m3u8、带非 identity 编码、超大或截断），调用方继续走流式转发即可。
  Future<CachedSegment?> _fetchSegmentForCache(
      String token, Uri targetUri) async {
    final session = sessionStore.lookup(token);
    if (session == null) return null;

    final upstreamResponse = await _openUpstream(
      method: 'GET',
      targetUri: targetUri,
      session: session,
    );
    try {
      if (upstreamResponse.statusCode != HttpStatus.ok) {
        await upstreamResponse.drain<void>();
        return null;
      }
      final encoding = upstreamResponse.headers
          .value(HttpHeaders.contentEncodingHeader)
          ?.trim()
          .toLowerCase();
      if (encoding != null &&
          encoding.isNotEmpty &&
          encoding != 'identity') {
        await upstreamResponse.drain<void>();
        return null;
      }
      final contentType =
          upstreamResponse.headers.contentType?.mimeType.toLowerCase() ?? '';
      if (contentType.contains('mpegurl') ||
          contentType.contains('m3u8') ||
          targetUri.path.toLowerCase().endsWith('.m3u8')) {
        await upstreamResponse.drain<void>();
        return null;
      }
      final expected = upstreamResponse.contentLength;
      if (expected > _maxPrefetchSegmentBytes) {
        await upstreamResponse.drain<void>();
        return null;
      }

      final builder = BytesBuilder(copy: false);
      await for (final chunk in upstreamResponse.timeout(
        _bodyStallTimeout,
        onTimeout: (sink) => sink.addError(
            TimeoutException('upstream segment stalled', _bodyStallTimeout)),
      )) {
        builder.add(chunk);
        if (builder.length > _maxPrefetchSegmentBytes) {
          return null;
        }
      }
      final bytes = builder.takeBytes();
      if (bytes.isEmpty) return null;
      if (expected > 0 && bytes.length < expected) return null;
      return CachedSegment(
        bytes: bytes,
        contentType:
            contentType.isEmpty ? 'video/mp2t' : contentType,
      );
    } catch (e) {
      logWarn('HlsSegmentCache: fetch failed for $targetUri: $e');
      return null;
    }
  }

  /// 用缓存分片响应客户端，支持 HLS.js 的 `Range: bytes=0-` 与普通 Range。
  Response _cachedSegmentResponse(Request request, CachedSegment cached) =>
      _bytesResponse(request, cached.bytes, cached.contentType);

  Response _bytesResponse(
      Request request, Uint8List bytes, String contentType) {
    final total = bytes.length;
    final headers = <String, String>{
      'content-type': contentType,
      'accept-ranges': 'bytes',
      'cache-control': 'no-store',
    };
    final rangeHeader = request.headers['range'];
    if (rangeHeader == null || rangeHeader.trim().isEmpty) {
      headers['content-length'] = '$total';
      return Response.ok(
        request.method.toUpperCase() == 'HEAD' ? null : bytes,
        headers: headers,
      );
    }
    final range = parseByteRangeHeader(rangeHeader, total);
    if (range == null) {
      return Response(
        416,
        headers: {
          ...headers,
          'content-range': 'bytes */$total',
        },
      );
    }
    headers['content-range'] = 'bytes ${range.start}-${range.end}/$total';
    headers['content-length'] = '${range.length}';
    final body = request.method.toUpperCase() == 'HEAD'
        ? null
        : Uint8List.sublistView(bytes, range.start, range.end + 1);
    return Response(206, body: body, headers: headers);
  }

  /// 服务合并后的虚拟分片：把组内原始 TS 分片（优先命中缓存/预取）按顺序拼接。
  Future<Response> _handleVirtualSegment(
      Request request, String token, String subPath) async {
    final index = int.tryParse(subPath.substring(2));
    if (index == null || index < 0) {
      return Response(404, body: 'invalid virtual segment');
    }
    final vp = _virtualPlaylists[token];
    if (vp == null || index >= vp.groups.length) {
      return Response(404, body: 'virtual playlist not found');
    }
    if (DateTime.now().difference(vp.createdAt) > const Duration(hours: 2)) {
      _virtualPlaylists.remove(token);
      return Response(410, body: 'virtual playlist expired');
    }

    final group = vp.groups[index];
    final parts =
        await Future.wait(group.uris.map((u) => _segmentCache.ensureCached(token, u)));
    if (parts.any((p) => p == null)) {
      logWarn(
          'VideoProxyHandler: virtual segment $index failed (${group.uris.length} parts)');
      return Response(502, body: 'segment fetch failed');
    }
    final builder = BytesBuilder(copy: false);
    for (final part in parts) {
      builder.add(part!.bytes);
    }
    final bytes = builder.takeBytes();
    if (index + 1 < vp.groups.length) {
      _segmentCache.prefetchUrls(token, vp.groups[index + 1].uris);
    }
    return _bytesResponse(request, bytes, 'video/mp2t');
  }

  String _buildCoalescedPlaylist({
    required List<SegmentGroup> groups,
    required String token,
  }) {
    double maxDuration = 0;
    for (final group in groups) {
      if (group.duration > maxDuration) maxDuration = group.duration;
    }
    final sb = StringBuffer();
    sb.writeln('#EXTM3U');
    sb.writeln('#EXT-X-VERSION:3');
    sb.writeln('#EXT-X-TARGETDURATION:${maxDuration.ceil()}');
    sb.writeln('#EXT-X-MEDIA-SEQUENCE:0');
    sb.writeln('#EXT-X-PLAYLIST-TYPE:VOD');
    int? lastDiscontinuity;
    for (var i = 0; i < groups.length; i++) {
      final group = groups[i];
      if (i > 0 && group.firstDiscontinuityGroup != lastDiscontinuity) {
        sb.writeln('#EXT-X-DISCONTINUITY');
      }
      sb.writeln('#EXTINF:${group.duration.toStringAsFixed(6)},');
      sb.writeln('$pathPrefix/$token/~v$i');
      lastDiscontinuity = group.lastDiscontinuityGroup;
    }
    sb.writeln('#EXT-X-ENDLIST');
    return sb.toString();
  }

  void _storeVirtualPlaylist(String token, List<SegmentGroup> groups) {
    final now = DateTime.now();
    _virtualPlaylists.removeWhere(
        (_, vp) => now.difference(vp.createdAt) > const Duration(hours: 2));
    _virtualPlaylists[token] = _VirtualPlaylist(groups: groups, createdAt: now);
  }

  Future<Response> _rewriteM3u8Response({
    required HttpClientResponse upstreamResponse,
    required Uri targetUri,
    required String token,
    bool adBlocker = false,
  }) async {
    final bodyBytes = await _readAll(upstreamResponse);
    final decodedBytes = _decodeContentEncoding(
      bodyBytes,
      upstreamResponse.headers.value(HttpHeaders.contentEncodingHeader),
    );
    final bodyText = utf8.decode(decodedBytes, allowMalformed: true);
    final status = upstreamResponse.statusCode;
    final contentType =
        upstreamResponse.headers.contentType?.mimeType ?? 'text/plain';
    // 上游用 403/404 HTML 或防盗链页代替 m3u8 时，绝不能把 HTML 当播放列表
    // 解析（否则会产出 0 时长、把 HTML 行当分片的假 m3u8）。
    if (status < 200 || status >= 300) {
      logWarn(
          'VideoProxyHandler: upstream m3u8 returned $status for $targetUri');
      return Response(
        status,
        body: decodedBytes,
        headers: {'content-type': contentType},
      );
    }
    if (!bodyText.trimLeft().startsWith('#EXTM3U')) {
      logWarn(
          'VideoProxyHandler: upstream m3u8 body is not a playlist for $targetUri (ct=$contentType)');
      return Response(
        502,
        body: 'upstream did not return an m3u8 playlist',
        headers: {'content-type': 'text/plain; charset=utf-8'},
      );
    }
    return _rewritePlaylistText(bodyText, targetUri, token,
        adBlocker: adBlocker);
  }

  /// 上游 m3u8 可能仍返回 gzip/deflate（即使请求了 identity）。不解压会把
  /// 压缩字节按 UTF-8 解码成乱码，重写后的播放列表完全不可用。
  Uint8List _decodeContentEncoding(Uint8List bytes, String? encoding) {
    final normalized = encoding?.trim().toLowerCase();
    if (normalized == null ||
        normalized.isEmpty ||
        normalized == 'identity') {
      return bytes;
    }
    try {
      if (normalized == 'gzip' || normalized == 'x-gzip') {
        return Uint8List.fromList(gzip.decode(bytes));
      }
      if (normalized == 'deflate') {
        return Uint8List.fromList(zlib.decode(bytes));
      }
    } catch (e) {
      logWarn('VideoProxyHandler: failed to decode $normalized m3u8 body: $e');
      return bytes;
    }
    logWarn(
        'VideoProxyHandler: unsupported m3u8 content-encoding "$encoding"');
    return bytes;
  }

  /// Media playlist 走"解析 + 广告过滤 + 重写"路径，浏览器拿到的是 clean m3u8。
  /// Master playlist 不含 segment，没有可过滤的内容，用 rewriter 改写 variants
  /// 与分离音轨 URI。POST 嗅探得到的本地播放列表也复用这条路径。
  Response _rewritePlaylistText(
    String bodyText,
    Uri baseUri,
    String token, {
    bool adBlocker = false,
  }) {
    final String rewritten;
    if (M3u8Parser.detectType(bodyText) == M3u8Type.media) {
      rewritten = _buildFilteredMediaPlaylist(
        bodyText: bodyText,
        baseUri: baseUri,
        token: token,
        adBlocker: adBlocker,
      );
    } else {
      final rewriter = M3u8Rewriter(
        baseUrl: baseUri,
        subUriBuilder: (absUrl) => buildSubUrl(token, absUrl),
      );
      rewritten = rewriter.rewrite(bodyText);
    }

    return Response.ok(
      rewritten,
      headers: {
        'content-type': 'application/vnd.apple.mpegurl; charset=utf-8',
        'cache-control': 'no-store',
      },
    );
  }

  /// 按需用 [M3u8AdFilter] 去广告（由 [adBlocker] 开关控制，对齐上游），再把每条
  /// segment / EXT-X-KEY 的 URI 改写成通过本服务代理的 `/proxy/<token>/<base64>` 形式。
  ///
  /// 安全降级：当源 m3u8 不含 #EXT-X-DISCONTINUITY 时 filterAds 直接返回原列表。
  /// 偶发解析异常时降级为旧的逐行 rewrite，至少能播。
  String _buildFilteredMediaPlaylist({
    required String bodyText,
    required Uri baseUri,
    required String token,
    bool adBlocker = false,
  }) {
    try {
      final playlist =
          M3u8Parser.parseMediaPlaylist(bodyText, baseUri.toString());
      final originalCount = playlist.segments.length;
      var filtered = adBlocker
          ? M3u8AdFilter.filterAds(playlist.segments)
          : playlist.segments;
      if (filtered.isEmpty && originalCount > 0) {
        // 广告过滤不应让整条播放列表消失；极端情况下保留原列表。
        filtered = playlist.segments;
      }
      final removed = originalCount - filtered.length;
      if (removed > 0) {
        logInfo(
            'VideoProxyHandler: filtered $removed ad segment(s) from $baseUri');
      }

      // 把连续的普通 TS 分片合并成约 8s 的虚拟分片：Cloudflare Tunnel 对
      // 短响应有固定开销，HLS.js 又逐片顺序请求；合并后请求数降为 1/2~1/3，
      // 每次响应有效载荷更大，播放缓冲更稳。
      if (playlist.isVod &&
          _coalesceSeconds > 0 &&
          canCoalesceSegments(filtered)) {
        final groups = buildSegmentGroups(
          filtered,
          targetDuration: Duration(seconds: _coalesceSeconds),
        );
        if (groups.length < filtered.length) {
          _storeVirtualPlaylist(token, groups);
          final uris = filtered.map((s) => s.uri).toList(growable: false);
          _segmentCache.registerPlaylist(token, uris);
          _segmentCache.prefetchUrls(token, groups.first.uris);
          return _buildCoalescedPlaylist(groups: groups, token: token);
        }
      }

      final targetDuration = playlist.targetDuration > 0
          ? playlist.targetDuration
          : M3u8AdFilter.calculateTargetDuration(filtered);

      final hasMap = filtered.any((s) => s.map != null);
      final hasByteRange = filtered.any((s) =>
          s.byteRange != null || s.map?.byteRange != null);
      final version = hasMap ? 7 : (hasByteRange ? 4 : 3);

      final sb = StringBuffer();
      sb.writeln('#EXTM3U');
      sb.writeln('#EXT-X-VERSION:$version');
      sb.writeln('#EXT-X-TARGETDURATION:${targetDuration.ceil()}');
      sb.writeln('#EXT-X-MEDIA-SEQUENCE:0');
      if (playlist.isVod) {
        sb.writeln('#EXT-X-PLAYLIST-TYPE:VOD');
      }

      int lastDiscontinuityGroup =
          filtered.isNotEmpty ? filtered.first.discontinuityGroup : 0;
      M3u8Key? lastKey;
      M3u8Map? lastMap;

      void writeKey(M3u8Key? key) {
        if (key == lastKey) return;
        if (key == null) {
          if (lastKey != null) {
            sb.writeln('#EXT-X-KEY:METHOD=NONE');
          }
        } else {
          final proxiedKeyUri = buildSubUrl(token, key.uri);
          final keySb = StringBuffer(
              '#EXT-X-KEY:METHOD=${key.method},URI="$proxiedKeyUri"');
          if (key.iv != null) {
            keySb.write(',IV=${key.iv}');
          }
          sb.writeln(keySb.toString());
        }
        lastKey = key;
      }

      for (int i = 0; i < filtered.length; i++) {
        final seg = filtered[i];

        if (i > 0 && seg.discontinuityGroup != lastDiscontinuityGroup) {
          sb.writeln('#EXT-X-DISCONTINUITY');
          lastDiscontinuityGroup = seg.discontinuityGroup;
        }

        final map = seg.map;
        if (map != null && map != lastMap) {
          writeKey(map.key);
          final proxiedMapUri = buildSubUrl(token, map.uri);
          final range = map.byteRange;
          if (range == null) {
            sb.writeln('#EXT-X-MAP:URI="$proxiedMapUri"');
          } else {
            sb.writeln(
                '#EXT-X-MAP:URI="$proxiedMapUri",BYTERANGE="${range.length}@${range.offset}"');
          }
          lastMap = map;
        }
        writeKey(seg.key);

        sb.writeln('#EXTINF:${seg.duration.toStringAsFixed(6)},');
        final range = seg.byteRange;
        if (range != null) {
          sb.writeln('#EXT-X-BYTERANGE:${range.length}@${range.offset}');
        }
        sb.writeln(buildSubUrl(token, seg.uri));
      }

      if (playlist.isVod) {
        sb.writeln('#EXT-X-ENDLIST');
        // 记录分片顺序并预取开头几片，让 HLS.js 的第一个分片请求也能
        // 命中服务端预取，而不是先等一次完整的上游往返。
        _segmentCache.registerPlaylist(
          token,
          filtered.map((s) => s.uri).toList(growable: false),
        );
      }
      return sb.toString();
    } catch (e, st) {
      logError(
          'VideoProxyHandler: media playlist filter failed, fallback to passthrough rewrite',
          e,
          st);
      final rewriter = M3u8Rewriter(
        baseUrl: baseUri,
        subUriBuilder: (absUrl) => buildSubUrl(token, absUrl),
      );
      return rewriter.rewrite(bodyText);
    }
  }

  Response _streamingResponse(HttpClientResponse upstreamResponse, Uri targetUri) {
    final headers = <String, String>{};
    upstreamResponse.headers.forEach((name, values) {
      // 跳过 hop-by-hop 头与可能干扰 shelf 的头
      final lower = name.toLowerCase();
      if (_hopByHopHeaders.contains(lower)) return;
      if (lower == 'content-encoding') return;
      // attachment 语义对内联播放有害（提示浏览器下载而非播放），且部分
      // 视频床（天翼云家庭云）在值里塞原始 UTF-8 文件名——非 ASCII 头值
      // 会让 shelf_io 写响应时抛 FormatException，此时 handler 已返回、
      // 访问日志已记成功，但响应永远不上线，浏览器无限挂起。
      if (lower == 'content-disposition') return;
      final value = values.join(', ');
      if (!_isSafeHeaderValue(value)) {
        logWarn(
            'VideoProxyHandler: dropping non-ASCII header "$lower" from upstream');
        return;
      }
      headers[lower] = value;
    });
    headers.putIfAbsent('cache-control', () => 'no-store');
    // 上游（部分视频床）不回 Accept-Ranges，但 iOS Safari/AVPlayer 以此
    // 判断服务器是否支持分段拉取，缺失可能直接拒播。206 或带
    // Content-Range 的响应显式补上。
    if (upstreamResponse.statusCode == HttpStatus.partialContent ||
        headers.containsKey('content-range')) {
      headers.putIfAbsent('accept-ranges', () => 'bytes');
    }

    // 断流防护 + 截断观测：
    // - 上游停止发数据超过 _bodyStallTimeout 就主动断开，避免浏览器的
    //   请求无限挂起（挂起请求不进访问日志）
    // - 转发字节数 < Content-Length 说明连接被中途掐断（运营商干扰的
    //   另一种表现），记 WARN 供排查；保留 Content-Length 头让客户端
    //   也能感知到截断并自行重试
    final expected = upstreamResponse.contentLength;
    var relayed = 0;
    final body = upstreamResponse.timeout(_bodyStallTimeout, onTimeout: (sink) {
      logWarn(
          'VideoProxyHandler: upstream stalled for ${targetUri.host} after $relayed bytes, aborting relay');
      sink.close();
    }).map((chunk) {
      relayed += chunk.length;
      return chunk;
    }).transform(StreamTransformer<List<int>, List<int>>.fromHandlers(
      handleDone: (sink) {
        if (expected > 0 && relayed < expected) {
          logWarn(
              'VideoProxyHandler: truncated relay for ${targetUri.host}: $relayed/$expected bytes');
        }
        sink.close();
      },
    ));

    return Response(
      upstreamResponse.statusCode,
      body: body,
      headers: headers,
    );
  }

  /// dart:io 只接受可打印 ASCII（外加 TAB）作为响应头值，其余字符在
  /// shelf_io 写出阶段抛 FormatException 且无法被 handler 捕获。
  static bool _isSafeHeaderValue(String value) {
    for (final c in value.codeUnits) {
      if (c == 0x09) continue;
      if (c < 0x20 || c > 0x7E) return false;
    }
    return true;
  }

  Future<Uint8List> _readAll(HttpClientResponse response) async {
    final chunks = <List<int>>[];
    // m3u8 拉取同样受断流防护：块间隔超时按 TimeoutException 走 504。
    final guarded = response.timeout(_bodyStallTimeout, onTimeout: (sink) {
      sink.addError(TimeoutException('upstream stalled', _bodyStallTimeout));
      sink.close();
    });
    await for (final chunk in guarded) {
      chunks.add(chunk);
    }
    final total = chunks.fold<int>(0, (sum, c) => sum + c.length);
    final bytes = Uint8List(total);
    var offset = 0;
    for (final chunk in chunks) {
      bytes.setRange(offset, offset + chunk.length, chunk);
      offset += chunk.length;
    }
    return bytes;
  }

  String? _tryDecodeSubPath(String subPath) {
    try {
      final decoded = utf8.decode(base64Url.decode(subPath));
      // 简单校验是 http(s) URL
      final uri = Uri.parse(decoded);
      if (!uri.hasScheme || (uri.scheme != 'http' && uri.scheme != 'https')) {
        return null;
      }
      return decoded;
    } catch (_) {
      return null;
    }
  }

  void close() {
    _httpClient.close(force: true);
  }

  static const Set<String> _hopByHopHeaders = {
    'connection',
    'keep-alive',
    'proxy-authenticate',
    'proxy-authorization',
    'te',
    'trailer',
    'transfer-encoding',
    'upgrade',
  };
}

class _VirtualPlaylist {
  _VirtualPlaylist({required this.groups, required this.createdAt});

  final List<SegmentGroup> groups;
  final DateTime createdAt;
}
