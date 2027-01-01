import 'dart:async';
import 'dart:convert';
import 'dart:typed_data';

import 'package:dio/dio.dart';
import 'package:html/parser.dart' as html_parser;

import 'package:kazumi_web/plugins/plugins.dart';
import 'package:kazumi_web/request/core/dio_factory.dart';
import 'package:kazumi_web/request/core/network_config.dart';
import 'package:kazumi_web/services/logging/logger.dart';
import 'package:kazumi_web/services/video_source/video_source_format.dart';
import 'package:kazumi_web/services/video_source/video_source_service.dart';
import 'package:kazumi_web/utils/http_headers.dart';

/// 从播放页 HTML 中直接提取媒体地址（m3u8/mp4）的通用工具。
///
/// 背景：部分规则（例如 lzizy 的 liangzi 线路）返回的“剧集地址”是一个
/// 自托管播放器页面（cloudplay/ArtPlayer 等），页面把真实 m3u8 写在
/// `data-url` 等属性里，再由前端 hls.js 加载。服务器容器里的无头
/// WebKitGTK 没有 MSE，hls.js 不会发起任何 m3u8 请求，只靠 WebView 网络
/// 嗅探会一直等到超时。
///
/// 这里在启动 WebView 嗅探的同时并发读取页面 HTML，从静态属性/内联脚本
/// 中提取候选媒体地址，并用 Range 请求校验确实是 HLS/MP4 后再返回；提取
/// 不到或校验失败则回退原有 WebView 嗅探，不影响 XHR/JSON 类页面（如 DM84）。

/// 页面抓取结果（含重定向后的最终地址，用于解析相对路径）。
typedef FetchedHtmlPage = ({String html, Uri finalUri});

typedef EmbeddedHtmlFetcher = Future<FetchedHtmlPage?> Function(
  Uri pageUri,
  Map<String, String> headers,
);

typedef EmbeddedMediaValidator = Future<bool> Function(
  Uri mediaUri,
  bool isHls,
  Map<String, String> headers,
);

const int _maxHtmlBytes = 512 * 1024;
const int _maxCandidates = 8;
const int _maxValidationCandidates = 3;
const int _maxProbeBytes = 4096;

/// 常见播放器把媒体地址放在这些属性中；优先于脚本里散落的 URL。
const Set<String> _strongMediaAttributes = {
  'data-url',
  'data-src',
  'data-video',
  'data-video-url',
  'data-play',
  'data-play-url',
  'data-player',
  'data-file',
  'data-m3u8',
  'data-m3u8-url',
  'data-hls',
  'data-stream',
  'data-stream-url',
  'data-source',
  'data-src-url',
  'data-config',
  'data-options',
  'data-setup',
  'data-settings',
  'data-init',
};

const List<String> _blockedMediaFragments = [
  'googleads',
  'googlesyndication.com',
  'doubleclick.net',
  'adtrafficquality',
  'prestrain',
];

final RegExp _mediaTextPattern = RegExp(
  r'''(?:https?:)?//[^\s"'<>\\]+?\.(?:m3u8|mp4)(?![A-Za-z0-9_.])(?:\?[^\s"'<>\\]*)?'''
  r'''|/[^\s"'<>\\]+?\.(?:m3u8|mp4)(?![A-Za-z0-9_.])(?:\?[^\s"'<>\\]*)?'''
  r'''|[A-Za-z0-9_][A-Za-z0-9_./-]*\.(?:m3u8|mp4)(?![A-Za-z0-9_.])(?:\?[^\s"'<>\\]*)?''',
  caseSensitive: false,
);

bool _isMediaPath(Uri uri) {
  final path = uri.path.toLowerCase();
  return path.endsWith('.m3u8') || path.endsWith('.mp4');
}

String _normalizeText(String raw) {
  var out = raw.trim();
  out = out.replaceAll(r'\/', '/');
  out = out.replaceAll(r'\u002F', '/').replaceAll(r'\u002f', '/');
  out = out.replaceAll(r'\u003A', ':').replaceAll(r'\u003a', ':');
  out = out.replaceAll(r'\u0026', '&').replaceAll(r'\u003D', '=');
  out = out.replaceAll(r'\u003d', '=').replaceAll(r'\u003F', '?');
  out = out.replaceAll(r'\u003f', '?').replaceAll(r'\u0023', '#');
  out = out.replaceAll(r'\u0025', '%');
  out = out.replaceAll('&amp;', '&');
  out = out.replaceAll('&#x2F;', '/').replaceAll('&#x2f;', '/');
  out = out.replaceAll('&#47;', '/');
  out = out.replaceAll('&quot;', '"').replaceAll('&#39;', "'");
  return out;
}

