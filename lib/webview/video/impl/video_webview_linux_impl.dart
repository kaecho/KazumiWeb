import 'dart:async';
import 'dart:convert';
import 'package:kazumi_web/webview/video/video_webview_controller.dart';
import 'package:kazumi_web/services/storage/storage.dart';
import 'package:kazumi_web/services/network/proxy_utils.dart';
import 'package:kazumi_web/services/logging/logger.dart';
import 'package:webkit_webview/webkit_webview.dart';
import 'package:kazumi_web/utils/media.dart';
import 'package:kazumi_web/services/video_source/video_source_format.dart';

class VideoWebviewLinuxImpl extends VideoWebviewController<WebkitWebview> {
  bool bridgeInited = false;

  @override
  Future<void> init() async {
    final proxyConfig = _getProxyConfiguration();
    webviewController ??= await WebkitWindow.create(
      configuration: WebkitConfiguration(
        headless: true,
        proxy: proxyConfig,
        userScripts: const [
          WebkitUserScript(
              source: blobScript,
              injectionTime: WebkitUserScriptInjectionTime.documentStart,
              forAllFrames: true),
          WebkitUserScript(
              source: iframeScript,
              injectionTime: WebkitUserScriptInjectionTime.documentEnd,
              forAllFrames: true),
          WebkitUserScript(
              source: videoScript,
              injectionTime: WebkitUserScriptInjectionTime.documentEnd,
              forAllFrames: true)
        ],
      ),
    );
    webviewController!.setOnWebProcessTerminatedCallback((reason) {
      KazumiLogger().w('WebView: web process terminated ($reason)');
      if (!logEventController.isClosed) {
        logEventController.add('Web process terminated: $reason');
      }
      if (!processTerminatedEventController.isClosed) {
        processTerminatedEventController.add(null);
      }
    });
    bridgeInited = false;
    initEventController.add(true);
  }

  WebkitProxy? _getProxyConfiguration() {
    final bool proxyEnable = GStorage.getSetting(SettingsKeys.proxyEnable);
    if (!proxyEnable) {
      return null;
    }

    final String proxyUrl = GStorage.getSetting(SettingsKeys.proxyUrl);
    final parsed = ProxyUtils.parseProxyUrl(proxyUrl);
    if (parsed == null) {
      return null;
    }

    final (host, port) = parsed;
    KazumiLogger().i('WebView: 代理设置成功 $host:$port');
    return WebkitProxy(host: host, port: port);
  }

  Future<void> initBridge(bool useLegacyParser) async {
    await initJSBridge(useLegacyParser);
    bridgeInited = true;
  }

  @override
  Future<void> loadUrl(String url, bool useLegacyParser,
      {int offset = 0}) async {
    await unloadPage();
    if (!bridgeInited) {
      await initBridge(useLegacyParser);
    }
    count = 0;
    this.offset = offset;
    isIframeLoaded = false;
    isVideoSourceLoaded = false;
    videoLoadingEventController.add(true);
    webviewController!.launch(url);
  }

  @override
  Future<void> unloadPage() async {
    await redirect2Blank();
  }

  @override
  Future<void> dispose() async {
    webviewController?.close();
    webviewController = null;
    bridgeInited = false;
    disposeEventControllers();
  }

