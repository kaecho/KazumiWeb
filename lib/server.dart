import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:shelf/shelf.dart';
import 'package:shelf/shelf_io.dart' as shelf_io;
import 'package:shelf_router/shelf_router.dart';

import 'package:kazumi_web/bangumi_service.dart';
import 'package:kazumi_web/core/bangumi_account_sync.dart';
import 'package:kazumi_web/core/captcha_flow.dart';
import 'package:kazumi_web/core/library_store.dart';
import 'package:kazumi_web/core/plugin_registry.dart';
import 'package:kazumi_web/core/source_resolver.dart';
import 'package:kazumi_web/core/web_settings.dart';
import 'package:kazumi_web/logger.dart';
import 'package:kazumi_web/modules/danmaku/danmaku_module.dart';
import 'package:kazumi_web/modules/roads/road_module.dart';
import 'package:kazumi_web/modules/search/plugin_search_module.dart';
import 'package:kazumi_web/plugins/plugins.dart';
import 'package:dio/dio.dart' show DioException;

import 'package:kazumi_web/proxy/proxy_session_store.dart';
import 'package:kazumi_web/request/core/dio_factory.dart';
import 'package:kazumi_web/request/core/network_exception.dart';
import 'package:kazumi_web/proxy/video_proxy_handler.dart';
import 'package:kazumi_web/request/apis/danmaku_api.dart';
import 'package:kazumi_web/request/config/rules_repository_config.dart';
import 'package:kazumi_web/services/logging/logger.dart' show clearLogs;
import 'package:kazumi_web/services/network/proxy_utils.dart';
import 'package:kazumi_web/services/network/rules_mirror.dart';
import 'package:kazumi_web/services/plugin/rule_engine_models.dart';
import 'package:kazumi_web/services/storage/storage.dart';
import 'package:kazumi_web/services/video_source/video_source_service.dart';
import 'package:kazumi_web/services/video_source/video_source_format.dart';
import 'package:kazumi_web/utils/http_headers.dart';

/// LAN Web 服务（独立版）。
///
/// 与 sidecar 时代的区别：不再依赖 Kazumi Host API——规则检索、WebView
/// 视频源解析、弹幕聚合全部在本进程完成；观看历史与收藏自持。
/// 对浏览器暴露的 /api/* 契约与旧实现完全一致，Web UI 零改动。
/// 应用版本（与 pubspec.yaml 保持一致，web 端"关于"页展示用）。
const String appVersion = '0.3.10';

class KazumiWebServer {
  KazumiWebServer({
    required this.registry,
    required this.resolver,
    required this.library,
    required this.bangumi,
    required this.webDir,
  }) : _sessionStore = ProxySessionStore() {
    _proxyHandler = VideoProxyHandler(sessionStore: _sessionStore);
  }

  final PluginRegistry registry;
  final SourceResolver resolver;
  final LibraryStore library;
  final BangumiService bangumi;
  final Directory webDir;
  final ProxySessionStore _sessionStore;
  late final VideoProxyHandler _proxyHandler;

  HttpServer? _httpServer;

  int? get port => _httpServer?.port;

  Future<void> start({int port = 8333}) async {
    final handler = const Pipeline()
        .addMiddleware(_accessLog())
        .addMiddleware(_errorGuard())
        .addHandler(_buildRouter().call);
    _httpServer =
        await shelf_io.serve(handler, InternetAddress.anyIPv4, port);
    logInfo('KazumiWebServer: listening on port ${_httpServer!.port}');
  }

  Future<void> stop() async {
    final server = _httpServer;
    _httpServer = null;
    if (server != null) {
      await server.close(force: true);
    }
    _sessionStore.clear();
    _proxyHandler.close();
    await resolver.dispose();
    bangumi.close();
  }

  Router _buildRouter() {
    final router = Router();

    // ====== 静态资源 ======
    router.get('/', (Request r) => _serveFile('index.html'));
    router.get('/assets/<file>', (Request r, String file) => _serveFile(file));
    router.get('/favicon.ico', (Request r) => Response(204));
    router.get('/healthz', (Request r) => Response.ok('ok'));
    router.get(
        '/api/about',
        (Request r) => _json({
              'version': appVersion,
              'repository': 'https://github.com/kaecho/KazumiWeb',
            }));

    // ====== 规则能力（本地规则引擎） ======
    router.get('/api/plugins', _handlePlugins);
    router.get('/api/search', _handleSearch);
    router.get('/api/episodes', _handleEpisodes);
    router.get('/api/resolve', _handleResolve);
    router.get('/api/danmaku', _handleDanmaku);
    router.get('/api/danmaku/search', _handleDanmakuSearch);
    router.get('/api/danmaku/episodes', _handleDanmakuEpisodes);
    router.get('/api/danmaku/episode', _handleDanmakuByEpisode);
    router.get('/api/theme', _handleTheme);

    // ====== 规则管理 ======
    router.get('/api/rules/catalog', _handleRulesCatalog);
    router.post('/api/rules/install', _handleRulesInstall);
    router.post('/api/rules/import', _handleRulesImport);
    router.delete('/api/rules/<name>', _handleRulesRemove);

    // ====== 设置 ======
    router.get('/api/settings', _handleGetSettings);
    router.put('/api/settings', _handlePutSettings);
    router.get('/api/logs', _handleGetLogs);
    router.delete('/api/logs', _handleDeleteLogs);

    // ====== 人机验证（视频源反爬） ======
    router.post('/api/captcha/start', _handleCaptchaStart);
    router.post('/api/captcha/submit', _handleCaptchaSubmit);
    router.post('/api/captcha/cancel', _handleCaptchaCancel);

    // ====== 历史与收藏（本地存储） ======
    router.get('/api/history', _handleGetHistory);
    router.get('/api/history/list', _handleListHistory);
    router.post('/api/history/progress', _handleUpdateProgress);
    router.delete('/api/history/all', _handleClearHistories);
    router.delete('/api/history', _handleDeleteHistory);
    router.get('/api/collect', _handleGetCollect);
    router.get('/api/collect/list', _handleListCollect);
    router.put('/api/collect', _handlePutCollect);
    router.delete('/api/collect', _handleDeleteCollect);

    // ====== Bangumi 公开数据：直连 ======
    router.get('/api/popular', _handlePopular);
    router.get('/api/timeline', _handleTimeline);
    router.get('/api/bangumi/search', _handleBangumiSearch);
    router.get('/api/bangumi/<id|[0-9]+>', _handleBangumiDetail);
    router.get('/api/bangumi/<id|[0-9]+>/characters',
        (Request r, String id) => _bangumiCall(() =>
            bangumi.characters(int.parse(id))));
    router.get(
        '/api/bangumi/<id|[0-9]+>/comments',
        (Request r, String id) => _bangumiCall(
              () => bangumi.comments(int.parse(id),
                  offset: int.tryParse(
                          r.url.queryParameters['offset'] ?? '0') ??
                      0),
              softError: '吐槽获取失败，请稍后重试',
            ));
    router.get('/api/bangumi/<id|[0-9]+>/staff',
        (Request r, String id) => _bangumiCall(() => bangumi.staff(int.parse(id))));
    router.get('/api/bangumi/<id|[0-9]+>/relations',
        (Request r, String id) => _bangumiCall(() => bangumi.relations(int.parse(id))));
    router.get('/api/bangumi/character/<id|[0-9]+>',
        (Request r, String id) => _bangumiCall(() => bangumi.character(int.parse(id))));
    router.get('/api/bangumi/<id|[0-9]+>/episodes',
        (Request r, String id) => _bangumiCall(() => bangumi.episodes(int.parse(id))));
    router.get(
        '/api/bangumi/<id|[0-9]+>/episode-comments',
        (Request r, String id) => _bangumiCall(
              () {
                final episode =
                    int.tryParse(r.url.queryParameters['episode'] ?? '');
                if (episode == null || episode < 1) {
                  throw ArgumentError('episode query is required (>=1)');
                }
                return bangumi.episodeComments(int.parse(id), episode);
              },
              softError: '评论获取失败，请稍后重试',
            ));

    // ====== 视频代理 ======
    router.all('/proxy/<token>', (Request request, String token) {
      return _proxyHandler.handle(request, token);
    });
    router.all('/proxy/<token>/<subPath>',
        (Request request, String token, String subPath) {
      return _proxyHandler.handle(request, token, subPath);
    });

    return router;
  }

