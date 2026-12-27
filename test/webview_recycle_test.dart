// 覆盖 WebView 定期回收与进程崩溃恢复。
//
// 容器里没有真实 WebKit，这里用 [FakeVideoWebviewController] 驱动
// WebViewVideoSourceService 的回收/崩溃路径。所有超时都用真实
// Future.delayed 的短时间（20-50ms 量级），不依赖 fake_async。
import 'dart:async';
import 'dart:io';

import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';

import 'package:kazumi_web/services/video_source/video_source_service.dart';
import 'package:kazumi_web/services/video_source/webview_video_source_service.dart';
import 'package:kazumi_web/webview/video/video_webview_controller.dart';

/// 可控的假 WebView：
/// - [autoResolve] 为 true 时，loadUrl 后自动回发视频源；
/// - 否则由测试通过 [emitVideoSource] / [emitProcessTerminated] 驱动。
class FakeVideoWebviewController extends VideoWebviewController<Object> {
  FakeVideoWebviewController({
    this.autoResolve = true,
    this.resolveDelay = const Duration(milliseconds: 5),
    this.videoUrl = 'https://example.com/video.m3u8',
    this.loadDelay = Duration.zero,
  });

  bool autoResolve;
  final Duration resolveDelay;
  final String videoUrl;
  final Duration loadDelay;

  int initCount = 0;
  int disposeCount = 0;
  int loadCount = 0;
  int unloadCount = 0;
  bool isDisposed = false;
  final List<String> loadedUrls = [];
  final List<int> loadedOffsets = [];

  Timer? _loadTimer;
  Completer<void>? _loadGate;

  @override
  Future<void> init() async {
    initCount++;
  }

  @override
  Future<void> loadUrl(String url, bool useLegacyParser,
      {int offset = 0}) async {
    loadCount++;
    loadedUrls.add(url);
    loadedOffsets.add(offset);
    this.offset = offset;
    if (loadDelay > Duration.zero) {
      final gate = Completer<void>();
      _loadGate = gate;
      _loadTimer = Timer(loadDelay, () {
        if (!gate.isCompleted) gate.complete();
      });
      await gate.future;
    }
    if (autoResolve && !isDisposed && !videoParserEventController.isClosed) {
      Timer(resolveDelay, () {
        if (isDisposed || videoParserEventController.isClosed) return;
        notifyVideoSourceResolved(videoUrl);
      });
    }
  }

  @override
  Future<void> unloadPage() async {
    unloadCount++;
  }

  @override
  Future<void> dispose() async {
    disposeCount++;
    isDisposed = true;
    _loadTimer?.cancel();
    final gate = _loadGate;
    if (gate != null && !gate.isCompleted) {
      gate.complete();
    }
    disposeEventControllers();
  }

  void emitLog(String message) {
    if (!logEventController.isClosed) {
      logEventController.add(message);
    }
  }

  void emitVideoSource(String url, {int offset = 0}) {
    this.offset = offset;
    notifyVideoSourceResolved(url);
  }

  void emitProcessTerminated() {
    if (!processTerminatedEventController.isClosed) {
      processTerminatedEventController.add(null);
    }
  }
}

class _Harness {
  _Harness({
    Duration idle = const Duration(hours: 1),
    int maxResolves = 100,
    Duration maxAge = const Duration(hours: 1),
    bool autoResolve = true,
    Duration resolveDelay = const Duration(milliseconds: 5),
    Duration loadDelay = Duration.zero,
  }) {
    service = WebViewVideoSourceService(
      controllerFactory: () {
        final fake = FakeVideoWebviewController(
          autoResolve: autoResolve,
          resolveDelay: resolveDelay,
          loadDelay: loadDelay,
        );
        fakes.add(fake);
        return fake;
      },
      idleRecycleDelay: idle,
      maxResolvesPerWebview: maxResolves,
      maxWebviewAge: maxAge,
    );
  }

  late final WebViewVideoSourceService service;
  final List<FakeVideoWebviewController> fakes = [];

