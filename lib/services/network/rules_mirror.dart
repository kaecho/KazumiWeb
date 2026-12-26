import 'package:kazumi_web/services/storage/storage.dart';

/// 官方规则仓库的下载镜像。
///
/// 自定义仓库不套用镜像：用户填写的地址本身就是可访问的入口。
enum RulesMirror {
  ghProxy,
  ghfast,
  gitcode,
  direct;

  static RulesMirror get current {
    final stored = GStorage.getSetting(SettingsKeys.rulesMirror);
    final parsed = values.asNameMap()[stored];
    if (parsed != null) return parsed;
    // 兼容旧版布尔开关（此前开启时走 GitCode）。
    return GStorage.getSetting(SettingsKeys.enableGitProxy)
        ? gitcode
        : direct;
  }

  String get label => switch (this) {
        ghProxy => 'gh-proxy',
        ghfast => 'ghfast',
        gitcode => 'GitCode',
        direct => '直连',
      };

  String get description => switch (this) {
        ghProxy => '默认镜像',
        ghfast => '备用镜像',
        gitcode => '国内镜像',
        direct => '访问 GitHub',
      };
}
