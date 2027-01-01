// Web 设置纯函数 / 主题 payload / 存储默认值 / HTTP API 测试
// （对应 SETTINGS_SPEC 2.1 与 5）。
import 'dart:convert';
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:path/path.dart' as p;

import 'package:kazumi_web/bangumi_service.dart';
import 'package:kazumi_web/core/library_store.dart';
import 'package:kazumi_web/core/plugin_registry.dart';
import 'package:kazumi_web/core/source_resolver.dart';
import 'package:kazumi_web/core/web_settings.dart';
import 'package:kazumi_web/logger.dart';
import 'package:kazumi_web/server.dart';
import 'package:kazumi_web/services/storage/storage.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  group('normalizeThemeColor', () {
    test('accepts default and 6/8-digit hex with optional #', () {
      expect(parseThemeColor('default'), 'default');
      expect(parseThemeColor(' DEFAULT '), 'default');
      expect(parseThemeColor('#4CAF50'), 'ff4caf50');
      expect(parseThemeColor('4CAF50'), 'ff4caf50');
      expect(parseThemeColor('ff009688'), 'ff009688');
      expect(parseThemeColor('#FF009688'), 'ff009688');
      expect(parseThemeColor('80009688'), '80009688');
      expect(parseThemeColor('#80009688'), '80009688');
    });

    test('normalizes to 8-digit lowercase ARGB idempotently', () {
      for (final raw in ['#4CAF50', '4caf50', 'FF009688', 'default']) {
        final once = normalizeThemeColor(raw);
        expect(once, parseThemeColor(raw), reason: raw);
        expect(normalizeThemeColor(once), once, reason: raw);
        expect(
          RegExp(r'^(default|[0-9a-f]{8})$').hasMatch(once),
          isTrue,
          reason: raw,
        );
      }
    });

    test('falls back to default / null on invalid input', () {
      for (final raw in [
        '',
        '  ',
        'red',
        '#12345',
        '#1234567',
        'zzzzzz',
        'defaultx',
        '#4CAF50FF00',
        'ff4caf5',
        '##4CAF50',
      ]) {
        expect(parseThemeColor(raw), isNull, reason: raw);
        expect(normalizeThemeColor(raw), 'default', reason: raw);
      }
      expect(parseThemeColor(null), isNull);
      expect(normalizeThemeColor(null), 'default');
    });
  });

  group('themeSeedColor', () {
    test('default and invalid fall back to Colors.green', () {
      for (final raw in ['default', 'nonsense', '', null]) {
        expect(
          themeSeedColor(raw).toARGB32(),
          Colors.green.toARGB32(),
          reason: '$raw',
        );
      }
    });

    test('parses 6/8-digit hex and #RRGGBB', () {
      expect(themeSeedColor('#6750A4').toARGB32(), 0xFF6750A4);
      expect(themeSeedColor('6750a4').toARGB32(), 0xFF6750A4);
      expect(themeSeedColor('ff4caf50').toARGB32(), 0xFF4CAF50);
      expect(themeSeedColor('4caf50').toARGB32(), 0xFF4CAF50);
      expect(themeSeedColor('80009688').toARGB32(), 0x80009688);
    });
  });

  group('themeColorPresets', () {
    test('matches upstream colorThemeTypes (9 colors, order, labels)', () {
      expect(themeColorPresets, hasLength(9));
      expect(themeColorPresets.map((p) => p.id).toList(), [
        'default',
        'teal',
        'blue',
        'indigo',
        'purple',
        'pink',
        'yellow',
        'orange',
        'deepOrange',
      ]);
      expect(themeColorPresets.map((p) => p.label).toList(), [
        '默认',
        '青色',
        '蓝色',
        '靛蓝色',
        '紫罗兰色',
        '粉红色',
        '黄色',
        '橙色',
        '深橙色',
      ]);
      expect(themeColorPresets.map((p) => p.color).toList(), [
        'ff4caf50',
        'ff009688',
        'ff2196f3',
        'ff3f51b5',
        'ff6750a4',
        'ffe91e63',
        'ffffeb3b',
        'ffff9800',
        'ffff5722',
      ]);
    });

    test('hex values equal upstream Flutter color constants', () {
      final upstream = <Color>[
        Colors.green,
        Colors.teal,
        Colors.blue,
        Colors.indigo,
        const Color(0xff6750a4),
        Colors.pink,
        Colors.yellow,
        Colors.orange,
        Colors.deepOrange,
      ];
      for (var i = 0; i < themeColorPresets.length; i++) {
        final expected =
            'ff${(upstream[i].toARGB32() & 0xFFFFFF).toRadixString(16).padLeft(6, '0')}';
        expect(
          themeColorPresets[i].color,
          expected,
          reason: themeColorPresets[i].id,
        );
      }
    });

    test('preset values are accepted by themeColor normalization', () {
      expect(themeColorPresets.first.value, 'default');
      for (final preset in themeColorPresets) {
        expect(parseThemeColor(preset.value), preset.value, reason: preset.id);
        // seed 色与 palette 的 ARGB 值一致（默认色对应 Colors.green）
        expect(
          themeSeedColor(preset.value).toARGB32(),
          int.parse(preset.color, radix: 16),
          reason: preset.id,
        );
      }
      for (final preset in themeColorPresets.skip(1)) {
        expect(preset.value, preset.color, reason: preset.id);
      }
    });
  });

  group('normalizeThemeMode', () {
    test('accepts system / light / dark', () {
      expect(parseThemeMode('system'), 'system');
      expect(parseThemeMode('light'), 'light');
      expect(parseThemeMode('dark'), 'dark');
      expect(parseThemeMode(' Dark '), 'dark');
      expect(normalizeThemeMode('dark'), 'dark');
      expect(normalizeThemeMode('light'), 'light');
    });

    test('falls back to system on invalid', () {
      for (final raw in ['', '  ', 'auto', 'blue', 'systemx', 'darkk']) {
        expect(parseThemeMode(raw), isNull, reason: raw);
        expect(normalizeThemeMode(raw), 'system', reason: raw);
      }
      expect(normalizeThemeMode(null), 'system');
    });
  });

  group('normalizeStartupPage', () {
    test('normalizes upstream /tab/ paths to web values', () {
      expect(normalizeStartupPage('/tab/popular/'), 'popular');
      expect(normalizeStartupPage('/tab/timeline/'), 'timeline');
      expect(normalizeStartupPage('/tab/collect/'), 'collect');
      expect(normalizeStartupPage('/tab/my/'), 'my');
      expect(normalizeStartupPage('/tab/collect'), 'collect');
      expect(normalizeStartupPage('tab/my'), 'my');
    });

    test('accepts web values and home aliases', () {
      for (final page in startupPages) {
        expect(parseStartupPage(page), page, reason: page);
        expect(normalizeStartupPage(page), page, reason: page);
      }
      expect(normalizeStartupPage('/home'), 'popular');
      expect(normalizeStartupPage('#/home'), 'popular');
      expect(normalizeStartupPage('/'), 'popular');
    });

    test('falls back to popular on invalid', () {
      for (final raw in [
        '',
        '  ',
        'bangumi',
        '/tab/bangumi/',
        'settings',
        '/my/history',
        'timelinex',
      ]) {
        expect(parseStartupPage(raw), isNull, reason: raw);
        expect(normalizeStartupPage(raw), 'popular', reason: raw);
      }
      expect(normalizeStartupPage(null), 'popular');
    });
  });

  group('normalizeCollectLayout', () {
    test('normalizes web values and upstream cards', () {
      expect(normalizeCollectLayout('list'), 'list');
      expect(normalizeCollectLayout('grid'), 'grid');
      expect(normalizeCollectLayout('cards'), 'grid');
      expect(normalizeCollectLayout('card'), 'grid');
      expect(normalizeCollectLayout(' CARDS '), 'grid');
      expect(parseCollectLayout('cards'), 'grid');
      expect(parseCollectLayout('grid'), 'grid');
    });

    test('falls back to list on invalid', () {
      for (final raw in ['', 'masonry', 'tiles', 'listx', 'cardss']) {
        expect(parseCollectLayout(raw), isNull, reason: raw);
        expect(normalizeCollectLayout(raw), 'list', reason: raw);
      }
      expect(normalizeCollectLayout(null), 'list');
    });
  });

  group('buildWebThemePayload', () {
    test('default payload keeps v2 shape and green schemes', () {
      final payload = buildWebThemePayload();
      expect(payload.keys.toSet(), {
        'version',
        'themeMode',
        'themeColor',
        'oledEnhance',
        'useSystemFont',
        'primaryColor',
        'useDynamicColor',
        'schemes',
        'typography',
      });
      expect(payload['version'], 2);
      expect(payload['themeMode'], 'system');
      expect(payload['themeColor'], 'default');
      expect(payload['oledEnhance'], false);
      expect(payload['useSystemFont'], false);
      expect(payload['primaryColor'], '#4CAF50');
      expect(payload['useDynamicColor'], false);

      final schemes = payload['schemes'] as Map<String, dynamic>;
      expect(schemes.keys, containsAll(['light', 'dark']));
      final light = schemes['light'] as Map<String, dynamic>;
      final dark = schemes['dark'] as Map<String, dynamic>;
      expect(
        light.keys,
        containsAll([
          'primary',
          'onPrimary',
          'primaryContainer',
          'surface',
          'onSurface',
          'outline',
          'scaffoldBackground',
        ]),
      );
      expect(light['scaffoldBackground'], light['surface']);
      expect(dark['surface'], isNot('#000000'));
      expect(light['primary'], isNot(dark['primary']));

      final typography = payload['typography'] as Map<String, dynamic>;
      expect(typography, hasLength(15));
      expect(
        typography.keys,
        containsAll([
          'displayLarge',
          'headlineMedium',
          'titleMedium',
          'bodyMedium',
          'labelSmall',
        ]),
      );
      final bodyMedium = typography['bodyMedium'] as Map<String, dynamic>;
      // 与 theme_export 一致：四个几何字段始终存在。Flutter 3.44 的
      // ThemeData.textTheme 只带颜色、几何由 Theme.of(context) 按 locale
      // 合并，因此字段值允许为 null，这里只校验导出结构。
      expect(
        bodyMedium.keys,
        containsAll(['size', 'weight', 'letterSpacing', 'height']),
      );
    });

    test('oledEnhance turns dark scheme pure black, light unchanged', () {
      final normal = buildWebThemePayload();
      final oled = buildWebThemePayload(oledEnhance: true);
      final normalLight = (normal['schemes'] as Map)['light'];
      final normalDark = (normal['schemes'] as Map)['dark'] as Map;
      final oledLight = (oled['schemes'] as Map)['light'];
      final oledDark = (oled['schemes'] as Map)['dark'] as Map;

      expect(oled['oledEnhance'], true);
      expect(oledDark['surface'], '#000000');
      expect(oledDark['scaffoldBackground'], '#000000');
      expect(oledDark['onSurface'], '#FFFFFF');
      expect(oledDark['onPrimary'], '#000000');
      expect(oledDark['onSecondary'], '#000000');
      expect(oledDark['primary'], normalDark['primary']);
      expect(oledLight, normalLight);
      expect(normalDark['surface'], isNot('#000000'));
    });

    test('custom theme color seeds schemes and primaryColor', () {
      final payload = buildWebThemePayload(
        themeMode: 'dark',
        themeColor: '#6750A4',
        useSystemFont: true,
      );
      expect(payload['themeMode'], 'dark');
      expect(payload['themeColor'], 'ff6750a4');
      expect(payload['primaryColor'], '#6750A4');
      expect(payload['useSystemFont'], true);
      expect(payload['oledEnhance'], false);

      final green = buildWebThemePayload(themeColor: 'default');
      expect(
        (payload['schemes'] as Map)['light'],
        isNot(equals((green['schemes'] as Map)['light'])),
      );
      expect(
        (payload['schemes'] as Map)['dark'],
        isNot(equals((green['schemes'] as Map)['dark'])),
      );
      expect(payload['typography'], green['typography']);

      // 6 位 / 8 位、大小写、# 前缀归一化后等价
      final a = buildWebThemePayload(themeColor: '#009688');
      final b = buildWebThemePayload(themeColor: 'ff009688');
      expect(a, equals(b));
      expect(a['themeColor'], 'ff009688');
      expect(a['primaryColor'], '#009688');

      // ARGB 带 alpha 时保留 8 位值；scheme 仍按 RGB 生成，primaryColor 为不透明色。
      final alpha = buildWebThemePayload(themeColor: '80009688');
      expect(alpha['themeColor'], '80009688');
      expect(alpha['primaryColor'], '#009688');
      expect(alpha['schemes'], equals(a['schemes']));
    });

    test('invalid values fall back safely', () {
      final payload = buildWebThemePayload(
        themeMode: 'auto',
        themeColor: 'not-a-color',
        oledEnhance: false,
        useSystemFont: false,
      );
      expect(payload['themeMode'], 'system');
      expect(payload['themeColor'], 'default');
      expect(payload['primaryColor'], '#4CAF50');
      expect(payload['schemes'], equals(buildWebThemePayload()['schemes']));
    });
  });

  group('settings storage defaults & desktop values', () {
    late Directory dir;

    setUp(() async {
      dir = await Directory.systemTemp.createTemp('web_settings_test_');
      // 预置空配置，让 GStorage.init 重置静态缓存，避免用例间串扰。
      await File(p.join(dir.path, 'settings.json')).writeAsString('{}');
      await GStorage.init(dir.path);
    });

    tearDown(() async {
      try {
        await dir.delete(recursive: true);
      } catch (_) {}
    });

    test('new keys expose spec defaults after GET normalization', () {
      expect(
        normalizeThemeMode(GStorage.getSetting(SettingsKeys.themeMode)),
        'system',
      );
      expect(
        normalizeThemeColor(GStorage.getSetting(SettingsKeys.themeColor)),
        'default',
      );
      expect(GStorage.getSetting(SettingsKeys.oledEnhance), false);
      expect(GStorage.getSetting(SettingsKeys.useSystemFont), false);
      expect(GStorage.getSetting(SettingsKeys.showRating), true);
      expect(
        normalizeStartupPage(
          GStorage.getSetting(SettingsKeys.defaultStartupPage),
        ),
        'popular',
      );
      expect(
        normalizeCollectLayout(
          GStorage.getSetting(SettingsKeys.defaultCollectLayout),
        ),
        'list',
      );
      expect(GStorage.getSetting(SettingsKeys.danmakuChConvert), 0);
      expect(GStorage.getSetting(SettingsKeys.bangumiSyncEnable), false);
    });

    test('desktop raw values normalize for GET', () async {
      await GStorage.putSetting(SettingsKeys.themeColor, '#6750A4');
      await GStorage.putSetting(
        SettingsKeys.defaultStartupPage,
        '/tab/timeline/',
      );
      await GStorage.putSetting(SettingsKeys.defaultCollectLayout, 'cards');
      await GStorage.putSetting(SettingsKeys.themeMode, 'dark');

      expect(
        normalizeThemeColor(GStorage.getSetting(SettingsKeys.themeColor)),
        'ff6750a4',
      );
      expect(
        normalizeStartupPage(
          GStorage.getSetting(SettingsKeys.defaultStartupPage),
        ),
        'timeline',
      );
      expect(
        normalizeCollectLayout(
          GStorage.getSetting(SettingsKeys.defaultCollectLayout),
        ),
        'grid',
      );
      expect(
        normalizeThemeMode(GStorage.getSetting(SettingsKeys.themeMode)),
        'dark',
      );
    });

    test('putSettingUser marks overrides so desktop follow stops', () async {
      expect(GStorage.isUserOverridden(SettingsKeys.themeMode), isFalse);
      await GStorage.putSettingUser(SettingsKeys.themeMode, 'light');
      expect(GStorage.isUserOverridden(SettingsKeys.themeMode), isTrue);
      expect(GStorage.getSetting(SettingsKeys.themeMode), 'light');
    });

    test('user overrides survive re-init (server restart)', () async {
      await GStorage.putSettingUser(SettingsKeys.themeColor, 'ff009688');
      await GStorage.putSettingUser(SettingsKeys.bangumiAccessToken, 'tok');
      // 重新从磁盘加载，模拟服务重启。
      await GStorage.init(dir.path);
      expect(GStorage.isUserOverridden(SettingsKeys.themeColor), isTrue);
      expect(GStorage.getSetting(SettingsKeys.themeColor), 'ff009688');
      expect(GStorage.isUserOverridden(SettingsKeys.bangumiAccessToken), isTrue);
      expect(GStorage.getSetting(SettingsKeys.bangumiAccessToken), 'tok');
      expect(GStorage.isUserOverridden(SettingsKeys.themeMode), isFalse);
    });
  });

  group('log buffer', () {
    test('clearLogBuffer empties in-memory log lines', () {
      logInfo('hello web settings test');
      expect(logLines.value, isNotEmpty);
      expect(logLines.value.last, contains('hello web settings test'));
      clearLogBuffer();
      expect(logLines.value, isEmpty);
    });
  });

  group('HTTP API (/api/settings, /api/theme, /api/logs, /api/about)', () {
    late Directory dir;
    late KazumiWebServer server;
    late String base;

    setUpAll(() async {
      dir = await Directory.systemTemp.createTemp('web_settings_api_');
      await File(p.join(dir.path, 'settings.json')).writeAsString('{}');
      await GStorage.init(dir.path);
      final library = LibraryStore();
      await library.init(dir.path);
      final registry = PluginRegistry();
      await registry.init(dir.path);
      server = KazumiWebServer(
        registry: registry,
        resolver: SourceResolver(),
        library: library,
        bangumi: BangumiService(),
        webDir: Directory(p.join(dir.path, 'web')),
      );
      await server.start(port: 0);
      base = 'http://127.0.0.1:${server.port}';
    });

    tearDownAll(() async {
      await server.stop();
      try {
        await dir.delete(recursive: true);
      } catch (_) {}
    });

    test('about reports fork repository and 0.3.10 version', () async {
      final (status, body) = await _httpJson(base, 'GET', '/api/about');
      expect(status, 200);
      expect(body['version'], '0.3.10');
      expect(body['repository'], 'https://github.com/kaecho/KazumiWeb');
    });

    test('GET /api/settings exposes spec defaults and never the token',
        () async {
      final (status, body) = await _httpJson(base, 'GET', '/api/settings');
      expect(status, 200);
      expect(
        body.keys.toSet(),
        {
          'enableBangumiProxy',
          'enableGitProxy',
          'proxyEnable',
          'forceAdBlocker',
          'rulesMirror',
          'ruleRepositoryUrl',
          'proxyUrl',
          'danmakuChConvert',
          'themeMode',
          'themeColor',
          'oledEnhance',
          'useSystemFont',
          'showRating',
          'defaultStartupPage',
          'defaultCollectLayout',
          'bangumiSyncEnable',
          'bangumiTokenConfigured',
        },
      );
      expect(body['enableBangumiProxy'], false);
      expect(body['enableGitProxy'], false);
      expect(body['proxyEnable'], false);
      expect(body['forceAdBlocker'], false);
      expect(body['rulesMirror'], '');
      expect(body['ruleRepositoryUrl'], '');
      expect(body['proxyUrl'], '');
      expect(body['danmakuChConvert'], 0);
      expect(body['themeMode'], 'system');
      expect(body['themeColor'], 'default');
      expect(body['oledEnhance'], false);
      expect(body['useSystemFont'], false);
      expect(body['showRating'], true);
      expect(body['defaultStartupPage'], 'popular');
      expect(body['defaultCollectLayout'], 'list');
      expect(body['bangumiSyncEnable'], false);
      expect(body['bangumiTokenConfigured'], false);
      expect(body.containsKey('bangumiAccessToken'), isFalse);
    });

    test('PUT normalizes new settings and GET /api/theme reflects them',
        () async {
      final (status, body) = await _httpJson(base, 'PUT', '/api/settings', {
        'themeMode': 'dark',
        'themeColor': '#6750A4',
        'oledEnhance': true,
        'useSystemFont': true,
        'showRating': false,
        'defaultStartupPage': '/tab/timeline/',
        'defaultCollectLayout': 'cards',
        'danmakuChConvert': 2,
        'proxyUrl': '127.0.0.1:7890',
        'proxyEnable': true,
        'bangumiSyncEnable': true,
        'bangumiAccessToken': 'secret-token-123',
      });
      expect(status, 200);
      expect(body['themeMode'], 'dark');
      expect(body['themeColor'], 'ff6750a4');
      expect(body['oledEnhance'], true);
      expect(body['useSystemFont'], true);
      expect(body['showRating'], false);
      expect(body['defaultStartupPage'], 'timeline');
      expect(body['defaultCollectLayout'], 'grid');
      expect(body['danmakuChConvert'], 2);
      expect(body['proxyUrl'], '127.0.0.1:7890');
      expect(body['proxyEnable'], true);
      expect(body['bangumiSyncEnable'], true);
      expect(body['bangumiTokenConfigured'], true);
      expect(body.containsKey('bangumiAccessToken'), isFalse);
      expect(jsonEncode(body), isNot(contains('secret-token-123')));

      // 用户显式修改后进入 override 名单，桌面跟随不再覆盖。
      for (final key in [
        SettingsKeys.themeMode,
        SettingsKeys.themeColor,
        SettingsKeys.oledEnhance,
        SettingsKeys.useSystemFont,
        SettingsKeys.showRating,
        SettingsKeys.defaultStartupPage,
        SettingsKeys.defaultCollectLayout,
        SettingsKeys.danmakuChConvert,
        SettingsKeys.bangumiAccessToken,
      ]) {
        expect(GStorage.isUserOverridden(key), isTrue, reason: key.name);
      }

      final (themeStatus, theme) = await _httpJson(base, 'GET', '/api/theme');
      expect(themeStatus, 200);
      expect(theme.keys.toSet(), {
        'version',
        'themeMode',
        'themeColor',
        'oledEnhance',
        'useSystemFont',
        'primaryColor',
        'useDynamicColor',
        'schemes',
        'typography',
      });
      expect(theme['version'], 2);
      expect(theme['themeMode'], 'dark');
      expect(theme['themeColor'], 'ff6750a4');
      expect(theme['oledEnhance'], true);
      expect(theme['useSystemFont'], true);
      expect(theme['primaryColor'], '#6750A4');
      final schemes = theme['schemes'] as Map<String, dynamic>;
      final dark = schemes['dark'] as Map<String, dynamic>;
      final light = schemes['light'] as Map<String, dynamic>;
      expect(dark['surface'], '#000000');
      expect(dark['onSurface'], '#FFFFFF');
      expect(dark['scaffoldBackground'], '#000000');
      expect(light['surface'], isNot('#000000'));
      expect(theme['typography'], isA<Map<String, dynamic>>());
    });

    test('PUT clears bangumi token on empty string', () async {
      final (status, body) = await _httpJson(
          base, 'PUT', '/api/settings', {'bangumiAccessToken': ''});
      expect(status, 200);
      expect(body['bangumiTokenConfigured'], false);
      expect(body.containsKey('bangumiAccessToken'), isFalse);
    });

    test('PUT accepts empty proxyUrl and resets theme settings to defaults',
        () async {
      final (s1, b1) = await _httpJson(base, 'PUT', '/api/settings', {
        'proxyUrl': 'http://127.0.0.1:7890',
        'themeColor': 'default',
        'themeMode': 'system',
        'defaultStartupPage': 'my',
        'defaultCollectLayout': 'list',
        'danmakuChConvert': 0,
        'oledEnhance': false,
        'useSystemFont': false,
      });
      expect(s1, 200);
      expect(b1['proxyUrl'], 'http://127.0.0.1:7890');
      expect(b1['themeColor'], 'default');
      expect(b1['themeMode'], 'system');
      expect(b1['defaultStartupPage'], 'my');
      expect(b1['defaultCollectLayout'], 'list');
      expect(b1['danmakuChConvert'], 0);
      expect(b1['oledEnhance'], false);
      expect(b1['useSystemFont'], false);

      final (s2, b2) =
          await _httpJson(base, 'PUT', '/api/settings', {'proxyUrl': ''});
      expect(s2, 200);
      expect(b2['proxyUrl'], '');

      final (themeStatus, theme) = await _httpJson(base, 'GET', '/api/theme');
      expect(themeStatus, 200);
      expect(theme['themeMode'], 'system');
      expect(theme['themeColor'], 'default');
      expect(theme['primaryColor'], '#4CAF50');
      expect(theme['oledEnhance'], false);
      expect(theme['useSystemFont'], false);
      final dark = (theme['schemes'] as Map)['dark'] as Map;
      expect(dark['surface'], isNot('#000000'));
    });

    test('PUT validates values with 400 and writes nothing on failure',
        () async {
      final before = (await _httpJson(base, 'GET', '/api/settings')).$2;
      final invalidBodies = <Map<String, dynamic>>[
        {'themeMode': 'auto'},
        {'themeMode': 1},
        {'themeColor': 'not-a-color'},
        {'themeColor': '#12345'},
        {'themeColor': 123},
        {'proxyUrl': 'not a proxy'},
        {'proxyUrl': 8080},
        {'danmakuChConvert': 3},
        {'danmakuChConvert': -1},
        {'danmakuChConvert': '1'},
        {'defaultStartupPage': 'bangumi'},
        {'defaultStartupPage': 1},
        {'defaultCollectLayout': 'masonry'},
        {'defaultCollectLayout': 1},
        {'showRating': 'yes'},
        {'oledEnhance': 1},
        {'bangumiAccessToken': 123},
        {'rulesMirror': 'invalid-mirror'},
        {'ruleRepositoryUrl': 'ftp://example.com/rules/'},
        {},
        {'bangumiTokenConfigured': true},
        {'unknownKey': 1},
      ];
      for (final payload in invalidBodies) {
        final (status, body) =
            await _httpJson(base, 'PUT', '/api/settings', payload);
        expect(status, 400, reason: jsonEncode(payload));
        expect(body['error'], isNotNull, reason: jsonEncode(payload));
        expect(body['message'], isNotNull, reason: jsonEncode(payload));
      }
      // 混合合法与非法键时也不能部分写入。
      final (mixedStatus, mixedBody) =
          await _httpJson(base, 'PUT', '/api/settings', {
        'themeMode': 'light',
        'themeColor': 'nope',
      });
      expect(mixedStatus, 400);
      expect(mixedBody['error'], 'invalid_params');
      final after = (await _httpJson(base, 'GET', '/api/settings')).$2;
      expect(after['themeMode'], before['themeMode']);
      expect(after['themeColor'], before['themeColor']);
    });

    test('rulesMirror keeps enableGitProxy compatibility', () async {
      final (s1, b1) = await _httpJson(
          base, 'PUT', '/api/settings', {'rulesMirror': 'gitcode'});
      expect(s1, 200);
      expect(b1['rulesMirror'], 'gitcode');
      expect(b1['enableGitProxy'], true);

      final (s2, b2) = await _httpJson(
          base, 'PUT', '/api/settings', {'rulesMirror': 'direct'});
      expect(s2, 200);
      expect(b2['rulesMirror'], 'direct');
      expect(b2['enableGitProxy'], false);

      final (s3, b3) = await _httpJson(base, 'PUT', '/api/settings',
          {'ruleRepositoryUrl': 'https://example.com/rules/'});
      expect(s3, 200);
      expect(b3['ruleRepositoryUrl'], 'https://example.com/rules/');
    });

    test('GET normalizes raw desktop values (importer/follow path)', () async {
      await GStorage.putSetting(
          SettingsKeys.defaultStartupPage, '/tab/collect/');
      await GStorage.putSetting(SettingsKeys.defaultCollectLayout, 'cards');
      await GStorage.putSetting(SettingsKeys.themeColor, '#009688');
      await GStorage.putSetting(SettingsKeys.themeMode, 'light');
      await GStorage.putSetting(SettingsKeys.danmakuChConvert, 1);
      final (status, body) = await _httpJson(base, 'GET', '/api/settings');
      expect(status, 200);
      expect(body['defaultStartupPage'], 'collect');
      expect(body['defaultCollectLayout'], 'grid');
      expect(body['themeColor'], 'ff009688');
      expect(body['themeMode'], 'light');
      expect(body['danmakuChConvert'], 1);
    });

    test('GET/DELETE /api/logs manage the in-memory log buffer', () async {
      final (s1, l1) = await _httpJson(base, 'GET', '/api/logs');
      expect(s1, 200);
      final items = l1['items'] as List;
      expect(l1['count'], items.length);
      expect(items.length, lessThanOrEqualTo(200));

      final (s2, l2) = await _httpJson(base, 'DELETE', '/api/logs');
      expect(s2, 200);
      expect(l2, {'ok': true});

      final (s3, l3) = await _httpJson(base, 'GET', '/api/logs');
      expect(s3, 200);
      final remaining = l3['items'] as List;
      expect(l3['count'], remaining.length);
      // 清空后只可能剩下 DELETE 自身的访问日志（或清文件失败的告警）。
      expect(remaining.length, lessThanOrEqualTo(2));
      for (final line in remaining) {
        expect(
          line.toString().contains('DELETE /api/logs') ||
              line.toString().contains('failed to truncate log file'),
          isTrue,
          reason: '$line',
        );
      }
    });
  });
}

/// flutter_test 默认把 HttpClient 换成 mock（避免 widget 测试访问外网）；
/// 本地 API 测试需要真实 loopback 连接，这里用空 HttpOverrides 还原真实实现。
class _RealHttpOverrides extends HttpOverrides {}

Future<(int, Map<String, dynamic>)> _httpJson(
  String base,
  String method,
  String path, [
  Object? body,
]) {
  return HttpOverrides.runWithHttpOverrides(() async {
    final client = HttpClient();
    try {
      final request = await client.openUrl(method, Uri.parse('$base$path'));
      if (body != null) {
        request.headers.contentType = ContentType.json;
        request.write(jsonEncode(body));
      }
      final response = await request.close();
      final text = await response.transform(utf8.decoder).join();
      return (response.statusCode, jsonDecode(text) as Map<String, dynamic>);
    } finally {
      client.close(force: true);
    }
  }, _RealHttpOverrides());
}
