# Fork notes

本仓库项目地址：[kaecho/KazumiWeb](https://github.com/kaecho/KazumiWeb)（fork 自 [0Chencc/KazumiWeb](https://github.com/0Chencc/KazumiWeb)），用于部署到 `https://kazumi.818999.xyz`。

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

### 6. 同步上游 Kazumi v2.4.0–v2.5.1 的 Web 相关改动

上游在 2026-10-14（v2.3.9）之后到 2026-12-25 的改动中，桌面端专属的下载、同步、投屏、系统托盘、更新器、Anime4K、WebDAV、一起看等没有搬；与 Web 版直接相关的部分已经同步：

- **规则 API level 10**：`apiLevel` 从 8 升到 10；补齐 v2.3.9 的 API 规则 `sourceTemplate`（详情页地址模板）和验证码收割结果解析接口；`RuleEngine` 在 XPath 搜索返回 403/429/503 验证页时直接识别为 `CaptchaRequiredException`。
- **验证码流程**：同步上游的验证码收尾逻辑（收割页面 HTML、保存 Cookie 与 WebView User-Agent、取消/成功竞态处理），后续规则请求使用验证时的 User-Agent，避免清除 Cookie 后仍被判定为挑战页。Web 端目前仍会在验证后重新检索一次，结果解析接口已具备但未改变 UI 流程。
- **自定义规则仓库**：新增 `RulesRepositoryConfig` 与 `/api/settings` 的 `ruleRepositoryUrl`，支持填写任意以 `/` 或 `index.json` 结尾的 HTTP(S) 仓库；规则仓库页可查看/修改当前仓库，且仍保留“只添加信任仓库”的提示。
- **规则仓库镜像可选**：新增 `RulesMirror` 与 `/api/settings` 的 `rulesMirror`，支持 `直连 / gh-proxy / ghfast / GitCode`；镜像只作用于官方仓库，自定义仓库始终直连。旧的 `enableGitProxy` 布尔开关继续兼容，默认回退为 GitCode。
- **规则目录健壮性**：跳过损坏的目录条目；安装/导入时拒绝 `api` 高于客户端 API level 的规则。
- **Linux WebView 迁移**：`desktop_webview_window` → `webkit_webview`，修复无头 Linux 下懒加载播放器不触发的问题；Linux/macOS/Windows 统一嗅探 `fetch`/XHR 返回的 m3u8，并记录请求方法。
- **POST m3u8**：当播放列表来自非 GET 请求时，把已绝对化 URI 的 m3u8 写入临时文件；server 读到后存入代理会话并直接提供给浏览器，解决无法用 URL 重放请求的问题。
- **M3U8 fMP4 / 字节范围 / 分离音轨**：同步 `M3u8Parser` 的 `EXT-X-MAP`、`EXT-X-BYTERANGE`、`EXT-X-MEDIA` 解析；Web 代理重写时保留初始化段、字节范围与分离音轨 URI，并透传浏览器 Range 请求。
- **集数 URL**：保留路径尾斜杠用于实际请求，新增 `episodeUrlKey` 用于身份比较，避免同一集因尾斜杠产生两个 key。
- **播放器**：新增「编辑弹幕时暂停」设置（移动端默认开启、桌面端默认关闭），聚焦弹幕输入框时暂停、失焦/发送后恢复；播放页其余选集/评论/进度预览布局已在前一版本对齐。
- **我的页**：新增「近 7 天观看」柱状图；`LibraryStore` 为每条观看进度记录 `updatedAt`，旧数据没有该字段时跳过。
- **版本**：`pubspec.yaml` 与 `/api/about` 升到 `0.3.0`。

**未搬运**：Bangumi 个人评分/收藏同步重做（需要账号级兴趣存储与 ECH 网络层）、WebDAV 多认证头、规则页/同步设置页的 M3 Expressive 重设计、下载 fMP4、Anime4K、投屏、一起看、系统托盘、自动更新、深链。Web 版没有对应后端或内核，保留为已知差异。

### 7. 镜像搜索与图片加载优化（2026-12-26）

- **镜像搜索**：配置 `KAZUMI_APPID` / `KAZUMI_KEY` 后，`/api/bangumi/search` 支持按官方签名（`X-AppId` / `X-Timestamp` / `X-Signature`）调用 `api.kazumi.fyi/v0/search/subjects`。实测镜像搜索索引对关键词返回结果较少（如“孤独摇滚”5 条，next 为 19 条），且会忽略标签/日期/星期/评分等筛选；因此默认仍以 next 为主：开启「Bangumi 镜像」且无显式筛选时优先镜像，next 失败或为空时用镜像兜底，显式筛选继续走 next 后过滤。
- **图片分辨率**：Bangumi 的 `images.large` 是原图，但不是所有条目都有高分辨率（老条目本身只有 480px 左右）。Web 端卡片改为按显示尺寸请求 Bangumi 官方缩放端点 `/r/<width>/`，通过 `srcset` 提供 200/400/600/800w，详情页和角色图保留原图；wsrv.nl 镜像同时转 WebP 压缩。
- **图片加载体验**：对应上游 `NetworkImgLayer` 的占位/淡入：`loading=lazy`、`decoding=async`、首屏前 6 张 `eager`、 shimmer 占位、加载完成淡入；wsrv.nl 失败时自动回退直连图片，再失败保留占位背景。
- **首页信息流**：沿用上游 PopularPage 的“距离底部约 200px 加载下一页”策略（Web 设为 320px 提前量），翻页按上游消耗条数推进 offset、按 id 去重；首屏未填满时主动续拉一页。
- **版本**：`pubspec.yaml` 与 `/api/about` 升到 `0.3.1`。

### 8. DM84/hhplayer 解析、代理 gzip m3u8 与 WebView 定时回收（2026-12-27）

- **DM84 超时修复**：DM84 的播放页内嵌 `hhjx.hhplayer.com` iframe（ArtPlayer + hls.js），先 `POST /api/parse` 取 m3u8 再交给 hls.js。WebKitGTK 下 hls.js 启动后 WebKitWebProcess 会挂起/崩溃（本机 2.54 实测 SIGABRT，服务器 2.52 为超时），原脚本只嗅探 m3u8 XHR，等不到结果。`lib/webview/video/impl/video_webview_linux_impl.dart` 的 `blobScript` 增加 JSON 响应嗅探：从 JSON 中提取 m3u8/mp4 URL 立即回传 `playlistMessage`，并阻断该响应，阻止页面继续启动 hls.js；同时加固 fetch/XHR 嗅探（`arraybuffer` 解码、优先 `responseURL`、XHR `readystatechange` 阶段阻断后续处理器）。
- **代理 gzip m3u8**：DM84 上游对 m3u8 返回 `content-encoding: gzip`，而代理为透传 Range 关闭了 `autoUncompress`，原逻辑把压缩字节按 UTF-8 解码成乱码。`lib/proxy/video_proxy_handler.dart` 现在显式请求 `Accept-Encoding: identity`，并对 m3u8 路径保留 gzip/deflate 兜底解压；新增 `test/video_proxy_gzip_test.dart` 回归。
- **WebView 定时回收与崩溃恢复**：`VideoWebviewController` 新增 `onProcessTerminated` 广播流；`WebViewVideoSourceService` 改为懒创建 + 三种回收策略（默认空闲 5 分钟 / 20 次解析 / 存活 6 小时，可用 `KAZUMI_WEB_WEBVIEW_IDLE_RECYCLE_SECONDS`、`KAZUMI_WEB_WEBVIEW_MAX_RESOLVES`、`KAZUMI_WEB_WEBVIEW_MAX_AGE_SECONDS` 覆盖，非正值禁用对应策略），解析中进程终止会立即以 `VideoSourceNotFoundException('WebView process terminated')` 失败并回收，空闲崩溃也立即回收，下次解析重建；`webview.onLog` 接入 `KazumiLogger().d('WebView: ...')`。Linux impl 通过 `setOnWebProcessTerminatedCallback` 上报终止事件。新增 `test/webview_recycle_test.dart`（13 个用例）。
- **DM84 时长变短修复**：DM84 的 m3u8 每 ~20s 就插一个 `#EXT-X-DISCONTINUITY`，整集被切成 68 个小组，没有占主导的“正片组”。`M3u8AdFilter` 原先把最长组当正片、其余当广告，删掉 263/442 个分片，29:28 的剧集在播放器里只剩 11:53。现在过滤器要求最长组至少占总时长 50% 才启用去广告，并限制单次最多删 35% 时长；经典“长正片组 + 短广告组”仍会过滤。新增 `test/m3u8_ad_filter_test.dart`（4 个用例）。
- **版本**：`pubspec.yaml` 与 `/api/about` 升到 `0.3.3`。

### 9. 播放卡顿治理：HLS 分片预取/缓存、TS 合并与代理健壮性（2026-12-28）

- **现象**：DM84《灵笼 第二季》播放持续卡顿。服务器 CPU/内存/上游代理均正常；HLS.js 默认逐片顺序请求，每片约 0.7~2MB。
- **定位**：客户端到 Cloudflare 的短响应存在明显固定开销。本机直连 Cloudflare 测速：0.5MB 3.37s、1MB 3.74s、2MB 4.08s、5MB 5.83s、10MB 6.22s；即 1MB 和 4MB 耗时接近。HLS.js 逐片顺序请求时，每片都要重新付这笔开销，缓冲被吃空。服务端上游并不慢：服务器 localhost 代理 1.4~1.6MB/s，上游直连 0.5~0.9MB/s；问题主要在客户端↔Cloudflare 路径 + 小响应固定开销，叠加 HLS.js 顺序请求。
- **0.3.4 服务端预取/缓存**：新增 `lib/proxy/hls_segment_cache.dart`。收到 media playlist 预取前 2 片；请求第 i 片时后台预取 i+1..i+2；命中缓存直接返回并支持 `Range: bytes=0-`；48MB 全局上限、每 session 16 片、TTL 180s、并发 2；环境变量 `KAZUMI_WEB_SEGMENT_PREFETCH_AHEAD` / `CACHE_MB` / `CACHE_PER_SESSION` / `CACHE_TTL_SECONDS` / `PREFETCH_CONCURRENCY` 可调。实测缓存命中 18/20，但客户端仍每片 2~3s，卡顿未根治。
- **0.3.5 TS 分片合并**：新增 `lib/proxy/hls_segment_coalescer.dart`，把连续 TS 分片合并成约 8s 的虚拟分片（默认最多 3 片/组、不跨 `#EXT-X-DISCONTINUITY`、仅无 KEY/MAP/BYTERANGE 的普通 TS；fMP4/加密/字节范围自动回退逐片）。`/proxy/<token>/~vN` 按序拼接原始分片（优先命中缓存/预取，支持 Range）；`KAZUMI_WEB_SEGMENT_COALESCE_SECONDS` 可调/关闭。DM84 请求数：线路1 442→200，线路2 621→332；每次响应约 2~3MB，固定开销被摊薄。
- **代理健壮性**：上游 m3u8 返回 403/404 HTML 或非 `#EXTM3U` 内容时，不再把 HTML 当播放列表解析成假 m3u8，改为透传上游状态/返回 502；cloudflared 测试切换为 `--protocol http2`（当前保留）。
- **验证**：公开播放页 DM84 线路2 第12集（51:01）80s：虚拟分片 7 次，平均 2.0MB / 1.9s（约 1.1MB/s），0 次 waiting/stalled，每 10s 进度稳定推进 10s；线路1 第1集 50s：0 次 waiting，8.1s 起播后稳定。服务端虚拟分片 v1 起命中缓存 0~2ms。`flutter analyze` 通过；`flutter test --exclude-tags network` → 43 passed, 1 skipped（新增 8 个缓存/合并用例）。
- **版本**：`pubspec.yaml` 与 `/api/about` 升到 `0.3.5`。

### 10. 修复 DM84 播放跳片与弹幕频繁重载（2026-12-29）

- **现象**：DM84 源播放时视频中间出现疑似缺失分片的跳变，弹幕也会清空后重新加载。
- **根因**：`web/player.js` 的 `attachAndWait()` 原逻辑为 `if (looksHls && !nativeHlsSupported(video))`，优先走浏览器原生 `<video>` HLS 而非 `hls.js`。现代 Chromium（及带 `ManagedMediaSource` 的 Safari）对 `canPlayType("application/vnd.apple.mpegurl")` 返回 `"maybe"`，导致 DM84 的多轨 MPEG-TS 流被交给 Chromium 内置 `ManifestDemuxer`（以 MSE `sequence` 模式喂入 `ChunkDemuxer`），产生缓冲空洞并触发内部 `kSeek` 跳过区间（实测 DM84 第 11 集 `28032_e4160531` 必现 `650.39→651.75` 与 `680.56→684.15` 两次跳片；生产日志单集 `2580.1s` 仅播了 `2423s`）。四组对照实验确认与分片合并和 `#EXT-X-DISCONTINUITY` 无关。每次 >1.2s 的跳变会触发 `DanmakuLayer.update()` 的 `resetToCurrent()` 清空屏幕弹幕并重载；此外 `seeked` 无条件 `clear()`、`resize()` 在尺寸未变时也会清空弹幕。
- **修复**（`web/player.js`）：
  - `attachAndWait()` 改为在 `Hls.isSupported()` 为真时优先使用 `hls.js`（并限制 `maxBufferLength: 30`、`maxMaxBufferLength: 60`、`backBufferLength: 30`，与服务端 `index+1` 预取缓存对齐），仅在不支持 MSE/MMS 或 `hls.min.js` 加载失败时回退原生 HLS；补充 `await ensureHlsLoaded()` 后的生命周期守卫。
  - `DanmakuLayer.resize()` 在 `(cssWidth, cssHeight, dpr)` 未变化时直接返回。
  - `DanmakuLayer.update()` 的前向跳变阈值按 `playbackRate` 缩放（`Math.max(1.5, rate * 1.2)`，回退阈值 `0.5s`）。
  - `seeked` 事件仅在时间差超过 `1.0s` 或 `lastTime` 非有限值时调用 `danmaku.clear()`。
- **验证**：`node --check web/player.js` 通过；同步 `web/` 到 `huhawei-sg`（免重建镜像，`player.js` 为 `no-cache`），本地/服务器/容器 HTTP 三端 SHA-256 一致。真实 Chromium 访问线上验证：DM84 第 11 集（`t=648..686`）、第 12 集（`t=292..326`，跨 `disc=14..15` PTS 不连续点）均走 `hls.js`（`maxAhead` 约 69~70s），0 次跳变、0 次 `waiting`、0 次 `DANMAKU_RESET`、0 丢帧；服务端稳态分片缓存命中 0~2ms。禁用 MSE/MMS 后正确回退原生 HLS 并正常推进播放。


### 11. 直接媒体地址跳过 WebView 解析（giriGiriLove 修复，0.3.6，2026-12-29）

- **问题**：官方 `giriGiriLove` 规则（v2.7）API 直接返回 m3u8，但 `episodePage` 包了一层 AtomPlayer `atom.php?url=<m3u8>`。页面在服务器无头 WebKitGTK 中未发起 m3u8 请求也未设置非 blob `<video src>`，导致 20s 嗅探超时（504），而服务器到源站与 CDN 网络正常。
- **改动**：`lib/core/source_resolver.dart` 增加通用的 `extractDirectMediaUrl`——识别直接的 `.m3u8`/`.mp4` URL，以及包装页 URL 的 `url` 查询参数中的直接 `.m3u8`/`.mp4` URL；命中后直接返回 `VideoSource`，不启动 WebView、不进串行锁。无任何源名/域名硬编码，规则文件无需修改。
- **测试与版本**：新增 `test/source_resolver_direct_media_test.dart`（5 个用例）；`flutter analyze` 无问题，`flutter test --exclude-tags network` 48 passed / 1 skipped；`pubspec.yaml` 与 `appVersion` 升至 `0.3.6`。已部署到 `huhawei-sg` 并在公网浏览器验证播放正常。


### 12. 跟齐上游视频源接口结构（0.3.7，2026-12-30）

- 新增 `lib/services/video_source/video_source_format.dart`（与官方一致）；`VideoSource` 补回 `format` 字段与官方 `toString()`；`VideoParserEvent` 改为官方同款的命名 record typedef（`url`/`offset`/`format`），`video_webview_controller.dart` 改用私有 `_videoParserEventController` 与官方签名一致的 `notifyVideoSourceResolved` / `notifySniffedSource`（本地 m3u8 固定 `VideoSourceFormat.hls`）；`WebViewVideoSourceService` 透传 `format`；`video_webview_windows_impl.dart` 补回 `format: VideoSourceFormat.hls`。保留 Web 自有增量（`processTerminatedEventController`、`notifySniffedSource` 异常回退兜底、回收机制）。
- `lib/m3u8_parser.dart` 与 `lib/m3u8_ad_filter.dart` 按官方目录结构移至 `lib/utils/`，同步更新全部 import 和测试。
- Web 侧使用 `VideoSourceFormat`：`playlistMessage` 对 `#EXTM3U` / `.m3u8` 标记 `hls`（mp4 保持 `auto`），`/api/resolve` 的 `streamType` 结合 `source.format == hls` 判定，解决无 `.m3u8` 后缀嗅探地址被标为 `unknown` 的边界情况。
- 新增 `test/video_source_format_test.dart`；`pubspec.yaml` 与 `appVersion` 升至 `0.3.7`。`flutter analyze` 无问题，`flutter test --exclude-tags network` 52 passed / 1 skipped。


### 13. 去广告开关对齐上游（0.3.8，2026-12-30）

- 上游播放去广告条件为 `forceAdBlocker || plugin.adBlocker`（mpv 侧传 `demuxer-lavf-o=hls_ad_filter`），Dart 版 `M3u8AdFilter` 用于非 mpv 场景。Web 无 libmpv，沿用代理层 `M3u8AdFilter`。
- `ProxySession` 增加 `adBlocker`（默认 `false`），代理仅在 `session.adBlocker` 为真时运行 `filterAds`；`server.dart` 会话注册改为 `GStorage.getSetting(SettingsKeys.forceAdBlocker) || plugin.adBlocker`。
- 新增 `SettingsKeys.forceAdBlocker`（默认 `false`）并加入 `/api/settings` 读写白名单（`PUT /api/settings` 热生效）。保留 0.3.3 防误删护栏。
- 新增 `test/proxy_adblocker_switch_test.dart`；`pubspec.yaml` 与 `appVersion` 升至 `0.3.8`。`flutter analyze` 无问题，`flutter test --exclude-tags network` 54 passed / 1 skipped。

### 14. 应用内返回、设置中心、滚轮音量、弹幕源记忆与弹幕同步修复（0.3.9，2027-01-02）

本次按用户反馈完成 6 项 Web 端改动，并对比上游 Kazumi（`Predidit/Kazumi` + `canvas_danmaku 0.3.3`）修正弹幕同步问题。

#### 14.1 应用内返回（不再依赖浏览器 `history.back()`）

- `web/app.js` 新增应用内导航栈 `navStack/navIndex`（`sessionStorage.kzNavStack` 可跨刷新恢复）：`go()` 仍改 hash，`dispatch()` 统一同步栈（同栈顶不动 / 命中前一项视为浏览器后退 / 命中后一项视为前进 / 否则截断压栈）；重定向与非法路由走 `replaceRoute()` 替换栈顶，避免 `[旧路由, 首页]` 返回循环。
- 暴露 `window.kazumiNavigateBack(fallbackPath)` 与 `window.kazumiSyncRoute()`：栈内有上一项时回上一项；栈底按逻辑父级 fallback（`/bangumi`→`/home`，`/play`、`/episodes`→详情，`/my/*`→`/home?tab=my`，`/settings/*`→`/settings`，`/search`→`/home`）并重置栈；`player.js` 的 `back()` 与 `updateURL()`（`replaceState` 换集）已接入。
- `appBar` 返回、详情 hero 返回全部改走应用内返回；浏览器自带前进/后退仍正常。

#### 14.2 设置中心（对齐上游可用设置项）

- 新增 `/settings` 设置中心 + 9 个分类页：`player`（播放行为/参数/诊断/恢复默认）、`danmaku`（来源说明、简繁转换、显示、样式、时间校准、屏蔽规则）、`keyboard`（18 个 action 可重绑/多键/增删/冲突提示/恢复默认）、`theme`（深色模式、9 色配色、OLED 优化、系统字体）、`interface`（启动页、追番默认布局、显示评分）、`sync`（Bangumi 账号同步开关 + Access Token）、`network`（Bangumi 镜像、规则仓库镜像/地址、图片镜像、HTTP 代理与地址）、`storage`（清除本地缓存、服务器日志查看/复制/清空）、`about`（版本、项目地址、GPL-3.0、归属）。「我的」页保留观看足迹/历史/规则，新增设置入口（齿轮 + 横幅/tile），原网络/外观/关于区块迁入设置中心。
- **服务端设置**（`/api/settings`，`lib/server.dart` + `lib/core/web_settings.dart`）：GET 17 键（新增 `proxyUrl`、`danmakuChConvert`、`themeMode`、`themeColor`、`oledEnhance`、`useSystemFont`、`showRating`、`defaultStartupPage`、`defaultCollectLayout`、`bangumiSyncEnable`、`bangumiTokenConfigured`）；PUT 全量校验后原子写入、`putSettingUser` 停止跟随桌面版、`DioFactory.reset()`；`bangumiAccessToken` **只写不读**（GET 永不返回明文）；`proxyUrl` 校验、`themeColor` 归一化为 `default`/8 位小写 ARGB、启动页/追番布局兼容桌面版 `/tab/.../` 与 `cards`。
- **主题**：`/api/theme` 改为读取 `themeMode/themeColor/oledEnhance/useSystemFont` 并以 `themeColor` 为 seed 生成 light/dark scheme（OLED 生效时 dark 纯黑）；Web `applyTheme` 以服务端为准，新增 9 色 palette（与上游 `colorThemeTypes` 对齐）、`data-font="system"` 系统字体、`data-oled` 兜底；旧 `webThemeMode` 一次性迁移到服务端；`kzSettingsCache`/`kzThemeCache` 离线兜底。
- **界面**：`showRating=false` 隐藏时间表/搜索/追番/详情评分；`defaultStartupPage` 控制 `/`、`#/home` 无 tab 的默认页；`defaultCollectLayout` 控制追番初始布局（页内切换仅会话生效）。
- **网络/同步/存储**：代理地址编辑与校验；Bangumi Token 密码框保存/清除（已配置时 placeholder、不回显）；`/api/logs` GET/DELETE 查看/清空服务器日志；清除本地缓存（保留 `deviceId` 与设置缓存）。
- **桌面设置跟随**：`kazumi_importer.dart` 白名单加入 theme/interface/danmaku 键；用户在 Web 修改后进入 override 不再被覆盖。
- **未搬运/不适用**：硬件解码/解码器/渲染器/低内存模式/低延迟音频/超分辨率/后台播放/自动画中画、窗口行为/系统标题栏/屏幕帧率/动态配色、下载、WebDAV、一起看、投屏、外部播放、定时关闭、应用内更新（规则在规则管理更新）、BiliBili/Gamer 弹幕源、海量弹幕/去重/来源过滤（Web 仅弹弹play，发送本地回显）。各分类页脚注已说明。

#### 14.3 滚轮调音量重做

- 原实现 `delta = -ev.deltaY * 0.002`：鼠标一格即 20%~24%，难调。改为归一化滚轮 + 累积步进：`deltaMode` 行×33/页×330；100 单位 = 1 步 = 5%（Firefox 3 行×33=99 容差算一格）；`Shift+滚轮` 2% 细调；单次最多 3 步；220ms 无事件归零；到 0/1 清空累积；触控板小 delta 累积后步进；仅变化/边界显示 HUD，副标题「上下滑动 / 滚轮调整（每格 5%）」；Ctrl/顶栏/底栏/面板/弹层忽略。键盘 ↑/↓ 仍为 10%。

#### 14.4 手动弹幕源跨集保持

- 原实现切集后固定回到自动匹配，用户每集都要重新选源。新增 `localStorage.danmakuManualSources`（按 `bid:<bid>` 或 `series:<plugin>:<title>`，最多 20 条）：选源时记录 `{animeId, animeTitle, episodes, baseEpisode, baseIndex, updatedAt}`；切集/切线路/自动下一集/再次进入时按 `target = baseIndex + (episode - baseEpisode)` 映射到弹幕源对应分集并静默加载（label 带「（手动固定）」）；越界回退自动匹配但保留映射；弹幕源 sheet 提供「恢复自动匹配」入口；手动选择立即加载并 toast；独立 `danmakuSeq` 防竞态。
- 自动匹配算法与上游一致（bgm ID → 弹弹play ID → 集号，标题解析 `第?(\d+)[话集]?`，失败用列表序号）；整集恒定偏移或自动匹配错源时可用时间校准 / 手动弹幕源。

#### 14.5 弹幕与视频同步修复（对比上游 + 根因 + 修复）

**上游实现**（`Kazumi-official` + `canvas_danmaku 0.3.3`）：
- `canvas_danmaku` 用 Flutter Ticker 真实 elapsed 推进弹幕位置，**不 clamp 帧间隔**；播放/暂停时停/启 Ticker；弹幕由媒体 `positionStream` 的区间 `[previous, position)` 发射，暂停/缓冲/关闭时不发射；`step > 1.5s * playerSpeed` 视为跳转并清空。
- `updateDanmakuSpeed(playerSpeed)`：`duration = followSpeed ? baseDuration/playerSpeed : baseDuration`，**倍速变化时更新所有在屏弹幕**（`setPlaybackSpeed` 每次调用）。
- 时间校准：`from - offset`、`to - offset`，**正值 = 延后、负值 = 提前**，范围 **-180..+180 秒**，±1 秒按钮 + 10 秒步进 slider + 「恢复同步」。

**Web 旧实现根因（实测复现）**：
1. `DanmakuLayer` 用 rAF `dt` 积分推进且 `Math.min(0.1, dt)`：主线程卡顿/掉帧时丢时间 → 弹幕变慢（实测卡顿 500ms：视频走 0.69s，弹幕只走 0.2s）。
2. HLS 缓冲时 `video.paused` 仍为 false、`currentTime` 停滞，rAF 仍推进 → 弹幕跑到视频前面（实测冻结 `currentTime` 1.5s：弹幕走 290.7px，应 0）。
3. 倍速只在 emit 时算死 `duration/speed`，已在屏弹幕不随倍速变化 → 中途切 2x/长按快进时弹幕相对变慢（实测 1x→2x：视频走 1.89s，弹幕只走 200.8px，应约 401.6px）。
4. 时间校准仅 -10..+10 秒且正值为提前，与上游方向相反、范围不足；不同片源剪辑/OP/ED/广告过滤造成的固定偏移常超过 10 秒。

**修复**（`web/player.js` `DanmakuLayer` + `app.js` 校准 UI）：
- 以**视频时间轴**为基准：`nowTime = currentTime - timeOffset`；滚动弹幕每帧按 `progress` 计算 x（`followSpeed=true` 用视频时间且 `startTime=item.time` 精确对齐；`followSpeed=false` 与固定弹幕用 `playClock`，由 `dtVideo/playbackRate` 累积，暂停/缓冲冻结）；不再 rAF dt 积分。
- 倍速变化：`followSpeed=true` 已在屏弹幕随视频时间自动加减速（等价上游 `updateDanmakuSpeed`）；`followSpeed=false` 真实时长不变。
- 缓冲/暂停：`currentTime` 停滞时 `nowTime/playClock` 冻结，弹幕冻结；恢复后连续；跳转（前向 `max(1.5, rate*1.2)`、后向 >0.5s）清屏重同步。
- 掉帧：位置由时间差计算，不丢时间；发射按视频时间（实测发射延迟平均 18ms、最大 37ms）。
- 时间校准对齐上游：整数秒 -180..180，**正值=延后、负值=提前**；`timeOffsetVersion=2` 旧数据一次性取反迁移（app/player 两侧一致、幂等）；播放页弹幕设置与设置中心均提供 ±1 秒、±3 分钟快捷、10 秒步进滑杆、恢复同步与说明。
- 修复后实测（真实 Chromium）：倍速中途 1x→2x 在屏弹幕按视频时间加速（dx 380 vs 预期约 357~400）；缓冲冻结 1.5s 时 dx=0.05px；主线程卡顿 500ms 后 dx 109.6px / dtVideo 0.583s（约 188px/s，与正常速度一致）；真实 HLS 缓冲（currentTime 停滞、readyState=1、paused=false）时弹幕完全冻结；`followSpeed=false` 在 2x 下 dx 183.3 / dtVideo 1.905s（按真实播放秒）；`timeOffset` 正负与 cursor/nowTime 方向正确。

#### 14.6 项目地址

- `/api/about` 的 `repository`、关于页项目地址/问题反馈、`lib/main.dart` 更新检查、README 徽章/Releases/Docker 镜像、`.github/workflows/releases.yml` 镜像地址均改为 fork：`https://github.com/kaecho/KazumiWeb`；保留 Predidit/Kazumi 与 0Chencc/KazumiWeb 的上游归属说明。

#### 14.7 测试与版本

- `lib/core/web_settings.dart` + `test/web_settings_test.dart`（33 用例：归一化/非法值/主题 payload/存储 override/真实 HTTP API GET/PUT/400/原子性/token 不泄露）；`flutter analyze` 无问题；`flutter test --exclude-tags network` **87 passed / 1 skipped**。
- 前端：`node --check` 通过；app 侧 Playwright + mock **577** 条断言、player 侧 Node 套件 **290 + 163** 条断言全过；player 真实 Chromium 前后对比：1x→2x 同步比 0.495→1.000、冻结 1.5s 位移 282.9→0、500ms 卡顿位移 3.2→97.91（应 97.91）、followSpeed=false 冻结 0.123→0、固定弹幕 2x 时长 1.98s→3.98s；deploy 在测试容器上 API **11/11**、Playwright 冒烟 **43/43**（含 about/nav/settings/sync/wheel/danmaku 六段；sync 段 10/10）。
- `pubspec.yaml` 与 `appVersion` 升至 **0.3.9**；镜像 `kazumiweb:sync-v0.3.9`（`195183b3855c`，`libapp.so` sha256 `ccc6015a…`）；`web/` 仍走 `/opt/kazumiweb/web` 只读 bind mount。
- **已部署生产**（2027-01-02 01:57–02:05）：commit `d736855`、tag `v0.3.9` 已推送 `kaecho/KazumiWeb`；生产 `/api/about` = `0.3.9` + fork，healthcheck healthy；生产 loopback API **9/9**、公网 Playwright 冒烟 **43/43**（`output/playwright/0.3.9/prod-0.3.9/report.json`）；`/assets/{app,player,styles}` sha256 与仓库一致；清理测试容器/临时目录/旧镜像标签 `sync-v0.3.8`（父层保留可回滚），`_userOverrides` 冒烟副作用已还原，`library.json` 未动；备份 `docker-compose.yml.bak-20270102-015727` / `web.bak-20270102-015727` / `settings.json.bak-20270102-0205`。
- 部署验证详见 `deploy/kazumiweb/README.md` 的「0.3.9 部署验证」与 `deploy/kazumiweb/DEPLOY_0.3.9.md`；脚本在 `deploy/kazumiweb/`（`deploy-0.3.9.sh`、`verify-0.3.9.py`、`smoke-0.3.9.mjs`、`build-bundle.sh`、`run-flutter.sh`）。


### 15. 播放页内嵌媒体地址通用解析（0.3.10，2027-01-02）

- **用户反馈**：`plugin=lzizy&episodeUrl=.../VRmlsBZN/index.html`（road 0 `liangzi` 线路）无法播放，`/api/resolve` 20s 超时 504。要求不针对单个源适配，而是参考官方解决这一类播放页无法播放的问题。
- **问题归类**：这类规则返回的不是直链，而是自托管播放器页（cloudplay/ArtPlayer/hls.js 等）：
  - 播放器页把真实 m3u8 写在 HTML 属性/内联配置中（如 `<div id="app" data-url="/.../index.m3u8">`），或由页面 JS 动态写入 DOM / 通过 XHR/JSON 获取，再由 hls.js 加载。
  - 官方 Kazumi 的做法：WebView 注入 `blobScript`（拦截 fetch/XHR 的 `#EXTM3U` 与 JSON 媒体地址）、`iframeScript`、`videoScript`（`<video>/<source>` + MutationObserver，并用 `.src` 解析相对地址，见上游 #2954）。桌面 WebView（WebView2/WKWebView/Android）支持 MSE，hls.js 会真正发起 m3u8 请求，因此官方能嗅探到。
  - Web 容器是无头 WebKitGTK 且缺 MSE/解码插件，`Hls.isSupported()` 为 false，播放器页直接显示错误、**从不请求 m3u8**；原有嗅探只等网络请求，因此必然 20s 超时。这是“播放器页 + 无头 MSE 缺失”这一类问题，不是单个源故障。
  - 另：该规则本身有两条线路，`lzm3u8`（road 1）是直接 m3u8，修复前可切线路规避；`liangzi`（road 0）为播放器页。两者在 0.3.10 均可用。
- **修复（通用，不含源名/域名特判）**：
  1. **对齐官方 WebView 注入脚本并泛化**（`lib/webview/video/impl/video_webview_linux_impl.dart`、`video_webview_apple_impl.dart`）：
     - `videoScript`：在官方 `<video>/<source>`（支持相对 `src`，对齐上游 #2954）+ MutationObserver 基础上，通用扫描播放器常见配置属性（`data-url`/`data-src`/`data-video`/`data-file`/`data-m3u8`/`data-hls`/`data-config` 等）、`data-*`/事件属性中的媒体地址，并处理动态插入/属性变化；相对地址按页面 URL 解析，过滤已知广告/验证码域名；`playlistMessage`/`videoMessage` 仍走原有原生桥接与 `#EXTM3U` 格式判定。
     - `blobScript`：在官方 fetch/XHR `#EXTM3U` 嗅探与既有 JSON 媒体地址嗅探基础上，增加对 `Artplayer` 构造配置与 `Hls.prototype.loadSource` 的通用捕获（支持相对 URL 与延迟挂载 prototype 的写法），这样即使页面把地址只交给 JS 播放器、未写入 DOM、也未在无头 WebKitGTK 中发起请求，也能解析；Linux 与 Apple 实现同步。
  2. **静态 HTML 预提取 + 校验**（新增 `lib/core/embedded_media_extractor.dart`）：与 WebView 嗅探并发读取播放页 HTML（Dio stream、限制 512KB、按 content-type 过滤媒体响应），提取 `<video>/<source>`、播放器配置属性、`data-config`/内联脚本中的媒体 URL（处理相对路径、`\/`/`\uXXXX` 转义、HTML 实体、广告/验证码过滤、脚本语境过滤避免误取 `adUrl`/`vast`）；用 Range 探测校验（m3u8 必须 `#EXTM3U`，mp4 校验 `video/*`/`ftyp`）。静态命中则取消 WebView 并等其收尾，WebView 先命中则忽略静态结果，WebView 失败时静态结果兜底。
  3. `lib/core/source_resolver.dart`：并发调度与取消；`lib/services/video_source/webview_video_source_service.dart`：页面加载阶段响应取消，避免静态已命中时被慢页面阻塞。原直链/包装 URL 提取、DM84 JSON 嗅探、giriGiriLove 等逻辑保持。
- **测试**：新增 `test/embedded_media_extractor_test.dart`（17 用例：data-url/视频标签/相对与转义 URL/广告语境过滤/去重/默认 HTTP fetch+validate 本地服务/SourceResolver 竞态与取消/回退）；用真实 Chromium 对官方风格 `videoScript`/`blobScript` 跑夹具验证（静态 data-url、相对 `<video>`、`<source>`、动态 `data-url`、Artplayer 构造配置、Hls.loadSource、广告过滤、无媒体页，并在真实 cloudplay 页上验证脚本命中）；`flutter analyze` 无问题；`flutter test --exclude-tags network` **104 passed / 1 skipped**。
- **测试容器验证（0.3.10）**：API **12/12**（lzizy road0 1.48s/190 段、road1 0.00s/190 段、giriGiriLove、DM84、settings/theme/logs/danmaku 回归）；Playwright 冒烟 **46/46**（含用户原 lzizy URL：ready 7.35s、readyState=4、时长 1680.1s、播放推进；road1 直链 200）；另用临时夹具验证“这一类”不依赖静态 HTML 提取：动态 DOM `data-url`（JS 拼接 URL，resolve 0.42s）、Artplayer 配置（0.12s）、Hls 延迟挂载 `loadSource`（0.20s）均由 WebView 注入脚本命中（容器日志出现 `WebView Callback received: [playlist]`，无 `EmbeddedMediaExtractor` 静态命中）。
- **已部署生产**（2027-01-02 02:51–02:56）：commit `88f3f9d`、tag `v0.3.10` 已推送 `kaecho/KazumiWeb`；镜像 `kazumiweb:sync-v0.3.10`（`b3a0a34523ce`，`libapp.so` sha256 `eb0d2b4d…`，872MB）；生产 `/api/about` = `0.3.10` + fork，healthy；生产 loopback API **10/10**（lzizy road0 2.46s/190 段/首片 206、road1 0.00s、giriGiriLove、DM84 3.08s）、公网 Playwright 冒烟 **46/46**（含用户原 URL 可播放，`output/playwright/0.3.10/prod-0.3.10/report.json`）；清理测试容器/临时夹具/旧标签 `sync-v0.3.9`（父层保留可回滚），还原冒烟 `_userOverrides` 副作用，`library.json` 未动；备份 `docker-compose.yml.bak-20270102-025129` / `web.bak-20270102-025129`。
- **版本**：`pubspec.yaml` 与 `appVersion` 升至 `0.3.10`；`web/` 无改动（沿用 0.3.9 前端）。
- 部署验证详见 `deploy/kazumiweb/README.md` 的「0.3.10 部署验证」与 `deploy/kazumiweb/DEPLOY_0.3.10.md`；脚本 `deploy/kazumiweb/{deploy-0.3.10.sh,verify-0.3.10.py,smoke-0.3.10.mjs,fixture-dynamic-dom-0.3.10.sh}`。

### 16. 「我的」页与设置中心前端布局重做（2027-01-02，仅 `web/`）

- **「我的」页**（`#/home?tab=my`）：改为纯 CSS 响应式的 Bento 布局（移除 `window.innerWidth >= 960` 的静态 JS 分支与空色块 hero）：
  - 顶栏标题与内容区宽度对齐，右侧改为 tonal 药丸「设置」按钮（保留 `aria-label="设置"`）。
  - 第一行：左侧个人中心概览卡（`cookie9` 图标 + 标题 + 两个等宽统计胶囊）与右侧「近 7 天观看」柱状图卡（完整跑道轨道、当日高亮、0 集日不再渲染 4px 细线，初始占位防抖）。
  - 第二、三行：规则管理主卡（统一圆角，去掉不对称 64px 右上角）、历史记录 / 网络设置、偏好设置快捷入口（外观/播放/弹幕/操作 + 全部设置）与同步设置 / 存储与日志；底部居中「关于 KazumiWeb」胶囊。修复原设置横幅右侧箭头 SVG 尺寸塌陷。
- **设置中心与 9 个子页**（`#/settings`、`#/settings/*`）：
  - 移除超大 `is-large` 顶栏与高亮绿 hero，改为克制的 `surface-container-low` 概览卡与均衡分组布局（左列 `播放` + `资源`，右列 `应用`，底部 `其他` 宽屏双列）。
  - 桌面端（`>= 980px`）子页改为双栏 master-detail：左侧吸顶分类侧栏（`data-settings-nav`，与 hub 页 `data-settings-path` 区分；切换 `/settings/*` 走 `replaceRoute` 保持返回直达 `/settings`），右侧独立 `.settings-pane-title` 置于 `page` 容器外避免重绘擦除。
  - 修复 `settingsScaffold` 清空侧边导航选中态的问题（保持 `我的` 高亮）；关于页 hero 同步降噪。
- **仅前端改动**：无版本号变更、无需重建 Docker 镜像，直接同步 `web/` 到服务器 `/opt/kazumiweb/web` 即可生效。

## 部署

目标：`huhawei-sg` 的 `/opt/kazumiweb`，通过 Cloudflare Tunnel 暴露为 `https://kazumi.818999.xyz`。部署文件在服务器 `/opt/kazumiweb/`（`docker-compose.yml` + `.env` + `data/`），不在本仓库。

## 排错

- 弹幕接口 403 / `X-Error-Message: Invalid AppId`：AppId 或 AppSecret 无效（或应用未通过审核/已下线）。到 [弹弹play DevCenter](https://dev.dandanplay.com) 确认应用状态与 AppId / AppSecret 后，更新 `.env` 并重启容器。
- 上游 README 的「跟随上游同步」原则仍适用；本 fork 的改动集中在弹幕模块、凭证注入和 Bangumi 数据源适配。