bool _isBlockedMediaUrl(Uri uri) {
  final lower = uri.toString().toLowerCase();
  for (final fragment in _blockedMediaFragments) {
    if (lower.contains(fragment)) return true;
  }
  return false;
}

/// 把单个原始值解析成绝对媒体地址；不是 http(s) 的 .m3u8/.mp4 时返回 null。
String? resolveEmbeddedMediaCandidate(String raw, String baseUrl) {
  final base = Uri.tryParse(baseUrl);
  if (base == null) return null;
  var value = _normalizeText(raw);
  if (value.isEmpty) return null;
  // 去掉包裹的引号/反引号/括号等常见噪声
  value = value.replaceAll(RegExp(r'''^[\s"'`(\[{]+|[\s"'`)\]}]+$'''), '');
  if (value.isEmpty) return null;
  final lower = value.toLowerCase();
  if (lower.startsWith('blob:') ||
      lower.startsWith('data:') ||
      lower.startsWith('javascript:') ||
      lower.startsWith('mailto:')) {
    return null;
  }
  Uri? uri;
  final parsed = Uri.tryParse(value);
  if (parsed == null) return null;
  if (parsed.hasScheme) {
    if (parsed.scheme != 'http' && parsed.scheme != 'https') return null;
    uri = parsed;
  } else {
    try {
      uri = base.resolveUri(parsed);
    } catch (_) {
      return null;
    }
  }
  if (uri.host.isEmpty || !_isMediaPath(uri)) return null;
  if (_isBlockedMediaUrl(uri)) return null;
  return uri.toString();
}

void _addCandidate(List<String> out, String raw, String baseUrl) {
  final direct = resolveEmbeddedMediaCandidate(raw, baseUrl);
  if (direct != null && !out.contains(direct)) {
    out.add(direct);
  }
}

final RegExp _adContextPattern = RegExp(
  r'(?:^|[^a-z])(?:ads?|advert[a-z]*|adurl|ad_url|vast|preroll|banner|promo|google|doubleclick|tracking|analytics)(?=[^a-z]|$)',
);
final RegExp _configKeyPattern = RegExp(
  r'''(?:url|src|source|file|play|video|m3u8|hls|stream|link|path|api)\s*["']?\s*[:=]\s*["']?$''',
);
final RegExp _assignmentPattern = RegExp(r'''[:=]\s*["']?$''');

/// 判断脚本/配置文本中的媒体 URL 是否处于“播放器配置”语境，尽量排除广告
/// 变量（如 `adUrl`、`vast`）里的 m3u8，避免误把贴片当正片。
bool _isLikelyPlayerConfigContext(String text, int matchStart) {
  final start = (matchStart - 40).clamp(0, text.length);
  final context = text.substring(start, matchStart).toLowerCase();
  if (_adContextPattern.hasMatch(context)) return false;
  return _configKeyPattern.hasMatch(context) ||
      _assignmentPattern.hasMatch(context);
}

void _addCandidatesFromText(
  List<String> out,
  String text,
  String baseUrl,
  int limit, {
  bool requireConfigContext = false,
}) {
  if (out.length >= limit || text.isEmpty) return;
  final normalized = _normalizeText(text);
  for (final match in _mediaTextPattern.allMatches(normalized)) {
    if (requireConfigContext &&
        !_isLikelyPlayerConfigContext(normalized, match.start)) {
      continue;
    }
    final candidate =
        resolveEmbeddedMediaCandidate(match.group(0) ?? '', baseUrl);
    if (candidate != null && !out.contains(candidate)) {
      out.add(candidate);
      if (out.length >= limit) return;
    }
  }
}

