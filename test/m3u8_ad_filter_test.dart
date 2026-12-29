// 回归：DM84 的 m3u8 每 ~20s 就插一个 #EXT-X-DISCONTINUITY，整集被切成
// 68 个小组（没有占主导的“正片组”）。旧广告过滤把最长组当正片、其余当广告，
// 29:28 的剧集被删到 11:53。过滤器必须保守：没有占主导的组就不去广告。
import 'package:flutter_test/flutter_test.dart';

import 'package:kazumi_web/utils/m3u8_ad_filter.dart';
import 'package:kazumi_web/utils/m3u8_parser.dart';

M3u8Segment _seg(int group, int index, {double duration = 4.0}) {
  return M3u8Segment(
    duration: duration,
    uri: 'https://example.com/g$group/s$index.ts',
    discontinuityGroup: group,
  );
}

List<M3u8Segment> _buildGroups(List<int> counts, {double duration = 4.0}) {
  final out = <M3u8Segment>[];
  for (var g = 0; g < counts.length; g++) {
    for (var i = 0; i < counts[g]; i++) {
      out.add(_seg(g, i, duration: duration));
    }
  }
  return out;
}

double _total(List<M3u8Segment> segments) =>
    segments.fold(0.0, (sum, s) => sum + s.duration);

void main() {
  test('many short discontinuity groups (DM84-like) are not treated as ads',
      () {
    // 68 groups, mostly 5 x 4s = 20s, a few 10-20 segments; longest 80s,
    // total ~1768s (29:28). No group dominates -> keep the whole playlist.
    final counts = <int>[
      for (var g = 0; g < 68; g++)
        if (g == 13 || g == 38)
          20
        else if (g == 7 ||
            g == 17 ||
            g == 21 ||
            g == 23 ||
            g == 34 ||
            g == 47)
          10
        else
          5,
    ];
    final segments = _buildGroups(counts);
    final before = _total(segments);
    final filtered = M3u8AdFilter.filterAds(segments);
    expect(filtered.length, segments.length);
    expect(_total(filtered), before);
  });

  test('dominant main group with short ad groups still filters ads', () {
    // Main content: 300s. Three 20s ad groups (start/end + one mid-roll).
    final segments = _buildGroups([75, 5, 5, 5]);
    final filtered = M3u8AdFilter.filterAds(segments);
    expect(filtered.length, 75);
    expect(filtered.every((s) => s.discontinuityGroup == 0), isTrue);
    expect(_total(filtered), 300.0);
  });

  test('refuses to remove more than 35% of the playlist', () {
    // Main group 100s, four 20s ad-like groups = 80s (44% of total).
    final segments = _buildGroups([25, 5, 5, 5, 5]);
    final filtered = M3u8AdFilter.filterAds(segments);
    expect(filtered.length, segments.length);
  });

  test('single discontinuity group is left untouched', () {
    final segments = _buildGroups([30]);
    final filtered = M3u8AdFilter.filterAds(segments);
    expect(filtered.length, segments.length);
  });
}
