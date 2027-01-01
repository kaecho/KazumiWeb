import 'dart:async';

import 'package:synchronized/synchronized.dart';

import 'package:kazumi_web/core/embedded_media_extractor.dart';
import 'package:kazumi_web/plugins/plugins.dart';
import 'package:kazumi_web/services/logging/logger.dart';
import 'package:kazumi_web/services/video_source/video_source_service.dart';
import 'package:kazumi_web/services/video_source/webview_video_source_service.dart';

/// WebView 视频源解析的串行化封装。
///
/// [WebViewVideoSourceService] 同实例不能并发（内部用 `_resolveId` 互踢），
/// 所以用一个 [Lock] 把所有来自 web 端的 resolve 调用排队执行。
class SourceResolver {
  SourceResolver({
    EmbeddedMediaExtractor? embeddedExtractor,
    IVideoSourceService Function()? providerFactory,
  })  : _embeddedExtractor = embeddedExtractor ?? EmbeddedMediaExtractor(),
        _providerFactory = providerFactory ?? WebViewVideoSourceService.new;

  final Lock _lock = Lock();
  final EmbeddedMediaExtractor _embeddedExtractor;
  final IVideoSourceService Function() _providerFactory;
  IVideoSourceService? _provider;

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
      _provider ??= _providerFactory();
      final provider = _provider!;
      // 并发：静态 HTML 媒体地址提取 + WebView 网络嗅探。
      // - 静态页（如 cloudplay/ArtPlayer 把 m3u8 写在 data-url）可在无头
      //   WebKitGTK 里直接命中，无需等待 hls.js 发起请求（MSE 不可用时
      //   页面根本不会请求 m3u8，只靠 WebView 会超时）；
      // - 动态页（如 DM84 的 JSON /api/parse）继续由 WebView 嗅探命中；
      //   若静态提取先命中，则取消 WebView 并等待其收尾，避免泄漏。
      final embeddedFuture = _embeddedExtractor
          .resolve(plugin: plugin, episodeUrl: episodeUrl)
          .then<VideoSource?>((source) => source)
          .catchError((Object error, StackTrace stackTrace) {
        KazumiLogger()
            .d('SourceResolver: embedded extraction failed: $error');
        return null;
      });
      final webviewFuture = provider.resolve(
        episodeUrl,
        useLegacyParser: plugin.useLegacyParser,
        timeout: timeout,
      );
      final result = Completer<VideoSource>();
      var webviewSettled = false;
      embeddedFuture.then((source) {
        if (source != null && !result.isCompleted) {
          provider.cancel();
          result.complete(source);
        }
      });
      webviewFuture.then((source) {
        webviewSettled = true;
        if (!result.isCompleted) result.complete(source);
      }, onError: (Object error, StackTrace stackTrace) {
        webviewSettled = true;
        if (result.isCompleted) return;
        // WebView 失败时，若静态提取仍在进行，等它给出最终结果。
        embeddedFuture.then((source) {
          if (result.isCompleted) return;
          if (source != null) {
            result.complete(source);
          } else {
            result.completeError(error, stackTrace);
          }
        });
      });
      try {
        final source = await result.future;
        if (!webviewSettled) {
          try {
            await webviewFuture;
          } catch (_) {}
        }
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
