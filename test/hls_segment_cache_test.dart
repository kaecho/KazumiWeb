import 'dart:async';
import 'dart:typed_data';

import 'package:flutter_test/flutter_test.dart';

import 'package:kazumi_web/proxy/hls_segment_cache.dart';

CachedSegment _seg(String text, {String contentType = 'video/mp2t'}) {
  final bytes = Uint8List.fromList(text.codeUnits);
  return CachedSegment(bytes: bytes, contentType: contentType);
}

void main() {
  group('parseByteRangeHeader', () {
    test('open-ended range used by HLS.js', () {
      final r = parseByteRangeHeader('bytes=0-', 100)!;
      expect(r.start, 0);
      expect(r.end, 99);
      expect(r.length, 100);
    });

    test('explicit and suffix ranges', () {
      expect(parseByteRangeHeader('bytes=10-19', 100)!.start, 10);
      expect(parseByteRangeHeader('bytes=10-19', 100)!.end, 19);
      final suffix = parseByteRangeHeader('bytes=-20', 100)!;
      expect(suffix.start, 80);
      expect(suffix.end, 99);
      expect(parseByteRangeHeader('bytes=50-999', 100)!.end, 99);
    });

    test('invalid ranges', () {
      expect(parseByteRangeHeader(null, 100), isNull);
      expect(parseByteRangeHeader('bytes=abc', 100), isNull);
      expect(parseByteRangeHeader('bytes=100-', 100), isNull);
      expect(parseByteRangeHeader('bytes=20-10', 100), isNull);
      expect(parseByteRangeHeader('bytes=0-', 0), isNull);
    });
  });

  group('HlsSegmentCache', () {
    test('registers playlist and prefetches the first segments', () async {
      final fetched = <String>[];
      final cache = HlsSegmentCache(
        fetcher: (token, url) async {
          fetched.add(url.toString());
          return _seg('data-${url.pathSegments.last}');
        },
        prefetchAhead: 2,
      );
      final urls = [
        'https://cdn.example.com/a.ts',
        'https://cdn.example.com/b.ts',
        'https://cdn.example.com/c.ts',
        'https://cdn.example.com/d.ts',
      ];
      cache.registerPlaylist('tok', urls);
      await pumpEventQueue();

      expect(fetched, [urls[0], urls[1]]);
      expect(cache.cachedCount, 2);
      expect(cache.getCached('tok', urls[0])!.length, 'data-a.ts'.length);
      expect(cache.isKnownSegment('tok', urls[0]), isTrue);
      expect(cache.isKnownSegment('tok', 'https://cdn.example.com/x.ts'),
          isFalse);

      // 请求第 0 片后，应继续预取第 1、2 片（第 1 片已在缓存，不重复）。
      cache.onSegmentRequested('tok', urls[0]);
      await pumpEventQueue();
      expect(fetched, [urls[0], urls[1], urls[2]]);
      expect(cache.cachedCount, 3);

      // 再次触发不应重复请求。
      cache.onSegmentRequested('tok', urls[0]);
      await pumpEventQueue();
      expect(fetched, [urls[0], urls[1], urls[2]]);
    });

    test('lookup waits for an in-flight prefetch', () async {
      final completer = Completer<CachedSegment?>();
      final cache = HlsSegmentCache(
        fetcher: (token, url) => completer.future,
        prefetchAhead: 1,
      );
      final urls = [
        'https://cdn.example.com/a.ts',
        'https://cdn.example.com/b.ts',
      ];
      cache.registerPlaylist('tok', urls);
      expect(cache.isInflight('tok', urls[0]), isTrue);

      var done = false;
      final pending = cache.lookup('tok', urls[0]).then((v) {
        done = true;
        return v;
      });
      await Future<void>.delayed(const Duration(milliseconds: 20));
      expect(done, isFalse);

      completer.complete(_seg('a'));
      final result = await pending;
      expect(done, isTrue);
      expect(result, isNotNull);
      expect(result!.length, 1);
    });

    test('lookup returns null for non-segment URLs', () async {
      final cache = HlsSegmentCache(
        fetcher: (token, url) async => _seg('x'),
      );
      cache.registerPlaylist('tok', ['https://cdn.example.com/a.ts']);
      await pumpEventQueue();
      expect(await cache.lookup('tok', 'https://cdn.example.com/other.ts'),
          isNull);
    });

    test('ttl expires cached segments', () async {
      var now = DateTime(2026, 1, 1);
      final cache = HlsSegmentCache(
        fetcher: (token, url) async => _seg('x'),
        ttl: const Duration(seconds: 10),
        now: () => now,
      );
      cache.registerPlaylist('tok', ['https://cdn.example.com/a.ts']);
      await pumpEventQueue();
      expect(cache.getCached('tok', 'https://cdn.example.com/a.ts'), isNotNull);

      now = now.add(const Duration(seconds: 11));
      expect(cache.getCached('tok', 'https://cdn.example.com/a.ts'), isNull);
      expect(cache.cachedCount, 0);
    });

    test('evicts oldest entries to respect session and byte limits', () async {
      final cache = HlsSegmentCache(
        fetcher: (token, url) async => _seg('0123456789'), // 10 bytes
        maxSegmentsPerSession: 2,
        maxBytes: 25,
        prefetchAhead: 2,
      );
      final urls = [
        for (var i = 0; i < 6; i++) 'https://cdn.example.com/$i.ts',
      ];
      cache.registerPlaylist('tok', urls);
      await pumpEventQueue();
      expect(cache.cachedCount, 2);

      // 请求每一片，触发后续预取；缓存不应超过限制。
      for (final u in urls) {
        cache.onSegmentRequested('tok', u);
        await pumpEventQueue();
        expect(cache.cachedCount, lessThanOrEqualTo(2));
        expect(cache.cachedBytes, lessThanOrEqualTo(25));
      }
    });

    test('disabled cache performs no prefetch', () async {
      var calls = 0;
      final cache = HlsSegmentCache(
        fetcher: (token, url) async {
          calls++;
          return _seg('x');
        },
        prefetchAhead: 0,
      );
      cache.registerPlaylist('tok', ['https://cdn.example.com/a.ts']);
      cache.onSegmentRequested('tok', 'https://cdn.example.com/a.ts');
      await pumpEventQueue();
      expect(calls, 0);
      expect(cache.cachedCount, 0);
      expect(await cache.lookup('tok', 'https://cdn.example.com/a.ts'), isNull);
    });

    test('ensureCached fetches on demand and deduplicates', () async {
      var calls = 0;
      final cache = HlsSegmentCache(
        fetcher: (token, url) async {
          calls++;
          await Future<void>.delayed(const Duration(milliseconds: 20));
          return _seg('data');
        },
        prefetchAhead: 0,
      );
      final url = 'https://cdn.example.com/a.ts';
      final results = await Future.wait([
        cache.ensureCached('tok', url),
        cache.ensureCached('tok', url),
      ]);
      expect(calls, 1);
      expect(results.every((r) => r != null), isTrue);
      expect(cache.cachedCount, 1);
      // 再次 ensureCached 直接命中缓存，不再请求。
      await cache.ensureCached('tok', url);
      expect(calls, 1);
    });

    test('prefetchUrls schedules explicit URLs', () async {
      final fetched = <String>[];
      final cache = HlsSegmentCache(
        fetcher: (token, url) async {
          fetched.add(url.toString());
          return _seg('x');
        },
        prefetchAhead: 2,
      );
      final urls = [
        'https://cdn.example.com/a.ts',
        'https://cdn.example.com/b.ts',
        'https://cdn.example.com/c.ts',
      ];
      cache.registerPlaylist('tok', urls);
      await pumpEventQueue();
      expect(fetched, [urls[0], urls[1]]);
      cache.prefetchUrls('tok', [urls[2]]);
      await pumpEventQueue();
      expect(fetched, [urls[0], urls[1], urls[2]]);
    });
  });
}
