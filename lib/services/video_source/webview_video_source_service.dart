import 'dart:async';
import 'dart:io';

import 'package:kazumi_web/services/logging/logger.dart';
import 'package:kazumi_web/services/video_source/video_source_service.dart';
import 'package:kazumi_web/webview/video/video_webview_controller.dart';

/// WebView 视频源解析服务
///
/// 使用 WebView 解析视频页面，提取视频源 URL。
/// WebView 按需懒创建并在服务生命周期内复用，切换集数时调用 unloadPage 释放页面资源。
///
/// 为避免 WebKitWebProcess 长期运行后内存持续累积（线上 26h 曾涨到 563MB），
/// 服务会在满足以下任一条件后销毁 WebView，并在下一次 [resolve] 时重建：
/// - 空闲回收：无活跃解析且无排队请求持续 [idleRecycleDelay]；
/// - 次数回收：累计解析次数达到 [maxResolvesPerWebview]（解析完成并 unload 后）；
/// - 年龄回收：WebView 存活时间达到 [maxWebviewAge]（解析完成并 unload 后）。
///
/// 若解析过程中 WebKit 进程终止（崩溃/OOM），当前解析会立即以
/// [VideoSourceNotFoundException] 失败，旧 WebView 在 finally 中销毁；
/// 若空闲时进程终止，服务会立即销毁该 WebView。下一次 [resolve] 均会重建。
class WebViewVideoSourceService implements IVideoSourceService {
  static const Duration defaultIdleRecycleDelay = Duration(minutes: 5);
  static const int defaultMaxResolvesPerWebview = 20;
  static const Duration defaultMaxWebviewAge = Duration(hours: 6);

  static const String idleRecycleSecondsEnv =
      'KAZUMI_WEB_WEBVIEW_IDLE_RECYCLE_SECONDS';
  static const String maxResolvesEnv = 'KAZUMI_WEB_WEBVIEW_MAX_RESOLVES';
  static const String maxAgeSecondsEnv = 'KAZUMI_WEB_WEBVIEW_MAX_AGE_SECONDS';

  /// 空闲回收延迟；<= 0 表示禁用空闲回收。
  final Duration idleRecycleDelay;

  /// 单个 WebView 最多承载的解析次数；<= 0 表示禁用次数回收。
  final int maxResolvesPerWebview;

  /// 单个 WebView 最长存活时间；<= 0 表示禁用年龄回收。
  final Duration maxWebviewAge;

  final VideoWebviewController Function() _controllerFactory;

  /// 构造参数优先级：显式参数 > 环境变量 > 默认值。
  ///
  /// [environment] 仅用于测试注入环境变量表，默认读取 [Platform.environment]。
  WebViewVideoSourceService({
    VideoWebviewController Function()? controllerFactory,
    Duration? idleRecycleDelay,
    int? maxResolvesPerWebview,
    Duration? maxWebviewAge,
    Map<String, String>? environment,
  })  : _controllerFactory =
            controllerFactory ?? VideoWebviewControllerFactory.getController,
        idleRecycleDelay = idleRecycleDelay ??
            _durationFromEnv(
              environment,
              idleRecycleSecondsEnv,
              defaultIdleRecycleDelay,
            ),
        maxResolvesPerWebview = maxResolvesPerWebview ??
            _intFromEnv(
              environment,
              maxResolvesEnv,
              defaultMaxResolvesPerWebview,
            ),
        maxWebviewAge = maxWebviewAge ??
            _durationFromEnv(
              environment,
              maxAgeSecondsEnv,
              defaultMaxWebviewAge,
            );

  static Map<String, String> _env(Map<String, String>? environment) =>
      environment ?? Platform.environment;

  static Duration _durationFromEnv(
    Map<String, String>? environment,
    String key,
    Duration fallback,
  ) {
    final raw = _env(environment)[key];
    if (raw == null) return fallback;
    final trimmed = raw.trim();
    if (trimmed.isEmpty) return fallback;
    final seconds = double.tryParse(trimmed);
    if (seconds == null || !seconds.isFinite) {
      KazumiLogger().w(
          'WebView: invalid $key="$raw", fallback to ${fallback.inSeconds}s');
      return fallback;
    }
    return Duration(
      microseconds: (seconds * Duration.microsecondsPerSecond).round(),
    );
  }

