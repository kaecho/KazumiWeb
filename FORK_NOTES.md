# Fork notes

本仓库是 [0Chencc/KazumiWeb](https://github.com/0Chencc/KazumiWeb) 的个人 fork（`kaecho/KazumiWeb`），用于部署到 `https://kazumi.818999.xyz`。

## 相对上游的改动

### 1. 同步上游弹幕模块到 Kazumi v2.3.9

- `lib/request/apis/danmaku_api.dart`：手动检索改用 `/api/v2/search/episodes?anime=...&v2=true`，避开旧 `/api/v2/search/anime` 的 25 条结果上限；拉取弹幕时带 `chConvert`。
- `lib/modules/danmaku/danmaku_search_response.dart`：切换为新响应模型（`animes` + `hasMore`）。
- `lib/modules/danmaku/danmaku_ch_convert.dart`：新增简繁转换枚举。
- `lib/request/config/api_endpoints.dart`：`dandanAPISearch` → `dandanAPISearchEpisodes`。
- `lib/services/storage/storage.dart`：新增 `danmakuChConvert` 设置项（默认 0，不转换）。
- `lib/server.dart`：`/api/danmaku/search` 改用 `searchAnimes`，返回 `hasMore`。
- `web/player.js`：弹幕源检索去掉旧 `episodeCount` 字段，展示 `hasMore` 提示。
- 移除不再使用的 `lib/utils/string_similarity.dart`。

### 2. 凭证支持运行时环境变量

`lib/utils/dandan_credentials.dart`、`lib/utils/bangumi_mirror_credentials.dart` 改为运行时优先读取环境变量，未设置时回退到编译期 `--dart-define`：

- `DANDANAPI_APPID` / `DANDANAPI_KEY`（弹弹play）
- `KAZUMI_APPID` / `KAZUMI_KEY`（Kazumi Bangumi 镜像，可选）

这样容器部署时在 compose env 注入即可，无需把密钥打进镜像；更换凭证只需改 `.env` 并重启容器。

### 3. 手动构建镜像 workflow

`.github/workflows/build-image.yml`（`workflow_dispatch`）：构建 linux/amd64 镜像并推送到 `ghcr.io/<owner>/kazumiweb`。凭证走运行时环境变量，构建时不需要 secrets。

## 部署

目标：`huhawei-sg` 的 `/opt/kazumiweb`，通过 Cloudflare Tunnel 暴露为 `https://kazumi.818999.xyz`（部署文件在服务器上，不在本仓库）。

## 排错

- 弹幕接口 403 / `X-Error-Message: Invalid AppId`：AppId 或 AppSecret 无效（或应用未通过审核/已下线）。到 [弹弹play DevCenter](https://dev.dandanplay.com) 确认应用状态与 AppId / AppSecret 后，更新 `.env` 并重启容器。
- 上游 README 的「跟随上游同步」原则仍适用；本 fork 的改动集中在弹幕模块与凭证注入。
