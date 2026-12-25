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

### 2. 弹弹play / Kazumi 镜像凭证支持运行时环境变量

`lib/utils/dandan_credentials.dart`、`lib/utils/bangumi_mirror_credentials.dart` 改为运行时优先读取环境变量，未设置时回退到编译期 `--dart-define`：

- `DANDANAPI_APPID` / `DANDANAPI_KEY`（弹弹play）
- `KAZUMI_APPID` / `KAZUMI_KEY`（Kazumi Bangumi 镜像，可选）

这样容器部署时在 compose env 注入即可，无需把密钥打进镜像；更换凭证只需改 `.env` 并重启容器。

### 3. Bangumi 数据源适配（部署网络访问 api.bgm.tv 不稳定）

部署机（新加坡）访问 `api.bgm.tv` 经常超时/504，而 `next.bgm.tv` 和 `api.kazumi.fyi` 的公开端点稳定。`lib/bangumi_service.dart` 做了以下适配：

- 搜索改走 `next.bgm.tv/p1/search/subjects`；标签、排名、评分、排序由 next 过滤，日期/星期/评分小数在返回后做精确过滤（next 搜索不支持这些过滤项）。需要后过滤时服务端最多翻 8 页（约 160 条）凑够一页，并通过 `hasMore` 让前端继续翻页。
- 角色、关联作品、角色详情、分集、分集评论改用 next 对应端点：
  - `/p1/subjects/{id}/characters`、`/p1/subjects/{id}/relations`、`/p1/characters/{id}`
  - `/p1/subjects/{id}/episodes`、`/p1/episodes/{id}/comments`
- 首页热门标签模式、往季时间表优先走 `api.kazumi.fyi` 的公开端点（不要求签名），失败时再回退官方端点。
- `_mapItem` 兼容 next 的 `metaTags`、`nameCN`，并从 `info` 解析放送日期；`character` 兼容 next 的 `infobox.values`。
- 搜索失败时会回退到官方 `api.bgm.tv/v0/search/subjects`（支持完整过滤，但本网络下较慢）。
- 已知限制：next 搜索的日期/星期/评分小数过滤是在服务端后过滤，分页 offset 以实际消耗的上游条数计；极端过滤条件（如很窄的日期区间）可能一页内匹配很少，需要继续翻页。

### 4. 手动构建镜像 workflow

`.github/workflows/build-image.yml`（`workflow_dispatch`）：构建 linux/amd64 镜像并推送到 `ghcr.io/<owner>/kazumiweb`。凭证走运行时环境变量，构建时不需要 secrets。

## 部署

目标：`huhawei-sg` 的 `/opt/kazumiweb`，通过 Cloudflare Tunnel 暴露为 `https://kazumi.818999.xyz`。部署文件在服务器 `/opt/kazumiweb/`（`docker-compose.yml` + `.env` + `data/`），不在本仓库。

## 排错

- 弹幕接口 403 / `X-Error-Message: Invalid AppId`：AppId 或 AppSecret 无效（或应用未通过审核/已下线）。到 [弹弹play DevCenter](https://dev.dandanplay.com) 确认应用状态与 AppId / AppSecret 后，更新 `.env` 并重启容器。
- 上游 README 的「跟随上游同步」原则仍适用；本 fork 的改动集中在弹幕模块、凭证注入和 Bangumi 数据源适配。