  static int _intFromEnv(
    Map<String, String>? environment,
    String key,
    int fallback,
  ) {
    final raw = _env(environment)[key];
    if (raw == null) return fallback;
    final trimmed = raw.trim();
    if (trimmed.isEmpty) return fallback;
    final value = int.tryParse(trimmed);
    if (value == null) {
      KazumiLogger().w('WebView: invalid $key="$raw", fallback to $fallback');
      return fallback;
    }
    return value;
  }

  VideoWebviewController? _webview;
  StreamSubscription<String>? _logSubscription;
  StreamSubscription<void>? _terminationSubscription;
  Completer<void>? _webviewTerminated;
  DateTime? _webviewCreatedAt;
  int _resolvesOnWebview = 0;
  Timer? _idleRecycleTimer;
  final Set<Future<void>> _inFlightDisposals = {};
  int _pendingRequests = 0;
  bool _resolveInFlight = false;
  bool _disposed = false;

  // 单个服务实例持有一个 WebView，因此解析任务按实例串行执行。
  // 下载并行通过多个服务实例实现。
  Future<void>? _resolveTail = Future<void>.value();
  _ResolveRequest? _activeRequest;

  final StreamController<String> _logController =
      StreamController<String>.broadcast();
  Stream<String> get onLog => _logController.stream;

  @override
  Future<VideoSource> resolve(
    String episodeUrl, {
    required bool useLegacyParser,
    int offset = 0,
    Duration timeout = const Duration(seconds: 15),
  }) async {
    final resolveTail = _resolveTail;
    if (resolveTail == null) {
      throw const VideoSourceCancelledException();
    }

    // 有解析请求排队时不能触发空闲回收。
    _cancelIdleRecycleTimer();

    _activeRequest?.cancel();
    final request = _ResolveRequest();
    _activeRequest = request;
    _pendingRequests++;

    final resolveFuture = resolveTail.then(
      (_) => _runResolve(
        request,
        episodeUrl,
        useLegacyParser: useLegacyParser,
        offset: offset,
        timeout: timeout,
      ),
    );

    // 收尾（次数/年龄回收、空闲计时）必须在本次 resolve 返回前、且在下一次排队
    // 解析开始前完成，因此把它并入返回给调用方的 future 与 _resolveTail。
    final cleanedFuture = resolveFuture.then<VideoSource>(
      (source) async {
        await _afterResolve();
        return source;
      },
      onError: (Object error, StackTrace stackTrace) async {
        await _afterResolve();
        Error.throwWithStackTrace(error, stackTrace);
      },
    );
    _resolveTail = cleanedFuture.then<void>((_) {}, onError: (_) {});
    return cleanedFuture;
  }

  Future<void> _afterResolve() async {
    if (_pendingRequests > 0) {
      _pendingRequests--;
    }
    try {
      await _onResolveFinished();
    } catch (error, stackTrace) {
      KazumiLogger().w(
        'WebView: post-resolve recycle failed',
        error: error,
        stackTrace: stackTrace,
      );
    }
  }

