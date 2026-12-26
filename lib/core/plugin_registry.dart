import 'dart:convert';
import 'dart:io';

import 'package:path/path.dart' as p;

import 'package:kazumi_web/plugins/plugins.dart';
import 'package:kazumi_web/request/config/api_endpoints.dart';
import 'package:kazumi_web/request/config/rules_repository_config.dart';
import 'package:kazumi_web/request/core/dio_factory.dart';
import 'package:kazumi_web/services/logging/logger.dart';
import 'package:kazumi_web/services/network/rules_mirror.dart';
import 'package:kazumi_web/services/storage/storage.dart';

/// 规则注册表：加载/保存本地规则，并从 KazumiRules 仓库安装。
///
/// 存储格式与桌面端 Kazumi 一致（`plugins/v2/plugins.json`，内容为规则
/// JSON 数组），装过 Kazumi 的用户可以直接把桌面端的规则文件拷过来用。
class PluginRegistry {
  PluginRegistry();

  final List<Plugin> plugins = [];
  File? _storeFile;

  Future<void> init(String dataDir) async {
    final dir = Directory(p.join(dataDir, 'plugins', 'v2'));
    if (!await dir.exists()) {
      await dir.create(recursive: true);
    }
    _storeFile = File(p.join(dir.path, 'plugins.json'));
    await _load();
  }

  Future<void> _load() async {
    plugins.clear();
    final file = _storeFile;
    if (file == null || !await file.exists()) {
      KazumiLogger().i('PluginRegistry: no local rules yet');
      return;
    }
    try {
      final raw = jsonDecode(await file.readAsString());
      if (raw is List) {
        for (final item in raw) {
          if (item is Map) {
            plugins.add(Plugin.fromJson(Map<String, dynamic>.from(item)));
          }
        }
      }
      KazumiLogger().i('PluginRegistry: loaded ${plugins.length} rules');
    } catch (e) {
      KazumiLogger().e('PluginRegistry: failed to load rules', error: e);
    }
  }

  Future<void> save() async {
    final file = _storeFile;
    if (file == null) return;
    final data = plugins.map((plugin) => plugin.toJson()).toList();
    await file.writeAsString(const JsonEncoder.withIndent('  ').convert(data));
  }

  Plugin? find(String name) {
    for (final plugin in plugins) {
      if (plugin.name == name) return plugin;
    }
    return null;
  }

  /// 空字符串代表官方仓库。
  String get ruleRepository =>
      GStorage.getSetting(SettingsKeys.ruleRepositoryUrl);

  /// 切换规则仓库；返回是否发生变化。格式错误时抛出 [FormatException]。
  Future<bool> setRuleRepository(String input) async {
    final repository = RulesRepositoryConfig.normalizeForStorage(input);
    if (repository == ruleRepository) return false;
    await GStorage.putSetting(SettingsKeys.ruleRepositoryUrl, repository);
    KazumiLogger().i(
        'PluginRegistry: rule repository -> ${repository.isEmpty ? 'official' : repository}');
    return true;
  }

  Uri _applyMirror(Uri uri) {
    // 只对官方仓库套用镜像；自定义仓库与其它地址一律直连。
    if (!uri.toString().startsWith(ApiEndpoints.pluginShop)) return uri;
    final mirror = RulesMirror.current;
    final suffix = uri.toString().substring(ApiEndpoints.pluginShop.length);
    return switch (mirror) {
      RulesMirror.direct => uri,
      RulesMirror.ghProxy =>
        Uri.parse(ApiEndpoints.ghProxyMirror + uri.toString()),
      RulesMirror.ghfast =>
        Uri.parse(ApiEndpoints.ghfastMirror + uri.toString()),
      RulesMirror.gitcode =>
        Uri.parse(ApiEndpoints.gitcodeMirror + suffix),
    };
  }

  Uri catalogUri() =>
      _applyMirror(RulesRepositoryConfig.catalogUri(ruleRepository));

  Uri ruleUri(String name) =>
      _applyMirror(RulesRepositoryConfig.ruleUri(ruleRepository, name));

  /// 规则仓库目录（index.json），返回原始条目列表。
  ///
  /// 损坏条目会被跳过；如果整个目录没有任何有效条目则视为错误。
  Future<List<Map<String, dynamic>>> fetchCatalog() async {
    final response =
        await DioFactory.rulesRepoDio.get<String>(catalogUri().toString());
    final raw = jsonDecode(response.data ?? '[]');
    if (raw is! List) {
      throw const FormatException('rule catalog root must be a JSON array');
    }
    final items = <Map<String, dynamic>>[];
    for (final item in raw) {
      if (item is! Map) continue;
      final map = Map<String, dynamic>.from(item);
      if (map['name'] is String &&
          (map['name'] as String).trim().isNotEmpty &&
          map['version'] != null) {
        items.add(map);
      }
    }
    if (raw.isNotEmpty && items.isEmpty) {
      throw const FormatException('rule catalog contains no valid items');
    }
    return items;
  }

  /// 从规则仓库安装（或更新）一条规则。
  Future<Plugin> installFromShop(String name) async {
    final response =
        await DioFactory.rulesRepoDio.get<String>(ruleUri(name).toString());
    final raw = jsonDecode(response.data ?? '{}');
    if (raw is! Map) {
      throw FormatException('rule $name must be a JSON object');
    }
    final plugin = Plugin.fromJson(Map<String, dynamic>.from(raw));
    _ensureCompatible(plugin);
    plugins.removeWhere((existing) => existing.name == plugin.name);
    plugins.add(plugin);
    await save();
    KazumiLogger().i('PluginRegistry: installed rule ${plugin.name}');
    return plugin;
  }

  Future<bool> remove(String name) async {
    final before = plugins.length;
    plugins.removeWhere((plugin) => plugin.name == name);
    if (plugins.length == before) return false;
    await save();
    return true;
  }

  /// 导入一条规则（JSON 对象，来源：用户粘贴或自定义 URL）。
  /// 同名规则覆盖。
  Future<Plugin> importRaw(Map<String, dynamic> json) async {
    final plugin = Plugin.fromJson(json);
    if (plugin.name.isEmpty) {
      throw const FormatException('规则缺少 name 字段');
    }
    _ensureCompatible(plugin);
    plugins.removeWhere((existing) => existing.name == plugin.name);
    plugins.add(plugin);
    await save();
    KazumiLogger().i('PluginRegistry: imported rule ${plugin.name}');
    return plugin;
  }

  void _ensureCompatible(Plugin plugin) {
    if (plugin.requiresNewerClient) {
      throw FormatException(
          '规则 ${plugin.name} 需要更高的客户端版本（API ${plugin.api} > ${ApiEndpoints.apiLevel}）');
    }
  }

  /// 从任意 URL 拉取并导入规则 JSON。
  Future<Plugin> importFromUrl(String url) async {
    final response = await DioFactory.rulesRepoDio.get<String>(url);
    final raw = jsonDecode(response.data ?? '{}');
    if (raw is! Map) {
      throw const FormatException('该地址返回的不是规则 JSON 对象');
    }
    return importRaw(Map<String, dynamic>.from(raw));
  }
}
