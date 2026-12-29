import 'package:flutter_test/flutter_test.dart';

import 'package:kazumi_web/utils/m3u8_parser.dart';
import 'package:kazumi_web/proxy/hls_segment_coalescer.dart';

M3u8Segment _seg(
  int group,
  int index, {
  double duration = 4.0,
  String? uri,
  M3u8Key? key,
  M3u8Map? map,
  M3u8ByteRange? byteRange,
}) {
  return M3u8Segment(
    duration: duration,
    uri: uri ?? 'https://cdn.example.com/$group/$index.ts',
    discontinuityGroup: group,
    key: key,
    map: map,
    byteRange: byteRange,
  );
}

void main() {
  group('canCoalesceSegments', () {
    test('plain TS segments are coalescable', () {
      expect(canCoalesceSegments([_seg(0, 0), _seg(0, 1)]), isTrue);
    });

    test('encrypted / fMP4 / byte-range / non-TS are not coalescable', () {
      expect(
          canCoalesceSegments([
            _seg(0, 0, key: M3u8Key(method: 'AES-128', uri: 'https://k'))
          ]),
          isFalse);
      expect(
          canCoalesceSegments([
            _seg(0, 0, map: M3u8Map(uri: 'https://init.mp4'))
          ]),
          isFalse);
      expect(
          canCoalesceSegments([
            _seg(0, 0, byteRange: (offset: 0, length: 10))
          ]),
          isFalse);
      expect(
          canCoalesceSegments(
              [_seg(0, 0, uri: 'https://cdn.example.com/a.m4s')]),
          isFalse);
      expect(
          canCoalesceSegments(
              [_seg(0, 0, uri: 'https://cdn.example.com/a.mp4')]),
          isFalse);
      expect(canCoalesceSegments([]), isFalse);
    });
  });

  group('buildSegmentGroups', () {
    test('groups by target duration and discontinuity boundary', () {
      final segments = [
        for (var i = 0; i < 5; i++) _seg(0, i),
        for (var i = 0; i < 2; i++) _seg(1, i),
      ];
      final groups = buildSegmentGroups(
        segments,
        targetDuration: const Duration(seconds: 8),
        maxSegmentsPerGroup: 3,
      );
      expect(groups.map((g) => g.segments.length).toList(), [2, 2, 1, 2]);
      expect(groups.map((g) => g.duration).toList(), [8.0, 8.0, 4.0, 8.0]);
      expect(groups.first.firstDiscontinuityGroup, 0);
      expect(groups[2].lastDiscontinuityGroup, 0);
      expect(groups[3].firstDiscontinuityGroup, 1);
      expect(groups[3].uris,
          ['https://cdn.example.com/1/0.ts', 'https://cdn.example.com/1/1.ts']);
    });

    test('never exceeds maxSegmentsPerGroup even with long target', () {
      final segments = [for (var i = 0; i < 4; i++) _seg(0, i)];
      final groups = buildSegmentGroups(
        segments,
        targetDuration: const Duration(seconds: 60),
        maxSegmentsPerGroup: 3,
      );
      expect(groups.map((g) => g.segments.length).toList(), [3, 1]);
    });

    test('non-positive target falls back to one segment per group', () {
      final segments = [for (var i = 0; i < 3; i++) _seg(0, i)];
      final groups = buildSegmentGroups(
        segments,
        targetDuration: Duration.zero,
      );
      expect(groups.length, 3);
      expect(groups.every((g) => g.segments.length == 1), isTrue);
    });
  });
}