  Future<VideoSource> _runResolve(
    _ResolveRequest request,
    String episodeUrl, {
    required bool useLegacyParser,
    required int offset,
    required Duration timeout,
  }) async {
    request.throwIfNotCurrent(_activeRequest);
    if (_disposed) {
      throw const VideoSourceCancelledException();
    }
    _cancelIdleRecycleTimer();
    _resolveInFlight = true;

    VideoWebviewController? webview;
    Completer<void>? terminated;
    var didStartLoad = false;

    try {
      webview = await _ensureWebview();
      terminated = _webviewTerminated!;
      final currentWebview = webview;

      request.throwIfNotCurrent(_activeRequest);
      _throwIfTerminated(terminated);

      didStartLoad = true;
      _resolvesOnWebview++;
      final loadFuture = currentWebview.loadUrl(
        episodeUrl,
        useLegacyParser,
        offset: offset,
      );
      // 进程在加载期间终止时不能一直等 loadUrl 返回（某些平台可能永不返回）。
      final loadTerminatedFuture = terminated.future.then<void>((_) {
        throw const VideoSourceNotFoundException('WebView process terminated');
      });
      // 页面加载期间被取消（例如静态 HTML 已先提取到媒体地址）时立即失败，
      // 避免等页面 load 完成而阻塞调用方与后续解析。
      final loadCancelledFuture = request.cancelled.then<void>((_) {
        throw const VideoSourceCancelledException();
      });
      await Future.any([
        loadFuture,
        loadTerminatedFuture,
        loadCancelledFuture,
      ]);

      request.throwIfNotCurrent(_activeRequest);
      _throwIfTerminated(terminated);

      final parserFuture = currentWebview.onVideoURLParser.first.timeout(
        timeout,
        onTimeout: () {
          request.throwIfNotCurrent(_activeRequest);
          throw VideoSourceTimeoutException(timeout);
        },
      );
      final cancelFuture = request.cancelled.then<VideoParserEvent>((_) {
        throw const VideoSourceCancelledException();
      });
      final terminateFuture = terminated.future.then<VideoParserEvent>((_) {
        throw const VideoSourceNotFoundException('WebView process terminated');
      });
      final event = await Future.any([
        parserFuture,
        cancelFuture,
        terminateFuture,
      ]);

      request.throwIfNotCurrent(_activeRequest);
      _throwIfTerminated(terminated);

      return VideoSource(
        url: event.url,
        offset: event.offset,
        type: VideoSourceType.online,
        format: event.format,
      );
    } catch (e) {
      if (e is VideoSourceCancelledException) {
        rethrow;
      }
      request.throwIfNotCurrent(_activeRequest);
      if (terminated != null &&
          terminated.isCompleted &&
          e is! VideoSourceNotFoundException) {
        throw const VideoSourceNotFoundException('WebView process terminated');
      }
      rethrow;
    } finally {
      final currentWebview = webview;
      final currentTerminated = terminated;
      var processTerminated = currentTerminated?.isCompleted ?? false;
      if (currentWebview != null && didStartLoad && !processTerminated) {
        try {
          await currentWebview.unloadPage();
        } catch (error) {
          // 页面可能已随进程崩溃而不可用，交由下面的回收逻辑处理。
          KazumiLogger().w('WebView: unloadPage failed', error: error);
        }
        processTerminated = currentTerminated?.isCompleted ?? false;
      }
      _resolveInFlight = false;
      if (processTerminated) {
        await _disposeWebview(reason: 'process terminated');
      }
      if (identical(_activeRequest, request)) {
        _activeRequest = null;
      }
    }
  }

  Future<VideoWebviewController> _ensureWebview() async {
    final existing = _webview;
    if (existing != null) {
      return existing;
    }
    _cancelIdleRecycleTimer();
    final controller = _controllerFactory();
    final terminated = Completer<void>();
    _webview = controller;
    _webviewTerminated = terminated;
    _webviewCreatedAt = DateTime.now();
    _resolvesOnWebview = 0;

    // 先订阅再 init，避免丢失初始化期间到达的日志/进程终止事件。
    try {
      _logSubscription = controller.onLog.listen((log) {
        if (!_logController.isClosed) {
          _logController.add(log);
        }
        KazumiLogger().d('WebView: $log');
      });
      _terminationSubscription = controller.onProcessTerminated.listen((_) {
        _handleProcessTerminated(controller);
      });
      await controller.init();
    } catch (error, stackTrace) {
      KazumiLogger()
          .w('WebView: init failed', error: error, stackTrace: stackTrace);
      if (identical(_webview, controller)) {
        await _disposeWebview(reason: 'init failed');
      }
      rethrow;
    }
    KazumiLogger().i('WebView: created');
    return controller;
  }

  void _handleProcessTerminated(VideoWebviewController webview) {
    if (!identical(_webview, webview)) {
      // 旧 WebView 的迟到事件，忽略。
      return;
    }
    final terminated = _webviewTerminated;
    if (terminated != null && !terminated.isCompleted) {
      terminated.complete();
    }
    KazumiLogger().w('WebView: process terminated');
    if (_resolveInFlight) {
      // 正在进行的解析会在 _runResolve 的 finally 中销毁旧 WebView 并快速失败。
      return;
    }
    unawaited(_disposeWebview(reason: 'process terminated'));
  }

  Future<void> _onResolveFinished() async {
    if (_disposed || _webview == null) return;

    final countReached = maxResolvesPerWebview > 0 &&
        _resolvesOnWebview >= maxResolvesPerWebview;
    final createdAt = _webviewCreatedAt;
    final ageReached = maxWebviewAge > Duration.zero &&
        createdAt != null &&
        DateTime.now().difference(createdAt) >= maxWebviewAge;
    if (countReached || ageReached) {
      final reason = countReached
          ? 'max resolves reached ($_resolvesOnWebview/$maxResolvesPerWebview)'
          : 'max age reached (${_formatDuration(maxWebviewAge)})';
      await _disposeWebview(reason: reason);
      return;
    }
    if (_pendingRequests == 0) {
      _scheduleIdleRecycle();
    }
  }