  // ====== 规则能力 ======

  Response _handlePlugins(Request request) {
    final list = registry.plugins
        .map((p) => {
              'name': p.name,
              'version': p.version,
              'baseUrl': p.baseUrl,
              'useNativePlayer': p.useNativePlayer,
              'useLegacyParser': p.useLegacyParser,
              'muliSources': p.muliSources,
            })
        .toList();
    return _json(list);
  }

  Future<Response> _handleSearch(Request request) async {
    final keyword = request.url.queryParameters['keyword']?.trim() ?? '';
    final pluginName = request.url.queryParameters['plugin']?.trim() ?? '';
    if (keyword.isEmpty) {
      return _jsonError(400, 'keyword_required', 'keyword is required');
    }
    if (pluginName.isEmpty) {
      return _jsonError(400, 'plugin_required', 'plugin is required');
    }
    final plugin = registry.find(pluginName);
    if (plugin == null) {
      return _jsonError(404, 'plugin_not_found', 'plugin $pluginName not found');
    }

    try {
      // 网络瞬时抖动（TLS RST 等）下单次检索失败率高且立即重试成功率
      // 高（实测）；SearchErrorException 重试一次再定论。验证码与
      // 无结果是确定性结果，不重试。
      PluginSearchResponse response;
      try {
        response = await plugin.queryBangumi(keyword, shouldRethrow: true);
      } on SearchErrorException {
        await Future.delayed(const Duration(milliseconds: 400));
        response = await plugin.queryBangumi(keyword, shouldRethrow: true);
      }
      return _json({
        'pluginName': response.pluginName,
        'items': response.data
            .map((item) => {
                  'name': item.name,
                  'src': item.src,
                  'fullUrl': plugin.buildFullUrl(item.src),
                })
            .toList(),
      });
    } on CaptchaRequiredException catch (e) {
      return _jsonError(423, 'captcha_required', e.toString());
    } on NoResultException {
      return _json({'pluginName': plugin.name, 'items': const []});
    } on SearchErrorException catch (e) {
      // NetworkErrorMapper 的分类会吞掉底层异常；这里展开 cause 链，
      // 网络层根因（HandshakeException/代理错误等）才能进日志。
      final cause = e.cause;
      final raw = cause is NetworkException ? cause.rawError : null;
      final inner = raw is DioException ? raw.error : raw;
      logWarn(
          'search failed for ${plugin.name}: $cause'
          '${inner != null ? ' | raw: $inner' : ''}');
      return _jsonError(502, 'search_failed', e.toString());
    } catch (e, st) {
      logError('search unexpected error', e, st);
      return _jsonError(500, 'internal_error', e.toString());
    }
  }

  Future<Response> _handleEpisodes(Request request) async {
    final pluginName = request.url.queryParameters['plugin']?.trim() ?? '';
    final src = request.url.queryParameters['src']?.trim() ?? '';
    if (pluginName.isEmpty) {
      return _jsonError(400, 'plugin_required', 'plugin is required');
    }
    if (src.isEmpty) {
      return _jsonError(400, 'src_required', 'src is required');
    }
    final plugin = registry.find(pluginName);
    if (plugin == null) {
      return _jsonError(404, 'plugin_not_found', 'plugin $pluginName not found');
    }

    try {
      // 与检索同理：瞬时网络失败重试一次
      List<Road> roads;
      try {
        roads = await plugin.queryChapterRoads(src);
      } on ChapterErrorException {
        await Future.delayed(const Duration(milliseconds: 400));
        roads = await plugin.queryChapterRoads(src);
      }
      return _json({
        'pluginName': plugin.name,
        'roads': roads
            .map((road) => {
                  'name': road.name,
                  'episodes': List<Map<String, String>>.generate(
                    road.data.length,
                    (i) => {
                      'name': i < road.identifier.length
                          ? road.identifier[i]
                          : '第${i + 1}集',
                      'src': road.data[i],
                    },
                  ),
                })
            .toList(),
      });
    } on ChapterErrorException catch (e) {
      // 重试后仍失败：网络/站点层错误按 502 返回（之前误落通用
      // 分支成了 500）。同样展开 cause 链方便定位根因。
      final cause = e.cause;
      final raw = cause is NetworkException ? cause.rawError : null;
      final inner = raw is DioException ? raw.error : raw;
      logWarn(
          'episodes failed for ${plugin.name}: $cause'
          '${inner != null ? ' | raw: $inner' : ''}');
      return _jsonError(502, 'chapter_failed', e.toString());
    } catch (e, st) {
      logError('episodes unexpected error', e, st);
      return _jsonError(500, 'internal_error', e.toString());
    }
  }

