// 回归：上游 m3u8 返回 gzip（DM84 视频床会压缩播放列表）时，代理必须解压
// 后再重写，否则压缩字节被当成 UTF-8 解码，返回乱码 m3u8，浏览器无法播放。
import 'dart:convert';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:shelf/shelf.dart' as shelf;
import 'package:shelf/shelf_io.dart' as shelf_io;

import 'package:kazumi_web/proxy/proxy_session_store.dart';
import 'package:kazumi_web/proxy/video_proxy_handler.dart';

const _playlist = '''#EXTM3U
#EXT-X-VERSION:3
#EXT-X-TARGETDURATION:4
#EXT-X-PLAYLIST-TYPE:VOD
#EXTINF:4.000000,
seg1.ts
#EXTINF:4.000000,
seg2.ts
#EXT-X-ENDLIST
''';

Future<void> main() async {
  late HttpServer upstream;
  late HttpServer proxyServer;
  late ProxySessionStore store;
  late VideoProxyHandler handler;
  late String token;
  var sawAcceptEncoding = '';

  setUp(() async {
    sawAcceptEncoding = '';
    upstream = await HttpServer.bind('127.0.0.1', 0);
    upstream.listen((request) async {
      sawAcceptEncoding = request.headers.value('accept-encoding') ?? '';
      if (request.uri.path == '/index.m3u8') {
        // 故意忽略 identity 请求头，始终 gzip，覆盖解压兜底路径。
        request.response.statusCode = HttpStatus.ok;
        request.response.headers.set(
            'content-type', 'application/vnd.apple.mpegurl; charset=utf-8');
        request.response.headers.set('content-encoding', 'gzip');
        request.response.add(gzip.encode(utf8.encode(_playlist)));
        await request.response.close();
        return;
      }
      request.response.statusCode = HttpStatus.notFound;
      await request.response.close();
    });

    store = ProxySessionStore();
    token = store.register(ProxySession(
      originalUrl: 'http://127.0.0.1:${upstream.port}/index.m3u8',
      referer: '',
      userAgent: 'test-agent',
      pluginName: 'DM84',
      createdAt: DateTime.now(),
    ));

    handler = VideoProxyHandler(sessionStore: store);
    proxyServer = await shelf_io.serve(
      (shelf.Request request) => handler.handle(request, token),
      '127.0.0.1',
      0,
    );
  });

  tearDown(() async {
    handler.close();
    await proxyServer.close(force: true);
    await upstream.close(force: true);
  });

  test('gzipped upstream m3u8 is decompressed before rewriting', () async {
    final client = HttpClient();
    addTearDown(() => client.close(force: true));

    final req = await client
        .get('127.0.0.1', proxyServer.port, '/proxy/$token')
        .timeout(const Duration(seconds: 5));
    final res = await req.close().timeout(const Duration(seconds: 5));
    final body = await utf8.decoder.bind(res).join();

    expect(res.statusCode, HttpStatus.ok);
    expect(res.headers.contentType?.mimeType, 'application/vnd.apple.mpegurl');
    expect(body, startsWith('#EXTM3U'));
    // 两个 4s 的 TS 分片会被合并成一个 8s 虚拟分片（减少小响应请求次数）。
    expect(body, contains('#EXT-X-TARGETDURATION:8'));
    expect(body, contains('#EXTINF:8.000000,'));
    expect(body, contains('#EXT-X-ENDLIST'));
    // 重写后的分片应指向代理子路径，且没有 UTF-8 替换字符。
    expect(body, contains('/proxy/$token/~v0'));
    expect(body.contains('\uFFFD'), isFalse);
    // 代理应显式要求上游不压缩（避免 Range/分片被压缩字节破坏）。
    expect(sawAcceptEncoding, 'identity');
  });
}
