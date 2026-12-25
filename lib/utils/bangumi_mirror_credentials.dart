// Bangumi mirror API credentials for the search signature flow.
//
// 编译时可通过 --dart-define=KAZUMI_APPID / KAZUMI_KEY 注入（与上游一致）；
// 运行时环境变量优先，便于容器部署时注入/轮换，无需打进镜像。
import 'dart:io';

const String _compiledAppId = String.fromEnvironment('KAZUMI_APPID');
const String _compiledKey = String.fromEnvironment('KAZUMI_KEY');

String _envOr(String name, String fallback) {
  final value = Platform.environment[name];
  return (value == null || value.isEmpty) ? fallback : value;
}

final Map<String, String> bangumiMirrorCredentials = {
  'id': _envOr('KAZUMI_APPID', _compiledAppId),
  'value': _envOr('KAZUMI_KEY', _compiledKey),
};