  Future<Response> _handleResolve(Request request) async {
    final pluginName = request.url.queryParameters['plugin']?.trim() ?? '';
    final episodeUrl = request.url.queryParameters['episodeUrl']?.trim() ?? '';
    if (pluginName.isEmpty) {
      return _jsonError(400, 'plugin_required', 'plugin is required');
    }
    if (episodeUrl.isEmpty) {
      return _jsonError(400, 'episode_url_required', 'episodeUrl is required');
    }
    final plugin = registry.find(pluginName);
    if (plugin == null) {
      return _jsonError(404, 'plugin_not_found', 'plugin $pluginName not found');
    }

    final fullEpisodeUrl = plugin.buildFullUrl(episodeUrl);
    try {
      final source = await resolver.resolve(
        plugin: plugin,
        episodeUrl: fullEpisodeUrl,
      );
      String? localPlaylist;
      if (!source.url.startsWith('http://') &&
          !source.url.startsWith('https://')) {
        final localPath = source.url.startsWith('file://')
            ? Uri.parse(source.url).toFilePath()
            : source.url;
        final file = File(localPath);
        if (!await file.exists()) {
          return _jsonError(
              502, 'local_playlist_missing', '解析到的本地播放列表不存在');
        }
        localPlaylist = await file.readAsString();
        // 文件只用于把 POST 嗅探结果跨进程交给 server；读入内存后即可删除。
        try {
          await file.delete();
        } catch (_) {}
      }
      final session = ProxySession(
        originalUrl: source.url,
        referer: plugin.referer,
        userAgent:
            plugin.userAgent.isEmpty ? getRandomUA() : plugin.userAgent,
        pluginName: plugin.name,
        createdAt: DateTime.now(),
        localPlaylist: localPlaylist,
        adBlocker: GStorage.getSetting(SettingsKeys.forceAdBlocker) ||
            plugin.adBlocker,
      );
      final token = _sessionStore.register(session);
      return _json({
        'token': token,
        'playUrl': VideoProxyHandler.buildRootUrl(token),
        'originalUrl': session.originalUrl,
        'pluginName': session.pluginName,
        'streamType':
            (localPlaylist != null || source.format == VideoSourceFormat.hls)
                ? 'hls'
                : _detectStreamType(source.url),
      });
    } on VideoSourceTimeoutException catch (e) {
      return _jsonError(504, 'resolve_timeout', e.toString());
    } on VideoSourceCancelledException catch (e) {
      return _jsonError(499, 'resolve_cancelled', e.toString());
    } on VideoSourceNotFoundException catch (e) {
      return _jsonError(404, 'video_source_not_found', e.toString());
    } catch (e, st) {
      logError('resolve unexpected error', e, st);
      return _jsonError(500, 'resolve_failed', e.toString());
    }
  }

  Future<Response> _handleDanmaku(Request request) async {
    final bangumiId =
        int.tryParse(request.url.queryParameters['bangumiId'] ?? '');
    final episode =
        int.tryParse(request.url.queryParameters['episode'] ?? '');
    if (bangumiId == null || episode == null) {
      return _jsonError(
          400, 'invalid_params', 'bangumiId and episode are required');
    }
    try {
      final dandanId =
          await DanmakuApi.getDanDanBangumiIDByBgmBangumiID(bangumiId);
      if (dandanId == 0) {
        return _json({
          'bangumiId': bangumiId,
          'episode': episode,
          'items': const <Map<String, dynamic>>[],
          'reason': 'dandan_bangumi_not_found',
        });
      }
      final list = await DanmakuApi.getDanDanmaku(dandanId, episode);
      return _json({
        'bangumiId': bangumiId,
        'episode': episode,
        'dandanBangumiId': dandanId,
        'items': list.map(_danmakuToJson).toList(),
      });
    } catch (e, st) {
      logError('danmaku fetch failed', e, st);
      return _jsonError(502, 'danmaku_failed', e.toString());
    }
  }

  // ====== 弹幕源切换（对齐上游 danmaku_source_sheet：搜索番剧 → 选分集） ======
  Future<Response> _handleDanmakuSearch(Request request) async {
    final keyword = request.url.queryParameters['keyword']?.trim() ?? '';
    if (keyword.isEmpty) {
      return _jsonError(400, 'invalid_params', 'keyword is required');
    }
    try {
      // 与上游 v2.3.9 对齐：使用 /api/v2/search/episodes?anime=...&v2=true，
      // 避免旧 /api/v2/search/anime 的 25 条结果上限。
      final res = await DanmakuApi.searchAnimes(keyword);
      return _json({
        'items': res.animes
            .map((a) => {
                  'animeId': a.animeId,
                  'animeTitle': a.animeTitle,
                  'typeDescription': a.typeDescription,
                })
            .toList(),
        'hasMore': res.hasMore,
      });
    } catch (e, st) {
      logError('danmaku search failed', e, st);
      return _jsonError(502, 'danmaku_failed', '弹幕源检索失败，请稍后重试');
    }
  }