/// 从播放页 HTML 中提取候选媒体地址（绝对化、去重、按可信度排序）。
///
/// 顺序：`video/source src` 与播放器配置属性（如 `data-url`）优先，其次为
/// 内联脚本/事件属性中出现的媒体 URL。返回值最多 [limit] 个。
List<String> extractEmbeddedMediaUrls(
  String html,
  String baseUrl, {
  int limit = _maxCandidates,
}) {
  if (html.trim().isEmpty || limit <= 0) return const [];
  final base = Uri.tryParse(baseUrl);
  if (base == null) return const [];

  final strong = <String>[];
  final weak = <String>[];
  try {
    final document = html_parser.parse(html);
    for (final element in document.querySelectorAll('*')) {
      final tag = element.localName?.toLowerCase() ?? '';
      for (final entry in element.attributes.entries) {
        final name = entry.key.toString().toLowerCase();
        final value = entry.value;
        if (value.isEmpty) continue;
        if (tag == 'video' || tag == 'source' || tag == 'audio') {
          if (name == 'src' || name == 'data-src' || name == 'data-url') {
            _addCandidate(strong, value, base.toString());
          }
        }
        if (_strongMediaAttributes.contains(name)) {
          _addCandidate(strong, value, base.toString());
          _addCandidatesFromText(strong, value, base.toString(), limit);
        } else if (name.startsWith('data-') ||
            name == 'src' ||
            name == 'href' ||
            name == 'value' ||
            name.startsWith('on')) {
          // 仅当属性值里明显带媒体扩展名时才扫描，避免遍历无关属性。
          if (RegExp(r'\.(?:m3u8|mp4)(?![A-Za-z0-9_.])',
                  caseSensitive: false)
              .hasMatch(value)) {
            _addCandidate(weak, value, base.toString());
            _addCandidatesFromText(weak, value, base.toString(), limit,
                requireConfigContext: true);
          }
        }
      }
      if (tag == 'script') {
        final text = element.text;
        if (text.isNotEmpty) {
          _addCandidatesFromText(weak, text, base.toString(), limit,
              requireConfigContext: true);
        }
      }
      if (strong.length >= limit && weak.length >= limit) break;
    }
  } catch (e) {
    // HTML 解析失败时退化为纯文本正则扫描。
    _addCandidatesFromText(weak, html, base.toString(), limit,
        requireConfigContext: true);
  }

  final result = <String>[];
  for (final candidate in [...strong, ...weak]) {
    if (!result.contains(candidate)) result.add(candidate);
    if (result.length >= limit) break;
  }
  return result;
}

bool _htmlLikeContentType(String contentType) {
  final ct = contentType.toLowerCase();
  return ct.contains('html') ||
      ct.contains('text/plain') ||
      ct.contains('xml') ||
      ct.contains('javascript') ||
      ct.contains('json');
}

Future<void> _cancelStream(Stream<Uint8List> stream) async {
  try {
    final sub = stream.listen((_) {});
    await sub.cancel();
  } catch (_) {}
}

Future<Uint8List> _readLimited(Stream<Uint8List> stream, int limit) async {
  final builder = BytesBuilder(copy: false);
  await for (final chunk in stream) {
    builder.add(chunk);
    if (builder.length >= limit) break;
  }
  return builder.takeBytes();
}

Future<FetchedHtmlPage?> _pageWithTimeout(
  Future<FetchedHtmlPage?> future,
  Duration limit,
) {
  final completer = Completer<FetchedHtmlPage?>();
  final timer = Timer(limit, () {
    if (!completer.isCompleted) completer.complete(null);
  });
  future.then((page) {
    if (completer.isCompleted) return;
    timer.cancel();
    completer.complete(page);
  }, onError: (Object error, StackTrace stackTrace) {
    if (completer.isCompleted) return;
    timer.cancel();
    completer.completeError(error, stackTrace);
  });
  return completer.future;
}

Future<FetchedHtmlPage?> _defaultFetchHtml(
  Uri pageUri,
  Map<String, String> headers, {
  required Duration timeout,
  required int maxBytes,
}) async {
  final dio = DioFactory.createForConfig(
    NetworkConfig.fromSettings(
      connectTimeout: timeout,
      receiveTimeout: timeout,
    ),
  );
  final response = await dio.get<ResponseBody>(
    pageUri.toString(),
    options: Options(
      responseType: ResponseType.stream,
      headers: headers,
      followRedirects: true,
      maxRedirects: 5,
      validateStatus: (status) => status != null && status >= 200 && status < 400,
      receiveTimeout: timeout,
      sendTimeout: timeout,
    ),
  );
  final body = response.data;
  if (body == null) return null;
  final contentType = (response.headers.value('content-type') ?? '').trim();
  if (contentType.isNotEmpty && !_htmlLikeContentType(contentType)) {
    await _cancelStream(body.stream);
    return null;
  }
  final bytes = await _readLimited(body.stream, maxBytes);
  if (bytes.isEmpty) return null;
  return (
    html: utf8.decode(bytes, allowMalformed: true),
    finalUri: response.realUri,
  );
}