  /// 等待第 [index] 个 WebView 被创建并开始 loadUrl，返回该假实例。
  Future<FakeVideoWebviewController> waitForLoad({int index = 0}) async {
    await _waitUntil(
      () => fakes.length > index && fakes[index].loadCount > 0,
      reason: 'webview #$index should be created and start loading',
    );
    return fakes[index];
  }

  Future<void> dispose() => service.dispose();
}

Future<void> _waitUntil(
  bool Function() condition, {
  Duration timeout = const Duration(seconds: 2),
  String? reason,
}) async {
  final stopwatch = Stopwatch()..start();
  while (!condition()) {
    if (stopwatch.elapsed > timeout) {
      fail('Timed out after $timeout waiting for: ${reason ?? 'condition'}');
    }
    await Future<void>.delayed(const Duration(milliseconds: 2));
  }
}

void main() {
  // 日志里的 warning 会尝试写日志文件；给 path_provider 一个临时目录桩，
  // 避免在测试里触发 “Binding has not yet been initialized”。
  TestWidgetsFlutterBinding.ensureInitialized();
  final logDir = Directory.systemTemp.createTempSync('kazumi_web_test_logs_');
  TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
      .setMockMethodCallHandler(
    const MethodChannel('plugins.flutter.io/path_provider'),
    (call) async => logDir.path,
  );

  test(
      'idle recycle disposes the webview and the next resolve recreates it lazily',
      () async {
    final harness = _Harness(
      idle: const Duration(milliseconds: 40),
      resolveDelay: const Duration(milliseconds: 5),
    );
    addTearDown(harness.dispose);

    final first = await harness.service.resolve(
      'https://example.com/ep1',
      useLegacyParser: false,
    );
    expect(first.url, 'https://example.com/video.m3u8');
    expect(harness.fakes, hasLength(1));
    final webview = harness.fakes.first;
    expect(webview.initCount, 1);
    expect(webview.loadCount, 1);
    expect(webview.unloadCount, 1);
    expect(webview.disposeCount, 0);

    // 空闲时间未到，不回收
    await Future<void>.delayed(const Duration(milliseconds: 15));
    expect(webview.disposeCount, 0);

    // 空闲超过阈值后回收
    await _waitUntil(() => webview.disposeCount == 1,
        reason: 'idle recycle should dispose the webview');
    expect(webview.isDisposed, isTrue);

    // 下一次 resolve 懒创建新的 WebView
    final second = await harness.service.resolve(
      'https://example.com/ep2',
      useLegacyParser: true,
      offset: 12,
    );
    expect(second.url, 'https://example.com/video.m3u8');
    expect(harness.fakes, hasLength(2));
    expect(harness.fakes[1].initCount, 1);
    expect(harness.fakes[1].loadCount, 1);
    expect(harness.fakes[1].loadedUrls, ['https://example.com/ep2']);
    expect(harness.fakes[1].loadedOffsets, [12]);
    expect(webview.disposeCount, 1);
  });

  test('maxResolvesPerWebview recycles after the configured number of resolves',
      () async {
    final harness = _Harness(
      idle: const Duration(hours: 1),
      maxResolves: 2,
      resolveDelay: const Duration(milliseconds: 5),
    );
    addTearDown(harness.dispose);

    await harness.service
        .resolve('https://example.com/ep1', useLegacyParser: false);
    expect(harness.fakes, hasLength(1));
    final first = harness.fakes.first;
    expect(first.loadCount, 1);
    expect(first.unloadCount, 1);
    expect(first.disposeCount, 0);

    await harness.service
        .resolve('https://example.com/ep2', useLegacyParser: false);
    expect(first.loadCount, 2);
    expect(first.unloadCount, 2);
    expect(first.disposeCount, 1,
        reason: 'disposed after max resolves + unload');

    await harness.service
        .resolve('https://example.com/ep3', useLegacyParser: false);
    expect(harness.fakes, hasLength(2));
    expect(harness.fakes[1].loadCount, 1);
    expect(first.disposeCount, 1);
  });

  test('maxWebviewAge recycles after resolve completes once the webview is old',
      () async {
    final harness = _Harness(
      idle: const Duration(hours: 1),
      maxResolves: 100,
      maxAge: const Duration(milliseconds: 80),
      resolveDelay: const Duration(milliseconds: 5),
    );
    addTearDown(harness.dispose);

    await harness.service
        .resolve('https://example.com/ep1', useLegacyParser: false);
    expect(harness.fakes, hasLength(1));
    final first = harness.fakes.first;
    expect(first.disposeCount, 0, reason: 'age not reached yet');

    await Future<void>.delayed(const Duration(milliseconds: 120));
    expect(first.disposeCount, 0,
        reason: 'age recycle only runs after a resolve completes');

    await harness.service
        .resolve('https://example.com/ep2', useLegacyParser: false);
    expect(first.loadCount, 2,
        reason: 'existing webview is reused until the resolve finishes');
    expect(first.unloadCount, 2);
    expect(first.disposeCount, 1,
        reason: 'disposed after the resolve completes');

    await harness.service
        .resolve('https://example.com/ep3', useLegacyParser: false);
    expect(harness.fakes, hasLength(2));
    expect(harness.fakes[1].loadCount, 1);
  });

  test('active resolve is not recycled while it is still running', () async {
    final harness = _Harness(
      idle: const Duration(milliseconds: 40),
      autoResolve: false,
    );
    addTearDown(harness.dispose);

    final future = harness.service
        .resolve('https://example.com/ep1', useLegacyParser: false);
    final webview = await harness.waitForLoad();

    // 远超空闲阈值，但解析仍在进行，不能回收
    await Future<void>.delayed(const Duration(milliseconds: 120));
    expect(webview.disposeCount, 0);
    expect(webview.isDisposed, isFalse);

    webview.emitVideoSource('https://example.com/late.m3u8', offset: 42);
    final source = await future;
    expect(source.url, 'https://example.com/late.m3u8');
    expect(source.offset, 42);
    expect(webview.unloadCount, 1);

    // 解析完成后空闲计时才开始，随后回收
    await _waitUntil(() => webview.disposeCount == 1,
        reason: 'idle recycle should run after the active resolve ends');
  });

  test('queued resolve keeps the webview alive across the idle threshold',
      () async {
    final harness = _Harness(
      idle: const Duration(milliseconds: 40),
      autoResolve: false,
    );
    addTearDown(harness.dispose);

    final firstFuture = harness.service
        .resolve('https://example.com/ep1', useLegacyParser: false);
    final firstExpectation = expectLater(
      firstFuture,
      throwsA(isA<VideoSourceCancelledException>()),
    );
    final webview = await harness.waitForLoad();

    // 新请求会取消正在进行的解析（保持原有串行/取消语义），并排队复用同一 WebView
    final secondFuture = harness.service
        .resolve('https://example.com/ep2', useLegacyParser: false);
    await firstExpectation;
    await _waitUntil(() => webview.loadCount == 2,
        reason: 'second resolve should start on the same webview');
    expect(harness.fakes, hasLength(1));

    // 第二个解析活跃期间，空闲阈值过去也不能回收
    await Future<void>.delayed(const Duration(milliseconds: 120));
    expect(webview.disposeCount, 0);

    webview.emitVideoSource('https://example.com/second.m3u8');
    final source = await secondFuture;
    expect(source.url, 'https://example.com/second.m3u8');
    expect(webview.unloadCount, 2);

    await _waitUntil(() => webview.disposeCount == 1,
        reason: 'idle recycle should run after the queued resolve ends');
  });

  test('process termination during resolve fails fast, disposes and rebuilds',
      () async {
    final harness = _Harness(
      idle: const Duration(hours: 1),
      autoResolve: false,
    );
    addTearDown(harness.dispose);

    final stopwatch = Stopwatch()..start();
    final firstFuture = harness.service.resolve(
      'https://example.com/ep1',
      useLegacyParser: true,
      timeout: const Duration(seconds: 5),
    );
    final first = await harness.waitForLoad();

    first.emitProcessTerminated();
    await expectLater(
      firstFuture,
      throwsA(isA<VideoSourceNotFoundException>().having(
        (e) => e.message,
        'message',
        'WebView process terminated',
      )),
    );
    expect(stopwatch.elapsed, lessThan(const Duration(seconds: 1)),
        reason: 'must fail immediately instead of waiting for the 5s timeout');
    expect(first.disposeCount, 1);
    expect(first.unloadCount, 0,
        reason: 'dead process is not unloaded before dispose');

    // 下一次 resolve 懒创建新的 WebView 并恢复解析
    final secondFuture = harness.service.resolve(
      'https://example.com/ep2',
      useLegacyParser: true,
      timeout: const Duration(seconds: 5),
    );
    await _waitUntil(
        () => harness.fakes.length == 2 && harness.fakes[1].loadCount == 1);
    expect(harness.fakes[0].disposeCount, 1);
    harness.fakes[1].emitVideoSource('https://example.com/recovered.m3u8');
    final source = await secondFuture;
    expect(source.url, 'https://example.com/recovered.m3u8');
    expect(harness.fakes[1].disposeCount, 0);
  });

  test('process termination during loadUrl fails fast without waiting for load',
      () async {
    final harness = _Harness(
      idle: const Duration(hours: 1),
      autoResolve: false,
      loadDelay: const Duration(milliseconds: 500),
    );
    addTearDown(harness.dispose);

    final stopwatch = Stopwatch()..start();
    final future = harness.service.resolve(
      'https://example.com/ep1',
      useLegacyParser: false,
      timeout: const Duration(seconds: 5),
    );
    final webview = await harness.waitForLoad();
    webview.emitProcessTerminated();

    await expectLater(future, throwsA(isA<VideoSourceNotFoundException>()));
    expect(stopwatch.elapsed, lessThan(const Duration(milliseconds: 300)),
        reason: 'should not wait for the 500ms loadUrl to finish');
    expect(webview.disposeCount, 1);
    expect(webview.unloadCount, 0);
  });

  test(
      'process termination while idle disposes the webview and next resolve rebuilds',
      () async {
    final harness = _Harness(
      idle: const Duration(hours: 1),
      resolveDelay: const Duration(milliseconds: 5),
    );
    addTearDown(harness.dispose);

    await harness.service
        .resolve('https://example.com/ep1', useLegacyParser: false);
    final first = harness.fakes.single;
    expect(first.disposeCount, 0);

    first.emitProcessTerminated();
    await _waitUntil(() => first.disposeCount == 1,
        reason: 'idle crash should dispose the webview immediately');

    final source = await harness.service
        .resolve('https://example.com/ep2', useLegacyParser: false);
    expect(source.url, 'https://example.com/video.m3u8');
    expect(harness.fakes, hasLength(2));
    expect(harness.fakes[1].loadCount, 1);
  });

  test('dispose cancels the in-flight resolve and disposes the webview',
      () async {
    final harness = _Harness(
      idle: const Duration(hours: 1),
      autoResolve: false,
    );

    final future = harness.service
        .resolve('https://example.com/ep1', useLegacyParser: false);
    final expectation = expectLater(
      future,
      throwsA(isA<VideoSourceCancelledException>()),
    );
    final webview = await harness.waitForLoad();

    await harness.service.dispose();
    await expectation;
    expect(webview.unloadCount, 1);
    expect(webview.disposeCount, 1);
    expect(webview.isDisposed, isTrue);

    // 已销毁的服务不再接受解析请求
    await expectLater(
      harness.service
          .resolve('https://example.com/ep2', useLegacyParser: false),
      throwsA(isA<VideoSourceCancelledException>()),
    );
  });

  test('webview logs are forwarded to KazumiLogger and onLog', () async {
    final harness = _Harness(
      idle: const Duration(hours: 1),
      autoResolve: false,
    );
    addTearDown(harness.dispose);

    final forwarded = <String>[];
    final logSub = harness.service.onLog.listen(forwarded.add);
    addTearDown(logSub.cancel);

    final printed = <String>[];
    await runZoned(
      () async {
        final future = harness.service
            .resolve('https://example.com/ep1', useLegacyParser: false);
        final webview = await harness.waitForLoad();
        webview.emitLog('sniffed candidate https://example.com/v.m3u8');
        webview.emitVideoSource('https://example.com/v.m3u8');
        await future;
        // 等广播日志送达
        await Future<void>.delayed(const Duration(milliseconds: 10));
      },
      zoneSpecification: ZoneSpecification(
        print: (self, parent, zone, line) {
          printed.add(line);
        },
      ),
    );

    expect(forwarded, contains('sniffed candidate https://example.com/v.m3u8'));
    expect(
      printed.any((line) => line
          .contains('WebView: sniffed candidate https://example.com/v.m3u8')),
      isTrue,
      reason: 'webview logs must reach KazumiLogger for docker logs',
    );
  });

  group('configuration', () {
    test('constructor args override environment, which overrides defaults', () {
      final defaults = WebViewVideoSourceService(environment: const {});
      expect(defaults.idleRecycleDelay,
          WebViewVideoSourceService.defaultIdleRecycleDelay);
      expect(defaults.maxResolvesPerWebview,
          WebViewVideoSourceService.defaultMaxResolvesPerWebview);
      expect(defaults.maxWebviewAge,
          WebViewVideoSourceService.defaultMaxWebviewAge);

      final fromEnv = WebViewVideoSourceService(
        environment: const {
          WebViewVideoSourceService.idleRecycleSecondsEnv: '120',
          WebViewVideoSourceService.maxResolvesEnv: '7',
          WebViewVideoSourceService.maxAgeSecondsEnv: '1800',
        },
      );
      expect(fromEnv.idleRecycleDelay, const Duration(seconds: 120));
      expect(fromEnv.maxResolvesPerWebview, 7);
      expect(fromEnv.maxWebviewAge, const Duration(seconds: 1800));

      final explicit = WebViewVideoSourceService(
        idleRecycleDelay: const Duration(seconds: 1),
        maxResolvesPerWebview: 2,
        maxWebviewAge: const Duration(seconds: 3),
        environment: const {
          WebViewVideoSourceService.idleRecycleSecondsEnv: '120',
          WebViewVideoSourceService.maxResolvesEnv: '7',
          WebViewVideoSourceService.maxAgeSecondsEnv: '1800',
        },
      );
      expect(explicit.idleRecycleDelay, const Duration(seconds: 1));
      expect(explicit.maxResolvesPerWebview, 2);
      expect(explicit.maxWebviewAge, const Duration(seconds: 3));
    });

    test('invalid environment values fall back to defaults', () {
      final service = WebViewVideoSourceService(
        environment: const {
          WebViewVideoSourceService.idleRecycleSecondsEnv: 'not-a-number',
          WebViewVideoSourceService.maxResolvesEnv: '',
          WebViewVideoSourceService.maxAgeSecondsEnv: '-',
        },
      );
      expect(service.idleRecycleDelay,
          WebViewVideoSourceService.defaultIdleRecycleDelay);
      expect(service.maxResolvesPerWebview,
          WebViewVideoSourceService.defaultMaxResolvesPerWebview);
      expect(service.maxWebviewAge,
          WebViewVideoSourceService.defaultMaxWebviewAge);
    });

    test('non-positive settings disable the corresponding recycle policy',
        () async {
      final harness = _Harness(
        idle: Duration.zero,
        maxResolves: 0,
        maxAge: Duration.zero,
        resolveDelay: const Duration(milliseconds: 5),
      );
      addTearDown(harness.dispose);

      await harness.service
          .resolve('https://example.com/ep1', useLegacyParser: false);
      await harness.service
          .resolve('https://example.com/ep2', useLegacyParser: false);
      await Future<void>.delayed(const Duration(milliseconds: 80));
      expect(harness.fakes, hasLength(1));
      expect(harness.fakes.single.loadCount, 2);
      expect(harness.fakes.single.disposeCount, 0);
    });
  });
}
