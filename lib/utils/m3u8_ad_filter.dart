import 'package:kazumi_web/utils/m3u8_parser.dart';

class M3u8AdFilter {
  /// Filter ad segments from a media playlist.
  /// Mimics FFmpeg hls_ad_filter behavior using discontinuity groups.
  static List<M3u8Segment> filterAds(List<M3u8Segment> segments) {
    if (segments.isEmpty) return segments;

    // Group segments by discontinuityGroup
    final groups = <int, List<M3u8Segment>>{};
    for (final seg in segments) {
      groups.putIfAbsent(seg.discontinuityGroup, () => []);
      groups[seg.discontinuityGroup]!.add(seg);
    }

    // Only one group means no ads detected
    if (groups.length <= 1) return segments;

    // Calculate total duration per group
    final groupDurations = <int, double>{};
    for (final entry in groups.entries) {
      groupDurations[entry.key] = entry.value.fold<double>(
        0.0,
        (sum, seg) => sum + seg.duration,
      );
    }

    // Find the longest group as the "main content" reference
    double maxDuration = 0;
    for (final d in groupDurations.values) {
      if (d > maxDuration) maxDuration = d;
    }

    // Only trust discontinuity groups as ad boundaries when one group clearly
    // dominates the playlist (the actual programme). Some sources (e.g. DM84)
    // insert #EXT-X-DISCONTINUITY every few segments, splitting the whole video
    // into dozens of ~20s groups; treating the longest one as "main content"
    // would classify the rest as ads and delete most of the episode
    // (29:28 -> 11:53 in production).
    final totalDuration = groupDurations.values.fold<double>(
      0.0,
      (sum, d) => sum + d,
    );
    if (totalDuration <= 0 || maxDuration < totalDuration * 0.5) {
      return segments;
    }

    // Identify ad groups
    final adGroups = <int>{};
    final sortedKeys = groups.keys.toList()..sort();

    for (final groupId in sortedKeys) {
      final groupDuration = groupDurations[groupId]!;

      // Skip the main content group
      if (groupDuration == maxDuration) continue;

      bool isAd = false;

      // Short segments relative to main content (< 30%)
      if (groupDuration < maxDuration * 0.3) {
        isAd = true;
      }

      // First or last group with short duration (< 30s)
      if ((groupId == sortedKeys.first || groupId == sortedKeys.last) &&
          groupDuration < 30.0) {
        isAd = true;
      }

      // Very short segments (< 10s) are almost certainly ads
      if (groupDuration < 10.0) {
        isAd = true;
      }

      if (isAd) {
        adGroups.add(groupId);
      }
    }

    if (adGroups.isEmpty) return segments;

    // Never remove a large share of the playlist: misclassified discontinuities
    // must not eat the main content.
    final adDuration = adGroups.fold<double>(
      0.0,
      (sum, groupId) => sum + (groupDurations[groupId] ?? 0.0),
    );
    if (adDuration > totalDuration * 0.35) return segments;

    // Remove ad segments
    return segments
        .where((seg) => !adGroups.contains(seg.discontinuityGroup))
        .toList();
  }

  /// Calculate the new target duration after filtering
  static double calculateTargetDuration(List<M3u8Segment> segments) {
    if (segments.isEmpty) return 0;
    double maxSegDuration = 0;
    for (final seg in segments) {
      if (seg.duration > maxSegDuration) {
        maxSegDuration = seg.duration;
      }
    }
    return maxSegDuration;
  }
}
