import 'package:kazumi_web/utils/m3u8_parser.dart';

/// 合并后的一个虚拟分片：由若干连续的原始 TS 分片按顺序拼接而成。
class SegmentGroup {
  SegmentGroup({required List<M3u8Segment> segments})
      : assert(segments.isNotEmpty),
        segments = List.unmodifiable(segments);

  final List<M3u8Segment> segments;

  double get duration =>
      segments.fold<double>(0.0, (sum, seg) => sum + seg.duration);

  List<String> get uris =>
      segments.map((seg) => seg.uri).toList(growable: false);

  int get firstDiscontinuityGroup => segments.first.discontinuityGroup;
  int get lastDiscontinuityGroup => segments.last.discontinuityGroup;
}

/// 是否可以把这些分片按字节拼接成更大的 TS 分片。
///
/// 只处理无加密、无 EXT-X-MAP、无 BYTERANGE 的普通 TS 分片；其它情况
/// （fMP4、加密、字节区间）保持逐片代理，避免破坏播放。
bool canCoalesceSegments(List<M3u8Segment> segments) {
  if (segments.isEmpty) return false;
  for (final seg in segments) {
    if (seg.key != null || seg.map != null || seg.byteRange != null) {
      return false;
    }
    final uri = Uri.tryParse(seg.uri);
    if (uri == null || (uri.scheme != 'http' && uri.scheme != 'https')) {
      return false;
    }
    final path = uri.path.toLowerCase();
    final slash = path.lastIndexOf('/');
    final name = slash >= 0 ? path.substring(slash + 1) : path;
    final dot = name.lastIndexOf('.');
    final ext = dot >= 0 ? name.substring(dot) : '';
    // .ts 或没有扩展名才按 TS 处理；.m4s/.mp4/.aac/.m3u8 等一律不合并。
    if (ext.isNotEmpty && ext != '.ts') return false;
  }
  return true;
}

/// 把分片按 discontinuity 边界和目标时长分组，减少客户端顺序请求次数。
///
/// 背景：经 Cloudflare Tunnel 的短响应有明显固定开销（1MB 和 4MB 耗时接近），
/// HLS.js 又逐片顺序请求，所以 1MB 左右的小分片会被固定开销拖慢。把 3~4 个
/// 连续 TS 分片合成一个约 12s 的虚拟分片后，每次请求的有效载荷更大，固定
/// 开销被摊薄。
List<SegmentGroup> buildSegmentGroups(
  List<M3u8Segment> segments, {
  Duration targetDuration = const Duration(seconds: 8),
  int maxSegmentsPerGroup = 3,
}) {
  if (segments.isEmpty) return const [];
  if (maxSegmentsPerGroup < 1) maxSegmentsPerGroup = 1;
  final targetSeconds = targetDuration.inMilliseconds / 1000.0;
  if (targetSeconds <= 0) {
    return segments
        .map((seg) => SegmentGroup(segments: [seg]))
        .toList(growable: false);
  }

  final groups = <SegmentGroup>[];
  var current = <M3u8Segment>[];
  var currentDuration = 0.0;
  int? currentDiscontinuityGroup;

  void flush() {
    if (current.isEmpty) return;
    groups.add(SegmentGroup(segments: current));
    current = <M3u8Segment>[];
    currentDuration = 0.0;
    currentDiscontinuityGroup = null;
  }

  for (final seg in segments) {
    if (current.isNotEmpty &&
        (seg.discontinuityGroup != currentDiscontinuityGroup ||
            current.length >= maxSegmentsPerGroup ||
            currentDuration >= targetSeconds)) {
      flush();
    }
    if (current.isEmpty) {
      currentDiscontinuityGroup = seg.discontinuityGroup;
    }
    current.add(seg);
    currentDuration += seg.duration;
    if (current.length >= maxSegmentsPerGroup ||
        currentDuration >= targetSeconds) {
      flush();
    }
  }
  flush();
  return groups;
}
