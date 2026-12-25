// Persisted values match dandanplay's chConvert parameter.
//
// 同步自上游 Kazumi v2.3.9（`lib/modules/danmaku/danmaku_ch_convert.dart`）。
enum DanmakuChConvert {
  none(0),
  simplified(1),
  traditional(2);

  const DanmakuChConvert(this.value);

  final int value;

  static DanmakuChConvert fromValue(int value) => switch (value) {
    1 => simplified,
    2 => traditional,
    _ => none,
  };
}
