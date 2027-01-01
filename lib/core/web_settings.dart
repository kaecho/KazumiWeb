import 'package:flutter/material.dart';

import 'package:kazumi_web/core/theme_export.dart';

/// Web 端设置项与主题渲染的纯函数集合（可单测）。
///
/// 桌面版 Kazumi 的设置值会通过 `KazumiImporter` 原样跟随到 GStorage，
/// 因此这里既负责把桌面版格式（如 `/tab/popular/`、`cards`、`#4CAF50`）
/// 归一化成 Web 端约定的值，也负责非法值的安全回退：
/// - `normalizeXxx` 系列永不抛异常，非法值回退默认值（GET / 主题渲染用）；
/// - `parseXxx` 系列非法时返回 null（PUT 校验用，便于返回 400）。

/// 深色模式可选值。
const List<String> themeModes = ['system', 'light', 'dark'];

/// 默认启动页可选值（Web 端 `/home?tab=` 使用的值）。
const List<String> startupPages = ['popular', 'timeline', 'collect', 'my'];

/// 追番页默认布局可选值（Web 端列表 / 卡片）。
const List<String> collectLayouts = ['list', 'grid'];

/// 弹幕简繁转换可选值（与弹弹play `chConvert` 参数一致）。
const List<int> danmakuChConvertModes = [0, 1, 2];

const String _defaultThemeMode = 'system';
const String _defaultThemeColor = 'default';
const String _defaultStartupPage = 'popular';
const String _defaultCollectLayout = 'list';

/// 解析深色模式：`system`/`light`/`dark`，非法返回 null。
String? parseThemeMode(String? raw) {
  final value = (raw ?? '').trim().toLowerCase();
  return themeModes.contains(value) ? value : null;
}

/// 归一化深色模式：非法值回退 `system`。
String normalizeThemeMode(String? raw) =>
    parseThemeMode(raw) ?? _defaultThemeMode;

/// 解析主题色：`default` 或 `#RRGGBB` / `RRGGBB` / `AARRGGBB`。
///
/// 合法时返回 `default` 或 8 位小写 ARGB（6 位 hex 补全 alpha 为 `ff`）；
/// 非法返回 null。
String? parseThemeColor(String? raw) {
  var value = (raw ?? '').trim().toLowerCase();
  if (value.isEmpty) return null;
  if (value == _defaultThemeColor) return _defaultThemeColor;
  if (value.startsWith('#')) value = value.substring(1);
  if (RegExp(r'^[0-9a-f]{6}$').hasMatch(value)) {
    return 'ff$value';
  }
  if (RegExp(r'^[0-9a-f]{8}$').hasMatch(value)) {
    return value;
  }
  return null;
}

/// 归一化主题色：非法值回退 `default`。
String normalizeThemeColor(String? raw) =>
    parseThemeColor(raw) ?? _defaultThemeColor;

/// 主题色 seed：`default` 用 `Colors.green`，非法值同样回退绿色。
///
/// 与上游 `app_widget.dart` 的 `_storedThemeColor()` 一致：`default` →
/// `Colors.green`，其余按 16 进制 ARGB 解析。
Color themeSeedColor(String? raw) {
  final normalized = parseThemeColor(raw);
  if (normalized == null || normalized == _defaultThemeColor) {
    return Colors.green;
  }
  return Color(int.parse(normalized, radix: 16));
}

/// 解析启动页：兼容 Web 值（`popular` 等）与上游路径（`/tab/popular/`、
/// `#/home`），返回 Web 值；非法返回 null。
String? parseStartupPage(String? raw) {
  var value = (raw ?? '').trim().toLowerCase();
  if (value.isEmpty) return null;
  value = value.split('?').first;
  if (value.startsWith('#')) value = value.substring(1);
  value = value.replaceAll(RegExp(r'^/+|/+$'), '');
  if (value.isEmpty || value == 'home') return _defaultStartupPage;
  if (value.startsWith('tab/')) value = value.substring(4);
  return startupPages.contains(value) ? value : null;
}

/// 归一化启动页：非法值回退 `popular`（推荐）。
String normalizeStartupPage(String? raw) =>
    parseStartupPage(raw) ?? _defaultStartupPage;

