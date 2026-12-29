import 'dart:async';

import 'package:synchronized/synchronized.dart';

import 'package:kazumi_web/plugins/plugins.dart';
import 'package:kazumi_web/services/logging/logger.dart';
import 'package:kazumi_web/services/video_source/video_source_service.dart';
import 'package:kazumi_web/services/video_source/webview_video_source_service.dart';

/// WebView 视频源解析的串行化封装。
///
/// [WebViewVideoSourceService] 同实例不能并发（内部用 `_resolveId` 互踢），
/// 所以用一个 [Lock] 把所有来自 web 端的 resolve 调用排队执行。
class SourceResolver {
  SourceResolver();

  final Lock _lock = Lock();
  WebViewVideoSourceService? _provider;

  static bool _isDirectMediaUri(Uri uri) {
    if (uri.scheme != 'http' && uri.scheme != 'https') return false;
    if (uri.host.isEmpty) return false;
    final path = uri.path.toLowerCase();
    return path.endsWith('.m3u8') || path.endsWith('.mp4');
  }

  /// 若 [episodeUrl] 本身已是直接的 `.m3u8`/`.mp4` 地址，或播放器包装页通过
  /// `url` 查询参数直接传入媒体地址，则返回该媒体地址，否则返回 null。
  ///
  /// 直接媒体地址不需要 WebView 执行播放器 JS（部分无头环境缺少 MSE/解码器时，
  /// 播放器页面根本不会发起 m3u8 请求，只会空等到超时）。
  static String? extractDirectMediaUrl(String episodeUrl) {
    final trimmed = episodeUrl.trim();
    final uri = Uri.tryParse(trimmed);
    if (uri == null) return null;
    if (_isDirectMediaUri(uri)) return trimmed;
    if (uri.scheme != 'http' && uri.scheme != 'https') return null;
    final nested = uri.queryParameters['url'];
    if (nested == null || nested.isEmpty) return null;
    final nestedUri = Uri.tryParse(nested.trim());
    if (nestedUri == null || !_isDirectMediaUri(nestedUri)) return null;
    return nested.trim();
  }

  Future<VideoSource> resolve({
    required Plugin plugin,
    required String episodeUrl,
    Duration timeout = const Duration(seconds: 20),
  }) async {
    final directUrl = extractDirectMediaUrl(episodeUrl);
    if (directUrl != null) {
      KazumiLogger()
          .i('SourceResolver: direct media ${plugin.name} -> $directUrl');
      return VideoSource(
        url: directUrl,
        offset: 0,
        type: VideoSourceType.online,
      );
    }

    return _lock.synchronized(() async {
      _provider ??= WebViewVideoSourceService();
      try {
        final source = await _provider!.resolve(
          episodeUrl,
          useLegacyParser: plugin.useLegacyParser,
          timeout: timeout,
        );
        KazumiLogger()
            .i('SourceResolver: resolved ${plugin.name} -> ${source.url}');
        return source;
      } catch (e) {
        KazumiLogger()
            .w('SourceResolver: resolve failed for ${plugin.name}', error: e);
        rethrow;
      }
    });
  }

  Future<void> dispose() async {
    await _lock.synchronized(() async {
      _provider?.dispose();
      _provider = null;
    });
  }
}