  Future<Response> _handleDanmakuEpisodes(Request request) async {
    final animeId = int.tryParse(request.url.queryParameters['animeId'] ?? '');
    if (animeId == null) {
      return _jsonError(400, 'invalid_params', 'animeId is required');
    }
    try {
      final res = await DanmakuApi.getDanDanEpisodesByDanDanBangumiID(animeId);
      return _json({
        'animeId': res.bangumiId,
        'items': res.episodes
            .map((e) => {'episodeId': e.episodeId, 'episodeTitle': e.episodeTitle})
            .toList(),
      });
    } catch (e, st) {
      logError('danmaku episodes failed', e, st);
      return _jsonError(502, 'danmaku_failed', '获取分集失败，请稍后重试');
    }
  }

  Future<Response> _handleDanmakuByEpisode(Request request) async {
    final episodeId =
        int.tryParse(request.url.queryParameters['episodeId'] ?? '');
    if (episodeId == null) {
      return _jsonError(400, 'invalid_params', 'episodeId is required');
    }
    try {
      final list = await DanmakuApi.getDanDanmakuByEpisodeID(episodeId);
      return _json({
        'episodeId': episodeId,
        'items': list.map(_danmakuToJson).toList(),
      });
    } catch (e, st) {
      logError('danmaku by episode failed', e, st);
      return _jsonError(502, 'danmaku_failed', '弹幕加载失败，请稍后重试');
    }
  }

  Response _handleTheme(Request request) {
    // 主题跟随桌面版/用户覆盖：读取 GStorage 的 themeMode/themeColor/
    // oledEnhance/useSystemFont，以 themeColor 为 seed 生成 light/dark。
    return _json(buildWebThemePayload(
      themeMode: GStorage.getSetting(SettingsKeys.themeMode),
      themeColor: GStorage.getSetting(SettingsKeys.themeColor),
      oledEnhance: GStorage.getSetting(SettingsKeys.oledEnhance),
      useSystemFont: GStorage.getSetting(SettingsKeys.useSystemFont),
    ));
  }

  // ====== 规则管理 ======

  Future<Response> _handleRulesCatalog(Request request) async {
    try {
      final catalog = await registry.fetchCatalog();
      final installed = {for (final p in registry.plugins) p.name: p.version};
      for (final item in catalog) {
        final name = item['name'];
        item['installed'] = installed.containsKey(name);
        item['installedVersion'] = installed[name];
      }
      return _json({
        'items': catalog,
        'repository': registry.ruleRepository,
        'mirror': RulesMirror.current.name,
      });
    } catch (e) {
      logWarn('rules catalog fetch failed', e);
      return _jsonError(502, 'catalog_failed', '规则仓库暂时不可用，请稍后重试');
    }
  }

  Future<Response> _handleRulesInstall(Request request) async {
    Map<String, dynamic>? json;
    try {
      json = jsonDecode(await request.readAsString()) as Map<String, dynamic>;
    } catch (_) {
      return _jsonError(400, 'invalid_body', 'body must be json');
    }
    final name = (json['name'] as String?)?.trim() ?? '';
    if (name.isEmpty) {
      return _jsonError(400, 'invalid_params', 'name is required');
    }
    try {
      final plugin = await registry.installFromShop(name);
      return _json({'ok': true, 'name': plugin.name, 'version': plugin.version});
    } on FormatException catch (e) {
      return _jsonError(400, 'incompatible_rule', e.message);
    } catch (e) {
      logWarn('rule install failed: $name', e);
      return _jsonError(502, 'install_failed', '规则 $name 安装失败：$e');
    }
  }

  /// 手动导入规则：body 为 {json: <规则对象>} 或 {url: <规则 JSON 地址>}。
  Future<Response> _handleRulesImport(Request request) async {
    Map<String, dynamic>? json;
    try {
      json = jsonDecode(await request.readAsString()) as Map<String, dynamic>;
    } catch (_) {
      return _jsonError(400, 'invalid_body', 'body must be json');
    }
    try {
      final rawRule = json['json'];
      final url = (json['url'] as String?)?.trim() ?? '';
      if (rawRule is Map) {
        final plugin =
            await registry.importRaw(Map<String, dynamic>.from(rawRule));
        return _json(
            {'ok': true, 'name': plugin.name, 'version': plugin.version});
      }
      if (url.isNotEmpty) {
        final plugin = await registry.importFromUrl(url);
        return _json(
            {'ok': true, 'name': plugin.name, 'version': plugin.version});
      }
      return _jsonError(400, 'invalid_params', 'json or url is required');
    } on FormatException catch (e) {
      return _jsonError(400, 'invalid_rule', e.message);
    } catch (e) {
      logWarn('rule import failed', e);
      return _jsonError(502, 'import_failed', '规则导入失败：$e');
    }
  }

  Future<Response> _handleRulesRemove(Request request, String name) async {
    final removed = await registry.remove(Uri.decodeComponent(name));
    if (!removed) {
      return _jsonError(404, 'rule_not_found', 'rule not found');
    }
    return _json({'ok': true});
  }

  // ====== 历史与收藏 ======

  Response _handleGetHistory(Request request) {
    final bangumiId =
        int.tryParse(request.url.queryParameters['bangumiId'] ?? '');
    final pluginName =
        request.url.queryParameters['pluginName']?.trim() ?? '';
    if (bangumiId == null || pluginName.isEmpty) {
      return _jsonError(
          400, 'invalid_params', 'bangumiId and pluginName are required');
    }
    return _json({'history': library.getHistory(pluginName, bangumiId)});
  }

  Response _handleListHistory(Request request) {
    final device = request.url.queryParameters['device']?.trim();
    return _json({'items': library.listHistories(device: device)});
  }

