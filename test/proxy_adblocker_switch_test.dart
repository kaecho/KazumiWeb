import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:shelf/shelf.dart' as shelf;

import 'package:kazumi_web/proxy/proxy_session_store.dart';
import 'package:kazumi_web/proxy/video_proxy_handler.dart';

void main() {
  HttpServer? upstream;
  VideoProxyHandler? handler;

  const playlist = '''#EXTM3U
#EXT-X-VERSION:3
#EXT-X-TARGETDURATION:30
#EXTINF:30.0,
main0.m4s?token=a
#EXTINF:30.0,
main1.m4s?token=a
#EXTINF:30.0,
main2.m4s?token=a
#EXTINF:30.0,
main3.m4s?token=a
#EXTINF:30.0,
main4.m4s?token=a
#EXTINF:30.0,
main5.m4s?token=a
#EXTINF:30.0,
main6.m4s?token=a
#EXTINF:30.0,
main7.m4s?token=a
#EXTINF:30.0,
main8.m4s?token=a
#EXTINF:30.0,
main9.m4s?token=a
#EXT-X-DISCONTINUITY
#EXTINF:7.5,
ad0.m4s?token=b
#EXTINF:7.5,
ad1.m4s?token=b
#EXT-X-ENDLIST
''';

  setUp(() async {
    upstream = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
    upstream!.listen((req) {
      req.response.headers.contentType =
          ContentType('application', 'vnd.apple.mpegurl');
      req.response.write(playlist);
      req.response.close();
    });
  });

  tearDown(() async {
    handler?.close();
    handler = null;
    await upstream?.close(force: true);
    upstream = null;
  });

  Future<String> fetchPlaylistFor(bool adBlocker) async {
    final store = ProxySessionStore();
    final token = store.register(ProxySession(
      originalUrl: 'http://${upstream!.address.host}:${upstream!.port}/playlist.m3u8',
      referer: '',
      userAgent: 'test-agent',
      pluginName: 'test',
      createdAt: DateTime.now(),
      adBlocker: adBlocker,
    ));
    handler = VideoProxyHandler(sessionStore: store);
    final resp = await handler!.handle(
      shelf.Request('GET', Uri.parse('http://localhost/proxy/$token')),
      token,
    );
    expect(resp.statusCode, 200);
    return resp.read().transform(const SystemEncoding().decoder).join();
  }

  test('adBlocker=false keeps all segments even when ad pattern matches',
      () async {
    final body = await fetchPlaylistFor(false);
    final segLines = body
        .split('\n')
        .map((l) => l.trim())
        .where((l) => l.isNotEmpty && !l.startsWith('#'))
        .toList();
    expect(segLines, hasLength(12));
    // 分片仍然被重写为代理地址
    expect(segLines.every((l) => l.contains('/proxy/')), isTrue);
  });

  test('adBlocker=true filters matching ad groups', () async {
    final body = await fetchPlaylistFor(true);
    final segLines = body
        .split('\n')
        .map((l) => l.trim())
        .where((l) => l.isNotEmpty && !l.startsWith('#'))
        .toList();
    expect(segLines, hasLength(10));
  });
}
