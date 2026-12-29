import 'package:flutter_test/flutter_test.dart';

import 'package:kazumi_web/core/source_resolver.dart';
import 'package:kazumi_web/plugins/plugins.dart';
import 'package:kazumi_web/services/video_source/video_source_service.dart';

Plugin _testPlugin() => Plugin(
      api: '9',
      type: 'anime',
      name: 'TestRule',
      version: '1.0',
      muliSources: false,
      useWebview: true,
      useNativePlayer: true,
      usePost: false,
      useLegacyParser: false,
      adBlocker: false,
      userAgent: '',
      baseUrl: 'https://example.com',
      searchURL: '',
      searchList: '',
      searchName: '',
      searchResult: '',
      chapterRoads: '',
      chapterResult: '',
      referer: '',
    );

void main() {
  group('SourceResolver.extractDirectMediaUrl', () {
    test('returns direct m3u8/mp4 URLs preserving query parameters', () {
      const m3u8 =
          'https://cdn.example.com/anime/01/playlist.m3u8?auth_key=abc.def-123';
      expect(SourceResolver.extractDirectMediaUrl(m3u8), m3u8);
      expect(
        SourceResolver.extractDirectMediaUrl('https://cdn.example.com/a.mp4'),
        'https://cdn.example.com/a.mp4',
      );
    });

    test('extracts direct media URL from player wrapper url query parameter', () {
      const inner =
          'https://cdn.example.com/2026/10/cht/Ep01/playlist.m3u8?token=x%2By';
      final wrapper =
          'https://player.example.com/addons/player/atom.php?key=0&url=${Uri.encodeComponent(inner)}';
      expect(SourceResolver.extractDirectMediaUrl(wrapper), inner);
    });

    test('ignores non-media pages, non-http schemes and unrelated query params',
        () {
      expect(
        SourceResolver.extractDirectMediaUrl('https://example.com/play/123'),
        isNull,
      );
      expect(
        SourceResolver.extractDirectMediaUrl(
          'https://example.com/player?url=https%3A%2F%2Fexample.com%2Fwatch%2F1',
        ),
        isNull,
      );
      expect(
        SourceResolver.extractDirectMediaUrl('ftp://cdn.example.com/a.m3u8'),
        isNull,
      );
      expect(
        SourceResolver.extractDirectMediaUrl(
          'https://example.com/player?target=https%3A%2F%2Fcdn.example.com%2Fa.m3u8',
        ),
        isNull,
      );
      expect(SourceResolver.extractDirectMediaUrl('not a url'), isNull);
    });
  });

  group('SourceResolver.resolve direct media passthrough', () {
    test('direct m3u8 resolves without creating a WebView', () async {
      const m3u8 = 'https://cdn.example.com/01/playlist.m3u8?auth_key=xyz';
      final source = await SourceResolver().resolve(
        plugin: _testPlugin(),
        episodeUrl: m3u8,
        timeout: const Duration(milliseconds: 50),
      );
      expect(source.url, m3u8);
      expect(source.type, VideoSourceType.online);
    });

    test('player wrapper url with direct m3u8 resolves without a WebView',
        () async {
      const inner = 'https://cdn.example.com/01/playlist.m3u8';
      final wrapper =
          'https://player.example.com/atom.php?key=0&url=${Uri.encodeComponent(inner)}';
      final source = await SourceResolver().resolve(
        plugin: _testPlugin(),
        episodeUrl: wrapper,
        timeout: const Duration(milliseconds: 50),
      );
      expect(source.url, inner);
      expect(source.offset, 0);
    });
  });
}