  Future<Response> _handleUpdateProgress(Request request) async {
    Map<String, dynamic>? json;
    try {
      json = jsonDecode(await request.readAsString()) as Map<String, dynamic>;
    } catch (_) {
      return _jsonError(400, 'invalid_body', 'body must be json');
    }
    final bangumiId = (json['bangumiId'] as num?)?.toInt();
    final pluginName = (json['pluginName'] as String?)?.trim();
    final episode = (json['episode'] as num?)?.toInt();
    final road = (json['road'] as num?)?.toInt() ?? 0;
    final progressMs = (json['progressMs'] as num?)?.toInt();
    final lastSrc = (json['lastSrc'] as String?) ?? '';
    final episodeName = (json['episodeName'] as String?) ?? '';
    if (bangumiId == null ||
        pluginName == null ||
        pluginName.isEmpty ||
        episode == null ||
        progressMs == null) {
      return _jsonError(400, 'invalid_params',
          'bangumiId, pluginName, episode, progressMs are required');
    }

    final bangumiJson = await _resolveBangumiJson(bangumiId, pluginName);
    if (bangumiJson == null) {
      return _jsonError(404, 'bangumi_not_found', 'bangumi not found');
    }
    await library.updateProgress(
      bangumiId: bangumiId,
      pluginName: pluginName,
      episode: episode,
      road: road,
      progressMs: progressMs,
      lastSrc: lastSrc,
      episodeName: episodeName,
      bangumi: bangumiJson,
      deviceId: (json['deviceId'] as String?)?.trim(),
      src: (json['src'] as String?) ?? '',
    );
    return _json({'ok': true});
  }

  Future<Response> _handleDeleteHistory(Request request) async {
    final bangumiId =
        int.tryParse(request.url.queryParameters['bangumiId'] ?? '');
    final pluginName =
        request.url.queryParameters['pluginName']?.trim() ?? '';
    if (bangumiId == null || pluginName.isEmpty) {
      return _jsonError(
          400, 'invalid_params', 'bangumiId and pluginName are required');
    }
    await library.deleteHistory(pluginName, bangumiId);
    return _json({'ok': true});
  }

  Future<Response> _handleClearHistories(Request request) async {
    await library.clearHistories();
    return _json({'ok': true});
  }

  // ====== 人机验证 ======

  final CaptchaFlow _captchaFlow = CaptchaFlow();

  Future<Response> _handleCaptchaStart(Request request) async {
    Map<String, dynamic>? json;
    try {
      json = jsonDecode(await request.readAsString()) as Map<String, dynamic>;
    } catch (_) {
      return _jsonError(400, 'invalid_body', 'body must be json');
    }
    final pluginName = (json['plugin'] as String?)?.trim() ?? '';
    final keyword = (json['keyword'] as String?)?.trim() ?? '';
    if (pluginName.isEmpty || keyword.isEmpty) {
      return _jsonError(
          400, 'invalid_params', 'plugin and keyword are required');
    }
    final plugin = registry.find(pluginName);
    if (plugin == null) {
      return _jsonError(404, 'plugin_not_found', 'plugin $pluginName not found');
    }
    if (!plugin.antiCrawlerConfig.enabled) {
      return _jsonError(400, 'not_supported', '该规则未配置人机验证');
    }
    try {
      return _json(await _captchaFlow.start(plugin, keyword));
    } on TimeoutException {
      await _captchaFlow.cancel();
      return _jsonError(504, 'captcha_timeout', '验证页加载超时，请稍后重试');
    } catch (e, st) {
      logError('captcha start failed', e, st);
      await _captchaFlow.cancel();
      return _jsonError(500, 'captcha_failed', e.toString());
    }
  }

  Future<Response> _handleCaptchaSubmit(Request request) async {
    Map<String, dynamic>? json;
    try {
      json = jsonDecode(await request.readAsString()) as Map<String, dynamic>;
    } catch (_) {
      return _jsonError(400, 'invalid_body', 'body must be json');
    }
    final pluginName = (json['plugin'] as String?)?.trim() ?? '';
    final code = (json['code'] as String?)?.trim() ?? '';
    if (pluginName.isEmpty || code.isEmpty) {
      return _jsonError(400, 'invalid_params', 'plugin and code are required');
    }
    final plugin = registry.find(pluginName);
    if (plugin == null) {
      return _jsonError(404, 'plugin_not_found', 'plugin $pluginName not found');
    }
    try {
      final verified = await _captchaFlow.submit(plugin, code);
      return _json({'ok': verified});
    } on StateError catch (e) {
      return _jsonError(409, 'no_session', e.message);
    } catch (e, st) {
      logError('captcha submit failed', e, st);
      return _jsonError(500, 'captcha_failed', e.toString());
    }
  }

  Future<Response> _handleCaptchaCancel(Request request) async {
    await _captchaFlow.cancel();
    return _json({'ok': true});
  }

  // ====== 设置 ======
  //
  // web 端可调的设置白名单。值默认跟随桌面版 Kazumi（若存在），
  // 用户在 web 端显式修改后停止跟随（见 GStorage.putSettingUser）。
  // 外观 / 界面 / 弹幕等键的校验与归一化见 core/web_settings.dart。
  static const Map<String, SettingKey<bool>> _webBoolSettings = {
    'enableBangumiProxy': SettingsKeys.enableBangumiProxy,
    'enableGitProxy': SettingsKeys.enableGitProxy,
    // HTTP 代理开关：部分网络对 Dart 的 TLS 指纹做选择性 RST（直连
    // 挂、同域 .NET 客户端正常），经本机代理即可绕过。代理地址跟随
    // 桌面版设置（proxyUrl）。
    'proxyEnable': SettingsKeys.proxyEnable,
    'forceAdBlocker': SettingsKeys.forceAdBlocker,
    'oledEnhance': SettingsKeys.oledEnhance,
    'useSystemFont': SettingsKeys.useSystemFont,
    'showRating': SettingsKeys.showRating,
    'bangumiSyncEnable': SettingsKeys.bangumiSyncEnable,
  };

  static const Set<String> _ruleMirrorValues = {
    '',
    'direct',
    'ghProxy',
    'ghfast',
    'gitcode',
  };

