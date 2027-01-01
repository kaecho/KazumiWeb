import 'dart:async';
import 'dart:collection';
import 'package:kazumi_web/services/logging/logger.dart';
import 'package:kazumi_web/webview/video/video_webview_controller.dart';
import 'package:flutter_inappwebview_platform_interface/flutter_inappwebview_platform_interface.dart';
import 'package:kazumi_web/utils/http_headers.dart';
import 'package:kazumi_web/utils/media.dart';

class VideoWebviewAppleImpl
    extends VideoWebviewController<PlatformInAppWebViewController> {
  PlatformHeadlessInAppWebView? headlessWebView;
  bool hasInjectedScripts = false;

  @override
  Future<void> init() async {
    headlessWebView ??= PlatformHeadlessInAppWebView(
      PlatformHeadlessInAppWebViewCreationParams(
        initialUserScripts: UnmodifiableListView<UserScript>([
          UserScript(
            source: '''
            function removeLazyLoading() {
              document.querySelectorAll('iframe[loading="lazy"]').forEach(iframe => {
                console.log('Removing lazy loading from:', iframe.src);
                iframe.removeAttribute('loading');
              });
            }
            if (document.readyState === 'loading') {
              document.addEventListener('DOMContentLoaded', removeLazyLoading);
            } else {
              removeLazyLoading();
            }
          ''',
            injectionTime: UserScriptInjectionTime.AT_DOCUMENT_END,
          ),
        ]),
        initialSettings: InAppWebViewSettings(
          userAgent: getRandomUA(),
          mediaPlaybackRequiresUserGesture: true,
          useOnLoadResource: false,
          cacheEnabled: false,
          isInspectable: false,
          contentBlockers: [
            ContentBlocker(
              trigger: ContentBlockerTrigger(
                  urlFilter: r"^https?://.+?devtools-detector\.js",
                  resourceType: [
                    ContentBlockerTriggerResourceType.SCRIPT,
                  ]),
              action:
                  ContentBlockerAction(type: ContentBlockerActionType.BLOCK),
            ),
            ContentBlocker(
              trigger: ContentBlockerTrigger(urlFilter: '.*', resourceType: [
                ContentBlockerTriggerResourceType.IMAGE,
              ]),
              action:
                  ContentBlockerAction(type: ContentBlockerActionType.BLOCK),
            ),
            ContentBlocker(
              trigger: ContentBlockerTrigger(
                  urlFilter: r"^https?://.+?googleads",
                  resourceType: [
                    ContentBlockerTriggerResourceType.DOCUMENT,
                  ]),
              action:
                  ContentBlockerAction(type: ContentBlockerActionType.BLOCK),
            ),
            ContentBlocker(
              trigger: ContentBlockerTrigger(
                  urlFilter: r"^https?://.+?googlesyndication\.com",
                  resourceType: [
                    ContentBlockerTriggerResourceType.DOCUMENT,
                  ]),
              action:
                  ContentBlockerAction(type: ContentBlockerActionType.BLOCK),
            ),
            ContentBlocker(
              trigger: ContentBlockerTrigger(
                  urlFilter: r"^https?://.+?prestrain\.html",
                  resourceType: [
                    ContentBlockerTriggerResourceType.DOCUMENT,
                  ]),
              action:
                  ContentBlockerAction(type: ContentBlockerActionType.BLOCK),
            ),
            ContentBlocker(
              trigger: ContentBlockerTrigger(
                  urlFilter: r"^https?://.+?prestrain%2Ehtml",
                  resourceType: [
                    ContentBlockerTriggerResourceType.DOCUMENT,
                  ]),
              action:
                  ContentBlockerAction(type: ContentBlockerActionType.BLOCK),
            ),
            ContentBlocker(
              trigger: ContentBlockerTrigger(
                  urlFilter: r"^https?://.+?adtrafficquality",
                  resourceType: [
                    ContentBlockerTriggerResourceType.DOCUMENT,
                  ]),
              action:
                  ContentBlockerAction(type: ContentBlockerActionType.BLOCK),
            ),
          ],
        ),
        onWebViewCreated: (controller) {
          KazumiLogger().i('WebView: created');
          webviewController = controller;
          initEventController.add(true);
        },
        onLoadStart: (controller, url) {
          logEventController.add('started loading: $url');
        },
        onLoadStop: (controller, url) {
          logEventController.add('loading completed: $url');
        },
        onReceivedError: (controller, request, error) {
          KazumiLogger().e(
              'WebView: error: ${error.toString()} - Request: ${request.url}');
        },
      ),
    );
    await headlessWebView?.run();
  }

  @override
  Future<void> loadUrl(String url, bool useLegacyParser,
      {int offset = 0}) async {
    await unloadPage();
    if (!hasInjectedScripts) {
      addJavaScriptHandlers(useLegacyParser);
      await addUserScripts(useLegacyParser);
      hasInjectedScripts = true;
    }
    count = 0;
    this.offset = offset;
    isIframeLoaded = false;
    isVideoSourceLoaded = false;
    videoLoadingEventController.add(true);

    await webviewController?.loadUrl(urlRequest: URLRequest(url: WebUri(url)));
  }

  void addJavaScriptHandlers(bool useLegacyParser) {
    logEventController.add('Adding LogBridge handler');
    webviewController?.addJavaScriptHandler(
        handlerName: 'LogBridge',
        callback: (args) {
          String message = args[0].toString();
          if (message.contains('about:blank')) {
            return;
          }
          logEventController.add(message);
        });

    if (useLegacyParser) {
      logEventController.add('Adding JSBridgeDebug handler');
      webviewController?.addJavaScriptHandler(
          handlerName: 'JSBridgeDebug',
          callback: (args) {
            String message = args[0].toString();
            logEventController.add('Callback received: $message');
            logEventController.add(
                'If there is audio but no video, please report it to the rule developer.');
            if ((message.contains('http') || message.startsWith('//')) &&
                !message.contains('googleads') &&
                !message.contains('googlesyndication.com') &&
                !message.contains('prestrain.html') &&
                !message.contains('prestrain%2Ehtml') &&
                !message.contains('adtrafficquality')) {
              logEventController.add('Parsing video source $message');
              String encodedUrl = Uri.encodeFull(message);
              if (decodeVideoSource(encodedUrl) != encodedUrl) {
                isIframeLoaded = true;
                isVideoSourceLoaded = true;
                videoLoadingEventController.add(false);
                logEventController.add(
                    'Loading video source ${decodeVideoSource(encodedUrl)}');
                unloadPage();
                final videoUrl = decodeVideoSource(encodedUrl);
                notifyVideoSourceResolved(videoUrl);
              }
            }
          });
    } else {
      logEventController.add('Adding VideoBridgeDebug handler');
      webviewController?.addJavaScriptHandler(
          handlerName: 'VideoBridgeDebug',
          callback: (args) {
            String message = args[0].toString();
            logEventController.add('Callback received: $message');
            if (message.contains('http') && !isVideoSourceLoaded) {
              logEventController.add('Loading video source: $message');
              isIframeLoaded = true;
              isVideoSourceLoaded = true;
              videoLoadingEventController.add(false);
              unloadPage();
              notifySniffedSource(
                message,
                method: args.length > 1 ? args[1]?.toString() : null,
                body: args.length > 2 ? args[2]?.toString() : null,
              );
            }
          });
    }
  }

  Future<void> addUserScripts(bool useLegacyParser) async {
    final List<UserScript> scripts = [];

    if (useLegacyParser) {
      logEventController.add('Adding JSBridgeDebug UserScript');
      const String jsBridgeDebugScript = """
        window.flutter_inappwebview.callHandler('LogBridge', 'JSBridgeDebug script loaded: ' + window.location.href);
        var iframes = document.getElementsByTagName('iframe');
        window.flutter_inappwebview.callHandler('LogBridge', 'The number of iframe tags is ' + iframes.length);
        for (var i = 0; i < iframes.length; i++) {
            var iframe = iframes[i];
            var src = iframe.getAttribute('src');
            if (src) {
              window.flutter_inappwebview.callHandler('JSBridgeDebug', src);
            }
        }
      """;
      scripts.add(UserScript(
        source: jsBridgeDebugScript,
        injectionTime: UserScriptInjectionTime.AT_DOCUMENT_END,
        forMainFrameOnly: false,
      ));
    } else {
      logEventController.add('Adding VideoBridgeDebug UserScripts');
      // 与 Linux 版同源的通用网络/JSON/播放器配置嗅探（官方 blobParserScript 的泛化）：
      // 除 fetch/XHR #EXTM3U 外，还捕获 JSON 媒体地址与 Artplayer/Hls 配置。
      const String blobParserScript = r"""

            (function () {
              var nativePost = function (message) {
                try {
                  if (message.indexOf('playlistMessage:') === 0) {
                    var data = JSON.parse(message.substring('playlistMessage:'.length));
                    window.flutter_inappwebview.callHandler('VideoBridgeDebug', data.url, data.method || 'GET', data.body);
                  }
                } catch (e) {}
              };

              var resolved = false;

              function postPlaylist(url, method, body) {
                if (resolved) return;
                resolved = true;
                window.__kazumiResolved = true;
                nativePost('playlistMessage:' + JSON.stringify({
                  url: String(url),
                  method: String(method || 'GET'),
                  body: body === undefined ? null : body
                }));
              }

              function resolveMediaUrl(raw) {
                if (typeof raw !== 'string') return '';
                var s = raw.trim().replace(/^[\s"'`]+|[\s"'`]+$/g, '');
                if (!s) return '';
                if (/^(blob:|data:|javascript:|mailto:)/i.test(s)) return '';
                var u = '';
                try {
                  u = new URL(s, location.href).href;
                } catch (e) {
                  return '';
                }
                if (!/^https?:/i.test(u)) return '';
                if (!/\.(?:m3u8|mp4)(?:[?#]|$)/i.test(u)) return '';
                if (/googleads|googlesyndication|doubleclick|adtrafficquality|prestrain/i.test(u)) return '';
                return u;
              }

              function extractMediaUrls(value, depth) {
                if (depth > 5 || value === null || value === undefined) return [];
                if (typeof value === 'string') {
                  var direct = resolveMediaUrl(value);
                  if (direct) return [direct];
                  return /https?:\/\/[^\s"'<>]+?\.(?:m3u8|mp4)(?:[?#]|$)/i.test(value) ? [value] : [];
                }
                if (Array.isArray(value)) {
                  var arr = [];
                  for (var i = 0; i < value.length && arr.length === 0; i++) {
                    arr = extractMediaUrls(value[i], depth + 1);
                  }
                  return arr;
                }
                if (typeof value === 'object') {
                  var preferredKeys = ['url', 'playUrl', 'play_url', 'videoUrl', 'video_url', 'm3u8', 'm3u8Url', 'src', 'file', 'path', 'link'];
                  for (var k = 0; k < preferredKeys.length; k++) {
                    var key = preferredKeys[k];
                    if (Object.prototype.hasOwnProperty.call(value, key)) {
                      var preferred = extractMediaUrls(value[key], depth + 1);
                      if (preferred.length) return preferred;
                    }
                  }
                  var keys = Object.keys(value);
                  for (var j = 0; j < keys.length; j++) {
                    var found = extractMediaUrls(value[keys[j]], depth + 1);
                    if (found.length) return found;
                  }
                }
                return [];
              }

              function looksLikeM3u8(text) {
                return typeof text === 'string' && text.trim().indexOf('#EXTM3U') === 0;
              }

              function handleText(url, method, text) {
                if (resolved || typeof text !== 'string') return false;
                var trimmed = text.trim();
                if (looksLikeM3u8(trimmed)) {
                  postPlaylist(url, method, text);
                  return true;
                }
                if (trimmed.charAt(0) === '{' || trimmed.charAt(0) === '[') {
                  try {
                    var urls = extractMediaUrls(JSON.parse(trimmed), 0);
                    if (urls.length) {
                      postPlaylist(urls[0], 'GET', null);
                      return true;
                    }
                  } catch (e) {}
                }
                return false;
              }

              var fetchMethods = new WeakMap();
              var fetchUrls = new WeakMap();
              var nativeFetch = window.fetch;
              if (nativeFetch) {
                window.fetch = function (input, init) {
                  if (resolved) return new Promise(function () {});
                  var inputUrl = typeof input === 'string' ? input : (input && input.url) || '';
                  var method = String((init && init.method) || (input && input.method) || 'GET').toUpperCase();
                  return nativeFetch.apply(window, arguments).then(function (response) {
                    fetchMethods.set(response, method);
                    fetchUrls.set(response, inputUrl);
                    var contentType = '';
                    try {
                      contentType = (response.headers && response.headers.get && response.headers.get('content-type')) || '';
                    } catch (e) {}
                    var isJson = contentType.toLowerCase().indexOf('json') >= 0;
                    var isM3u8 = /mpegurl|m3u8/i.test(contentType) ||
                      /\.m3u8(?:[?#]|$)/i.test(response.url || inputUrl || '');
                    if (!isJson && !isM3u8) return response;
                    var contentLength = -1;
                    try {
                      var cl = response.headers && response.headers.get && response.headers.get('content-length');
                      if (cl) contentLength = parseInt(cl, 10);
                    } catch (e) {}
                    if (contentLength > 2 * 1024 * 1024) return response;
                    var clone;
                    try {
                      clone = response.clone();
                    } catch (e) {
                      return response;
                    }
                    return clone.text().then(function (text) {
                      if (looksLikeM3u8(text)) {
                        if (!clone.__kazumiPosted) {
                          clone.__kazumiPosted = true;
                          postPlaylist(response.url || inputUrl, method, text);
                        }
                        return new Promise(function () {});
                      }
                      if (isJson) {
                        try {
                          var urls = extractMediaUrls(JSON.parse(text), 0);
                          if (urls.length) {
                            postPlaylist(urls[0], 'GET', null);
                            return new Promise(function () {});
                          }
                        } catch (e) {}
                      }
                      return response;
                    }).catch(function () {
                      return response;
                    });
                  });
                };
              }

              var nativeResponseText = window.Response && window.Response.prototype && window.Response.prototype.text;
              if (nativeResponseText) {
                window.Response.prototype.text = function () {
                  var self = this;
                  return new Promise(function (resolve, reject) {
                    nativeResponseText.call(self).then(function (text) {
                      if (looksLikeM3u8(text)) {
                        if (!self.__kazumiPosted) {
                          self.__kazumiPosted = true;
                          postPlaylist(self.url || fetchUrls.get(self) || '', fetchMethods.get(self) || 'GET', text);
                        }
                        return;
                      }
                      resolve(text);
                    }).catch(reject);
                  });
                };
              }

              function handleXhrDone(xhr) {
                if (resolved) return false;
                try {
                  var responseType = xhr.responseType;
                  var text = '';
                  if (responseType === '' || responseType === 'text') {
                    text = xhr.responseText || '';
                  } else if (responseType === 'arraybuffer' && xhr.response) {
                    if (typeof TextDecoder !== 'undefined') {
                      text = new TextDecoder('utf-8').decode(new Uint8Array(xhr.response));
                    }
                  } else if (responseType === 'json') {
                    var jsonUrls = extractMediaUrls(xhr.response, 0);
                    if (jsonUrls.length) {
                      postPlaylist(jsonUrls[0], 'GET', null);
                      return true;
                    }
                    return false;
                  } else {
                    return false;
                  }
                  return handleText(xhr.responseURL || xhr.__kazumiUrl || '', xhr.__kazumiMethod || 'GET', text);
                } catch (e) {
                  return false;
                }
              }

              var nativeOpen = XMLHttpRequest.prototype.open;
              XMLHttpRequest.prototype.open = function (method, url) {
                var self = this;
                self.__kazumiMethod = String(method || 'GET').toUpperCase();
                self.__kazumiUrl = String(url || '');
                self.addEventListener('readystatechange', function (event) {
                  if (self.readyState !== 4 || resolved) return;
                  if (handleXhrDone(self)) {
                    try { event.stopImmediatePropagation(); } catch (e) {}
                  }
                });
                self.addEventListener('load', function () {
                  if (resolved) return;
                  handleXhrDone(self);
                });
                return nativeOpen.apply(this, arguments);
              };

              var nativeSend = XMLHttpRequest.prototype.send;
              XMLHttpRequest.prototype.send = function () {
                if (resolved) return;
                return nativeSend.apply(this, arguments);
              };

              // 泛化：部分播放器页把媒体地址只交给 JS 播放器（Artplayer/Hls），既不写进
              // DOM 属性也不一定在无头 WebKitGTK 中发起网络请求。这里在 documentStart
              // 包装全局播放器构造器/loadSource，捕获其配置中的媒体地址（支持相对 URL），
              // 与官方 WebView 嗅探互补，不依赖具体源或页面结构。
              function captureFromValue(value) {
                if (resolved || value === null || value === undefined) return false;
                try {
                  var urls = extractMediaUrls(value, 0);
                  if (urls.length) {
                    postPlaylist(urls[0], 'GET', null);
                    return true;
                  }
                } catch (e) {}
                return false;
              }

              function wrapArtplayer(Orig) {
                if (typeof Orig !== 'function' || Orig.__kazumiWrapped) return Orig;
                function Wrapped(option) {
                  try {
                    captureFromValue(option);
                  } catch (e) {}
                  return new Orig(option);
                }
                try {
                  Wrapped.prototype = Orig.prototype;
                } catch (e) {}
                try {
                  for (var k in Orig) {
                    if (Object.prototype.hasOwnProperty.call(Orig, k)) Wrapped[k] = Orig[k];
                  }
                } catch (e) {}
                try {
                  Object.defineProperty(Wrapped, '__kazumiWrapped', { value: true });
                } catch (e) {}
                return Wrapped;
              }

              function wrapHls(Orig) {
                if (typeof Orig !== 'function' || !Orig.prototype || Orig.prototype.__kazumiHlsHooked) return Orig;
                function wrapLoad(fn) {
                  return function (src) {
                    try {
                      if (!resolved) {
                        var u = resolveMediaUrl(src);
                        if (u) postPlaylist(u, 'GET', null);
                      }
                    } catch (e) {}
                    return fn.apply(this, arguments);
                  };
                }
                try {
                  var existing = Orig.prototype.loadSource;
                  if (typeof existing === 'function') {
                    Orig.prototype.loadSource = wrapLoad(existing);
                  } else {
                    // 有的页面先定义构造函数、随后才挂 prototype.loadSource，用访问器拦截后续赋值。
                    var backing = null;
                    Object.defineProperty(Orig.prototype, 'loadSource', {
                      configurable: true,
                      enumerable: true,
                      get: function () { return backing; },
                      set: function (fn) { backing = typeof fn === 'function' ? wrapLoad(fn) : fn; }
                    });
                  }
                  Orig.prototype.__kazumiHlsHooked = true;
                } catch (e) {}
                return Orig;
              }

              var _artplayer;
              try {
                Object.defineProperty(window, 'Artplayer', {
                  configurable: true,
                  enumerable: true,
                  get: function () { return _artplayer; },
                  set: function (value) { _artplayer = wrapArtplayer(value); }
                });
              } catch (e) {}

              var _hls;
              try {
                Object.defineProperty(window, 'Hls', {
                  configurable: true,
                  enumerable: true,
                  get: function () { return _hls; },
                  set: function (value) { _hls = wrapHls(value); }
                });
              } catch (e) {}
            })();
      """;

      // 与 Linux 版同源的通用播放器 DOM/配置扫描（官方 videoTagParserScript 的泛化）：
      // 除 <video>/<source> 外，也识别 data-url 等播放器属性、相对 URL 与动态插入节点。
      const String videoTagParserScript = r"""
        (function () {
          var posted = false;
          var BLOCKED = ['googleads', 'googlesyndication.com', 'doubleclick.net', 'adtrafficquality', 'prestrain'];
          var MEDIA_ATTRS = [
            'data-url', 'data-src', 'data-video', 'data-video-url', 'data-play', 'data-play-url',
            'data-player', 'data-file', 'data-m3u8', 'data-m3u8-url', 'data-hls', 'data-stream',
            'data-stream-url', 'data-source', 'data-src-url', 'data-config', 'data-options',
            'data-setup', 'data-settings', 'data-init'
          ];
          var MEDIA_RE = /(?:https?:)?\/\/[^\s"'<>\\]+?\.(?:m3u8|mp4)(?![A-Za-z0-9_.])(?:\?[^\s"'<>\\]*)?|\/[^\s"'<>\\]+?\.(?:m3u8|mp4)(?![A-Za-z0-9_.])(?:\?[^\s"'<>\\]*)?|[A-Za-z0-9_][A-Za-z0-9_.\/-]*\.(?:m3u8|mp4)(?![A-Za-z0-9_.])(?:\?[^\s"'<>\\]*)?/gi;

          function isBlocked(url) {
            var lower = String(url || '').toLowerCase();
            for (var i = 0; i < BLOCKED.length; i++) {
              if (lower.indexOf(BLOCKED[i]) >= 0) return true;
            }
            return false;
          }

          function normalizeText(raw) {
            var s = String(raw || '');
            s = s.split('\\/').join('/');
            s = s.split('\\u002F').join('/').split('\\u002f').join('/');
            s = s.split('\\u003A').join(':').split('\\u003a').join(':');
            s = s.split('\\u0026').join('&').split('\\u003D').join('=').split('\\u003d').join('=');
            s = s.split('\\u003F').join('?').split('\\u003f').join('?');
            s = s.split('\\u0023').join('#').split('\\u0025').join('%');
            s = s.split('&amp;').join('&').split('&quot;').join('"').split('&#39;').join("'");
            return s;
          }

          function resolveMediaUrl(raw) {
            var s = normalizeText(raw).trim();
            if (!s) return '';
            s = s.replace(/^[\s"'`(\[{]+|[\s"'`)\]}]+$/g, '');
            if (!s) return '';
            if (/^(blob:|data:|javascript:|mailto:)/i.test(s)) return '';
            var u = '';
            try {
              u = new URL(s, location.href).href;
            } catch (e) {
              return '';
            }
            if (!/^https?:/i.test(u)) return '';
            if (!/\.(?:m3u8|mp4)(?:[?#]|$)/i.test(u)) return '';
            if (isBlocked(u)) return '';
            return u;
          }

          function extractMediaUrls(text) {
            var out = [];
            if (!text) return out;
            var s = normalizeText(text);
            var m;
            MEDIA_RE.lastIndex = 0;
            while ((m = MEDIA_RE.exec(s)) !== null) {
              var u = resolveMediaUrl(m[0]);
              if (u && out.indexOf(u) < 0) out.push(u);
              if (out.length >= 4) break;
            }
            return out;
          }

          function postPlaylist(url) {
            if (posted || !url) return;
            posted = true;
            window.__kazumiPostedPlaylist = true;
            try { window.flutter_inappwebview.callHandler('VideoBridgeDebug', String(url), 'GET', null); } catch (e) {}
          }

          function postVideo(url) {
            if (posted || !url || url.indexOf('http') < 0) return;
            posted = true;
            window.__kazumiVideoPosted = true;
            try { window.flutter_inappwebview.callHandler('VideoBridgeDebug', url); } catch (e) {}
          }

          function postFromMediaValue(raw) {
            if (posted || !raw) return;
            var direct = resolveMediaUrl(raw);
            if (direct) {
              postPlaylist(direct);
              return;
            }
            var urls = extractMediaUrls(raw);
            if (urls.length) postPlaylist(urls[0]);
          }

          function processVideoElement(video) {
            if (posted || !video) return;
            var raw = video.getAttribute('src');
            if (raw && raw.indexOf('blob:') !== 0 && !isBlocked(raw)) {
              var resolved = '';
              try {
                resolved = video.src || new URL(normalizeText(raw), location.href).href;
              } catch (e) {}
              if (resolved && /^https?:/i.test(resolved)) {
                postVideo(resolved);
                return;
              }
            }
            var sources = video.getElementsByTagName('source');
            for (var i = 0; i < sources.length; i++) {
              var sraw = sources[i].getAttribute('src');
              if (sraw && sraw.indexOf('blob:') !== 0 && !isBlocked(sraw)) {
                var su = '';
                try {
                  su = sources[i].src || new URL(normalizeText(sraw), location.href).href;
                } catch (e) {}
                if (su && /^https?:/i.test(su)) {
                  postVideo(su);
                  return;
                }
              }
            }
          }

          function scanElementStrong(el) {
            if (posted || !el || el.nodeType !== 1) return;
            var attrs = el.attributes || [];
            for (var i = 0; i < attrs.length && !posted; i++) {
              var name = String(attrs[i].name || '').toLowerCase();
              var value = attrs[i].value || '';
              if (!value) continue;
              if (MEDIA_ATTRS.indexOf(name) >= 0) {
                postFromMediaValue(value);
              } else if ((name.indexOf('data-') === 0 || name.indexOf('on') === 0) && /\.(?:m3u8|mp4)(?:[?#]|$)/i.test(value)) {
                postFromMediaValue(value);
              }
            }
          }

          function scanNode(node) {
            if (posted || !node) return;
            if (node.nodeType === 1) {
              var tag = (node.tagName || '').toLowerCase();
              if (tag === 'video' || tag === 'source' || tag === 'audio') processVideoElement(node);
              if (!posted) scanElementStrong(node);
            }
            if (node.querySelectorAll && !posted) {
              var nodes = node.querySelectorAll('*');
              for (var i = 0; i < nodes.length && !posted; i++) {
                var el = nodes[i];
                var t = (el.tagName || '').toLowerCase();
                if (t === 'video' || t === 'source' || t === 'audio') processVideoElement(el);
                if (!posted) scanElementStrong(el);
              }
            }
          }

          scanNode(document);

          var observer = new MutationObserver(function (mutations) {
            if (posted) return;
            for (var i = 0; i < mutations.length && !posted; i++) {
              var m = mutations[i];
              if (m.type === 'attributes' && m.target) {
                var tag = (m.target.tagName || '').toLowerCase();
                if (tag === 'video' || tag === 'source' || tag === 'audio') processVideoElement(m.target);
                if (!posted) scanElementStrong(m.target);
              } else if (m.addedNodes) {
                for (var j = 0; j < m.addedNodes.length && !posted; j++) {
                  scanNode(m.addedNodes[j]);
                }
              }
            }
          });

          try {
            observer.observe(document.documentElement || document.body, {
              childList: true,
              subtree: true,
              attributes: true,
              attributeFilter: ['src'].concat(MEDIA_ATTRS)
            });
          } catch (e) {}
        })();
    """;
      scripts.add(UserScript(
        source: blobParserScript,
        injectionTime: UserScriptInjectionTime.AT_DOCUMENT_START,
        forMainFrameOnly: false,
      ));
      scripts.add(UserScript(
        source: videoTagParserScript,
        injectionTime: UserScriptInjectionTime.AT_DOCUMENT_END,
        forMainFrameOnly: false,
      ));
    }

    await webviewController?.addUserScripts(
      userScripts: scripts,
    );
  }

  @override
  Future<void> unloadPage() async {
    await webviewController!
        .loadUrl(urlRequest: URLRequest(url: WebUri("about:blank")));
  }

  @override
  Future<void> dispose() async {
    await headlessWebView?.dispose();
    headlessWebView = null;
    webviewController = null;
    disposeEventControllers();
  }
}