  Future<void> initJSBridge(bool useLegacyParser) async {
    webviewController!.addOnWebMessageReceivedCallback((message) async {
      if (message.startsWith('playlistMessage:')) {
        final data = jsonDecode(message.substring('playlistMessage:'.length));
        final String url = data['url'];
        logEventController.add('Callback received: [playlist] $url');
        if (url.contains('http') && !isVideoSourceLoaded) {
          logEventController.add('Loading video source: $url');
          isIframeLoaded = true;
          isVideoSourceLoaded = true;
          videoLoadingEventController.add(false);
          unloadPage();
          final bodyText = data['body'];
          final isHls = (bodyText is String &&
                  bodyText.trimLeft().startsWith('#EXTM3U')) ||
              (Uri.tryParse(url)?.path.toLowerCase().endsWith('.m3u8') ??
                  false);
          notifySniffedSource(
            url,
            method: data['method'],
            body: data['body'],
            format: isHls ? VideoSourceFormat.hls : VideoSourceFormat.auto,
          );
        }
        return;
      }
      if (message.contains('iframeMessage:')) {
        String messageItem =
            Uri.encodeFull(message.replaceFirst('iframeMessage:', ''));
        logEventController
            .add('Callback received: [iframe] ${Uri.decodeFull(messageItem)}');
        if ((messageItem.contains('http') || messageItem.startsWith('//')) &&
            !messageItem.contains('googleads') &&
            !messageItem.contains('googlesyndication.com') &&
            !messageItem.contains('prestrain.html') &&
            !messageItem.contains('prestrain%2Ehtml') &&
            !messageItem.contains('adtrafficquality')) {
          if (decodeVideoSource(messageItem) != Uri.encodeFull(messageItem) &&
              useLegacyParser) {
            logEventController.add('Parsing video source $messageItem');
            isIframeLoaded = true;
            isVideoSourceLoaded = true;
            videoLoadingEventController.add(false);
            logEventController
                .add('Loading video source ${decodeVideoSource(messageItem)}');
            unloadPage();
            final videoUrl = decodeVideoSource(messageItem);
            notifyVideoSourceResolved(videoUrl);
          }
        }
      }
      if (message.contains('videoMessage:')) {
        String messageItem =
            Uri.encodeFull(message.replaceFirst('videoMessage:', ''));
        logEventController
            .add('Callback received: [video] ${Uri.decodeFull(messageItem)}');
        if (messageItem.contains('http')) {
          String videoUrl = Uri.decodeFull(messageItem);
          logEventController.add('Loading video source: $videoUrl');
          isIframeLoaded = true;
          isVideoSourceLoaded = true;
          videoLoadingEventController.add(false);
          unloadPage();
          notifyVideoSourceResolved(videoUrl);
        }
      }
    });
  }

  static const String iframeScript = """
    var iframes = document.getElementsByTagName('iframe');
    for (var i = 0; i < iframes.length; i++) {
        var iframe = iframes[i];
        var src = iframe.getAttribute('src');
        if (src) {
          window.webkit.messageHandlers.msgToNative.postMessage('iframeMessage:' + src);
        }
    }
  """;

  // 对齐官方 videoScript（<video>/<source> + MutationObserver）并泛化：
  // 额外扫描播放器常见配置属性（data-url/data-src/...，含 data-config JSON）
  // 与相对 URL；用于 cloudplay/ArtPlayer 等把 m3u8 写在页面属性里的播放器页，
  // 不依赖页面自身 hls.js 发起请求（无头 WebKitGTK 无 MSE 时不会请求）。
  static const String videoScript = r"""
    (function () {
      var nativePost = function (message) {
        try {
          window.webkit.messageHandlers.msgToNative.postMessage(message);
        } catch (e) {}
      };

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
        nativePost('playlistMessage:' + JSON.stringify({ url: String(url), method: 'GET', body: null }));
      }

      function postVideo(url) {
        if (posted || !url || url.indexOf('http') < 0) return;
        posted = true;
        window.__kazumiVideoPosted = true;
        nativePost('videoMessage:' + url);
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

  // Runs at documentStart in every frame. Besides the original fetch/XHR
  // sniffing, this also inspects JSON responses for direct media URLs and
  // stops the page once a source is found.
  //
  // Why: some rules (e.g. DM84) embed a third-party player (hhplayer/ArtPlayer
  // + hls.js) that resolves the stream through a JSON `/api/parse` call before
  // handing it to hls.js. hls.js then drives the WebKitGTK web process into a
  // hang/crash, so waiting for its m3u8 XHR never completes. Capturing the URL
  // from the JSON response and blocking the page's follow-up work lets the
  // native side unload the page before hls.js starts.
  static const String blobScript = r"""
    (function () {
      var nativePost = function (message) {
        try {
          window.webkit.messageHandlers.msgToNative.postMessage(message);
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
          Object.setPrototypeOf(Wrapped, Orig);
        } catch (e) {}
        try {
          var own = Object.getOwnPropertyNames ? Object.getOwnPropertyNames(Orig) : Object.keys(Orig);
          for (var i = 0; i < own.length; i++) {
            var k = own[i];
            if (k === 'prototype' || k === 'length' || k === 'name' || k === 'arguments' || k === 'caller') continue;
            try { Wrapped[k] = Orig[k]; } catch (e) {}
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

  Future<void> redirect2Blank() async {
    webviewController?.launch("about:blank");
  }
}