  Response _handleGetSettings(Request request) {
    final danmakuChConvert = GStorage.getSetting(SettingsKeys.danmakuChConvert);
    return _json({
      'enableBangumiProxy':
          GStorage.getSetting(SettingsKeys.enableBangumiProxy),
      'enableGitProxy': GStorage.getSetting(SettingsKeys.enableGitProxy),
      'proxyEnable': GStorage.getSetting(SettingsKeys.proxyEnable),
      'forceAdBlocker': GStorage.getSetting(SettingsKeys.forceAdBlocker),
      'rulesMirror': GStorage.getSetting(SettingsKeys.rulesMirror),
      'ruleRepositoryUrl': GStorage.getSetting(SettingsKeys.ruleRepositoryUrl),
      'proxyUrl': GStorage.getSetting(SettingsKeys.proxyUrl).trim(),
      'danmakuChConvert': danmakuChConvertModes.contains(danmakuChConvert)
          ? danmakuChConvert
          : 0,
      'themeMode':
          normalizeThemeMode(GStorage.getSetting(SettingsKeys.themeMode)),
      'themeColor':
          normalizeThemeColor(GStorage.getSetting(SettingsKeys.themeColor)),
      'oledEnhance': GStorage.getSetting(SettingsKeys.oledEnhance),
      'useSystemFont': GStorage.getSetting(SettingsKeys.useSystemFont),
      'showRating': GStorage.getSetting(SettingsKeys.showRating),
      'defaultStartupPage': normalizeStartupPage(
          GStorage.getSetting(SettingsKeys.defaultStartupPage)),
      'defaultCollectLayout': normalizeCollectLayout(
          GStorage.getSetting(SettingsKeys.defaultCollectLayout)),
      'bangumiSyncEnable': GStorage.getSetting(SettingsKeys.bangumiSyncEnable),
      // 派生只读：只暴露"是否已配置"，绝不返回 token 明文。
      'bangumiTokenConfigured':
          GStorage.getSetting(SettingsKeys.bangumiAccessToken).trim().isNotEmpty,
    });
  }

  Future<Response> _handlePutSettings(Request request) async {
    Map<String, dynamic>? json;
    try {
      json = jsonDecode(await request.readAsString()) as Map<String, dynamic>;
    } catch (_) {
      return _jsonError(400, 'invalid_body', 'body must be json');
    }

    // 先完整校验再写入，避免部分写入后才发现非法值。
    // 所有写入统一走 putSettingUser（用户显式覆盖，停止跟随桌面版）。
    final writes = <({SettingKey<Object?> key, Object? value})>[];

    for (final entry in _webBoolSettings.entries) {
      if (!json.containsKey(entry.key)) continue;
      final value = json[entry.key];
      if (value is! bool) {
        return _jsonError(
            400, 'invalid_params', '${entry.key} must be a boolean');
      }
      writes.add((key: entry.value, value: value));
    }

    if (json.containsKey('rulesMirror')) {
      final value = json['rulesMirror'];
      if (value is! String || !_ruleMirrorValues.contains(value)) {
        return _jsonError(400, 'invalid_params', 'rulesMirror is invalid');
      }
      writes.add((key: SettingsKeys.rulesMirror, value: value));
      // 兼容旧客户端/桌面跟随：布尔开关与具体镜像保持一致。
      writes.add(
          (key: SettingsKeys.enableGitProxy, value: value != 'direct'));
    }

    if (json.containsKey('ruleRepositoryUrl')) {
      final value = json['ruleRepositoryUrl'];
      if (value is! String) {
        return _jsonError(
            400, 'invalid_params', 'ruleRepositoryUrl must be a string');
      }
      try {
        writes.add((
          key: SettingsKeys.ruleRepositoryUrl,
          value: RulesRepositoryConfig.normalizeForStorage(value),
        ));
      } on FormatException catch (e) {
        return _jsonError(400, 'invalid_rule_repository', e.message);
      }
    }

    if (json.containsKey('proxyUrl')) {
      final value = json['proxyUrl'];
      if (value is! String) {
        return _jsonError(400, 'invalid_params', 'proxyUrl must be a string');
      }
      final trimmed = value.trim();
      if (trimmed.isNotEmpty && !ProxyUtils.isValidProxyUrl(trimmed)) {
        return _jsonError(400, 'invalid_params',
            'proxyUrl must be http://host:port or host:port');
      }
      writes.add((key: SettingsKeys.proxyUrl, value: trimmed));
    }

    if (json.containsKey('danmakuChConvert')) {
      final value = json['danmakuChConvert'];
      final int? parsed = switch (value) {
        int v => v,
        num v when v.isFinite && v == v.truncateToDouble() => v.toInt(),
        _ => null,
      };
      if (parsed == null || !danmakuChConvertModes.contains(parsed)) {
        return _jsonError(
            400, 'invalid_params', 'danmakuChConvert must be 0, 1 or 2');
      }
      writes.add((key: SettingsKeys.danmakuChConvert, value: parsed));
    }

    if (json.containsKey('themeMode')) {
      final value = json['themeMode'];
      final normalized = value is String ? parseThemeMode(value) : null;
      if (normalized == null) {
        return _jsonError(
            400, 'invalid_params', 'themeMode must be system, light or dark');
      }
      writes.add((key: SettingsKeys.themeMode, value: normalized));
    }

    if (json.containsKey('themeColor')) {
      final value = json['themeColor'];
      final normalized = value is String ? parseThemeColor(value) : null;
      if (normalized == null) {
        return _jsonError(400, 'invalid_params',
            'themeColor must be default or a hex color');
      }
      writes.add((key: SettingsKeys.themeColor, value: normalized));
    }

    if (json.containsKey('defaultStartupPage')) {
      final value = json['defaultStartupPage'];
      final normalized = value is String ? parseStartupPage(value) : null;
      if (normalized == null) {
        return _jsonError(
            400, 'invalid_params', 'defaultStartupPage is invalid');
      }
      writes.add((key: SettingsKeys.defaultStartupPage, value: normalized));
    }

    if (json.containsKey('defaultCollectLayout')) {
      final value = json['defaultCollectLayout'];
      final normalized = value is String ? parseCollectLayout(value) : null;
      if (normalized == null) {
        return _jsonError(
            400, 'invalid_params', 'defaultCollectLayout must be list or grid');
      }
      writes.add((key: SettingsKeys.defaultCollectLayout, value: normalized));
    }

    if (json.containsKey('bangumiAccessToken')) {
      final value = json['bangumiAccessToken'];
      if (value is! String) {
        return _jsonError(
            400, 'invalid_params', 'bangumiAccessToken must be a string');
      }
      // 非空写入、空串清除；不校验格式，响应绝不回显明文。
      writes.add((key: SettingsKeys.bangumiAccessToken, value: value.trim()));
    }

    if (writes.isEmpty) {
      return _jsonError(400, 'invalid_params', 'no recognized settings');
    }
    for (final write in writes) {
      await GStorage.putSettingUser(write.key, write.value);
    }
    // dio 单例的代理配置在创建时固化；设置变更后重建让其立即生效
    DioFactory.reset();
    return _handleGetSettings(request);
  }

