import 'dart:io';

import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';

import 'package:kazumi_web/services/video_source/video_source_format.dart';
import 'package:kazumi_web/services/video_source/video_source_service.dart';
import 'package:kazumi_web/webview/video/video_webview_controller.dart';

class _TestWebviewController extends VideoWebviewController<Object> {
  Future<void> sniff({
    required String url,
    String? method,
    String? body,
    VideoSourceFormat format = VideoSourceFormat.auto,
  }) =>
      notifySniffedSource(
        url,
        method: method,
        body: body,
        format: format,
      );

  void emitUrl(String url, {VideoSourceFormat format = VideoSourceFormat.auto}) {
    notifyVideoSourceResolved(url, format: format);
  }

  @override
  Future<void> init() async {}

  @override
  Future<void> loadUrl(String url, bool useLegacyParser, {int offset = 0}) async {}

  @override
  Future<void> unloadPage() async {}

  @override
  Future<void> dispose() async {
    disposeEventControllers();
  }
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  const pathProviderChannel = MethodChannel('plugins.flutter.io/path_provider');

  setUp(() {
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMethodCallHandler(pathProviderChannel, (call) async {
      if (call.method == 'getTemporaryDirectory') {
        return Directory.systemTemp.createTempSync('kazumi_test_tmp').path;
      }
      return null;
    });
  });

  tearDown(() {
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMethodCallHandler(pathProviderChannel, null);
  });

  test('VideoSource defaults format to auto like upstream', () {
    const s = VideoSource(
      url: 'https://example.com/a.m3u8',
      offset: 0,
      type: VideoSourceType.online,
    );
    expect(s.format, VideoSourceFormat.auto);
    expect(s.toString(), contains('format: VideoSourceFormat.auto'));
  });

  test('notifySniffedSource GET forwards format without materializing file',
      () async {
    final c = _TestWebviewController();
    final future = c.onVideoURLParser.first;
    await c.sniff(
      url: 'https://cdn.example.com/hls/index?token=1',
      method: 'GET',
      body: '#EXTM3U\n',
      format: VideoSourceFormat.hls,
    );
    final event = await future;
    expect(event.url, 'https://cdn.example.com/hls/index?token=1');
    expect(event.format, VideoSourceFormat.hls);
    await c.dispose();
  });

  test('notifySniffedSource non-GET materializes local HLS with hls format',
      () async {
    final c = _TestWebviewController();
    final future = c.onVideoURLParser.first;
    await c.sniff(
      url: 'https://cdn.example.com/v/playlist.m3u8',
      method: 'POST',
      body: '#EXTM3U\n#EXTINF:4,\n0000.ts\n',
    );
    final event = await future;
    expect(event.format, VideoSourceFormat.hls);
    expect(event.url.endsWith('.m3u8'), isTrue);
    final file = File(event.url);
    expect(file.existsSync(), isTrue);
    final content = file.readAsStringSync();
    expect(content, contains('https://cdn.example.com/v/0000.ts'));
    await file.delete();
    await c.dispose();
  });

  test('notifyVideoSourceResolved keeps mp4 as auto format', () async {
    final c = _TestWebviewController();
    final future = c.onVideoURLParser.first;
    c.emitUrl('https://cdn.example.com/video.mp4');
    final event = await future;
    expect(event.url, 'https://cdn.example.com/video.mp4');
    expect(event.format, VideoSourceFormat.auto);
    expect(event.offset, 0);
    await c.dispose();
  });
}