/// 解析追番默认布局：`list` / `grid`，兼容上游 `cards`（→ `grid`）；
/// 非法返回 null。
String? parseCollectLayout(String? raw) {
  final value = (raw ?? '').trim().toLowerCase();
  return switch (value) {
    'list' => 'list',
    'grid' || 'cards' || 'card' => 'grid',
    _ => null,
  };
}

/// 归一化追番默认布局：非法值回退 `list`。
String normalizeCollectLayout(String? raw) =>
    parseCollectLayout(raw) ?? _defaultCollectLayout;

/// 调色板中的一项。
class ThemeColorPreset {
  const ThemeColorPreset({
    required this.id,
    required this.label,
    required this.color,
  });

  /// 调色板 id（与上游色名一致；默认色为 `default`）。
  final String id;

  /// 上游 `colorThemeTypes` 的中文标签。
  final String label;

  /// 8 位小写 ARGB（用于渲染色块，如 `ff4caf50`）。
  final String color;

  /// 可直接提交给 `/api/settings` 的 `themeColor` 值：
  /// 默认色用 `default`（跟随 `Colors.green`），其余用 ARGB hex。
  String get value => id == _defaultThemeColor ? _defaultThemeColor : color;
}

/// 与上游 `lib/bean/settings/color_type.dart` 的 `colorThemeTypes` 一致的
/// 9 色 palette（默认绿 + 8 色，顺序、标签、色值均对齐）。
const List<ThemeColorPreset> themeColorPresets = [
  ThemeColorPreset(id: 'default', label: '默认', color: 'ff4caf50'),
  ThemeColorPreset(id: 'teal', label: '青色', color: 'ff009688'),
  ThemeColorPreset(id: 'blue', label: '蓝色', color: 'ff2196f3'),
  ThemeColorPreset(id: 'indigo', label: '靛蓝色', color: 'ff3f51b5'),
  ThemeColorPreset(id: 'purple', label: '紫罗兰色', color: 'ff6750a4'),
  ThemeColorPreset(id: 'pink', label: '粉红色', color: 'ffe91e63'),
  ThemeColorPreset(id: 'yellow', label: '黄色', color: 'ffffeb3b'),
  ThemeColorPreset(id: 'orange', label: '橙色', color: 'ffff9800'),
  ThemeColorPreset(id: 'deepOrange', label: '深橙色', color: 'ffff5722'),
];

/// 构建 `GET /api/theme` 的响应体。
///
/// 以 `themeColor` 为 seed 生成 light/dark 两个 ColorScheme；`oledEnhance`
/// 生效时 dark scheme 走纯黑（`buildScheme(oledEnhance: true)`）。
Map<String, dynamic> buildWebThemePayload({
  String? themeMode,
  String? themeColor,
  bool oledEnhance = false,
  bool useSystemFont = false,
}) {
  final mode = normalizeThemeMode(themeMode);
  final color = normalizeThemeColor(themeColor);
  final seed = themeSeedColor(color);
  final light = buildScheme(
    seed: seed,
    brightness: Brightness.light,
    oledEnhance: false,
  );
  final dark = buildScheme(
    seed: seed,
    brightness: Brightness.dark,
    oledEnhance: oledEnhance,
  );
  return {
    'version': 2,
    'themeMode': mode,
    'themeColor': color,
    'oledEnhance': oledEnhance,
    'useSystemFont': useSystemFont,
    'primaryColor': _rgbHex(seed),
    // 保留旧字段：Web 端不使用动态取色（Android 专属能力）。
    'useDynamicColor': false,
    'schemes': {
      'light': exportColorTokens(light),
      'dark': exportColorTokens(dark),
    },
    'typography': exportTypographyTokens(),
  };
}

String _rgbHex(Color color) {
  String hex(int channel) =>
      (channel & 0xFF).toRadixString(16).padLeft(2, '0');
  final r = (color.r * 255).round();
  final g = (color.g * 255).round();
  final b = (color.b * 255).round();
  return '#${hex(r)}${hex(g)}${hex(b)}'.toUpperCase();
}