  // ====== 日志（设置中心「存储与日志」） ======

  Response _handleGetLogs(Request request) {
    final items = List<String>.of(logLines.value);
    return _json({'items': items, 'count': items.length});
  }

  Future<Response> _handleDeleteLogs(Request request) async {
    clearLogBuffer();
    final cleared = await clearLogs();
    if (!cleared) {
      logWarn('logs: failed to truncate log file');
    }
    return _json({'ok': true});
  }

  Response _handleGetCollect(Request request) {
    final bangumiId =
        int.tryParse(request.url.queryParameters['bangumiId'] ?? '');
    if (bangumiId == null) {
      return _jsonError(400, 'invalid_params', 'bangumiId is required');
    }
    final entry = library.getCollect(bangumiId);
    return _json({
      'bangumiId': bangumiId,
      'type': entry?['type'] ?? 0,
      'time': entry?['time'],
    });
  }

  Response _handleListCollect(Request request) {
    final filterType = int.tryParse(request.url.queryParameters['type'] ?? '');
    return _json({'items': library.listCollects(type: filterType)});
  }

  Future<Response> _handlePutCollect(Request request) async {
    Map<String, dynamic>? json;
    try {
      json = jsonDecode(await request.readAsString()) as Map<String, dynamic>;
    } catch (_) {
      return _jsonError(400, 'invalid_body', 'body must be json');
    }
    final bangumiId = (json['bangumiId'] as num?)?.toInt();
    final type = (json['type'] as num?)?.toInt();
    if (bangumiId == null || type == null) {
      return _jsonError(
          400, 'invalid_params', 'bangumiId and type are required');
    }
    if (type == 0) {
      await library.deleteCollect(bangumiId);
      return _json({'ok': true, 'type': 0});
    }
    final bangumiJson = await _resolveBangumiJson(bangumiId, null);
    if (bangumiJson == null) {
      return _jsonError(404, 'bangumi_not_found', 'bangumi not found');
    }
    await library.putCollect(
        bangumiId: bangumiId, type: type, bangumi: bangumiJson);
    // Bangumi 账号联动：本地收藏先行生效，推送失败只记日志
    unawaited(BangumiAccountSync.pushCollect(bangumiId, type));
    return _json({'ok': true, 'type': type});
  }

  Future<Response> _handleDeleteCollect(Request request) async {
    final bangumiId =
        int.tryParse(request.url.queryParameters['bangumiId'] ?? '');
    if (bangumiId == null) {
      return _jsonError(400, 'invalid_params', 'bangumiId is required');
    }
    await library.deleteCollect(bangumiId);
    return _json({'ok': true});
  }

  /// 找一份可用的 BangumiItem json：本地历史/收藏里有就复用，否则从
  /// bgm.tv 现拉详情（写历史/收藏需要完整条目供列表页展示）。
  Future<Map<String, dynamic>?> _resolveBangumiJson(
      int bangumiId, String? pluginName) async {
    if (pluginName != null && pluginName.isNotEmpty) {
      final existing = library.getHistory(pluginName, bangumiId);
      final item = existing?['bangumi'];
      if (item is Map<String, dynamic>) return item;
    }
    final collected = library.getCollect(bangumiId);
    final collectedItem = collected?['bangumi'];
    if (collectedItem is Map<String, dynamic>) return collectedItem;
    try {
      return await bangumi.detail(bangumiId);
    } catch (e) {
      logWarn('resolve bangumi $bangumiId failed', e);
      return null;
    }
  }

  // ====== Bangumi handlers ======

  Future<Response> _handlePopular(Request request) async {
    final tag = request.url.queryParameters['tag']?.trim() ?? '';
    final offset =
        int.tryParse(request.url.queryParameters['offset'] ?? '0') ?? 0;
    final limit =
        int.tryParse(request.url.queryParameters['limit'] ?? '24') ?? 24;
    return _bangumiCall(
        () => bangumi.popular(tag: tag, offset: offset, limit: limit));
  }

  Future<Response> _handleTimeline(Request request) async {
    final season = request.url.queryParameters['season']?.trim() ?? '';
    if (season.isNotEmpty) {
      final parts = season.split('-');
      final year = parts.length == 2 ? int.tryParse(parts[0]) : null;
      final quarter = parts.length == 2 ? int.tryParse(parts[1]) : null;
      if (year == null || quarter == null || quarter < 1 || quarter > 4) {
        return _jsonError(400, 'invalid_season', 'season must be YYYY-Q');
      }
    }
    return _bangumiCall(() => bangumi.timeline(season: season));
  }

