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

  static const String videoScript = """
    function processVideoElement(video) {
      let src = video.getAttribute('src');
      if (src && src.includes('http') && !src.startsWith('blob:') && !src.includes('googleads')) {
        src = video.src;
        window.webkit.messageHandlers.msgToNative.postMessage('videoMessage:' + src);
        return;
      }
      const sources = video.getElementsByTagName('source');
      for (let source of sources) {
        src = source.getAttribute('src');
        if (src && src.includes('http') && !src.startsWith('blob:') && !src.includes('googleads')) {
          src = source.src;
          window.webkit.messageHandlers.msgToNative.postMessage('videoMessage:' + src);
          return;
        }
      }
    }

    document.querySelectorAll('video').forEach(processVideoElement);

    const _observer = new MutationObserver((mutations) => {
      mutations.forEach(mutation => {
        if (mutation.type === 'attributes' && mutation.target.nodeName === 'VIDEO') {
          processVideoElement(mutation.target);
        }
        mutation.addedNodes.forEach(node => {
          if (node.nodeName === 'VIDEO') processVideoElement(node);
          if (node.querySelectorAll) {
            node.querySelectorAll('video').forEach(processVideoElement);
          }
        });
      });  
    });

    _observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['src']
    });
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

      function extractMediaUrls(value, depth) {
        if (depth > 5 || value === null || value === undefined) return [];
        if (typeof value === 'string') {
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
    })();
  """;

  Future<void> redirect2Blank() async {
    webviewController?.launch("about:blank");
  }
}
