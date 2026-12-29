import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:shelf/shelf.dart' as shelf;

import 'package:kazumi_web/utils/m3u8_parser.dart';
import 'package:kazumi_web/plugins/api_rule_config.dart';
import 'package:kazumi_web/proxy/proxy_session_store.dart';
import 'package:kazumi_web/proxy/video_proxy_handler.dart';
import 'package:kazumi_web/request/config/rules_repository_config.dart';
import 'package:kazumi_web/services/plugin/api_rule_strategy.dart';
import 'package:kazumi_web/utils/episode_url.dart';

void main() {
  group('M3U8 fMP4 support', () {
    test('parses EXT-X-MAP and byte ranges', () {
      const playlist = '''#EXTM3U
#EXT-X-VERSION:7
#EXT-X-TARGETDURATION:4
#EXT-X-KEY:METHOD=AES-128,URI="key.bin"
#EXT-X-MAP:URI="init.mp4",BYTERANGE="720@0"
#EXTINF:4.0,
#EXT-X-BYTERANGE:1000@720
seg.m4s
#EXTINF:4.0,
#EXT-X-BYTERANGE:1000
seg.m4s
#EXT-X-ENDLIST
''';
      final parsed =
          M3u8Parser.parseMediaPlaylist(playlist, 'https://cdn.test/video/');
      expect(parsed.segments, hasLength(2));
      expect(parsed.segments.first.map?.uri, 'https://cdn.test/video/init.mp4');
      expect(parsed.segments.first.map?.byteRange, (offset: 0, length: 720));
      expect(parsed.segments.first.map?.key?.uri,
          'https://cdn.test/video/key.bin');
      expect(parsed.segments.first.byteRange, (offset: 720, length: 1000));
      expect(parsed.segments.last.byteRange, (offset: 1720, length: 1000));
    });

    test('parses separate audio group', () {
      const playlist = '''#EXTM3U
#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",NAME="audio",DEFAULT=YES,URI="audio.m3u8"
#EXT-X-STREAM-INF:BANDWIDTH=1280000,RESOLUTION=1280x720,AUDIO="aud"
video.m3u8
''';
      final parsed =
          M3u8Parser.parseMasterPlaylist(playlist, 'https://cdn.test/master/');
      expect(parsed.variants.single.audioGroup, 'aud');
      expect(parsed.audioUris['aud'], 'https://cdn.test/master/audio.m3u8');
    });
  });

  group('Proxy local playlist rewriting', () {
    late ProxySessionStore store;
    late VideoProxyHandler handler;

    setUp(() {
      store = ProxySessionStore();
      handler = VideoProxyHandler(sessionStore: store);
    });

    tearDown(() => handler.close());

    test('serves POST-sniffed fMP4 playlist with proxied map and ranges',
        () async {
      const playlist = '''#EXTM3U
#EXT-X-VERSION:7
#EXT-X-TARGETDURATION:4
#EXT-X-MAP:URI="https://cdn.test/video/init.mp4",BYTERANGE="720@0"
#EXTINF:4.0,
#EXT-X-BYTERANGE:1000@720
https://cdn.test/video/seg.m4s
#EXT-X-ENDLIST
''';
      final token = store.register(ProxySession(
        originalUrl: '/tmp/kazumi_post.m3u8',
        referer: 'https://example.test/',
        userAgent: 'test-agent',
        pluginName: 'test',
        createdAt: DateTime.now(),
        localPlaylist: playlist,
      ));

      final response = await handler.handle(
        shelf.Request('GET', Uri.parse('http://localhost/')),
        token,
      );
      expect(response.statusCode, 200);
      final body = await response.read().transform(utf8.decoder).join();
      expect(body, contains('#EXT-X-VERSION:7'));
      expect(body, contains('#EXT-X-MAP:URI="/proxy/'));
      expect(body, contains('BYTERANGE="720@0"'));
      expect(body, contains('#EXT-X-BYTERANGE:1000@720'));
      expect(body, contains('/proxy/$token/'));
    });

    test('rewrites master playlist audio and variant URIs', () async {
      const playlist = '''#EXTM3U
#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",NAME="audio",DEFAULT=YES,URI="audio.m3u8"
#EXT-X-STREAM-INF:BANDWIDTH=1280000,AUDIO="aud"
video.m3u8
''';
      final token = store.register(ProxySession(
        originalUrl: '/tmp/master.m3u8',
        referer: '',
        userAgent: 'test-agent',
        pluginName: 'test',
        createdAt: DateTime.now(),
        localPlaylist: playlist,
      ));
      final response = await handler.handle(
        shelf.Request('GET', Uri.parse('http://localhost/')),
        token,
      );
      final body = await response.read().transform(utf8.decoder).join();
      expect(body, contains('URI="/proxy/$token/'));
      expect(body, contains('/proxy/$token/'));
      expect(body, contains('AUDIO="aud"'));
    });
  });

  group('API rule source template', () {
    test('builds detail URLs from bare source ids', () {
      final config = ApiSearchConfig(
        sourceTemplate: 'https://site.test/detail/@source',
      );
      final parsed = const ApiRuleStrategy().parseSearch(
        '{"data":[{"name":"A","url":"123"}]}',
        config,
      );
      expect(parsed.items.single.src, 'https://site.test/detail/123');
    });
  });

  group('Rules repository config', () {
    test('normalizes directory and index.json URLs', () {
      expect(
        RulesRepositoryConfig.normalizeForStorage(
            'https://rules.example.test/repo/'),
        'https://rules.example.test/repo/',
      );
      expect(
        RulesRepositoryConfig.normalizeForStorage(
            'https://rules.example.test/repo/index.json'),
        'https://rules.example.test/repo/',
      );
      expect(
        RulesRepositoryConfig.catalogUri('https://rules.example.test/repo/')
            .toString(),
        'https://rules.example.test/repo/index.json',
      );
      expect(
        RulesRepositoryConfig.ruleUri(
                'https://rules.example.test/repo/', 'AGE')
            .toString(),
        'https://rules.example.test/repo/AGE.json',
      );
    });

    test('rejects unsafe or ambiguous repositories', () {
      expect(() => RulesRepositoryConfig.normalizeForStorage('not a url'),
          throwsFormatException);
      expect(
          () => RulesRepositoryConfig.normalizeForStorage(
              'https://github.com/Predidit/KazumiRules'),
          throwsFormatException);
      expect(
          () => RulesRepositoryConfig.normalizeForStorage(
              'https://rules.example.test/repo/?token=1'),
          throwsFormatException);
    });
  });

  group('Episode URL compatibility', () {
    test('keeps trailing slash for playback but ignores it in identity', () {
      expect(
        normalizeEpisodeUrl('https://www.example.com', '/play/123/'),
        'https://www.example.com/play/123/',
      );
      expect(
        episodeUrlKey('https://www.example.com/play/123/'),
        episodeUrlKey('https://www.example.com/play/123'),
      );
    });
  });
}
