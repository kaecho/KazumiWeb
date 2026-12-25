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


### 5. Web 播放页：Kazumi 官方播放页 1:1 复刻

把 `/play` 从「浏览器原生 `<video controls>` + 普通右侧栏」重做为 Kazumi 官方 App 播放页样式（参考截图）：

- `web/player.js` 重写为 `PlayerPage` 实例 + `DanmakuLayer`：
  - 自绘顶栏/底栏/进度条/弹幕输入/倍速/画面比例/选集面板/全屏；4s 自动隐藏、悬停保持、HUD。
  - 鼠标/触摸手势（单击/双击/长按 2x/横滑快进/左半亮度/右半音量/滚轮音量）、官方默认快捷键。
  - 右侧 overlay 侧栏（横屏/桌面）或下方常显面板（竖屏）：ConnectedTabs 选集/评论、线路选择、网格/列表、>50 集分段条、定位、下载提示、评论卡片与分集选择、回复展开、最新/最早排序。
  - 弹幕：滚动/顶部/底部、彩色/描边/字号/透明度/显示区域/行间距、跟随倍速、时间偏移、屏蔽关键词/正则、本地回显发送、源切换、设置 sheet。
  - 续播、自动下一集、进度上报、收藏、播放信息/日志、截图（canvas 抓帧）、浏览器 PiP、全屏、重新解析。
- `web/styles.css` 新增 `.kp-*` 播放页样式（约 500 行）与 `html.player-mode` 布局覆盖；不改 `/episodes`、详情页既有规则。
- `web/app.js`：`dispatch()` 改调 `disposePlayerSession()` 并移除 `player-mode`；`openSheet`/`openMenu` 支持 `__close` 与 Escape，避免路由切换时监听泄漏；`playEpisodeParams` 增加 `series`/`epname`；`loadRoadsAndHistory` 返回 `history`。
- 保持现有 `/api/*` 契约不变；服务端未新增接口。

**Web 版限制**：内核为 HTML5 `<video>` + `hls.js`（非 libmpv）；超分辨率不可用（保留入口说明）；系统亮度用画面 CSS 调光；桌面 PiP 用浏览器 PiP；截图直接下载（无候选图库）；离线缓存/一起看/远程投屏/外部播放/定时关闭/面板锁定未提供；弹幕发送为本地回显；iOS 全屏为 CSS 伪全屏。

**部署注意**：服务器 `/opt/kazumiweb/docker-compose.yml` 增加 `./web:/app/web:ro`，前端改完只需同步 `web/`，无需重建镜像；镜像内置的旧前端保留用于回滚。

## 部署

目标：`huhawei-sg` 的 `/opt/kazumiweb`，通过 Cloudflare Tunnel 暴露为 `https://kazumi.818999.xyz`。部署文件在服务器 `/opt/kazumiweb/`（`docker-compose.yml` + `.env` + `data/`），不在本仓库。

## 排错

- 弹幕接口 403 / `X-Error-Message: Invalid AppId`：AppId 或 AppSecret 无效（或应用未通过审核/已下线）。到 [弹弹play DevCenter](https://dev.dandanplay.com) 确认应用状态与 AppId / AppSecret 后，更新 `.env` 并重启容器。
- 上游 README 的「跟随上游同步」原则仍适用；本 fork 的改动集中在弹幕模块、凭证注入和 Bangumi 数据源适配。
