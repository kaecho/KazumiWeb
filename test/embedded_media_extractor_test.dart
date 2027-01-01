// 播放页 HTML 静态媒体地址提取 + SourceResolver 并发回退测试。
import 'dart:async';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';

import 'package:kazumi_web/core/embedded_media_extractor.dart';
import 'package:kazumi_web/core/source_resolver.dart';
import 'package:kazumi_web/plugins/plugins.dart';
import 'package:kazumi_web/services/video_source/video_source_format.dart';
import 'package:kazumi_web/services/video_source/video_source_service.dart';

Plugin _testPlugin({String referer = '', String userAgent = ''}) => Plugin(
      api: '10',
      type: 'anime',
      name: 'lzizy',
      version: '1.0.2',
      muliSources: true,
      useWebview: false,
      useNativePlayer: true,
      usePost: false,
      useLegacyParser: false,
      adBlocker: true,
      userAgent: userAgent,
      baseUrl: 'https://lzizy.net/',
      searchURL: '',
      searchList: '',
      searchName: '',
      searchResult: '',
      chapterRoads: '',
      chapterResult: '',
      referer: referer,
    );

// 通用“静态播放器页”夹具：播放器配置写在 data-url 属性里（cloudplay/ArtPlayer 类页面）。
const _playerPageHtml = '''<!doctype html>
<html>
<head>
<meta http-equiv="Content-Type" content="text/html; charset=utf-8" />
<title>GROTESQQQUE-怪异-01</title>
<link rel="stylesheet" href="/_cp/cloudplay.css">
</head>
<body>
<div id="app" data-url="/20261225/VRmlsBZN/index.m3u8" data-poster="/20261225/VRmlsBZN/1.jpg" data-title="GROTESQQQUE-怪异-01"></div>
<div id="cp-err">无法加载播放地址，请检查链接是否有效。</div>
<script src="/_cp/hls.min.js"></script>
<script src="/_cp/artplayer.js"></script>
<script src="/_cp/cloudplay.js"></script>
</body>
</html>
''';

class _FakeExtractor extends EmbeddedMediaExtractor {
  _FakeExtractor(this._handler);

  final Future<VideoSource?> Function() _handler;

  @override
  Future<VideoSource?> resolve({
    required Plugin plugin,
    required String episodeUrl,
  }) =>
      _handler();
}

class _FakeProvider implements IVideoSourceService {
  _FakeProvider(this._handler);

  final Future<VideoSource> Function() _handler;
  bool cancelled = false;
  bool disposed = false;

  @override
  Future<VideoSource> resolve(
    String episodeUrl, {
    required bool useLegacyParser,
    int offset = 0,
    Duration timeout = const Duration(seconds: 30),
  }) =>
      _handler();

  @override
  void cancel() {
    cancelled = true;
  }

  @override
  Future<void> dispose() async {
    disposed = true;
  }
}

VideoSource _source(String url, {bool hls = true}) => VideoSource(
      url: url,
      offset: 0,
      type: VideoSourceType.online,
      format: hls ? VideoSourceFormat.hls : VideoSourceFormat.auto,
    );