  /// GET /api/bangumi/search?keyword=&offset=&sort=&tag=A&tag=B
  ///   &airDate=YYYY-MM-DD..YYYY-MM-DD&rank=1..5000&score=7..10&weekday=1,6
  /// 关键词与条件至少给一个。
  Future<Response> _handleBangumiSearch(Request request) async {
    final q = request.url.queryParameters;
    final all = request.url.queryParametersAll;
    final keyword = q['keyword']?.trim() ?? '';
    const sorts = {'heat', 'rank', 'score', 'match'};
    final sort = sorts.contains(q['sort']) ? q['sort']! : 'heat';
    final tags = (all['tag'] ?? const [])
        .map((t) => t.trim())
        .where((t) => t.isNotEmpty)
        .toList();
    List<String>? range(String? v) {
      if (v == null || !v.contains('..')) return null;
      final parts = v.split('..');
      return parts.length == 2 ? parts : null;
    }
    List<num?>? numRange(String? v) {
      final parts = range(v);
      if (parts == null) return null;
      final r = [num.tryParse(parts[0]), num.tryParse(parts[1])];
      return r[0] == null && r[1] == null ? null : r;
    }
    final airDate = range(q['airDate']);
    final dateOk = airDate == null ||
        airDate.every((d) => RegExp(r'^\d{4}-\d{2}-\d{2}$').hasMatch(d));
    if (!dateOk) {
      return _jsonError(400, 'invalid_params', 'airDate must be YYYY-MM-DD..YYYY-MM-DD');
    }
    final rank = numRange(q['rank']);
    final score = numRange(q['score']);
    final weekdays = (q['weekday'] ?? '')
        .split(',')
        .map((w) => int.tryParse(w.trim()))
        .whereType<int>()
        .where((w) => w >= 1 && w <= 7)
        .toList();
    final hasFilter = tags.isNotEmpty ||
        airDate != null ||
        rank != null ||
        score != null ||
        weekdays.isNotEmpty;
    if (keyword.isEmpty && !hasFilter) {
      return _jsonError(400, 'keyword_required', 'keyword or filters are required');
    }
    final offset = int.tryParse(q['offset'] ?? '0') ?? 0;
    return _bangumiCall(() => bangumi.search(keyword,
        offset: offset,
        sort: sort,
        tags: tags,
        airDate: airDate,
        rank: rank,
        score: score,
        weekdays: weekdays));
  }

  Future<Response> _handleBangumiDetail(Request request, String id) async {
    // 详情是硬依赖冷拉取：对瞬时抖动重试几次，与旧实现语义一致
    final bangumiId = int.parse(id);
    for (var attempt = 0; attempt < 3; attempt++) {
      try {
        return _json(await bangumi.detail(bangumiId));
      } catch (e) {
        if (attempt == 2) {
          logWarn('KazumiWebServer: detail $bangumiId failed after retries', e);
          return _jsonError(
              502, 'bangumi_unavailable', '上游暂时不可用，请稍后重试');
        }
        await Future.delayed(const Duration(milliseconds: 400));
      }
    }
    throw StateError('unreachable');
  }

  Future<Response> _bangumiCall(
    Future<Map<String, dynamic>> Function() task, {
    String? softError,
  }) async {
    try {
      return _json(await task());
    } on ArgumentError catch (e) {
      return _jsonError(400, 'invalid_params', e.message.toString());
    } catch (e) {
      logWarn('KazumiWebServer: bangumi call failed', e);
      return _jsonError(
          502, 'bangumi_failed', softError ?? '获取失败，请稍后重试');
    }
  }

  // ====== 静态文件 ======

  static const Map<String, String> _contentTypes = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'application/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.ttf': 'font/ttf',
    '.png': 'image/png',
    '.svg': 'image/svg+xml',
    '.json': 'application/manifest+json',
  };

  /// 随应用迭代的自有前端资源：不做强缓存，每次协商拉取（LAN 下
  /// 全量重传也只有百 KB 级）。此前的 7 天强缓存会让用户在版本更新后
  /// 拿不到新的 JS/CSS。第三方库与字体几乎不变，保留长缓存。
  static const Set<String> _ownAssets = {
    'index.html',
    'app.js',
    'player.js',
    'styles.css',
    'manifest.json',
  };

  Future<Response> _serveFile(String name) async {
    // 只允许纯文件名，杜绝路径穿越
    if (name.contains('/') || name.contains('\\') || name.contains('..')) {
      return Response.notFound('not found');
    }
    final file = File('${webDir.path}${Platform.pathSeparator}$name');
    if (!await file.exists()) {
      return Response.notFound('not found');
    }
    final dot = name.lastIndexOf('.');
    final ext = dot >= 0 ? name.substring(dot) : '';
    return Response.ok(
      file.openRead(),
      headers: {
        'content-type': _contentTypes[ext] ?? 'application/octet-stream',
        'cache-control': _ownAssets.contains(name)
            ? 'no-cache'
            : 'public, max-age=604800',
      },
    );
  }

  // ====== helpers ======

  static Map<String, dynamic> _danmakuToJson(DanmakuEntry d) {
    final colorValue = ((d.color.r * 255).toInt() << 16) |
        ((d.color.g * 255).toInt() << 8) |
        (d.color.b * 255).toInt();
    return {
      'time': d.time,
      'type': d.type,
      'color': colorValue,
      'source': d.source,
      'message': d.message,
    };
  }

  static String _detectStreamType(String url) {
    final lower = url.toLowerCase();
    if (lower.contains('.m3u8')) return 'hls';
    if (lower.contains('.mp4') ||
        lower.contains('.m4v') ||
        lower.contains('.mov')) {
      return 'mp4';
    }
    return 'unknown';
  }

  Response _json(Object? body, {int status = 200}) {
    return Response(
      status,
      body: jsonEncode(body),
      headers: {'content-type': 'application/json; charset=utf-8'},
    );
  }

  Response _jsonError(int status, String code, String message) {
    return _json({'error': code, 'message': message}, status: status);
  }

  Middleware _accessLog() {
    return (Handler inner) {
      return (Request request) async {
        final sw = Stopwatch()..start();
        final response = await inner(request);
        sw.stop();
        logInfo(
            '${request.method} ${request.requestedUri.path} -> ${response.statusCode} (${sw.elapsedMilliseconds}ms)');
        return response;
      };
    };
  }

  Middleware _errorGuard() {
    return (Handler inner) {
      return (Request request) async {
        try {
          return await inner(request);
        } catch (e, st) {
          logError(
              'unhandled error on ${request.method} ${request.requestedUri.path}',
              e,
              st);
          return _jsonError(500, 'unhandled', e.toString());
        }
      };
    };
  }

  /// 枚举本机非回环 IPv4，启动时展示给用户。
  static Future<List<String>> enumerateLanIPv4() async {
    final result = <String>[];
    try {
      final interfaces = await NetworkInterface.list(
        includeLoopback: false,
        type: InternetAddressType.IPv4,
      );
      for (final iface in interfaces) {
        for (final addr in iface.addresses) {
          result.add(addr.address);
        }
      }
    } catch (e) {
      logWarn('enumerate interfaces failed', e);
    }
    return result;
  }
}