Future<bool> _defaultValidateMedia(
  Uri mediaUri,
  bool isHls,
  Map<String, String> headers, {
  required Duration timeout,
}) async {
  final dio = DioFactory.createForConfig(
    NetworkConfig.fromSettings(
      connectTimeout: timeout,
      receiveTimeout: timeout,
    ),
  );
  final response = await dio.get<ResponseBody>(
    mediaUri.toString(),
    options: Options(
      responseType: ResponseType.stream,
      headers: {
        ...headers,
        'Range': 'bytes=0-${_maxProbeBytes - 1}',
        'Accept': '*/*',
      },
      followRedirects: true,
      maxRedirects: 5,
      validateStatus: (status) => status == 200 || status == 206,
      receiveTimeout: timeout,
      sendTimeout: timeout,
    ),
  );
  final body = response.data;
  if (body == null) return false;
  final contentType = (response.headers.value('content-type') ?? '').toLowerCase();
  final bytes = await _readLimited(body.stream, _maxProbeBytes);
  if (isHls) {
    final text =
        utf8.decode(bytes, allowMalformed: true).replaceFirst('\uFEFF', '').trimLeft();
    return text.startsWith('#EXTM3U');
  }
  if (contentType.startsWith('video/') || contentType.startsWith('audio/')) {
    return true;
  }
  // ISO BMFF (mp4/fMP4): 第 4~8 字节为 'ftyp'
  if (bytes.length >= 12) {
    return bytes[4] == 0x66 &&
        bytes[5] == 0x74 &&
        bytes[6] == 0x79 &&
        bytes[7] == 0x70;
  }
  return false;
}

/// 并发于 WebView 嗅探的“静态 HTML 提取 + 校验”解析器。
class EmbeddedMediaExtractor {
  EmbeddedMediaExtractor({
    EmbeddedHtmlFetcher? htmlFetcher,
    EmbeddedMediaValidator? mediaValidator,
    this.pageTimeout = const Duration(seconds: 6),
    this.mediaTimeout = const Duration(seconds: 5),
    this.maxHtmlBytes = _maxHtmlBytes,
  })  : _htmlFetcher = htmlFetcher,
        _mediaValidator = mediaValidator;

  final EmbeddedHtmlFetcher? _htmlFetcher;
  final EmbeddedMediaValidator? _mediaValidator;
  final Duration pageTimeout;
  final Duration mediaTimeout;
  final int maxHtmlBytes;

  /// 返回 null 表示页面里没有可用的媒体地址或校验失败（调用方回退 WebView）。
  Future<VideoSource?> resolve({
    required Plugin plugin,
    required String episodeUrl,
  }) async {
    final pageUri = Uri.tryParse(episodeUrl.trim());
    if (pageUri == null ||
        (pageUri.scheme != 'http' && pageUri.scheme != 'https') ||
        pageUri.host.isEmpty) {
      return null;
    }

    final userAgent = plugin.userAgent.trim().isNotEmpty
        ? plugin.userAgent.trim()
        : getRandomUA();
    final pageHeaders = <String, String>{
      'User-Agent': userAgent,
      'Accept':
          'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
    };
    if (plugin.referer.trim().isNotEmpty) {
      pageHeaders['Referer'] = plugin.referer.trim();
    }

    FetchedHtmlPage? page;
    try {
      final Future<FetchedHtmlPage?> future = _htmlFetcher != null
          ? _htmlFetcher(pageUri, pageHeaders)
          : _defaultFetchHtml(
              pageUri,
              pageHeaders,
              timeout: pageTimeout,
              maxBytes: maxHtmlBytes,
            );
      page = await _pageWithTimeout(
        future,
        pageTimeout + const Duration(seconds: 1),
      );
    } catch (e) {
      KazumiLogger().d('EmbeddedMediaExtractor: page fetch failed: $e');
      return null;
    }
    if (page == null || page.html.trim().isEmpty) return null;

    final candidates =
        extractEmbeddedMediaUrls(page.html, page.finalUri.toString());
    if (candidates.isEmpty) return null;

    final mediaHeaders = <String, String>{
      'User-Agent': userAgent,
      'Referer':
          plugin.referer.trim().isNotEmpty ? plugin.referer.trim() : episodeUrl,
    };
    for (final candidate in candidates.take(_maxValidationCandidates)) {
      final mediaUri = Uri.tryParse(candidate);
      if (mediaUri == null) continue;
      final isHls = mediaUri.path.toLowerCase().endsWith('.m3u8');
      bool valid = false;
      try {
        final Future<bool> future = _mediaValidator != null
            ? _mediaValidator(mediaUri, isHls, mediaHeaders)
            : _defaultValidateMedia(
                mediaUri,
                isHls,
                mediaHeaders,
                timeout: mediaTimeout,
              );
        valid = await future.timeout(mediaTimeout + const Duration(seconds: 1),
            onTimeout: () => false);
      } catch (e) {
        KazumiLogger().d('EmbeddedMediaExtractor: validate failed: $e');
        valid = false;
      }
      if (!valid) continue;
      KazumiLogger().i('EmbeddedMediaExtractor: ${plugin.name} -> $candidate');
      return VideoSource(
        url: candidate,
        offset: 0,
        type: VideoSourceType.online,
        format: isHls ? VideoSourceFormat.hls : VideoSourceFormat.auto,
      );
    }
    return null;
  }
}