void main() {
  group('extractEmbeddedMediaUrls', () {
    test('extracts data-url m3u8 relative to the page', () {
      final urls = extractEmbeddedMediaUrls(
        _playerPageHtml,
        'https://v.lzv40.com/20261225/VRmlsBZN/index.html',
      );
      expect(urls, ['https://v.lzv40.com/20261225/VRmlsBZN/index.m3u8']);
    });

    test('extracts video/source tags, protocol-relative and entity-escaped URLs',
        () {
      const html = '''
        <video src="/media/ep01.mp4"></video>
        <source src="//cdn.example.com/ep02.m3u8?token=a&amp;b=c">
        <div data-url="ep03.m3u8"></div>
      ''';
      final urls = extractEmbeddedMediaUrls(
        html,
        'https://player.example.com/show/ep01/index.html',
      );
      expect(urls, [
        'https://player.example.com/media/ep01.mp4',
        'https://cdn.example.com/ep02.m3u8?token=a&b=c',
        'https://player.example.com/show/ep01/ep03.m3u8',
      ]);
    });

    test('extracts escaped media URLs from player config attributes and scripts',
        () {
      const html = r'''
        <div data-config='{"url":"https:\/\/cdn.example.com\/a\/index.m3u8?x=1&amp;y=2"}'></div>
        <script>
          var direct = "\/media\/b.mp4";
          var player = { source: "https:\/\/cdn.example.com\/c\/playlist.m3u8?auth=1" };
        </script>
      ''';
      final urls = extractEmbeddedMediaUrls(
        html,
        'https://v.example.com/2026/01/index.html',
      );
      expect(urls, [
        'https://cdn.example.com/a/index.m3u8?x=1&y=2',
        'https://v.example.com/media/b.mp4',
        'https://cdn.example.com/c/playlist.m3u8?auth=1',
      ]);
    });

    test('ignores captcha, images, ads and non-media extensions', () {
      const html = '''
        <img id="captcha" data-url="http://www.agedm.io/v2/captcha" />
        <img data-original="https://gimg0.baidu.com/gimg/app=1&fmt=jpeg" />
        <div data-url="https://googleads.g.doubleclick.net/ad.m3u8"></div>
        <div data-url="https://cdn.example.com/player.m3u8.js"></div>
        <a href="https://example.com/watch/1">watch</a>
        <div data-title="GROTESQQQUE-怪异-01"></div>
      ''';
      expect(
        extractEmbeddedMediaUrls(html, 'https://example.com/play/1'),
        isEmpty,
      );
    });

    test('ignores ad variables in inline scripts but keeps player config', () {
      const html = '''
        <script>
          var adUrl = "https://ads.example.com/preroll.m3u8";
          var vast = "https://cdn.example.com/vast.m3u8";
          var player = { url: "https://cdn.example.com/main/index.m3u8" };
        </script>
      ''';
      final urls = extractEmbeddedMediaUrls(
        html,
        'https://v.example.com/2026/01/index.html',
      );
      expect(urls, ['https://cdn.example.com/main/index.m3u8']);
    });

    test('deduplicates candidates and respects the limit', () {
      const html = '''
        <div data-url="/a/index.m3u8"></div>
        <video src="/a/index.m3u8"></video>
        <source src="/b/index.m3u8">
        <div data-url="/c/index.m3u8"></div>
      ''';
      final urls = extractEmbeddedMediaUrls(
        html,
        'https://v.example.com/p/index.html',
        limit: 2,
      );
      expect(urls, [
        'https://v.example.com/a/index.m3u8',
        'https://v.example.com/b/index.m3u8',
      ]);
    });
  });

  group('EmbeddedMediaExtractor.resolve', () {
    test('resolves and validates an m3u8 candidate with plugin headers', () async {
      final seenHeaders = <String, String>{};
      Uri? validated;
      final extractor = EmbeddedMediaExtractor(
        htmlFetcher: (pageUri, headers) async => (
          html: _playerPageHtml,
          finalUri: pageUri,
        ),
        mediaValidator: (mediaUri, isHls, headers) async {
          validated = mediaUri;
          seenHeaders.addAll(headers);
          return isHls;
        },
      );
      final source = await extractor.resolve(
        plugin: _testPlugin(userAgent: 'TestUA/1.0', referer: 'https://lzizy.net/'),
        episodeUrl: 'https://v.lzv40.com/20261225/VRmlsBZN/index.html',
      );
      expect(source, isNotNull);
      expect(source!.url, 'https://v.lzv40.com/20261225/VRmlsBZN/index.m3u8');
      expect(source.format, VideoSourceFormat.hls);
      expect(validated.toString(),
          'https://v.lzv40.com/20261225/VRmlsBZN/index.m3u8');
      expect(seenHeaders['User-Agent'], 'TestUA/1.0');
      expect(seenHeaders['Referer'], 'https://lzizy.net/');
    });

    test('resolves relative candidates against the final redirected URL',
        () async {
      final extractor = EmbeddedMediaExtractor(
        htmlFetcher: (pageUri, headers) async => (
          html: _playerPageHtml,
          finalUri:
              Uri.parse('https://v.lzv40.com/20261225/VRmlsBZN/index.html'),
        ),
        mediaValidator: (mediaUri, isHls, headers) async => true,
      );
      final source = await extractor.resolve(
        plugin: _testPlugin(),
        episodeUrl: 'https://short.example.com/abc',
      );
      expect(source?.url,
          'https://v.lzv40.com/20261225/VRmlsBZN/index.m3u8');
    });

    test('returns mp4 candidates with auto format', () async {
      final extractor = EmbeddedMediaExtractor(
        htmlFetcher: (pageUri, headers) async => (
          html: '<video src="/v/ep01.mp4"></video>',
          finalUri: pageUri,
        ),
        mediaValidator: (mediaUri, isHls, headers) async => !isHls,
      );
      final source = await extractor.resolve(
        plugin: _testPlugin(),
        episodeUrl: 'https://player.example.com/p/1.html',
      );
      expect(source?.url, 'https://player.example.com/v/ep01.mp4');
      expect(source?.format, VideoSourceFormat.auto);
    });

    test('returns null when validation fails or page has no candidates',
        () async {
      final invalid = EmbeddedMediaExtractor(
        htmlFetcher: (pageUri, headers) async => (
          html: _playerPageHtml,
          finalUri: pageUri,
        ),
        mediaValidator: (mediaUri, isHls, headers) async => false,
      );
      expect(
        await invalid.resolve(
          plugin: _testPlugin(),
          episodeUrl: 'https://v.lzv40.com/20261225/VRmlsBZN/index.html',
        ),
        isNull,
      );

      final empty = EmbeddedMediaExtractor(
        htmlFetcher: (pageUri, headers) async => (
          html: '<html><body>no player here</body></html>',
          finalUri: pageUri,
        ),
        mediaValidator: (mediaUri, isHls, headers) async => true,
      );
      expect(
        await empty.resolve(
          plugin: _testPlugin(),
          episodeUrl: 'https://v.lzv40.com/20261225/VRmlsBZN/index.html',
        ),
        isNull,
      );
    });

    test('returns null when the page fetch throws', () async {
      final extractor = EmbeddedMediaExtractor(
        htmlFetcher: (pageUri, headers) async => throw StateError('network'),
      );
      expect(
        await extractor.resolve(
          plugin: _testPlugin(),
          episodeUrl: 'https://v.lzv40.com/20261225/VRmlsBZN/index.html',
        ),
        isNull,
      );
    });
  });

  group('EmbeddedMediaExtractor default HTTP fetch/validate (local server)',
      () {
    HttpServer? server;
    setUp(() async {
      server = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
      server!.listen((req) {
        final path = req.uri.path;
        if (path == '/player/index.html') {
          req.response.headers.contentType = ContentType.html;
          req.response.write(
            '<div id="app" data-url="/media/index.m3u8"></div>',
          );
          req.response.close();
        } else if (path == '/media/index.m3u8') {
          req.response.headers.contentType =
              ContentType('application', 'vnd.apple.mpegurl');
          req.response.write('#EXTM3U\n#EXT-X-VERSION:3\n#EXTINF:5.0,\na.ts\n');
          req.response.close();
        } else if (path == '/media/bad.m3u8') {
          req.response.headers.contentType = ContentType.html;
          req.response.write('<html>403</html>');
          req.response.close();
        } else if (path == '/binary/video') {
          req.response.headers.contentType = ContentType('video', 'mp4');
          req.response.add(List<int>.filled(1024 * 1024, 0));
          req.response.close();
        } else {
          req.response.statusCode = 404;
          req.response.close();
        }
      });
    });

    tearDown(() async {
      await server?.close(force: true);
      server = null;
    });

    test('fetches HTML, extracts data-url and validates m3u8', () async {
      final base = 'http://127.0.0.1:${server!.port}';
      final extractor = EmbeddedMediaExtractor(
        pageTimeout: const Duration(seconds: 2),
        mediaTimeout: const Duration(seconds: 2),
      );
      final source = await extractor.resolve(
        plugin: _testPlugin(),
        episodeUrl: '$base/player/index.html',
      );
      expect(source?.url, '$base/media/index.m3u8');
      expect(source?.format, VideoSourceFormat.hls);
    });

    test('does not treat non-HTML media responses as pages', () async {
      final base = 'http://127.0.0.1:${server!.port}';
      final extractor = EmbeddedMediaExtractor(
        pageTimeout: const Duration(seconds: 2),
        mediaTimeout: const Duration(seconds: 2),
      );
      final source = await extractor.resolve(
        plugin: _testPlugin(),
        episodeUrl: '$base/binary/video',
      );
      expect(source, isNull);
    });
  });

  group('SourceResolver race between embedded extraction and WebView', () {
    test('embedded extraction wins and cancels the WebView resolve', () async {
      final providerCompleter = Completer<VideoSource>();
      final provider = _FakeProvider(() => providerCompleter.future);
      final extractor = _FakeExtractor(() async {
        await Future<void>.delayed(const Duration(milliseconds: 10));
        return _source('https://cdn.example.com/embedded.m3u8');
      });
      final resolver = SourceResolver(
        embeddedExtractor: extractor,
        providerFactory: () => provider,
      );
      // provider 在取消时以取消异常收尾（模拟 WebViewVideoSourceService）。
      final future = resolver.resolve(
        plugin: _testPlugin(),
        episodeUrl: 'https://v.lzv40.com/20261225/VRmlsBZN/index.html',
      );
      await Future<void>.delayed(const Duration(milliseconds: 5));
      // 触发取消：真实实现由 provider.cancel() 让 resolve 抛取消异常。
      // 这里轮询到 cancel 被调用后完成 provider future。
      for (var i = 0; i < 50 && !provider.cancelled; i++) {
        await Future<void>.delayed(const Duration(milliseconds: 5));
      }
      expect(provider.cancelled, isTrue);
      providerCompleter.completeError(const VideoSourceCancelledException());
      final source = await future;
      expect(source.url, 'https://cdn.example.com/embedded.m3u8');
      await resolver.dispose();
      expect(provider.disposed, isTrue);
    });

    test('WebView result wins when it resolves first', () async {
      final extractor = _FakeExtractor(() async {
        await Future<void>.delayed(const Duration(milliseconds: 80));
        return _source('https://cdn.example.com/embedded.m3u8');
      });
      final provider = _FakeProvider(() async {
        await Future<void>.delayed(const Duration(milliseconds: 10));
        return _source('https://cdn.example.com/webview.m3u8');
      });
      final resolver = SourceResolver(
        embeddedExtractor: extractor,
        providerFactory: () => provider,
      );
      final source = await resolver.resolve(
        plugin: _testPlugin(),
        episodeUrl: 'https://dm84.tv/p/5487-2-2.html',
      );
      expect(source.url, 'https://cdn.example.com/webview.m3u8');
      expect(provider.cancelled, isFalse);
      await resolver.dispose();
    });

    test('falls back to embedded result when the WebView resolve fails',
        () async {
      final extractor = _FakeExtractor(() async {
        await Future<void>.delayed(const Duration(milliseconds: 30));
        return _source('https://cdn.example.com/embedded.m3u8');
      });
      final provider = _FakeProvider(() async {
        await Future<void>.delayed(const Duration(milliseconds: 5));
        throw const VideoSourceTimeoutException(Duration(seconds: 20));
      });
      final resolver = SourceResolver(
        embeddedExtractor: extractor,
        providerFactory: () => provider,
      );
      final source = await resolver.resolve(
        plugin: _testPlugin(),
        episodeUrl: 'https://v.lzv40.com/20261225/VRmlsBZN/index.html',
      );
      expect(source.url, 'https://cdn.example.com/embedded.m3u8');
      await resolver.dispose();
    });

    test('rethrows WebView error when embedded extraction also fails',
        () async {
      final extractor = _FakeExtractor(() async => null);
      final provider = _FakeProvider(() async {
        throw const VideoSourceNotFoundException('no source');
      });
      final resolver = SourceResolver(
        embeddedExtractor: extractor,
        providerFactory: () => provider,
      );
      await expectLater(
        resolver.resolve(
          plugin: _testPlugin(),
          episodeUrl: 'https://v.lzv40.com/20261225/VRmlsBZN/index.html',
        ),
        throwsA(isA<VideoSourceNotFoundException>()),
      );
      await resolver.dispose();
    });
  });
}