  void _scheduleIdleRecycle() {
    _cancelIdleRecycleTimer();
    if (_disposed || _webview == null) return;
    if (idleRecycleDelay <= Duration.zero) return;
    if (_pendingRequests > 0 || _resolveInFlight) return;
    _idleRecycleTimer = Timer(idleRecycleDelay, _onIdleRecycleTimer);
  }

  void _onIdleRecycleTimer() {
    _idleRecycleTimer = null;
    if (_disposed || _webview == null) return;
    if (_pendingRequests > 0 || _resolveInFlight) return;
    unawaited(_disposeWebview(reason: 'idle'));
  }

  void _cancelIdleRecycleTimer() {
    _idleRecycleTimer?.cancel();
    _idleRecycleTimer = null;
  }

  Future<void> _disposeWebview({required String reason}) async {
    _cancelIdleRecycleTimer();
    final webview = _webview;
    if (webview == null) {
      // 可能有一次由空闲计时器/进程终止触发的销毁仍在进行，等它收尾。
      if (_inFlightDisposals.isNotEmpty) {
        await Future.wait(_inFlightDisposals.toList());
      }
      return;
    }

    // 先同步摘除引用，避免销毁期间新解析复用正在关闭的 WebView。
    _webview = null;
    _webviewTerminated = null;
    _webviewCreatedAt = null;
    _resolvesOnWebview = 0;
    final logSubscription = _logSubscription;
    _logSubscription = null;
    final terminationSubscription = _terminationSubscription;
    _terminationSubscription = null;

    final disposal = _disposeResources(
      webview,
      logSubscription,
      terminationSubscription,
      reason,
    );
    _inFlightDisposals.add(disposal);
    try {
      await disposal;
    } finally {
      _inFlightDisposals.remove(disposal);
    }
  }

  Future<void> _disposeResources(
    VideoWebviewController webview,
    StreamSubscription<String>? logSubscription,
    StreamSubscription<void>? terminationSubscription,
    String reason,
  ) async {
    try {
      await logSubscription?.cancel();
    } catch (error) {
      KazumiLogger().d('WebView: cancel log subscription failed: $error');
    }
    try {
      await terminationSubscription?.cancel();
    } catch (error) {
      KazumiLogger()
          .d('WebView: cancel termination subscription failed: $error');
    }
    try {
      await webview.dispose();
    } catch (error, stackTrace) {
      KazumiLogger().w(
        'WebView: dispose failed ($reason)',
        error: error,
        stackTrace: stackTrace,
      );
    }
    KazumiLogger().i('WebView: disposed ($reason)');
  }

  static String _formatDuration(Duration duration) {
    if (duration.inSeconds > 0) return '${duration.inSeconds}s';
    return '${duration.inMilliseconds}ms';
  }

  void _throwIfTerminated(Completer<void> terminated) {
    if (terminated.isCompleted) {
      throw const VideoSourceNotFoundException('WebView process terminated');
    }
  }

  @override
  void cancel() {
    _activeRequest?.cancel();
  }

  @override
  Future<void> dispose() async {
    _disposed = true;
    final resolveTail = _resolveTail;
    _resolveTail = null;
    cancel();
    _cancelIdleRecycleTimer();
    await resolveTail;
    _activeRequest = null;
    await _disposeWebview(reason: 'service disposed');
    // 等所有仍在收尾的销毁（如刚被空闲/崩溃回收触发的那一次）结束。
    while (_inFlightDisposals.isNotEmpty) {
      await Future.wait(_inFlightDisposals.toList());
    }
    if (!_logController.isClosed) {
      await _logController.close();
    }
  }
}

class _ResolveRequest {
  final Completer<void> _cancelled = Completer<void>();

  Future<void> get cancelled => _cancelled.future;

  void cancel() {
    if (!_cancelled.isCompleted) {
      _cancelled.complete();
    }
  }

  void throwIfNotCurrent(_ResolveRequest? current) {
    if (_cancelled.isCompleted || !identical(current, this)) {
      throw const VideoSourceCancelledException();
    }
  }
}
