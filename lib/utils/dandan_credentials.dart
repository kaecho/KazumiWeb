// DanDanPlay API credentials for the client signature flow.
//
// 编译时可通过 --dart-define=DANDANAPI_APPID / DANDANAPI_KEY 注入（与上游一致）；
// 运行时环境变量优先，便于容器部署时通过 compose env 注入/轮换凭证，
// 无需把 AppSecret 打进镜像。修改环境变量后重启进程生效。
import 'dart:io';

const String _compiledAppId = String.fromEnvironment('DANDANAPI_APPID');
const String _compiledKey = String.fromEnvironment('DANDANAPI_KEY');

String _envOr(String name, String fallback) {
  final value = Platform.environment[name];
  return (value == null || value.isEmpty) ? fallback : value;
}

final Map<String, String> dandanCredentials = {
  'id': _envOr('DANDANAPI_APPID', _compiledAppId),
  'value': _envOr('DANDANAPI_KEY', _compiledKey),
};
