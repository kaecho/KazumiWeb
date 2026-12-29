import 'dart:io';
import 'dart:async';
import 'dart:convert';

import 'package:flutter/foundation.dart';
import 'package:crypto/crypto.dart';
import 'package:path/path.dart' as path;

import 'package:kazumi_web/utils/m3u8_parser.dart';
import 'package:kazumi_web/services/video_source/video_source_format.dart';
import 'package:kazumi_web/utils/media.dart';
import 'package:kazumi_web/webview/video/impl/video_webview_windows_impl.dart';
import 'package:kazumi_web/webview/video/impl/video_webview_linux_impl.dart';
import 'package:kazumi_web/webview/video/impl/video_webview_apple_impl.dart';

typedef VideoParserEvent = ({
  String url,
  int offset,
  VideoSourceFormat format,
});

// 与上游 Kazumi 的差异：只保留桌面平台（Windows/Linux/macOS）的实现
// 分支，移动端被裁剪。其余内容与上游保持一致，便于跟随上游同步。

abstract class VideoWebviewController<T> {
  // WebView controller.
  T? webviewController;

  // Retry count
  int count = 0;
  // Last watched position
  int offset = 0;
  bool isIframeLoaded = false;
  bool isVideoSourceLoaded = false;

  /// WebView initialization method.
  Future<void> init();

  final StreamController<bool> initEventController =
      StreamController<bool>.broadcast();

  // Stream to notify when the webview is initialized
  Stream<bool> get onInitialized => initEventController.stream;

  final StreamController<String> logEventController =
      StreamController<String>.broadcast();

  // Stream to subscribe to webview logs
  Stream<String> get onLog => logEventController.stream;

  final StreamController<bool> videoLoadingEventController =
      StreamController<bool>.broadcast();

  // Stream to notify when the video source is loaded
  Stream<bool> get onVideoLoading => videoLoadingEventController.stream;

  // Stream to notify when the web process behind the webview terminates
  // (crash, OOM, or any other WebKit reason). Events carry no payload.
  // The webview is unusable afterwards and must be disposed and recreated.
  final StreamController<void> processTerminatedEventController =
      StreamController<void>.broadcast();

  Stream<void> get onProcessTerminated =>
      processTerminatedEventController.stream;

  // Stream to notify when a video source URL is resolved, including its
  // playback offset and any format information confirmed by the parser.
  final StreamController<VideoParserEvent> _videoParserEventController =
      StreamController<VideoParserEvent>.broadcast();

  Stream<VideoParserEvent> get onVideoURLParser =>
      _videoParserEventController.stream;

  @protected
  void notifyVideoSourceResolved(
    String url, {
    VideoSourceFormat format = VideoSourceFormat.auto,
  }) {
    _videoParserEventController.add((
      url: url,
      offset: offset,
      format: format,
    ));
  }

  /// Playlists fetched by non-GET requests cannot be replayed by URL, so they
  /// are played from a local copy of [body]. The body is absolutized against
  /// [url] so the web proxy can rewrite it without knowing the original page.
  @protected
  Future<void> notifySniffedSource(
    String url, {
    String? method,
    String? body,
    VideoSourceFormat format = VideoSourceFormat.auto,
  }) async {
    if (method == null || body == null || method.toUpperCase() == 'GET') {
      notifyVideoSourceResolved(url, format: format);
      return;
    }
    try {
      final playlist = M3u8Parser.absolutizeUris(body, url);
      final name = 'kazumi_${md5.convert(utf8.encode(playlist))}.m3u8';
      final file = File(path.join(await getPlayerTempPath(), name));
      await file.writeAsString(playlist);
      logEventController.add('Loading $method playlist body from $url');
      notifyVideoSourceResolved(file.path, format: VideoSourceFormat.hls);
    } catch (error) {
      logEventController.add(
          'Failed to materialize $method playlist from $url: $error');
      notifyVideoSourceResolved(url, format: format);
    }
  }

  void disposeEventControllers() {
    if (!initEventController.isClosed) {
      initEventController.close();
    }
    if (!logEventController.isClosed) {
      logEventController.close();
    }
    if (!videoLoadingEventController.isClosed) {
      videoLoadingEventController.close();
    }
    if (!_videoParserEventController.isClosed) {
      _videoParserEventController.close();
    }
    if (!processTerminatedEventController.isClosed) {
      processTerminatedEventController.close();
    }
  }

  /// WebView load URL method.
  Future<void> loadUrl(String url, bool useLegacyParser, {int offset = 0});

  /// WebView unload page method.
  Future<void> unloadPage();

  /// WebView dispose method.
  Future<void> dispose();
}

class VideoWebviewControllerFactory {
  static VideoWebviewController getController() {
    if (Platform.isWindows) {
      return VideoWebviewWindowsImpl();
    }
    if (Platform.isLinux) {
      return VideoWebviewLinuxImpl();
    }
    if (Platform.isMacOS) {
      return VideoWebviewAppleImpl();
    }
    throw UnsupportedError(
        'KazumiWeb: unsupported platform ${Platform.operatingSystem}');
  }
}
