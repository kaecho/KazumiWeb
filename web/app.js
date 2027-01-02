"use strict";

const $app = document.getElementById("app");
const $navRail = document.getElementById("nav-rail");

// ====== 服务端设置（/api/settings） ======
// 键与 backend SETTINGS_SPEC 2.1 对齐；GET 缺失的键用默认值补齐，离线时读
// localStorage.kzSettingsCache 兜底，并同步维护 window.KZ_SETTINGS。
const KZ_SETTINGS_DEFAULTS = {
  enableBangumiProxy: false,
  enableGitProxy: false,
  proxyEnable: false,
  forceAdBlocker: false,
  rulesMirror: "",
  ruleRepositoryUrl: "",
  proxyUrl: "",
  danmakuChConvert: 0,
  themeMode: "system",
  themeColor: "default",
  oledEnhance: false,
  useSystemFont: false,
  showRating: true,
  defaultStartupPage: "popular",
  defaultCollectLayout: "list",
  bangumiSyncEnable: false,
  bangumiTokenConfigured: false,
};
const KZ_SETTINGS_CACHE_KEY = "kzSettingsCache";
const KZ_THEME_CACHE_KEY = "kzThemeCache";
const KZ_SETTINGS_STATE = { loaded: false, serverOk: false, fromCache: false, error: null };
const KZ_THEME_STATE = { source: "none" };
const THEME_MODES = ["system", "light", "dark"];
const STARTUP_TABS = ["popular", "timeline", "collect", "my"];

function readSettingsCache() {
  try {
    const raw = JSON.parse(localStorage.getItem(KZ_SETTINGS_CACHE_KEY) || "null");
    return raw && typeof raw === "object" && !Array.isArray(raw) ? raw : null;
  } catch (_) { return null; }
}
function persistSettingsCache(data) {
  try { localStorage.setItem(KZ_SETTINGS_CACHE_KEY, JSON.stringify(data)); } catch (_) {}
}
function settingsSnapshot() {
  return Object.assign({}, KZ_SETTINGS_DEFAULTS, window.KZ_SETTINGS || {});
}
function settingValue(key) {
  const s = settingsSnapshot();
  return Object.prototype.hasOwnProperty.call(s, key) ? s[key] : KZ_SETTINGS_DEFAULTS[key];
}
// 合并服务端结果/缓存进内存与 localStorage；返回最新快照
function mergeSettingsCache(data) {
  const merged = Object.assign({}, settingsSnapshot(), data || {});
  window.KZ_SETTINGS = merged;
  persistSettingsCache(merged);
  return merged;
}
async function loadSettings() {
  try {
    const fresh = await fetchJson("/api/settings");
    const merged = mergeSettingsCache(fresh);
    KZ_SETTINGS_STATE.loaded = true;
    KZ_SETTINGS_STATE.serverOk = true;
    KZ_SETTINGS_STATE.fromCache = false;
    KZ_SETTINGS_STATE.error = null;
    applySettings();
    return merged;
  } catch (e) {
    const cached = readSettingsCache();
    const merged = mergeSettingsCache(cached || {});
    KZ_SETTINGS_STATE.loaded = true;
    KZ_SETTINGS_STATE.serverOk = false;
    KZ_SETTINGS_STATE.fromCache = !!cached;
    KZ_SETTINGS_STATE.error = e;
    applySettings();
    return merged;
  }
}
async function putServerSettings(patch) {
  const saved = await fetchJsonPut("/api/settings", patch);
  const merged = mergeSettingsCache(saved);
  KZ_SETTINGS_STATE.loaded = true;
  KZ_SETTINGS_STATE.serverOk = true;
  KZ_SETTINGS_STATE.fromCache = false;
  KZ_SETTINGS_STATE.error = null;
  applySettings();
  return merged;
}
// 展示类设置（showRating / defaultStartupPage / defaultCollectLayout）在渲染处按需读取；
// 主题属性优先由 applyTheme/loadTheme 应用。若 /api/theme 失败但 /api/settings 成功
// （或 theme 尚未返回），这里用设置缓存同步深浅/字体/OLED，避免主题不生效。
function syncThemeAttrsFromSettings() {
  const root = document.documentElement;
  const s = settingsSnapshot();
  const mode = THEME_MODES.includes(s.themeMode) ? s.themeMode : "system";
  root.dataset.theme = mode === "system" ? "auto" : mode;
  if (s.useSystemFont) root.dataset.font = "system"; else delete root.dataset.font;
  if (s.oledEnhance) root.dataset.oled = "true"; else delete root.dataset.oled;
}
function applySettings() {
  if (!window.KZ_SETTINGS) window.KZ_SETTINGS = settingsSnapshot();
  if (KZ_SETTINGS_STATE.serverOk || KZ_THEME_STATE.source !== "server") syncThemeAttrsFromSettings();
}

// ====== Theme ======
// 把 ColorScheme + textTheme 写到一个独立 <style id="theme-tokens">，每次
// applyTheme 重写整段。这样可以同时为 light/dark/auto 三种 data-theme 状态
// 都准备好 CSS 变量，切换模式时浏览器无须再发请求。
// 深色模式 / 系统字体 / OLED 以服务端为准（/api/theme 优先，接口失败时回退设置缓存）。
function applyTheme(theme) {
  theme = theme || {};
  const root = document.documentElement;
  const s = settingsSnapshot();
  const mode = THEME_MODES.includes(theme.themeMode)
    ? theme.themeMode
    : (THEME_MODES.includes(s.themeMode) ? s.themeMode : "system");
  root.dataset.theme = mode === "system" ? "auto" : mode;
  const useSystemFont = typeof theme.useSystemFont === "boolean" ? theme.useSystemFont : !!s.useSystemFont;
  if (useSystemFont) root.dataset.font = "system"; else delete root.dataset.font;
  const oled = typeof theme.oledEnhance === "boolean" ? theme.oledEnhance : !!s.oledEnhance;
  if (oled) root.dataset.oled = "true"; else delete root.dataset.oled;

  let style = document.getElementById("theme-tokens");
  if (!style) {
    style = document.createElement("style");
    style.id = "theme-tokens";
    document.head.append(style);
  }

  const lines = [];

  if (theme.schemes) {
    const lightVars = schemeToCssVars(theme.schemes.light);
    const darkVars = schemeToCssVars(theme.schemes.dark);
    if (lightVars) {
      lines.push(':root[data-theme="light"] {', lightVars, '}');
      lines.push(':root[data-theme="auto"] {', lightVars, '}');
    }
    if (darkVars) {
      lines.push(':root[data-theme="dark"] {', darkVars, '}');
      lines.push('@media (prefers-color-scheme: dark) {');
      lines.push('  :root[data-theme="auto"] {', darkVars, '  }');
      lines.push('}');
    }
    // 关掉 styles.css 里的兜底暗色方案，避免和宿主配色打架
    root.classList.add("has-theme");
  } else if (theme.primaryColor) {
    root.style.setProperty("--primary", theme.primaryColor);
    root.style.setProperty("--primary-container", hexToRgba(theme.primaryColor, 0.16));
  }

  if (theme.typography) {
    const typoLines = [':root {'];
    for (const [role, geom] of Object.entries(theme.typography)) {
      if (!geom) continue;
      const kebab = camelToKebab(role);
      if (geom.size != null) typoLines.push('  --' + kebab + '-size: ' + geom.size + 'px;');
      if (geom.weight != null) typoLines.push('  --' + kebab + '-weight: ' + geom.weight + ';');
      if (geom.letterSpacing != null) typoLines.push('  --' + kebab + '-letter-spacing: ' + geom.letterSpacing + 'px;');
      if (geom.height != null) typoLines.push('  --' + kebab + '-height: ' + geom.height + ';');
    }
    typoLines.push('}');
    lines.push(typoLines.join('\n'));
  }

  style.textContent = lines.join('\n');
}

function schemeToCssVars(scheme) {
  if (!scheme) return null;
  const out = [];
  for (const [k, v] of Object.entries(scheme)) {
    out.push('  --' + camelToKebab(k) + ': ' + v + ';');
  }
  return out.join('\n');
}

function camelToKebab(s) {
  return s.replace(/([A-Z])/g, '-$1').toLowerCase();
}

function hexToRgba(hex, alpha) {
  const m = /^#([0-9a-f]{6})$/i.exec(hex);
  if (!m) return hex;
  const n = parseInt(m[1], 16);
  return "rgba(" + ((n >> 16) & 0xff) + ", " + ((n >> 8) & 0xff) + ", " + (n & 0xff) + ", " + alpha + ")";
}

// 主题同步走"惰性刷新"：首次加载 + 页面回到可见时拉一次。
// 成功时缓存 /api/theme 响应；离线时优先用缓存配色，其次按设置缓存应用深浅/字体/OLED。
async function loadTheme() {
  try {
    const theme = await fetchJson("/api/theme");
    try { localStorage.setItem(KZ_THEME_CACHE_KEY, JSON.stringify(theme)); } catch (_) {}
    applyTheme(theme);
    KZ_THEME_STATE.source = "server";
  } catch (_) {
    let cached = null;
    try {
      const raw = JSON.parse(localStorage.getItem(KZ_THEME_CACHE_KEY) || "null");
      if (raw && typeof raw === "object" && !Array.isArray(raw)) cached = raw;
    } catch (_) {}
    KZ_THEME_STATE.source = cached ? "cache" : "fallback";
    applyTheme(cached || {});
  }
}
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible") {
    loadTheme();
    loadSettings();
  }
});

// ====== Router / 应用内导航栈 ======
// 应用内维护 navStack/navIndex（sessionStorage 可跨刷新恢复），所有返回按钮走
// 应用内上一层级，不再依赖浏览器 history.back()；浏览器自带前进/后退仍可用。
const NAV_SESSION_KEY = "kzNavStack";
let navStack = [];
let navIndex = -1;

function parseRouteFromHash(hash) {
  let raw = String(hash || "").replace(/^#/, "");
  if (!raw || raw === "/") raw = "/home";
  let [path, query] = raw.split("?");
  if (!path) path = "/home";
  if (path.length > 1) path = path.replace(/\/+$/, "") || "/";
  const params = {};
  if (query) {
    for (const pair of query.split("&")) {
      if (!pair) continue;
      const [k, v] = pair.split("=").map(decodeURIComponent);
      params[k] = v ?? "";
    }
  }
  return { path, params };
}
function go(path, params) {
  const qs = params
    ? "?" + Object.entries(params).map(([k, v]) => encodeURIComponent(k) + "=" + encodeURIComponent(v)).join("&")
    : "";
  location.hash = "#" + path + qs;
}
// 替换当前栈顶并立即渲染（重定向/非法路由用，避免压栈造成返回循环）
function replaceRoute(path, params) {
  const qs = params
    ? "?" + Object.entries(params).map(([k, v]) => encodeURIComponent(k) + "=" + encodeURIComponent(v)).join("&")
    : "";
  const target = "#" + path + qs;
  try { history.replaceState(history.state, "", target); } catch (_) { location.hash = target; }
  if (navIndex >= 0 && navStack.length) {
    if (navIndex > 0 && navStack[navIndex - 1] === target) {
      // 重定向回上一项：退栈而不是压入重复项
      navIndex--;
      navStack = navStack.slice(0, navIndex + 1);
    } else {
      navStack[navIndex] = target;
      navStack = navStack.slice(0, navIndex + 1);
    }
  } else {
    navStack = [target];
    navIndex = 0;
  }
  saveNavState();
  return dispatch();
}
function toHash(path) {
  if (!path) return "#/home";
  if (path.startsWith("#")) return path;
  return "#" + (path.startsWith("/") ? path : "/" + path);
}
function startupTab() {
  let v = settingValue("defaultStartupPage");
  if (typeof v === "string") {
    // 兼容上游路径值（/tab/popular/ 等）；正常已由服务端归一化
    v = v.trim().replace(/^\/?tab\//, "").replace(/\/+$/, "");
  }
  return STARTUP_TABS.includes(v) ? v : "popular";
}
function startupHash() {
  const tab = startupTab();
  return tab === "popular" ? "#/home" : "#/home?tab=" + tab;
}
function resolveHomeTab(params) {
  const t = params && params.tab;
  if (STARTUP_TABS.includes(t)) return t;
  return startupTab();
}

function saveNavState() {
  try {
    sessionStorage.setItem(NAV_SESSION_KEY, JSON.stringify({ stack: navStack, index: navIndex }));
  } catch (_) {}
}
function restoreNavState(hash) {
  try {
    const raw = JSON.parse(sessionStorage.getItem(NAV_SESSION_KEY) || "null");
    if (raw && Array.isArray(raw.stack) && raw.stack.length && Number.isInteger(raw.index)
        && raw.index >= 0 && raw.index < raw.stack.length && raw.stack[raw.index] === hash) {
      const stack = raw.stack.filter((x) => typeof x === "string");
      if (stack.length === raw.stack.length && stack[raw.index] === hash) {
        navStack = stack;
        navIndex = raw.index;
        return true;
      }
    }
  } catch (_) {}
  return false;
}
function initNavStack(hash) {
  if (!restoreNavState(hash)) {
    navStack = [hash];
    navIndex = 0;
  }
  saveNavState();
}
// dispatch 统一同步栈：
// 当前 hash 等于栈顶 → 不动；等于前一项 → 浏览器后退；等于后一项 → 浏览器前进；
// 否则截断当前项之后并压栈。
function syncNavStack(hash) {
  if (navIndex < 0 || !navStack.length) {
    navStack = [hash];
    navIndex = 0;
    saveNavState();
    return;
  }
  if (hash === navStack[navIndex]) return;
  if (navIndex > 0 && hash === navStack[navIndex - 1]) {
    navIndex--;
    saveNavState();
    return;
  }
  if (navIndex < navStack.length - 1 && hash === navStack[navIndex + 1]) {
    navIndex++;
    saveNavState();
    return;
  }
  navStack = navStack.slice(0, navIndex + 1);
  navStack.push(hash);
  navIndex = navStack.length - 1;
  saveNavState();
}
// 逻辑父级 fallback（SETTINGS_SPEC 一）
function parentHashOf(hash) {
  const { path, params } = parseRouteFromHash(hash);
  if (path === "/bangumi") return "#/home";
  if (path === "/play" || path === "/episodes") {
    return params.bid ? "#/bangumi?id=" + encodeURIComponent(params.bid) : "#/home";
  }
  if (path === "/my/history" || path === "/my/rules") return "#/home?tab=my";
  if (path === "/settings") return "#/home?tab=my";
  if (path.startsWith("/settings/")) return "#/settings";
  if (path === "/search") return "#/home";
  return "#/home";
}
// 应用内返回：优先回导航栈上一项；栈底时回逻辑父级并重置栈，防止循环。
function kazumiNavigateBack(fallbackPath) {
  const current = location.hash || "#/home";
  // 防御：player replaceState 后若未及时 sync，同路径 URL 变化视为替换栈顶
  if (navIndex >= 0 && navStack[navIndex] !== current) {
    const curPath = parseRouteFromHash(current).path;
    const topPath = parseRouteFromHash(navStack[navIndex] || "#/home").path;
    if (curPath === topPath) {
      navStack[navIndex] = current;
      saveNavState();
    } else {
      syncNavStack(current);
    }
  }
  if (navIndex > 0) {
    const target = navStack[navIndex - 1];
    if (target && target !== current) {
      location.hash = target; // 让 dispatch 识别为浏览器后退并 navIndex--
      return;
    }
  }
  const fb = fallbackPath ? toHash(fallbackPath) : parentHashOf(current);
  navStack = [fb];
  navIndex = 0;
  saveNavState();
  if (location.hash === fb) {
    // 已在目标页（例如首页 fallback 到自身）：直接重渲染
    dispatch();
  } else {
    location.hash = fb;
  }
}
window.kazumiNavigateBack = kazumiNavigateBack;
// 供 player.js 在 history.replaceState 改 URL 后同步栈顶
window.kazumiSyncRoute = function kazumiSyncRoute() {
  const current = location.hash || "#/home";
  if (navIndex < 0 || !navStack.length) {
    navStack = [current];
    navIndex = 0;
  } else {
    navStack[navIndex] = current;
  }
  saveNavState();
};

// ====== DOM helpers ======
function el(tag, attrs, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (k === "onclick") node.addEventListener("click", v);
    else if (k === "class") node.className = v;
    else if (k === "html") node.innerHTML = v;
    else if (v === true) node.setAttribute(k, "");
    else if (v === false || v == null) continue;
    else node.setAttribute(k, v);
  }
  for (const c of children) {
    if (c == null || c === false) continue;
    node.append(typeof c === "string" || typeof c === "number" ? document.createTextNode(String(c)) : c);
  }
  return node;
}

async function fetchJsonOnce(url, init) {
  const res = await fetch(url, init);
  if (!res.ok) {
    let detail = res.statusText;
    try {
      const body = await res.json();
      if (body && body.message) detail = body.message;
    } catch (_) {}
    const err = new Error("HTTP " + res.status + ": " + detail);
    err.status = res.status;
    throw err;
  }
  return res.json();
}
// 网络瞬断或后端偶发 5xx 时静默重试一次（只对 GET），避免"首次加载失败只能刷新"。
// 4xx 是确定性错误，直接抛出。
async function fetchJson(url, init) {
  const isGet = !init || !init.method || init.method === "GET";
  try {
    return await fetchJsonOnce(url, init);
  } catch (e) {
    if (!isGet || (e.status && e.status < 500)) throw e;
    await new Promise((r) => setTimeout(r, 600));
    return fetchJsonOnce(url, init);
  }
}
const JSON_HEADERS = { "content-type": "application/json" };
function fetchJsonPost(url, body) {
  return fetchJsonOnce(url, { method: "POST", headers: JSON_HEADERS, body: JSON.stringify(body) });
}
function fetchJsonPut(url, body) {
  return fetchJsonOnce(url, { method: "PUT", headers: JSON_HEADERS, body: JSON.stringify(body) });
}
// 设备标识：区分同一服务下的不同浏览器/设备，历史列表按设备过滤
// （观看进度本身全局共享，跨设备续播不受影响）。
function getDeviceId() {
  let id = localStorage.getItem("deviceId");
  if (!id) {
    id = "d-" + Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
    localStorage.setItem("deviceId", id);
  }
  return id;
}

// ====== Material Symbols (path 取自 Google Fonts material-icons) ======
const ICONS = {
  home: '<svg viewBox="0 0 24 24"><path d="M10 20v-6h4v6h5v-8h3L12 3 2 12h3v8z"/></svg>',
  home_outlined: '<svg viewBox="0 0 24 24"><path d="M12 5.69l5 4.5V18h-2v-6H9v6H7v-7.81l5-4.5M12 3L2 12h3v8h6v-6h2v6h6v-8h3L12 3z"/></svg>',
  timeline: '<svg viewBox="0 0 24 24"><path d="M23 8c0 1.1-.9 2-2 2-.18 0-.35-.02-.51-.07l-3.56 3.55c.05.16.07.34.07.52 0 1.1-.9 2-2 2s-2-.9-2-2c0-.18.02-.36.07-.52l-2.55-2.55c-.16.05-.34.07-.52.07s-.36-.02-.52-.07l-4.55 4.56c.05.16.07.33.07.51 0 1.1-.9 2-2 2s-2-.9-2-2 .9-2 2-2c.18 0 .35.02.51.07l4.56-4.55C6.02 9.36 6 9.18 6 9c0-1.1.9-2 2-2s2 .9 2 2c0 .18-.02.36-.07.52l2.55 2.55c.16-.05.34-.07.52-.07s.36.02.52.07l3.55-3.56C17.02 8.35 17 8.18 17 8c0-1.1.9-2 2-2s2 .9 2 2z"/></svg>',
  favorite: '<svg viewBox="0 0 24 24"><path d="M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z"/></svg>',
  favorite_border: '<svg viewBox="0 0 24 24"><path d="M16.5 3c-1.74 0-3.41.81-4.5 2.09C10.91 3.81 9.24 3 7.5 3 4.42 3 2 5.42 2 8.5c0 3.78 3.4 6.86 8.55 11.54L12 21.35l1.45-1.32C18.6 15.36 22 12.28 22 8.5 22 5.42 19.58 3 16.5 3zm-4.4 15.55l-.1.1-.1-.1C7.14 14.24 4 11.39 4 8.5 4 6.5 5.5 5 7.5 5c1.54 0 3.04.99 3.57 2.36h1.87C13.46 5.99 14.96 5 16.5 5c2 0 3.5 1.5 3.5 3.5 0 2.89-3.14 5.74-7.9 10.05z"/></svg>',
  settings: '<svg viewBox="0 0 24 24"><path d="M19.14 12.94c.04-.3.06-.61.06-.94 0-.32-.02-.64-.07-.94l2.03-1.58c.18-.14.23-.41.12-.61l-1.92-3.32c-.12-.22-.37-.29-.59-.22l-2.39.96c-.5-.38-1.03-.7-1.62-.94l-.36-2.54c-.04-.24-.24-.41-.48-.41h-3.84c-.24 0-.43.17-.47.41l-.36 2.54c-.59.24-1.13.57-1.62.94l-2.39-.96c-.22-.08-.47 0-.59.22L2.74 8.87c-.12.21-.08.47.12.61l2.03 1.58c-.05.3-.09.63-.09.94s.02.64.07.94l-2.03 1.58c-.18.14-.23.41-.12.61l1.92 3.32c.12.22.37.29.59.22l2.39-.96c.5.38 1.03.7 1.62.94l.36 2.54c.05.24.24.41.48.41h3.84c.24 0 .44-.17.47-.41l.36-2.54c.59-.24 1.13-.56 1.62-.94l2.39.96c.22.08.47 0 .59-.22l1.92-3.32c.12-.22.07-.47-.12-.61l-2.01-1.58zM12 15.6c-1.98 0-3.6-1.62-3.6-3.6s1.62-3.6 3.6-3.6 3.6 1.62 3.6 3.6-1.62 3.6-3.6 3.6z"/></svg>',
  search: '<svg viewBox="0 0 24 24"><path d="M15.5 14h-.79l-.28-.27C15.41 12.59 16 11.11 16 9.5 16 5.91 13.09 3 9.5 3S3 5.91 3 9.5 5.91 16 9.5 16c1.61 0 3.09-.59 4.23-1.57l.27.28v.79l5 4.99L20.49 19l-4.99-5zm-6 0C7.01 14 5 11.99 5 9.5S7.01 5 9.5 5 14 7.01 14 9.5 11.99 14 9.5 14z"/></svg>',
  search_off: '<svg viewBox="0 0 24 24"><path d="M15.5 14h-.79l-.28-.27C15.41 12.59 16 11.11 16 9.5 16 5.91 13.09 3 9.5 3S3 5.91 3 9.5 5.91 16 9.5 16c1.61 0 3.09-.59 4.23-1.57l.27.28v.79l5 4.99L20.49 19l-4.99-5zm-6 0C7.01 14 5 11.99 5 9.5S7.01 5 9.5 5 14 7.01 14 9.5 11.99 14 9.5 14z"/><path d="M2.81 2.81 1.39 4.22 19.78 22.61l1.41-1.42z"/></svg>',
  arrow_back: '<svg viewBox="0 0 24 24"><path d="M20 11H7.83l5.59-5.59L12 4l-8 8 8 8 1.41-1.41L7.83 13H20v-2z"/></svg>',
  arrow_forward: '<svg viewBox="0 0 24 24"><path d="M12 4l-1.41 1.41L16.17 11H4v2h12.17l-5.58 5.59L12 20l8-8z"/></svg>',
  arrow_upward: '<svg viewBox="0 0 24 24"><path d="M4 12l1.41 1.41L11 7.83V20h2V7.83l5.58 5.59L20 12l-8-8-8 8z"/></svg>',
  play_arrow: '<svg viewBox="0 0 24 24"><path d="M8 5v14l11-7z"/></svg>',
  play_circle: '<svg viewBox="0 0 24 24"><path d="M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm-2 14.5v-9l6 4.5-6 4.5z"/></svg>',
  skip_previous: '<svg viewBox="0 0 24 24"><path d="M6 6h2v12H6zm3.5 6l8.5 6V6z"/></svg>',
  skip_next: '<svg viewBox="0 0 24 24"><path d="M6 18l8.5-6L6 6v12zM16 6v12h2V6h-2z"/></svg>',
  tune: '<svg viewBox="0 0 24 24"><path d="M3 17v2h6v-2H3zM3 5v2h10V5H3zm10 16v-2h8v-2h-8v-2h-2v6h2zM7 9v2H3v2h4v2h2V9H7zm14 4v-2H11v2h10zm-6-4h2V7h4V5h-4V3h-2v6z"/></svg>',
  schedule: '<svg viewBox="0 0 24 24"><path d="M11.99 2C6.47 2 2 6.48 2 12s4.47 10 9.99 10C17.52 22 22 17.52 22 12S17.52 2 11.99 2zM12 20c-4.42 0-8-3.58-8-8s3.58-8 8-8 8 3.58 8 8-3.58 8-8 8zm.5-13H11v6l5.25 3.15.75-1.23-4.5-2.67z"/></svg>',
  star: '<svg viewBox="0 0 24 24"><path d="M12 17.27L18.18 21l-1.64-7.03L22 9.24l-7.19-.61L12 2 9.19 8.63 2 9.24l5.46 4.73L5.82 21z"/></svg>',
  fire: '<svg viewBox="0 0 24 24"><path d="M13.5.67s.74 2.65.74 4.8c0 2.06-1.35 3.73-3.41 3.73-2.07 0-3.63-1.67-3.63-3.73l.03-.36C5.21 7.51 4 10.62 4 14c0 4.42 3.58 8 8 8s8-3.58 8-8C20 8.61 17.41 3.8 13.5.67zM11.71 19c-1.78 0-3.22-1.4-3.22-3.14 0-1.62 1.05-2.76 2.81-3.12 1.77-.36 3.6-1.21 4.62-2.58.39 1.29.59 2.65.59 4.04 0 2.65-2.15 4.8-4.8 4.8z"/></svg>',
  heart_broken: '<svg viewBox="0 0 24 24"><path d="M16.5 3c-1.74 0-3.41.81-4.5 2.09C10.91 3.81 9.24 3 7.5 3 4.42 3 2 5.42 2 8.5c0 3.78 3.4 6.86 8.55 11.54L12 21.35l1.45-1.32C18.6 15.36 22 12.28 22 8.5 22 5.42 19.58 3 16.5 3zm-3.97 12.4l-1.13 1.05-1.05-1.05L6.7 11.7l3-1.5-1.7-3.7 3.96 1.13.53-2.13L14 8l-1.65 1.65 2.36 2.36-2.18 3.39z"/></svg>',
  task_alt: '<svg viewBox="0 0 24 24"><path d="M22 5.18 10.59 16.6l-4.24-4.24 1.41-1.41 2.83 2.83 10-10L22 5.18zm-2.21 5.04c.13.57.21 1.17.21 1.78 0 4.42-3.58 8-8 8s-8-3.58-8-8 3.58-8 8-8c1.58 0 3.04.46 4.28 1.25l1.44-1.44C16.1 2.67 14.13 2 12 2 6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10c0-1.19-.22-2.33-.6-3.39l-1.61 1.61z"/></svg>',
  live_tv: '<svg viewBox="0 0 24 24"><path d="M21 6h-7.59l3.29-3.29L16 2l-4 4-4-4-.71.71L10.59 6H3c-1.1 0-2 .89-2 2v12c0 1.1.9 2 2 2h18c1.1 0 2-.9 2-2V8c0-1.11-.9-2-2-2zm0 14H3V8h18v12zM9 10v8l7-4z"/></svg>',
  check_circle: '<svg viewBox="0 0 24 24"><path d="M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm-2 15l-5-5 1.41-1.41L10 14.17l7.59-7.59L19 8l-9 9z"/></svg>',
  open_in_browser: '<svg viewBox="0 0 24 24"><path d="M5 4h14c1.1 0 2 .9 2 2v12c0 1.1-.9 2-2 2h-4v-2h4V8H5v10h4v2H5c-1.1 0-2-.9-2-2V6c0-1.1.9-2 2-2zm7 6l-4 4h3v6h2v-6h3l-4-4z"/></svg>',
  pending_actions: '<svg viewBox="0 0 24 24"><path d="M17 12c-2.76 0-5 2.24-5 5s2.24 5 5 5 5-2.24 5-5-2.24-5-5-5zm1.65 7.35L16.5 17.2V14h1v2.79l1.85 1.85-.7.71zM18 3h-3.18C14.4 1.84 13.3 1 12 1c-1.3 0-2.4.84-2.82 2H6c-1.1 0-2 .9-2 2v15c0 1.1.9 2 2 2h6.11c-.59-.57-1.07-1.25-1.42-2H6V5h2v3h8V5h2v5.08c.71.1 1.38.31 2 .6V5c0-1.1-.9-2-2-2zm-6 2c-.55 0-1-.45-1-1s.45-1 1-1 1 .45 1 1-.45 1-1 1z"/></svg>',
  done: '<svg viewBox="0 0 24 24"><path d="M9 16.17L4.83 12l-1.42 1.41L9 19 21 7l-1.41-1.41z"/></svg>',
  history: '<svg viewBox="0 0 24 24"><path d="M13 3c-4.97 0-9 4.03-9 9H1l3.89 3.89.07.14L9 12H6c0-3.87 3.13-7 7-7s7 3.13 7 7-3.13 7-7 7c-1.93 0-3.68-.79-4.94-2.06l-1.42 1.42C8.27 19.99 10.51 21 13 21c4.97 0 9-4.03 9-9s-4.03-9-9-9zm-1 5v5l4.28 2.54.72-1.21-3.5-2.08V8H12z"/></svg>',
  chevron_right: '<svg viewBox="0 0 24 24"><path d="M10 6L8.59 7.41 13.17 12l-4.58 4.59L10 18l6-6z"/></svg>',
  expand_more: '<svg viewBox="0 0 24 24"><path d="M16.59 8.59L12 13.17 7.41 8.59 6 10l6 6 6-6z"/></svg>',
  close: '<svg viewBox="0 0 24 24"><path d="M19 6.41L17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z"/></svg>',
  more_horiz: '<svg viewBox="0 0 24 24"><path d="M6 10c-1.1 0-2 .9-2 2s.9 2 2 2 2-.9 2-2-.9-2-2-2zm12 0c-1.1 0-2 .9-2 2s.9 2 2 2 2-.9 2-2-.9-2-2-2zm-6 0c-1.1 0-2 .9-2 2s.9 2 2 2 2-.9 2-2-.9-2-2-2z"/></svg>',
  my_location: '<svg viewBox="0 0 24 24"><path d="M12 8c-2.21 0-4 1.79-4 4s1.79 4 4 4 4-1.79 4-4-1.79-4-4-4zm8.94 3c-.46-4.17-3.77-7.48-7.94-7.94V1h-2v2.06C6.83 3.52 3.52 6.83 3.06 11H1v2h2.06c.46 4.17 3.77 7.48 7.94 7.94V23h2v-2.06c4.17-.46 7.48-3.77 7.94-7.94H23v-2h-2.06zM12 19c-3.87 0-7-3.13-7-7s3.13-7 7-7 7 3.13 7 7-3.13 7-7 7z"/></svg>',
  sort: '<svg viewBox="0 0 24 24"><path d="M3 18h6v-2H3v2zM3 6v2h18V6H3zm0 7h12v-2H3v2z"/></svg>',
  grid_view: '<svg viewBox="0 0 24 24"><path d="M3 3v8h8V3H3zm6 6H5V5h4v4zm-6 4v8h8v-8H3zm6 6H5v-4h4v4zm4-16v8h8V3h-8zm6 6h-4V5h4v4zm-6 4v8h8v-8h-8zm6 6h-4v-4h4v4z"/></svg>',
  view_list: '<svg viewBox="0 0 24 24"><path d="M3 14h4v-4H3v4zm0 5h4v-4H3v4zM3 9h4V5H3v4zm5 5h13v-4H8v4zm0 5h13v-4H8v4zM8 5v4h13V5H8z"/></svg>',
  bookmark: '<svg viewBox="0 0 24 24"><path d="M17 3H7c-1.1 0-1.99.9-1.99 2L5 21l7-3 7 3V5c0-1.1-.9-2-2-2z"/></svg>',
  event_available: '<svg viewBox="0 0 24 24"><path d="M16.53 11.06L15.47 10l-4.88 4.88-2.12-2.12-1.06 1.06L10.59 17l5.94-5.94zM19 3h-1V1h-2v2H8V1H6v2H5c-1.11 0-1.99.9-1.99 2L3 19c0 1.1.89 2 2 2h14c1.1 0 2-.9 2-2V5c0-1.1-.9-2-2-2zm0 16H5V8h14v11z"/></svg>',
  filter_alt_off: '<svg viewBox="0 0 24 24"><path d="M19.79 5.61C20.3 4.95 19.83 4 19 4H6.83l7.97 7.97 4.99-6.36zM2.81 2.81 1.39 4.22 10 13v6c0 .55.45 1 1 1h2c.55 0 1-.45 1-1v-2.17l5.78 5.78 1.41-1.41L2.81 2.81z"/></svg>',
  refresh: '<svg viewBox="0 0 24 24"><path d="M17.65 6.35C16.2 4.9 14.21 4 12 4c-4.42 0-7.99 3.58-7.99 8s3.57 8 7.99 8c3.73 0 6.84-2.55 7.73-6h-2.08c-.82 2.33-3.04 4-5.65 4-3.31 0-6-2.69-6-6s2.69-6 6-6c1.66 0 3.14.69 4.22 1.78L13 11h7V4l-2.35 2.35z"/></svg>',
  error_outline: '<svg viewBox="0 0 24 24"><path d="M11 15h2v2h-2zm0-8h2v6h-2zm.99-5C6.47 2 2 6.48 2 12s4.47 10 9.99 10C17.52 22 22 17.52 22 12S17.52 2 11.99 2zM12 20c-4.42 0-8-3.58-8-8s3.58-8 8-8 8 3.58 8 8-3.58 8-8 8z"/></svg>',
  north_west: '<svg viewBox="0 0 24 24"><path d="M5 15h2V8.41L18.59 20 20 18.59 8.41 7H15V5H5v10z"/></svg>',
  delete_outline: '<svg viewBox="0 0 24 24"><path d="M6 19c0 1.1.9 2 2 2h8c1.1 0 2-.9 2-2V7H6v12zM8 9h8v10H8V9zm7.5-5l-1-1h-5l-1 1H5v2h14V4z"/></svg>',
  info_outline: '<svg viewBox="0 0 24 24"><path d="M11 7h2v2h-2zm0 4h2v6h-2zm1-9C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm0 18c-4.41 0-8-3.59-8-8s3.59-8 8-8 8 3.59 8 8-3.59 8-8 8z"/></svg>',
  subtitles: '<svg viewBox="0 0 24 24"><path d="M20 4H4c-1.1 0-2 .9-2 2v12c0 1.1.9 2 2 2h16c1.1 0 2-.9 2-2V6c0-1.1-.9-2-2-2zM4 12h4v2H4v-2zm10 6H4v-2h10v2zm6 0h-4v-2h4v2zm0-4H10v-2h10v2z"/></svg>',
  edit: '<svg viewBox="0 0 24 24"><path d="M3 17.25V21h3.75L17.81 9.94l-3.75-3.75L3 17.25zM20.71 7.04c.39-.39.39-1.02 0-1.41l-2.34-2.34c-.39-.39-1.02-.39-1.41 0l-1.83 1.83 3.75 3.75 1.83-1.83z"/></svg>',
  label: '<svg viewBox="0 0 24 24"><path d="M17.63 5.84C17.27 5.33 16.67 5 16 5L5 5.01C3.9 5.01 3 5.9 3 7v10c0 1.1.9 1.99 2 1.99L16 19c.67 0 1.27-.33 1.63-.84L22 12l-4.37-6.16z"/></svg>',
  unfold_more: '<svg viewBox="0 0 24 24"><path d="M12 5.83L15.17 9l1.41-1.41L12 3 7.41 7.59 8.83 9 12 5.83zm0 12.34L8.83 15l-1.41 1.41L12 21l4.59-4.59L15.17 15 12 18.17z"/></svg>',
  chat_bubble: '<svg viewBox="0 0 24 24"><path d="M20 2H4c-1.1 0-2 .9-2 2v18l4-4h14c1.1 0 2-.9 2-2V4c0-1.1-.9-2-2-2zm0 14H5.17L4 17.17V4h16v12z"/></svg>',
  people: '<svg viewBox="0 0 24 24"><path d="M16 11c1.66 0 2.99-1.34 2.99-3S17.66 5 16 5c-1.66 0-3 1.34-3 3s1.34 3 3 3zm-8 0c1.66 0 2.99-1.34 2.99-3S9.66 5 8 5C6.34 5 5 6.34 5 8s1.34 3 3 3zm0 2c-2.33 0-7 1.17-7 3.5V19h14v-2.5c0-2.33-4.67-3.5-7-3.5zm8 0c-.29 0-.62.02-.97.05 1.16.84 1.97 1.97 1.97 3.45V19h6v-2.5c0-2.33-4.67-3.5-7-3.5z"/></svg>',
  groups: '<svg viewBox="0 0 24 24"><path d="M12 12.75c1.63 0 3.07.39 4.24.9 1.08.48 1.76 1.56 1.76 2.73V18H6v-1.61c0-1.18.68-2.26 1.76-2.73 1.17-.52 2.61-.91 4.24-.91zM4 13c1.1 0 2-.9 2-2s-.9-2-2-2-2 .9-2 2 .9 2 2 2zm1.13 1.1c-.37-.06-.74-.1-1.13-.1-.99 0-1.93.21-2.78.58C.48 14.9 0 15.62 0 16.43V18h4.5v-1.61c0-.83.23-1.61.63-2.29zM20 13c1.1 0 2-.9 2-2s-.9-2-2-2-2 .9-2 2 .9 2 2 2zm4 3.43c0-.81-.48-1.53-1.22-1.85-.85-.37-1.79-.58-2.78-.58-.39 0-.76.04-1.13.1.4.68.63 1.46.63 2.29V18H24v-1.57zM12 6c1.66 0 3 1.34 3 3s-1.34 3-3 3-3-1.34-3-3 1.34-3 3-3z"/></svg>',
  extension: '<svg viewBox="0 0 24 24"><path d="M20.5 11H19V7c0-1.1-.9-2-2-2h-4V3.5C13 2.12 11.88 1 10.5 1S8 2.12 8 3.5V5H4c-1.1 0-1.99.9-1.99 2v3.8H3.5c1.49 0 2.7 1.21 2.7 2.7s-1.21 2.7-2.7 2.7H2V20c0 1.1.9 2 2 2h3.8v-1.5c0-1.49 1.21-2.7 2.7-2.7 1.49 0 2.7 1.21 2.7 2.7V22H17c1.1 0 2-.9 2-2v-4h1.5c1.38 0 2.5-1.12 2.5-2.5S21.88 11 20.5 11z"/></svg>',
  palette: '<svg viewBox="0 0 24 24"><path d="M12 3c-4.97 0-9 4.03-9 9s4.03 9 9 9c.83 0 1.5-.67 1.5-1.5 0-.39-.15-.74-.39-1.01-.23-.26-.38-.61-.38-.99 0-.83.67-1.5 1.5-1.5H16c2.76 0 5-2.24 5-5 0-4.42-4.03-8-9-8zm-5.5 9c-.83 0-1.5-.67-1.5-1.5S5.67 9 6.5 9 8 9.67 8 10.5 7.33 12 6.5 12zm3-4C8.67 8 8 7.33 8 6.5S8.67 5 9.5 5s1.5.67 1.5 1.5S10.33 8 9.5 8zm5 0c-.83 0-1.5-.67-1.5-1.5S13.67 5 14.5 5s1.5.67 1.5 1.5S15.33 8 14.5 8zm3 4c-.83 0-1.5-.67-1.5-1.5S16.67 9 17.5 9s1.5.67 1.5 1.5-.67 1.5-1.5 1.5z"/></svg>',
  delete_sweep: '<svg viewBox="0 0 24 24"><path d="M15 16h4v2h-4zm0-8h7v2h-7zm0 4h6v2h-6zM3 18c0 1.1.9 2 2 2h6c1.1 0 2-.9 2-2V8H3v10zM14 5h-3l-1-1H6L5 5H2v2h12z"/></svg>',
  download_file: '<svg viewBox="0 0 24 24"><path d="M19 9h-4V3H9v6H5l7 7 7-7zM5 18v2h14v-2H5z"/></svg>',
  picture_in_picture: '<svg viewBox="0 0 24 24"><path d="M19 11h-8v6h8v-6zm4 8V4.98C23 3.88 22.1 3 21 3H3c-1.1 0-2 .88-2 1.98V19c0 1.1.9 2 2 2h18c1.1 0 2-.9 2-2zm-2 .02H3V4.97h18v14.05z"/></svg>',
  add: '<svg viewBox="0 0 24 24"><path d="M19 13h-6v6h-2v-6H5v-2h6V5h2v6h6v2z"/></svg>',
  sync: '<svg viewBox="0 0 24 24"><path d="M12 4V1L8 5l4 4V6c3.31 0 6 2.69 6 6 0 1.01-.25 1.97-.7 2.8l1.46 1.46C19.54 15.03 20 13.57 20 12c0-4.42-3.58-8-8-8zm0 14c-3.31 0-6-2.69-6-6 0-1.01.25-1.97.7-2.8L5.24 7.74C4.46 8.97 4 10.43 4 12c0 4.42 3.58 8 8 8v3l4-4-4-4v3z"/></svg>',
  public: '<svg viewBox="0 0 24 24"><path d="M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm-1 17.93c-3.95-.49-7-3.85-7-7.93 0-.62.08-1.21.21-1.79L9 15v1c0 1.1.9 2 2 2v1.93zm6.9-2.54c-.26-.81-1-1.39-1.9-1.39h-1v-3c0-.55-.45-1-1-1H8v-2h2c.55 0 1-.45 1-1V7h2c1.1 0 2-.9 2-2v-.41c2.93 1.19 5 4.06 5 7.41 0 2.08-.8 3.97-2.1 5.39z"/></svg>',
  link: '<svg viewBox="0 0 24 24"><path d="M3.9 12c0-1.71 1.39-3.1 3.1-3.1h4V7H7c-2.76 0-5 2.24-5 5s2.24 5 5 5h4v-1.9H7c-1.71 0-3.1-1.39-3.1-3.1zM8 13h8v-2H8v2zm9-6h-4v1.9h4c1.71 0 3.1 1.39 3.1 3.1s-1.39 3.1-3.1 3.1h-4V17h4c2.76 0 5-2.24 5-5s-2.24-5-5-5z"/></svg>',
  checklist: '<svg viewBox="0 0 24 24"><path d="M22 7h-9v2h9V7zm0 8h-9v2h9v-2zM5.54 11 2 7.46l1.41-1.41 2.12 2.12 4.24-4.24 1.41 1.41L5.54 11zm0 8L2 15.46l1.41-1.41 2.12 2.12 4.24-4.24 1.41 1.41L5.54 19z"/></svg>',
  content_paste: '<svg viewBox="0 0 24 24"><path d="M19 2h-4.18C14.4.84 13.3 0 12 0c-1.3 0-2.4.84-2.82 2H5c-1.1 0-2 .9-2 2v16c0 1.1.9 2 2 2h14c1.1 0 2-.9 2-2V4c0-1.1-.9-2-2-2zm-7 0c.55 0 1 .45 1 1s-.45 1-1 1-1-.45-1-1 .45-1 1-1zm7 18H5V4h2v3h10V4h2v16z"/></svg>',
  cloud_off: '<svg viewBox="0 0 24 24"><path d="M19.35 10.04C18.67 6.59 15.64 4 12 4c-1.48 0-2.85.43-4.01 1.17l1.46 1.46C10.21 6.23 11.08 6 12 6c3.04 0 5.5 2.46 5.5 5.5v.5H19c1.66 0 3 1.34 3 3 0 1.13-.64 2.11-1.56 2.62l1.45 1.45C23.16 18.16 24 16.68 24 15c0-2.64-2.05-4.78-4.65-4.96zM3 5.27l2.75 2.74C2.56 8.15 0 10.77 0 14c0 3.31 2.69 6 6 6h11.73l2 2L21 20.73 4.27 4 3 5.27zM7.73 10l8 8H6c-2.21 0-4-1.79-4-4s1.79-4 4-4h1.73z"/></svg>',
  content_copy: '<svg viewBox="0 0 24 24"><path d="M16 1H4c-1.1 0-2 .9-2 2v14h2V3h12V1zm3 4H8c-1.1 0-2 .9-2 2v14c0 1.1.9 2 2 2h11c1.1 0 2-.9 2-2V7c0-1.1-.9-2-2-2zm0 16H8V7h11v14z"/></svg>',
  account_tree: '<svg viewBox="0 0 24 24"><path d="M22 11V3h-7v3H9V3H2v8h7V8h2v10h4v3h7v-8h-7v3h-2V8h2v3z"/></svg>',
  keyboard: '<svg viewBox="0 0 24 24"><path d="M20 5H4c-1.1 0-1.99.9-1.99 2L2 17c0 1.1.9 2 2 2h16c1.1 0 2-.9 2-2V7c0-1.1-.9-2-2-2zm-9 3h2v2h-2V8zm0 3h2v2h-2v-2zM8 8h2v2H8V8zm0 3h2v2H8v-2zm-1 2H5v-2h2v2zm0-3H5V8h2v2zm9 7H8v-2h8v2zm0-4h-2v-2h2v2zm0-3h-2V8h2v2zm3 3h-2v-2h2v2zm0-3h-2V8h2v2z"/></svg>',
  cloud: '<svg viewBox="0 0 24 24"><path d="M19.35 10.04C18.67 6.59 15.64 4 12 4 9.11 4 6.6 5.64 5.35 8.04 2.34 8.36 0 10.91 0 14c0 3.31 2.69 6 6 6h13c2.76 0 5-2.24 5-5 0-2.64-2.05-4.78-4.65-4.96z"/></svg>',
  storage: '<svg viewBox="0 0 24 24"><path d="M2 20h20v-4H2v4zm2-3h2v2H4v-2zM2 4v4h20V4H2zm4 3H4V5h2v2zm-4 7h20v-4H2v4zm2-3h2v2H4v-2z"/></svg>',
  shield: '<svg viewBox="0 0 24 24"><path d="M12 1L3 5v6c0 5.55 3.84 10.74 9 12 5.16-1.26 9-6.45 9-12V5l-9-4z"/></svg>',
  dark_mode: '<svg viewBox="0 0 24 24"><path d="M12 3c-4.97 0-9 4.03-9 9s4.03 9 9 9 9-4.03 9-9c0-.46-.04-.92-.1-1.36-.98 1.37-2.58 2.26-4.4 2.26-2.98 0-5.4-2.42-5.4-5.4 0-1.81.89-3.42 2.26-4.4-.44-.06-.9-.1-1.36-.1z"/></svg>',
  light_mode: '<svg viewBox="0 0 24 24"><path d="M12 7c-2.76 0-5 2.24-5 5s2.24 5 5 5 5-2.24 5-5-2.24-5-5-5zM2 13h2c.55 0 1-.45 1-1s-.45-1-1-1H2c-.55 0-1 .45-1 1s.45 1 1 1zm18 0h2c.55 0 1-.45 1-1s-.45-1-1-1h-2c-.55 0-1 .45-1 1s.45 1 1 1zM11 2v2c0 .55.45 1 1 1s1-.45 1-1V2c0-.55-.45-1-1-1s-1 .45-1 1zm0 18v2c0 .55.45 1 1 1s1-.45 1-1v-2c0-.55-.45-1-1-1s-1 .45-1 1zM5.99 4.58c-.39-.39-1.03-.39-1.41 0-.39.39-.39 1.03 0 1.41l1.06 1.06c.39.39 1.03.39 1.41 0s.39-1.03 0-1.41L5.99 4.58zm12.37 12.37c-.39-.39-1.03-.39-1.41 0-.39.39-.39 1.03 0 1.41l1.06 1.06c.39.39 1.03.39 1.41 0 .39-.39.39-1.03 0-1.41l-1.06-1.06zm1.06-10.96c.39-.39.39-1.03 0-1.41-.39-.39-1.03-.39-1.41 0l-1.06 1.06c-.39.39-.39 1.03 0 1.41s1.03.39 1.41 0l1.06-1.06zM7.05 18.36c.39-.39.39-1.03 0-1.41-.39-.39-1.03-.39-1.41 0l-1.06 1.06c-.39.39-.39 1.03 0 1.41s1.03.39 1.41 0l1.06-1.06z"/></svg>',
  brightness_auto: '<svg viewBox="0 0 24 24"><path d="M10.85 12.65h2.3L12 9l-1.15 3.65zM20 8.69V4h-4.69L12 .69 8.69 4H4v4.69L.69 12 4 15.31V20h4.69L12 23.31 15.31 20H20v-4.69L23.31 12 20 8.69zM14.3 16l-.7-2h-3.2l-.7 2H7.8L11 7h2l3.2 9h-1.9z"/></svg>',
  bug_report: '<svg viewBox="0 0 24 24"><path d="M20 8h-2.81c-.45-.78-1.07-1.45-1.82-1.96L17 4.41 15.59 3l-2.17 2.17C12.96 5.06 12.49 5 12 5c-.49 0-.96.06-1.41.17L8.41 3 7 4.41l1.62 1.63C7.88 6.55 7.26 7.22 6.81 8H4v2h2.09c-.05.33-.09.66-.09 1v1H4v2h2v1c0 .34.04.67.09 1H4v2h2.81c1.04 1.79 2.97 3 5.19 3s4.15-1.21 5.19-3H20v-2h-2.09c.05-.33.09-.66.09-1v-1h2v-2h-2v-1c0-.34-.04-.67-.09-1H20V8zm-6 8h-4v-2h4v2zm0-4h-4v-2h4v2z"/></svg>',
  code: '<svg viewBox="0 0 24 24"><path d="M9.4 16.6L4.8 12l4.6-4.6L8 6l-6 6 6 6 1.4-1.4zm5.2 0l4.6-4.6-4.6-4.6L16 6l6 6-6 6-1.4-1.4z"/></svg>',
  lock: '<svg viewBox="0 0 24 24"><path d="M18 8h-1V6c0-2.76-2.24-5-5-5S7 3.24 7 6v2H6c-1.1 0-2 .9-2 2v10c0 1.1.9 2 2 2h12c1.1 0 2-.9 2-2V10c0-1.1-.9-2-2-2zm-6 9c-1.1 0-2-.9-2-2s.9-2 2-2 2 .9 2 2-.9 2-2 2zm3.1-9H8.9V6c0-1.71 1.39-3.1 3.1-3.1 1.71 0 3.1 1.39 3.1 3.1v2z"/></svg>',
  font_download: '<svg viewBox="0 0 24 24"><path d="M9.93 13.5h4.14L12 7.98zM20 2H4c-1.1 0-2 .9-2 2v16c0 1.1.9 2 2 2h16c1.1 0 2-.9 2-2V4c0-1.1-.9-2-2-2zm-4.05 16.5l-1.14-3H9.17l-1.12 3H5.96l5.11-13h1.86l5.11 13h-2.09z"/></svg>',
  web_asset: '<svg viewBox="0 0 24 24"><path d="M20 4H4c-1.1 0-2 .9-2 2v12c0 1.1.9 2 2 2h16c1.1 0 2-.9 2-2V6c0-1.1-.9-2-2-2zm0 14H4V8h16v10z"/></svg>',
  timer: '<svg viewBox="0 0 24 24"><path d="M15 1H9v2h6V1zm-4 13h2V8h-2v6zm8.03-6.61l1.42-1.42c-.43-.51-.9-.99-1.41-1.41l-1.42 1.42A8.962 8.962 0 0 0 12 4c-4.97 0-9 4.03-9 9s4.02 9 9 9a8.994 8.994 0 0 0 7.03-14.61zM12 20c-3.87 0-7-3.13-7-7s3.13-7 7-7 7 3.13 7 7-3.13 7-7 7z"/></svg>',
  speed: '<svg viewBox="0 0 24 24"><path d="M20.38 8.57l-1.23 1.85a8 8 0 0 1-.22 7.58H5.07A8 8 0 0 1 15.58 6.85l1.85-1.23A10 10 0 0 0 3.35 19a2 2 0 0 0 1.72 1h13.85a2 2 0 0 0 1.74-1 10 10 0 0 0-.27-10.44zm-9.79 6.84a2 2 0 0 0 2.83 0l5.66-8.49-8.49 5.66a2 2 0 0 0 0 2.83z"/></svg>',
  description: '<svg viewBox="0 0 24 24"><path d="M14 2H6c-1.1 0-1.99.9-1.99 2L4 20c0 1.1.89 2 1.99 2H18c1.1 0 2-.9 2-2V8l-6-6zm2 16H8v-2h8v2zm0-4H8v-2h8v2zm-3-5V3.5L18.5 9H13z"/></svg>',
  open_in_new: '<svg viewBox="0 0 24 24"><path d="M19 19H5V5h7V3H5c-1.11 0-2 .9-2 2v14c0 1.1.89 2 2 2h14c1.1 0 2-.9 2-2v-7h-2v7zM14 3v2h3.59l-9.83 9.83 1.41 1.41L19 6.41V10h2V3h-7z"/></svg>',
  pause: '<svg viewBox="0 0 24 24"><path d="M6 19h4V5H6v14zm8-14v14h4V5h-4z"/></svg>',
};
// 图标统一包在 span.icon 里，尺寸由 .icon svg 规则控制
function iconNode(name) {
  const span = el("span", { class: "icon", "aria-hidden": "true" });
  span.innerHTML = ICONS[name] || "";
  return span;
}
const iconSvg = iconNode;

// ====== M3E 形状：曲奇形 clip-path（MaterialShapes.cookieNSided 近似） ======
function cookieShape(lobes, depth) {
  const pts = [];
  const n = 96;
  for (let i = 0; i < n; i++) {
    const t = (i / n) * Math.PI * 2;
    const r = 50 * (1 - depth + depth * (0.5 + 0.5 * Math.cos(lobes * t)));
    pts.push((50 + r * Math.cos(t)).toFixed(2) + "% " + (50 + r * Math.sin(t)).toFixed(2) + "%");
  }
  return "polygon(" + pts.join(",") + ")";
}
document.documentElement.style.setProperty("--cookie4", cookieShape(4, 0.14));
document.documentElement.style.setProperty("--cookie9", cookieShape(9, 0.1));

// ====== UI kit ======
function iconBtn(name, opts) {
  opts = opts || {};
  const b = el("button", {
    class: "icon-btn sl" + (opts.cls ? " " + opts.cls : ""),
    type: "button",
    "aria-label": opts.label || "",
    title: opts.label || null,
    "data-testid": opts.testid || null,
  });
  b.innerHTML = ICONS[name] || "";
  if (opts.dot) b.append(el("span", { class: "dot" }));
  if (opts.onclick) b.addEventListener("click", opts.onclick);
  return b;
}

// StateActionButton：variant = filled | tonal | text | surface
function button(label, opts) {
  opts = opts || {};
  const b = el("button", {
    class: "btn sl btn-" + (opts.variant || "tonal") + (opts.small ? " is-small" : "") + (opts.cls ? " " + opts.cls : ""),
    type: opts.type || "button",
  });
  if (opts.icon) b.append(iconNode(opts.icon));
  if (label) b.append(el("span", { class: "label" }, label));
  if (opts.trailingIcon) b.append(iconNode(opts.trailingIcon));
  if (opts.onclick) b.addEventListener("click", opts.onclick);
  return b;
}

function appBar(opts) {
  opts = opts || {};
  const bar = el("div", {
    class: "app-bar" + (opts.compact ? " is-compact" : "") + (opts.large ? " is-large" : "") + (opts.back ? " has-back" : "") + (opts.cls ? " " + opts.cls : ""),
  });
  if (opts.back) {
    bar.append(iconBtn("arrow_back", {
      label: "返回",
      testid: "app-back",
      onclick: () => kazumiNavigateBack(opts.backFallback),
    }));
  }
  const title = el("div", { class: "app-bar-title" });
  if (opts.titleNode) title.append(opts.titleNode);
  else if (opts.title) title.append(document.createTextNode(opts.title));
  bar.append(title);
  const actions = el("div", { class: "app-bar-actions" });
  for (const a of opts.actions || []) if (a) actions.append(a);
  bar.append(actions);
  return bar;
}
// 推荐页 SliverAppBar：滚过顶部哨兵后折叠
function collapsible(bar) {
  const sentinel = el("div", { style: "height:1px;margin-top:-1px;" });
  bar.before(sentinel);
  const io = new IntersectionObserver(([e]) => {
    bar.classList.toggle("is-collapsed", !e.isIntersecting);
  }, { threshold: 0 });
  io.observe(sentinel);
}

function loadingNode(text, size) {
  return el("div", { class: "loading" },
    el("div", { class: "loader" + (size === "small" ? " is-small" : size === "medium" ? " is-medium" : "") }),
    text ? el("div", {}, text) : null);
}
function inlineLoading(text) {
  return el("div", { class: "loading is-inline" }, el("div", { class: "loader is-small" }), el("span", {}, text));
}

// GeneralEmptyState（empty_state_widget.dart）
function emptyState(opts) {
  const node = el("div", { class: "state" + (opts.compact ? " is-compact" : "") });
  const badge = el("div", { class: "state-badge" });
  badge.innerHTML = ICONS[opts.icon || "info_outline"];
  node.append(badge, el("div", { class: "state-title" }, opts.title));
  if (opts.message) node.append(el("div", { class: "state-msg" }, opts.message));
  if (opts.actions && opts.actions.length) node.append(el("div", { class: "state-actions" }, ...opts.actions));
  return node;
}
// GeneralErrorWidget（error_widget.dart）
function errorState(opts) {
  const node = el("div", { class: "state is-error" + (opts.compact ? " is-compact" : "") });
  const badge = el("div", { class: "state-badge" });
  badge.innerHTML = ICONS[opts.icon || "error_outline"];
  node.append(badge, el("div", { class: "state-title" }, opts.title || "出了点问题"));
  if (opts.message) node.append(el("div", { class: "state-msg" }, opts.message));
  const actions = [];
  if (opts.onRetry) actions.push(button("重试", { variant: "filled", icon: "refresh", onclick: opts.onRetry }));
  for (const a of opts.actions || []) actions.push(a);
  if (actions.length) node.append(el("div", { class: "state-actions" }, ...actions));
  return node;
}

function splitList(rows, opts) {
  opts = opts || {};
  const list = el("div", { class: "split-list" + (opts.tight ? " is-tight" : "") + (opts.r20 ? " r20" : "") });
  for (const r of rows) if (r) list.append(r);
  return list;
}
function splitRow(children, opts) {
  opts = opts || {};
  const row = el("div", {
    class: "split-row" + (opts.onclick ? " is-clickable sl" : "") + (opts.cls ? " " + opts.cls : ""),
  }, ...(Array.isArray(children) ? children : [children]));
  if (opts.onclick) row.addEventListener("click", opts.onclick);
  return row;
}
// ContentSection：header + TonalCard 或 SplitListGroup
function section(opts) {
  const node = el("div", { class: "section" });
  if (opts.title) {
    node.append(el("div", { class: "section-header" },
      el("div", { class: "section-title" }, opts.title),
      opts.desc ? el("div", { class: "section-desc" }, opts.desc) : null));
  }
  if (opts.rows) node.append(splitList(opts.rows, opts));
  else if (opts.body) node.append(el("div", { class: "tonal-card" }, opts.body));
  if (opts.foot) node.append(el("div", { class: "section-foot" }, opts.foot));
  return node;
}
// SettingsTile / SettingsCategoryTile
function tile(opts) {
  const attrs = Object.assign({
    class: "tile" + (opts.onclick ? " sl" : ""),
    type: opts.onclick ? "button" : null,
  }, opts.attrs || {});
  const node = el(opts.onclick ? "button" : "div", attrs);
  if (opts.badge) node.append(el("span", { class: "tile-badge", html: ICONS[opts.badge] }));
  else if (opts.icon) node.append(el("span", { class: "tile-leading", html: ICONS[opts.icon] }));
  node.append(el("div", { class: "tile-body" },
    el("div", { class: "tile-title" }, opts.title),
    opts.desc ? el("div", { class: "tile-desc" }, opts.desc) : null));
  if (opts.value) node.append(el("span", { class: "tile-value" }, opts.value));
  if (opts.trailing) node.append(el("span", { class: "tile-trailing" }, opts.trailing));
  else if (opts.chevron) node.append(el("span", { class: "tile-trailing", html: ICONS.chevron_right }));
  if (opts.onclick) node.addEventListener("click", opts.onclick);
  return node;
}
function switchNode(checked, onChange) {
  const sw = el("button", { class: "m3-switch", type: "button", role: "switch", "aria-checked": String(!!checked) });
  sw.addEventListener("click", () => {
    const next = sw.getAttribute("aria-checked") !== "true";
    sw.setAttribute("aria-checked", String(next));
    onChange(next);
  });
  return sw;
}
function switchTile(opts) {
  const sw = switchNode(opts.checked, opts.onChange);
  const t = tile({ icon: opts.icon, title: opts.title, desc: opts.desc, trailing: sw, attrs: opts.attrs });
  t.addEventListener("click", (ev) => { if (ev.target !== sw) sw.click(); });
  t.style.cursor = "pointer";
  return t;
}
// SettingsSliderTile：标签 + 值药丸 + slider
function sliderTile(opts) {
  const value = el("span", { class: "slider-value" }, opts.format(opts.value));
  const input = el("input", { type: "range", min: String(opts.min), max: String(opts.max), step: String(opts.step || 1) });
  input.value = String(opts.value);
  const sync = () => {
    const pct = ((input.value - opts.min) / (opts.max - opts.min)) * 100;
    input.style.setProperty("--pct", pct + "%");
    value.textContent = opts.format(Number(input.value));
  };
  sync();
  input.addEventListener("input", () => { sync(); opts.onInput(Number(input.value)); });
  const attrs = Object.assign({ class: "slider-tile" }, opts.attrs || {});
  return el("div", attrs,
    el("div", { class: "slider-head" }, el("span", { class: "slider-label" }, opts.label), value),
    input);
}
// 设置页选项 chips：options = [{ value, label, icon? }]
function choiceChips(options, current, onPick, opts) {
  opts = opts || {};
  const wrap = el("div", { class: "chips" + (opts.cls ? " " + opts.cls : "") });
  for (const opt of options) {
    const sel = opt.value === current;
    const b = el("button", {
      class: "chip sl" + (sel ? " is-selected" : ""),
      type: "button",
      "aria-pressed": String(sel),
      "data-setting": opts.setting || null,
      "data-value": opts.setting ? String(opt.value) : null,
    }, sel ? iconSvg("done") : (opt.icon ? iconSvg(opt.icon) : null), opt.label);
    b.addEventListener("click", () => { if (!sel) onPick(opt.value); });
    wrap.append(b);
  }
  return wrap;
}
// 设置页确认弹层：openSheet + 取消/确认
function confirmSheet(opts) {
  openSheet({ title: opts.title, desc: opts.desc, compact: true }, (body, close) => {
    if (opts.body) body.append(opts.body);
    const confirmBtn = button(opts.confirmLabel || "确定", {
      variant: "filled",
      cls: opts.danger ? "btn-danger" : "",
      icon: opts.icon || null,
      onclick: async () => {
        if (confirmBtn.disabled) return;
        confirmBtn.disabled = true;
        try { await opts.onConfirm(); } finally { close(); }
      },
    });
    body.append(el("div", { class: "sheet-actions", style: "border:none;padding:16px 0 0" },
      button(opts.cancelLabel || "取消", { variant: "text", onclick: close }), confirmBtn));
  });
}
// 复制文本（优先 Clipboard API，失败回退 execCommand）
async function copyTextToClipboard(text) {
  if (!text) return false;
  try { await navigator.clipboard.writeText(text); return true; } catch (_) {}
  try {
    const ta = el("textarea", { style: "position:fixed;left:-9999px;top:0" });
    ta.value = text;
    document.body.append(ta);
    ta.select();
    const ok = document.execCommand("copy");
    ta.remove();
    return ok;
  } catch (_) { return false; }
}

// MaterialBottomSheet：handle + header(title/desc/close) + body
function openSheet(opts, builder) {
  opts = opts || {};
  const mask = el("div", { class: "sheet-mask" });
  const sheet = el("div", { class: "sheet", role: "dialog", "aria-modal": "true" });
  sheet.append(el("div", { class: "sheet-handle" }));
  const close = () => {
    if (mask.classList.contains("is-closing")) return;
    mask.classList.add("is-closing");
    setTimeout(() => mask.remove(), 180);
    document.removeEventListener("keydown", onKey);
  };
  const onKey = (ev) => { if (ev.key === "Escape") close(); };
  document.addEventListener("keydown", onKey);
  mask.__close = close; // dispatch 切换路由时走 close()，避免 keydown 监听泄漏
  const heading = el("div", { class: "sheet-heading" });
  const titleNode = el("div", { class: "sheet-title" }, opts.title || "");
  const descNode = el("div", { class: "sheet-desc" }, opts.desc || "");
  if (!opts.desc) descNode.style.display = "none";
  heading.append(titleNode, descNode);
  if (opts.title) {
    const header = el("div", { class: "sheet-header" + (opts.compact ? " is-compact" : "") }, heading);
    header.append(iconBtn("close", { label: "关闭", onclick: close }));
    sheet.append(header);
  }
  const body = el("div", { class: "sheet-body" });
  sheet.append(body);
  mask.append(sheet);
  mask.addEventListener("click", (ev) => { if (ev.target === mask) close(); });
  document.body.append(mask);
  builder(body, close, {
    setDesc(text) { descNode.textContent = text; descNode.style.display = text ? "" : "none"; },
    setTitle(text) { titleNode.textContent = text; },
    sheet,
  });
  return close;
}

// KazumiMenu：items = [{label, icon, selected, danger, sub, onclick}] | "divider"
function openMenu(anchor, items, opts) {
  opts = opts || {};
  const menu = el("div", { class: "menu", role: "menu" });
  if (opts.title) menu.append(el("div", { class: "menu-title" }, opts.title));
  const onKey = (ev) => { if (ev.key === "Escape") close(); };
  const close = () => {
    menu.remove();
    document.removeEventListener("pointerdown", onDown, true);
    document.removeEventListener("keydown", onKey);
    window.removeEventListener("scroll", close, true);
    window.removeEventListener("resize", close);
  };
  for (const it of items) {
    if (it === "divider") { menu.append(el("div", { class: "menu-divider" })); continue; }
    const node = el("button", {
      class: "menu-item sl" + (it.selected ? " is-selected" : "") + (it.danger ? " is-danger" : ""),
      type: "button", role: "menuitem",
    });
    if (it.icon) node.append(iconSvg(it.icon));
    node.append(el("span", {}, it.label));
    if (it.sub) node.append(el("span", { class: "sub" }, it.sub));
    node.addEventListener("click", () => { close(); it.onclick && it.onclick(); });
    menu.append(node);
  }
  const onDown = (ev) => { if (!menu.contains(ev.target)) close(); };
  menu.__close = close;
  document.body.append(menu);
  // 定位：锚点下方，右对齐优先；越界则翻转
  const r = anchor.getBoundingClientRect();
  const mw = menu.offsetWidth, mh = menu.offsetHeight;
  let left = Math.min(r.right - mw, window.innerWidth - mw - 8);
  if (left < 8) left = Math.max(8, r.left);
  let top = r.bottom + 4;
  if (top + mh > window.innerHeight - 8) top = Math.max(8, r.top - mh - 4);
  menu.style.left = left + "px";
  menu.style.top = top + "px";
  setTimeout(() => {
    document.addEventListener("pointerdown", onDown, true);
    document.addEventListener("keydown", onKey);
    window.addEventListener("scroll", close, true);
    window.addEventListener("resize", close);
  }, 0);
  return close;
}

let toastTimer = null;
function toast(msg) {
  document.querySelectorAll(".toast").forEach((n) => n.remove());
  const node = el("div", { class: "toast", role: "status" }, msg);
  document.body.append(node);
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => node.remove(), 3200);
}

// 滚到底自动加载；容器脱离 DOM 时自动解绑
function onScrollBottom(anchor, fn, margin) {
  const threshold = margin || 240;
  const onScroll = () => {
    const doc = document.documentElement;
    if (window.innerHeight + window.scrollY >= doc.scrollHeight - threshold) fn();
  };
  window.addEventListener("scroll", onScroll, { passive: true });
  const observer = new MutationObserver(() => {
    if (!anchor.isConnected) {
      window.removeEventListener("scroll", onScroll);
      observer.disconnect();
    }
  });
  observer.observe($app, { childList: true, subtree: true });
}

// 对齐客户端 bangumi_image_url_rewriter.dart 的「镜像」加速：lain.bgm.tv 与
// api.bgm.tv/v0/*/image 在国内常被 DNS 污染，客户端用 ECH 或 wsrv.nl 绕过；
// 浏览器做不了 ECH，这里统一走 wsrv.nl。
// Web 端本地偏好：图片是否走镜像（localStorage，默认开）
const APP_SETTINGS = { imageMirror: localStorage.getItem("webImageMirror") !== "0" };
function setImageMirror(v) {
  APP_SETTINGS.imageMirror = !!v;
  localStorage.setItem("webImageMirror", v ? "1" : "0");
}
function isBangumiCover(src) {
  try {
    const u = new URL(src);
    return u.host === "lain.bgm.tv" && u.pathname.includes("/pic/cover/");
  } catch (_) { return false; }
}
// Bangumi 的 /r/<width>/ 是官方缩放端点；卡片按显示宽度请求合适尺寸，
// 避免每个卡片都下载 1366x1948 的原图（慢、占内存、首屏出现大片灰块）。
function bangumiImageVariant(src, width) {
  if (!src || !width) return src || "";
  try {
    const u = new URL(src);
    if (u.host !== "lain.bgm.tv" || !u.pathname.includes("/pic/cover/")) return src;
    let path = u.pathname;
    if (/^\/r\/\d+(?:x\d+)?\//.test(path)) {
      path = path.replace(/^\/r\/\d+(?:x\d+)?\//, `/r/${width}/`);
    } else {
      path = `/r/${width}${path}`;
    }
    return `${u.origin}${path}${u.search}`;
  } catch (_) { return src; }
}
function bangumiImageUrl(src, width) {
  if (!src) return "";
  const resized = bangumiImageVariant(src, width);
  if (!APP_SETTINGS.imageMirror) return resized;
  let u;
  try { u = new URL(resized); } catch (_) { return resized; }
  if (u.protocol !== "http:" && u.protocol !== "https:") return resized;
  const seg = u.pathname.split("/").filter(Boolean);
  const isApiImage = u.host === "api.bgm.tv" && seg.length === 4 && seg[0] === "v0" && seg[3] === "image"
    && ["subjects", "characters", "persons"].includes(seg[1]) && /^\d+$/.test(seg[2]);
  if (u.host !== "lain.bgm.tv" && !isApiImage) return resized;
  const q = new URLSearchParams({ url: u.host + u.pathname + u.search });
  if (/\.gif$/i.test(u.pathname)) {
    q.set("n", "-1");
  } else {
    q.set("output", "webp");
    q.set("q", "88");
  }
  return "https://wsrv.nl/?" + q.toString();
}
// 对应上游 NetworkImgLayer：按显示尺寸解码、占位、淡入；加载失败时回退
// 到直连图片（wsrv.nl 不可用时至少还能显示），再失败则保留占位背景。
function coverImg(src, cls, eager, highRes) {
  const img = el("img", {
    class: (cls || "") + " img-fade",
    loading: eager ? "eager" : "lazy",
    decoding: "async",
    fetchpriority: eager ? "high" : "low",
    referrerpolicy: "no-referrer",
    alt: "",
  });
  if (!src) return img;
  const cover = isBangumiCover(src);
  const direct = bangumiImageVariant(src, highRes ? null : 600);
  img.addEventListener("load", () => {
    img.classList.remove("is-loading");
    img.classList.add("is-loaded");
  });
  img.addEventListener("error", () => {
    if (img.dataset.fallbackTried !== "1") {
      img.dataset.fallbackTried = "1";
      img.removeAttribute("srcset");
      img.src = direct;
      return;
    }
    img.classList.remove("is-loading");
    img.classList.add("is-error");
  });
  img.classList.add("is-loading");
  if (cover && !highRes) {
    const widths = [200, 400, 600, 800];
    img.srcset = widths.map((w) => `${bangumiImageUrl(src, w)} ${w}w`).join(", ");
    img.sizes = /\bcover\b/.test(cls || "")
      ? "120px"
      : "(min-width: 840px) 240px, (min-width: 600px) 200px, 33vw";
  }
  img.src = bangumiImageUrl(src, highRes ? undefined : 600);
  return img;
}
function bestBangumiImage(images) {
  if (!images) return "";
  return images.large || images.common || images.medium || images.small || images.grid || "";
}
function showRatingEnabled() { return settingValue("showRating") !== false; }
function ratingPill(score) {
  const pill = el("span", { class: "rating-pill" });
  if (score > 0) {
    pill.innerHTML = ICONS.star;
    pill.append(el("span", {}, score.toFixed(1)));
  } else {
    pill.append("暂无评分");
  }
  return pill;
}
function yearOf(airDate) {
  const m = /^(\d{4})/.exec(airDate || "");
  return m ? m[1] : "";
}
function isCompactWidth() { return window.innerWidth < 600; }
function isPortrait() { return window.matchMedia("(orientation: portrait)").matches; }

// 收藏状态枚举（对齐 lib/bean/widget/collect_button.dart）
// index=0 表示"未追"，调 PUT /api/collect?type=0 = 后端 deleteCollectible
const COLLECT_TYPES = [
  { value: 0, label: "未追", icon: "favorite_border" },
  { value: 1, label: "在看", icon: "favorite" },
  { value: 2, label: "想看", icon: "star" },
  { value: 3, label: "搁置", icon: "pending_actions" },
  { value: 4, label: "看过", icon: "done" },
  { value: 5, label: "抛弃", icon: "heart_broken" },
];
function collectTypeOf(value) {
  return COLLECT_TYPES.find((t) => t.value === value) || COLLECT_TYPES[0];
}
async function putCollect(bangumiId, type) {
  const body = await fetchJson("/api/collect", {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ bangumiId, type }),
  });
  return body.type || 0;
}
// 收藏状态菜单（CollectButton 的 MenuAnchor）
function openCollectMenu(anchor, current, onPick) {
  openMenu(anchor, COLLECT_TYPES.slice(1).map((t) => ({
    label: t.label, icon: t.icon, selected: t.value === current, onclick: () => onPick(t.value),
  })).concat(current ? ["divider", { label: "取消收藏", icon: "delete_outline", danger: true, onclick: () => onPick(0) }] : []));
}

// ====== NavigationRail / NavigationBar（menu.dart） ======
const NAV_TABS = [
  { key: "popular",  icon: "home",     iconOutlined: "home_outlined",   label: "推荐" },
  { key: "timeline", icon: "timeline", iconOutlined: "timeline",        label: "时间表" },
  { key: "collect",  icon: "favorite", iconOutlined: "favorite_border", label: "追番" },
  { key: "my",       icon: "settings", iconOutlined: "settings",        label: "我的" },
];
function renderNavRail(activeTab) {
  $navRail.innerHTML = "";
  const search = el("button", { class: "nav-search sl", "aria-label": "搜索", onclick: () => go("/search") });
  search.innerHTML = ICONS.search;
  $navRail.append(search);

  const main = el("div", { class: "nav-main" });
  for (const t of NAV_TABS) {
    const isActive = t.key === activeTab;
    const indicator = el("span", { class: "nav-indicator sl" }, iconNode(isActive ? t.icon : t.iconOutlined));
    main.append(el("button", {
      class: "nav-item" + (isActive ? " is-active" : ""),
      onclick: () => go("/home", { tab: t.key }),
    }, indicator, el("span", { class: "label" }, t.label)));
  }
  $navRail.append(main);
}
renderNavRail("popular");

// ====== Home dispatch ======
async function renderHome(params) {
  const tab = resolveHomeTab(params);
  $app.innerHTML = "";
  renderNavRail(tab);
  window.scrollTo(0, 0);
  if (tab === "timeline") renderTabTimeline($app);
  else if (tab === "collect") renderTabCollect($app);
  else if (tab === "my") renderTabMy($app);
  else renderTabPopular($app);
}

// ============================================================
// 推荐（popular_page.dart）
// ============================================================
const POPULAR_TAGS = ["日常", "原创", "校园", "搞笑", "奇幻", "百合", "恋爱", "悬疑", "热血", "后宫", "机战"];
const POPULAR_STATE = { tag: "", items: [], loading: false, exhausted: false, epoch: 0, offset: 0 };

function buildPosterCard(item, eager) {
  return el("div", { class: "poster-card sl", onclick: () => go("/bangumi", { id: String(item.id) }) },
    coverImg(bestBangumiImage(item.images), "", !!eager),
    el("div", { class: "name" }, item.nameCn || item.name));
}

async function renderTabPopular(container) {
  // tab 重入：作废在途请求（epoch 失配即丢弃），并复位可能残留的 loading
  POPULAR_STATE.epoch++;
  POPULAR_STATE.loading = false;
  const titleBtn = el("button", { class: "title-btn sl", type: "button" },
    el("span", { class: "text" }, POPULAR_STATE.tag || "热门番组"), iconSvg("expand_more"));
  titleBtn.addEventListener("click", () => openTagPicker(container));
  const bar = appBar({
    large: true,
    titleNode: titleBtn,
    actions: [
      isPortrait() ? iconBtn("search", { label: "搜索", onclick: () => go("/search") }) : null,
      iconBtn("history", { label: "历史记录", onclick: () => go("/my/history") }),
    ],
  });
  const page = el("div", { class: "page" });
  const progress = el("div", { class: "progress-line" });
  progress.style.visibility = "hidden";
  const grid = el("div", { class: "poster-grid" });
  const status = el("div", {});
  page.append(progress, grid, status);
  container.append(bar, page);
  collapsible(bar);

  const topFab = el("button", { class: "fab sl is-hidden", "aria-label": "返回顶部" });
  topFab.innerHTML = ICONS.arrow_upward;
  topFab.addEventListener("click", () => window.scrollTo({ top: 0, behavior: "smooth" }));
  page.append(topFab);
  const onScrollFab = () => topFab.classList.toggle("is-hidden", window.scrollY < 400);
  window.addEventListener("scroll", onScrollFab, { passive: true });
  const fabObs = new MutationObserver(() => {
    if (!topFab.isConnected) { window.removeEventListener("scroll", onScrollFab); fabObs.disconnect(); }
  });
  fabObs.observe($app, { childList: true });

  // 增量渲染：翻页只追加新卡片，不重建网格（重建会让正在点击的卡片失效）
  let rendered = 0;
  function renderItems() {
    status.innerHTML = "";
    progress.style.visibility = POPULAR_STATE.loading && POPULAR_STATE.items.length ? "visible" : "hidden";
    if (POPULAR_STATE.loading && !POPULAR_STATE.items.length) {
      status.append(loadingNode("正在加载番剧"));
      return;
    }
    if (!POPULAR_STATE.items.length) {
      status.append(emptyState({
        icon: "label",
        title: POPULAR_STATE.tag ? "没有这个标签的番剧" : "暂无趋势数据",
        actions: [button("重新加载", { icon: "refresh", onclick: () => loadMore(true) })],
      }));
      return;
    }
    for (; rendered < POPULAR_STATE.items.length; rendered++) {
      grid.append(buildPosterCard(POPULAR_STATE.items[rendered], rendered < 6));
    }
  }

  async function loadMore(reset) {
    if (POPULAR_STATE.loading) return;
    if (reset) {
      POPULAR_STATE.items = [];
      POPULAR_STATE.offset = 0;
      POPULAR_STATE.exhausted = false;
      grid.innerHTML = "";
      rendered = 0;
    }
    if (POPULAR_STATE.exhausted) return;
    POPULAR_STATE.loading = true;
    const myEpoch = POPULAR_STATE.epoch;
    renderItems();
    try {
      const url = POPULAR_STATE.tag
        ? "/api/popular?tag=" + encodeURIComponent(POPULAR_STATE.tag)
        : "/api/popular?offset=" + POPULAR_STATE.offset;
      const data = await fetchJson(url);
      if (POPULAR_STATE.epoch !== myEpoch) return;
      const rawItems = data.items || [];
      if (!POPULAR_STATE.tag) POPULAR_STATE.offset += rawItems.length;
      // 官方 PopularController 会按 id 去重；翻页 offset 仍按上游消耗条数推进。
      const existing = new Set(POPULAR_STATE.items.map((it) => it.id));
      const fresh = rawItems.filter((it) => {
        if (existing.has(it.id)) return false;
        existing.add(it.id);
        return true;
      });
      POPULAR_STATE.items = POPULAR_STATE.items.concat(fresh);
      // tag 模式后端是一次性返回（rank 随机），不再续翻
      if (POPULAR_STATE.tag || !rawItems.length) POPULAR_STATE.exhausted = true;
    } catch (e) {
      if (POPULAR_STATE.epoch !== myEpoch) return;
      if (!POPULAR_STATE.items.length) {
        POPULAR_STATE.loading = false;
        grid.innerHTML = "";
        status.innerHTML = "";
        status.append(errorState({ title: "暂时无法加载番剧", message: e.message, onRetry: () => loadMore(true) }));
        return;
      }
    } finally {
      if (POPULAR_STATE.epoch === myEpoch) POPULAR_STATE.loading = false;
    }
    renderItems();
    // 首屏没填满就不会有 scroll 事件，主动再拉一页
    if (grid.isConnected && !POPULAR_STATE.exhausted &&
        document.documentElement.scrollHeight <= window.innerHeight + 320) {
      loadMore(false);
    }
  }

  onScrollBottom(grid, () => loadMore(false), 320);
  await loadMore(true);
}

// 推荐页的 tag 选择（标题 dropdown）
function openTagPicker(container) {
  const all = [{ key: "", label: "热门番组" }].concat(POPULAR_TAGS.map((t) => ({ key: t, label: t })));
  openSheet({ title: "选择分类", compact: true }, (body, close) => {
    body.append(splitList(all.map((t) => splitRow(
      tile({ icon: t.key ? "label" : "fire", title: t.label, trailing: t.key === POPULAR_STATE.tag ? iconSvg("check_circle") : null }),
      {
        onclick: () => {
          close();
          if (t.key === POPULAR_STATE.tag) return;
          POPULAR_STATE.tag = t.key;
          container.innerHTML = "";
          renderTabPopular(container);
        },
      }))));
  });
}

// ============================================================
// 时间表（timeline_page.dart）
// ============================================================
const TIMELINE_STATE = {
  selectedDate: new Date(),
  seasonString: "",
  days: [[], [], [], [], [], [], []],
  activeWeekday: ((new Date().getDay() + 6) % 7) + 1, // 1..7 (一..日)
  sortType: parseInt(localStorage.getItem("timelineSortType") || "3", 10),
  filterAbandoned: localStorage.getItem("timelineFilterAbandoned") === "1",
  filterWatched: localStorage.getItem("timelineFilterWatched") === "1",
  filterOnlyWatching: localStorage.getItem("timelineFilterWatching") === "1",
  isLoading: false,
  isError: false,
  collectIds: { watching: new Set(), watched: new Set(), abandoned: new Set() },
};
const SEASON_LABELS = ["冬季", "春季", "夏季", "秋季"];
const SEASON_MONTHS = ["1 — 3 月", "4 — 6 月", "7 — 9 月", "10 — 12 月"];
function seasonQuarter(date) {
  const m = date.getMonth() + 1;
  return m <= 3 ? 1 : m <= 6 ? 2 : m <= 9 ? 3 : 4;
}
function seasonOf(date) {
  return date.getFullYear() + "年" + SEASON_LABELS[seasonQuarter(date) - 1];
}
function seasonKey(date) { return date.getFullYear() + "-" + seasonQuarter(date); }
function isSameSeasonDate(d1, d2) { return seasonKey(d1) === seasonKey(d2); }
function sortTypeLabel(t) {
  if (t === 1) return "默认顺序";
  if (t === 2) return "评分优先";
  return "热度优先";
}
function sortDayList(list, sortType) {
  const arr = list.slice();
  if (sortType === 1) arr.sort((a, b) => a.id - b.id);
  else if (sortType === 2) arr.sort((a, b) => (b.ratingScore || 0) - (a.ratingScore || 0));
  else arr.sort((a, b) => (b.votes || 0) - (a.votes || 0));
  return arr;
}
function filterTimelineDay(list) {
  const s = TIMELINE_STATE;
  let arr = list;
  if (s.filterAbandoned) arr = arr.filter((it) => !s.collectIds.abandoned.has(it.id));
  if (s.filterWatched) arr = arr.filter((it) => !s.collectIds.watched.has(it.id));
  if (s.filterOnlyWatching) arr = arr.filter((it) => s.collectIds.watching.has(it.id));
  return arr;
}
function timelineFilterCount() {
  const s = TIMELINE_STATE;
  return [s.filterAbandoned, s.filterWatched, s.filterOnlyWatching].filter(Boolean).length;
}
async function loadCollectIdsForTimeline() {
  try {
    const data = await fetchJson("/api/collect/list");
    const watching = new Set(), watched = new Set(), abandoned = new Set();
    for (const it of data.items || []) {
      if (it.type === 1) watching.add(it.bangumiId);
      else if (it.type === 4) watched.add(it.bangumiId);
      else if (it.type === 5) abandoned.add(it.bangumiId);
    }
    TIMELINE_STATE.collectIds = { watching, watched, abandoned };
  } catch (_) {
    // 静默：收藏数据不可用不应阻塞时间表渲染
  }
}
async function fetchTimelineData(seasonParam) {
  TIMELINE_STATE.isLoading = true;
  TIMELINE_STATE.isError = false;
  try {
    const url = seasonParam ? "/api/timeline?season=" + encodeURIComponent(seasonParam) : "/api/timeline";
    const data = await fetchJson(url);
    const days = data.days || [];
    TIMELINE_STATE.days = days.length === 7 ? days : [[], [], [], [], [], [], []];
    TIMELINE_STATE.isError = TIMELINE_STATE.days.every((d) => !d.length);
  } catch (_) {
    TIMELINE_STATE.days = [[], [], [], [], [], [], []];
    TIMELINE_STATE.isError = true;
  } finally {
    TIMELINE_STATE.isLoading = false;
  }
}

async function renderTabTimeline(container) {
  if (!TIMELINE_STATE.seasonString) {
    TIMELINE_STATE.selectedDate = new Date();
    TIMELINE_STATE.seasonString = seasonOf(TIMELINE_STATE.selectedDate);
    TIMELINE_STATE.activeWeekday = ((new Date().getDay() + 6) % 7) + 1;
  }
  const narrowPortrait = isCompactWidth() && isPortrait();

  // AppBar：窄竖屏标题就是季节选择；否则"时间表" + 页内季节头
  const seasonTitleBtn = el("button", { class: "title-btn sl", type: "button", style: "font-size:16px;font-weight:700;" },
    el("span", { class: "text" }, TIMELINE_STATE.seasonString), iconSvg("expand_more"));
  seasonTitleBtn.addEventListener("click", () => openSeasonPicker(redraw));
  const optionsBtn = button(sortTypeLabel(TIMELINE_STATE.sortType), { icon: "tune", cls: "has-badge", onclick: () => openTimelineOptions(redraw) });
  const optionsIconBtn = iconBtn("tune", { label: "排序与筛选", onclick: () => openTimelineOptions(redraw) });
  const bar = appBar({
    titleNode: narrowPortrait ? seasonTitleBtn : document.createTextNode("时间表"),
    actions: [narrowPortrait ? optionsIconBtn : optionsBtn],
  });
  const page = el("div", { class: "page timeline" });
  container.append(bar, page);

  const seasonHead = el("div", {});
  const weekBar = el("div", { class: "week-bar" });
  const tabs = el("div", { class: "week-tabs" });
  weekBar.append(tabs);
  const grid = el("div", { class: "timeline-grid" });
  const status = el("div", {});
  page.append(seasonHead, weekBar, grid, status);

  const dayLabels = ["", "周一", "周二", "周三", "周四", "周五", "周六", "周日"];
  const todayWeekday = ((new Date().getDay() + 6) % 7) + 1;

  function buildSeasonHead() {
    seasonHead.innerHTML = "";
    if (narrowPortrait) return;
    const expand = el("button", { class: "season-expand sl", type: "button", "aria-label": "切换季度" });
    expand.innerHTML = ICONS.expand_more;
    expand.addEventListener("click", () => openSeasonPicker(redraw));
    seasonHead.append(
      el("div", { class: "season-head" }, el("div", { class: "season-name" }, TIMELINE_STATE.seasonString), expand),
      el("div", { class: "season-sub" }, SEASON_MONTHS[seasonQuarter(TIMELINE_STATE.selectedDate) - 1] + " · 每周放送"));
  }
  function buildTabs() {
    tabs.innerHTML = "";
    const viewingCurrent = isSameSeasonDate(TIMELINE_STATE.selectedDate, new Date());
    for (let i = 1; i <= 7; i++) {
      const count = filterTimelineDay(TIMELINE_STATE.days[i - 1] || []).length;
      const label = viewingCurrent && i === todayWeekday ? "今天" : dayLabels[i];
      tabs.append(el("button", {
        class: "week-tab" + (i === TIMELINE_STATE.activeWeekday ? " is-active" : ""),
        type: "button",
        onclick: () => { TIMELINE_STATE.activeWeekday = i; redraw(); },
      }, el("span", {}, label), el("span", { class: "count" }, String(count))));
    }
  }
  function redrawGrid() {
    grid.innerHTML = "";
    status.innerHTML = "";
    if (TIMELINE_STATE.isLoading) { status.append(loadingNode("正在加载时间表")); return; }
    if (TIMELINE_STATE.isError) {
      status.append(errorState({ title: "暂时无法加载时间表", message: "请检查网络后重试", onRetry: () => reload(true) }));
      return;
    }
    const day = TIMELINE_STATE.days[TIMELINE_STATE.activeWeekday - 1] || [];
    const list = filterTimelineDay(sortDayList(day, TIMELINE_STATE.sortType));
    if (!list.length) {
      if (day.length && timelineFilterCount()) {
        status.append(emptyState({
          icon: "filter_alt_off", title: "没有符合筛选的番剧",
          actions: [button("清除筛选", { onclick: () => {
            TIMELINE_STATE.filterAbandoned = TIMELINE_STATE.filterWatched = TIMELINE_STATE.filterOnlyWatching = false;
            localStorage.setItem("timelineFilterAbandoned", "0");
            localStorage.setItem("timelineFilterWatched", "0");
            localStorage.setItem("timelineFilterWatching", "0");
            redraw();
          } })],
        }));
      } else {
        status.append(emptyState({ icon: "event_available", title: "这一天暂无放送" }));
      }
      return;
    }
    for (const item of list) grid.append(buildTimelineCard(item));
  }
  function redraw() {
    seasonTitleBtn.querySelector(".text").textContent = TIMELINE_STATE.seasonString;
    optionsBtn.querySelector(".label").textContent = sortTypeLabel(TIMELINE_STATE.sortType);
    const n = timelineFilterCount();
    const old = optionsBtn.querySelector(".badge");
    if (old) old.remove();
    if (n) optionsBtn.append(el("span", { class: "badge" }, String(n)));
    buildSeasonHead();
    buildTabs();
    redrawGrid();
  }
  async function reload(force) {
    const allEmpty = TIMELINE_STATE.days.every((d) => !d.length);
    if (!force && (!allEmpty || TIMELINE_STATE.isError)) return;
    TIMELINE_STATE.isLoading = true;
    TIMELINE_STATE.isError = false;
    redraw();
    const isCurrent = isSameSeasonDate(TIMELINE_STATE.selectedDate, new Date());
    await Promise.all([
      fetchTimelineData(isCurrent ? null : seasonKey(TIMELINE_STATE.selectedDate)),
      loadCollectIdsForTimeline(),
    ]);
    redraw();
  }

  redraw();
  await reload(false);
}

// BangumiTimelineCard：横向布局，封面 88 宽，评分药丸，在看书签
function buildTimelineCard(item) {
  const title = item.nameCn || item.name;
  const epMatch = /^\s*([1-9]\d*)\s*[话話集]/.exec(item.info || "");
  const tags = (item.tags || []).map((t) => (t.name || "").trim()).filter(Boolean);
  const metadata = [];
  if (epMatch) metadata.push(epMatch[1] + " 话");
  for (const t of tags) if (!metadata.includes(t)) metadata.push(t);
  let meta = metadata.slice(0, 3).join(" · ");
  if (!meta && item.name && item.name !== title) meta = item.name;

  const foot = el("div", { class: "tl-foot" }, showRatingEnabled() ? ratingPill(item.ratingScore || 0) : null);
  if (TIMELINE_STATE.collectIds.watching.has(item.id)) {
    const bm = el("span", { class: "bookmark", style: "display:inline-flex" });
    bm.innerHTML = ICONS.bookmark;
    foot.append(bm);
  }
  return el("div", { class: "tl-card sl", onclick: () => go("/bangumi", { id: String(item.id) }) },
    coverImg(bestBangumiImage(item.images), "cover"),
    el("div", { class: "tl-body" },
      el("div", { class: "tl-title" }, title),
      meta ? el("div", { class: "tl-meta" }, meta) : null,
      foot));
}

// 季节选择 sheet：按年分组的 ContentSection，每年 4 季
function openSeasonPicker(onChange) {
  openSheet({ title: "选择放送季" }, (body, close) => {
    const now = new Date();
    const currentYear = now.getFullYear();
    const currentQuarter = seasonQuarter(now);
    const selYear = TIMELINE_STATE.selectedDate.getFullYear();
    const selQuarter = seasonQuarter(TIMELINE_STATE.selectedDate);
    for (let offset = 0; offset < 20; offset++) {
      const year = currentYear - offset;
      const grid = el("div", { class: "season-grid" });
      for (let q = 1; q <= 4; q++) {
        const available = year < currentYear || q <= currentQuarter;
        if (!available) continue;
        const isSel = year === selYear && q === selQuarter;
        grid.append(el("button", {
          class: "season-opt sl" + (isSel ? " is-selected" : ""), type: "button",
          onclick: async () => {
            close();
            if (isSel) return;
            const newDate = new Date(year, (q - 1) * 3, 1);
            TIMELINE_STATE.selectedDate = newDate;
            TIMELINE_STATE.seasonString = seasonOf(newDate);
            TIMELINE_STATE.days = [[], [], [], [], [], [], []];
            TIMELINE_STATE.isLoading = true;
            TIMELINE_STATE.isError = false;
            onChange && onChange();
            await fetchTimelineData(isSameSeasonDate(newDate, new Date()) ? null : seasonKey(newDate));
            onChange && onChange();
          },
        }, SEASON_LABELS[q - 1]));
      }
      body.append(section({ title: year + " 年", body: grid }));
    }
  });
}

// 排序与筛选 sheet：ChoiceChip 排序 + SwitchListTile 分组
function openTimelineOptions(onChange) {
  openSheet({ title: "排序与筛选", desc: "结果会立即应用到当前时间线" }, (body) => {
    const sortOptions = [
      { type: 3, label: "热度优先" },
      { type: 2, label: "评分优先" },
      { type: 1, label: "默认顺序" },
    ];
    const chips = el("div", { class: "chips" });
    const renderChips = () => {
      chips.innerHTML = "";
      for (const opt of sortOptions) {
        const sel = TIMELINE_STATE.sortType === opt.type;
        chips.append(el("button", {
          class: "chip sl" + (sel ? " is-selected" : ""), type: "button",
          onclick: () => {
            TIMELINE_STATE.sortType = opt.type;
            localStorage.setItem("timelineSortType", String(opt.type));
            renderChips();
            onChange && onChange();
          },
        }, sel ? iconSvg("done") : null, opt.label));
      }
    };
    renderChips();
    body.append(section({ title: "排序方式", body: chips }));

    const filters = [
      { key: "filterAbandoned", icon: "heart_broken", title: "隐藏已抛弃", desc: "不显示标记为抛弃的番剧", storeKey: "timelineFilterAbandoned" },
      { key: "filterWatched", icon: "task_alt", title: "隐藏已看过", desc: "不显示标记为看过的番剧", storeKey: "timelineFilterWatched" },
      { key: "filterOnlyWatching", icon: "live_tv", title: "只看在追", desc: "只显示正在追的番剧", storeKey: "timelineFilterWatching" },
    ];
    body.append(section({
      title: "显示范围",
      rows: filters.map((f) => splitRow(switchTile({
        icon: f.icon, title: f.title, desc: f.desc, checked: TIMELINE_STATE[f.key],
        onChange: (v) => {
          TIMELINE_STATE[f.key] = v;
          localStorage.setItem(f.storeKey, v ? "1" : "0");
          onChange && onChange();
        },
      }))),
    }));
  });
}

// ============================================================
// 追番（collect_page.dart / collect_library_*.dart）
// ============================================================
const COLLECT_TABS = [
  { type: 0, label: "全部" }, { type: 1, label: "在看" }, { type: 2, label: "想看" },
  { type: 4, label: "看过" }, { type: 3, label: "搁置" }, { type: 5, label: "抛弃" },
];
function collectLabel(type) { return collectTypeOf(type).label; }

// 追番布局：初始值来自服务端 defaultCollectLayout；页内切换仅保留在本次会话内存中，
// 不再写 localStorage.collectLayout（旧键由启动迁移处理）。
const COLLECT_LAYOUT_SESSION = { layout: null, defaultKey: null };
function defaultCollectLayoutSetting() {
  let v = settingValue("defaultCollectLayout");
  if (typeof v === "string") {
    v = v.trim().toLowerCase();
    if (v === "cards") v = "grid"; // 兼容上游桌面版取值
  }
  if (v === "grid" || v === "list") {
    // 离线且没有任何服务端数据时，兼容旧 localStorage.collectLayout
    if (!KZ_SETTINGS_STATE.serverOk && !KZ_SETTINGS_STATE.fromCache) {
      const legacy = localStorage.getItem("collectLayout");
      if (legacy === "grid" || legacy === "list") return legacy;
    }
    return v;
  }
  return "list";
}
function initialCollectLayout() {
  const def = defaultCollectLayoutSetting();
  if (COLLECT_LAYOUT_SESSION.defaultKey !== def || !COLLECT_LAYOUT_SESSION.layout) {
    COLLECT_LAYOUT_SESSION.defaultKey = def;
    COLLECT_LAYOUT_SESSION.layout = def;
  }
  return COLLECT_LAYOUT_SESSION.layout;
}

async function renderTabCollect(container) {
  const bar = appBar({ title: "追番" });
  const page = el("div", { class: "page collect" });
  container.append(bar, page);

  let activeType = parseInt(localStorage.getItem("collectActiveType") || "1", 10);
  if (!COLLECT_TABS.some((t) => t.type === activeType)) activeType = 0;
  let layout = initialCollectLayout();
  let keyword = "";
  let items = null;
  let sortKey = "recentlyChanged";
  const titleOf = (c) => ((c.bangumi || {}).nameCn || (c.bangumi || {}).name || "").toLowerCase();
  const SORTS = {
    recentlyChanged: (a, b) => (b.time || 0) - (a.time || 0),
    title: (a, b) => titleOf(a).localeCompare(titleOf(b)),
    rating: (a, b) => ((b.bangumi || {}).ratingScore || 0) - ((a.bangumi || {}).ratingScore || 0),
    airDate: (a, b) => (Date.parse((b.bangumi || {}).airDate) || 0) - (Date.parse((a.bangumi || {}).airDate) || 0),
  };
  const SORT_LABELS = { recentlyChanged: "最近变更", title: "番剧名称", rating: "评分最高", airDate: "开播时间" };

  const tabsNode = el("div", { class: "cat-tabs", role: "tablist" });
  const countNode = el("div", { class: "collect-count" });
  const head = el("div", { class: "collect-head" }, tabsNode, countNode);

  const input = el("input", { type: "search", placeholder: "搜索收藏", autocomplete: "off" });
  input.addEventListener("input", () => { keyword = input.value.trim().toLowerCase(); renderBody(); });
  const searchBox = el("div", { class: "search-box" }, iconSvg("search"), input);
  const segList = el("button", { class: "seg-btn sl", type: "button", "aria-label": "列表视图", html: ICONS.view_list });
  const segGrid = el("button", { class: "seg-btn sl", type: "button", "aria-label": "卡片视图", html: ICONS.grid_view });
  const setLayout = (v) => {
    layout = v;
    // 页内切换只影响本次会话，不覆盖服务端默认布局
    COLLECT_LAYOUT_SESSION.layout = v;
    COLLECT_LAYOUT_SESSION.defaultKey = defaultCollectLayoutSetting();
    segGrid.classList.toggle("is-active", v === "grid");
    segList.classList.toggle("is-active", v === "list");
    renderBody();
  };
  segGrid.addEventListener("click", () => setLayout("grid"));
  segList.addEventListener("click", () => setLayout("list"));
  segGrid.classList.toggle("is-active", layout === "grid");
  segList.classList.toggle("is-active", layout === "list");
  const sortBtn = isCompactWidth()
    ? iconBtn("sort", { label: "排序" })
    : button(SORT_LABELS[sortKey], { variant: "text", icon: "sort", cls: "c-variant" });
  sortBtn.addEventListener("click", () => openMenu(sortBtn, Object.keys(SORTS).map((k) => ({
    label: SORT_LABELS[k], selected: k === sortKey,
    onclick: () => { sortKey = k; const l = sortBtn.querySelector(".label"); if (l) l.textContent = SORT_LABELS[k]; renderBody(); },
  }))));
  const controls = el("div", { class: "collect-controls" }, searchBox, sortBtn, el("div", { class: "seg-toggle" }, segGrid, segList));

  const bodyNode = el("div", {});
  page.append(head, controls, bodyNode);

  function visible() {
    let arr = activeType ? items.filter((c) => c.type === activeType) : items;
    if (keyword) {
      // 多个空白分隔的词都要命中（nameCn / name / alias 拼接后匹配）
      const words = keyword.split(/\s+/).filter(Boolean);
      arr = arr.filter((c) => {
        const b = c.bangumi || {};
        const hay = [b.nameCn, b.name].concat(b.alias || []).join(" ").toLowerCase();
        return words.every((w) => hay.includes(w));
      });
    }
    const tie = (a, b) => ((b.time || 0) - (a.time || 0)) || ((a.bangumiId || 0) - (b.bangumiId || 0));
    return arr.slice().sort((a, b) => SORTS[sortKey](a, b) || tie(a, b));
  }
  function renderTabs() {
    tabsNode.innerHTML = "";
    for (const t of COLLECT_TABS) {
      tabsNode.append(el("button", {
        class: "cat-tab" + (t.type === activeType ? " is-active" : ""), type: "button", role: "tab",
        onclick: () => {
          activeType = t.type;
          localStorage.setItem("collectActiveType", String(t.type));
          renderTabs();
          renderBody();
        },
      }, t.label));
    }
  }
  async function changeStatus(c, type) {
    try {
      const saved = await putCollect(c.bangumiId, type);
      if (saved) c.type = saved;
      else items = items.filter((x) => x !== c);
      renderBody();
      toast(saved ? "已标记为「" + collectLabel(saved) + "」" : "已取消收藏");
    } catch (e) {
      toast("保存失败：" + e.message);
    }
  }
  function buildListRow(c) {
    const b = c.bangumi || {};
    const statusBtn = button(collectLabel(c.type), { small: true, trailingIcon: "expand_more" });
    statusBtn.addEventListener("click", (ev) => {
      ev.stopPropagation();
      openCollectMenu(statusBtn, c.type, (type) => changeStatus(c, type));
    });
    const year = yearOf(b.airDate);
    const ratingShown = showRatingEnabled();
    const metaParts = [];
    if (year) metaParts.push(year + " 年");
    if (ratingShown) metaParts.push(b.ratingScore > 0 ? b.ratingScore.toFixed(1) + " 分" : "暂无评分");
    const metaLine = metaParts.filter(Boolean).join("  ·  ");
    return el("div", { class: "collect-row sl", onclick: () => go("/bangumi", { id: String(c.bangumiId) }) },
      coverImg(bestBangumiImage(b.images), "cover"),
      el("div", { class: "body" },
        el("div", { class: "title" }, b.nameCn || b.name),
        metaLine ? el("div", { class: "meta" }, metaLine) : null,
        el("div", { class: "foot" }, statusBtn)));
  }
  function buildPoster(c) {
    const b = c.bangumi || {};
    const more = iconBtn("more_horiz", { label: "更多" });
    more.addEventListener("click", (ev) => {
      ev.stopPropagation();
      openCollectMenu(more, c.type, (type) => changeStatus(c, type));
    });
    const metaParts = [];
    if (showRatingEnabled() && b.ratingScore > 0) metaParts.push(b.ratingScore.toFixed(1) + " 分");
    if (!activeType) metaParts.push(collectLabel(c.type));
    return el("div", { class: "collect-card sl", onclick: () => go("/bangumi", { id: String(c.bangumiId) }) },
      coverImg(bestBangumiImage(b.images)),
      el("div", { class: "foot" },
        el("div", { class: "text" },
          el("div", { class: "title" }, b.nameCn || b.name),
          metaParts.length ? el("div", { class: "meta" }, metaParts.join(" · ")) : null),
        more));
  }
  function renderBody() {
    bodyNode.innerHTML = "";
    if (!items) return;
    const list = visible();
    countNode.textContent = list.length + " 部";
    if (!list.length) {
      const emptyTitles = { 0: "还没有收藏的番剧", 1: "还没有在追的番剧", 2: "还没有想看的番剧", 4: "还没有看过的番剧", 3: "没有搁置的番剧", 5: "没有弃追的番剧" };
      bodyNode.append(emptyState({
        icon: keyword ? "search_off" : "live_tv",
        title: keyword ? (activeType ? "当前分类没有匹配的番剧" : "没有找到匹配的番剧") : emptyTitles[activeType],
        actions: keyword ? [] : [button("去推荐页看看", { icon: "home_outlined", onclick: () => go("/home", { tab: "popular" }) })],
      }));
      return;
    }
    const grid = el("div", { class: layout === "grid" ? "collect-grid" : "collect-list" });
    for (const c of list) grid.append(layout === "grid" ? buildPoster(c) : buildListRow(c));
    bodyNode.append(grid);
  }

  renderTabs();
  bodyNode.append(loadingNode("正在加载收藏"));
  try {
    const data = await fetchJson("/api/collect/list");
    items = (data.items || []).filter((c) => c.bangumi);
    renderBody();
  } catch (e) {
    bodyNode.innerHTML = "";
    bodyNode.append(errorState({ title: "暂时无法加载收藏", message: e.message, onRetry: () => { container.innerHTML = ""; renderTabCollect(container); } }));
  }
}

// ============================================================
// 搜索（search_page.dart / search_filter_sheet.dart / search_parser.dart）
// 关键词 + 条件（题材 / 放送时间 / 评分排名 / 星期）由服务端拼成 bgm.tv 请求；
// 排序在服务端；"隐藏看过/抛弃"只在客户端过滤。
// ============================================================
const SEARCH_DEFAULT_TAGS = ["日常", "原创", "校园", "搞笑", "奇幻", "百合", "恋爱", "悬疑", "热血", "后宫", "机战", "轻改", "偶像", "治愈", "异世界"];
const SEARCH_SORTS = { heat: "热度", rank: "排名", score: "评分", match: "匹配" };
const SEARCH_SORT_MENU = { heat: "按热度排序", rank: "按排名排序", score: "按评分排序", match: "按匹配排序" };
const WEEKDAY_NAMES = "一二三四五六日";
function defaultSearchFilter(keyword) {
  return { keyword: keyword || "", tags: [], sort: "heat", season: "", dateRange: null, rankRange: null, scoreRange: null, weekdays: [] };
}
function cloneFilter(f) { return JSON.parse(JSON.stringify(f)); }
const rangeValid = (r) => !!r && (r.min != null || r.max != null);
function fmtDate(d) { return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0"); }
function seasonOptions() {
  const now = new Date();
  const out = [];
  for (let y = now.getFullYear(); y >= now.getFullYear() - 19; y--) {
    for (let q = 4; q >= 1; q--) {
      if (now > new Date(y, (q - 1) * 3, 1)) out.push({ value: y + "Q" + q, label: y + " " + SEASON_LABELS[q - 1] });
    }
  }
  return out;
}
// 季度 → 日期窗口：向前偏移一个月覆盖提前开播的番（SearchParser.seasonToDateRange）
function seasonToDateRange(season) {
  const m = /^(\d{4})Q([1-4])$/i.exec(season || "");
  if (!m) return null;
  const y = +m[1], start0 = (+m[2] - 1) * 3;
  return { start: fmtDate(new Date(y, start0 - 1, 1)), end: fmtDate(new Date(y, start0 + 2, 1)) };
}
function effectiveDateRange(f) {
  if (f.dateRange && f.dateRange.start && f.dateRange.end) return f.dateRange;
  return f.season ? seasonToDateRange(f.season) : null;
}
function hasAdvancedFilters(f) {
  return !!(f.tags.length || f.sort !== "heat" || f.season || f.dateRange || rangeValid(f.rankRange) || rangeValid(f.scoreRange) || f.weekdays.length);
}
function rangeToken(r, isDouble) {
  const fv = (v) => v == null ? "" : isDouble ? Number(v).toFixed(1).replace(/\.0$/, "") : String(v);
  return fv(r.min) + ".." + fv(r.max);
}
function filterSummary(f) {
  const parts = [...f.tags];
  if (f.season) parts.push(f.season);
  else if (f.dateRange) parts.push(f.dateRange.start + " 至 " + f.dateRange.end);
  if (rangeValid(f.scoreRange)) parts.push("评分 " + rangeToken(f.scoreRange, true));
  if (rangeValid(f.rankRange)) parts.push("排名 " + rangeToken(f.rankRange));
  if (f.weekdays.length) parts.push("周" + f.weekdays.map((d) => WEEKDAY_NAMES[d - 1]).join("、"));
  return parts.join(" · ");
}
function searchQueryUrl(f, offset) {
  const q = new URLSearchParams();
  q.set("keyword", f.keyword || "");
  q.set("offset", String(offset));
  q.set("sort", f.sort || "heat");
  for (const t of f.tags) q.append("tag", t);
  const dr = effectiveDateRange(f);
  if (dr) q.set("airDate", dr.start + ".." + dr.end);
  if (rangeValid(f.rankRange)) q.set("rank", rangeToken(f.rankRange));
  if (rangeValid(f.scoreRange)) q.set("score", rangeToken(f.scoreRange, true));
  if (f.weekdays.length) q.set("weekday", f.weekdays.join(","));
  return "/api/bangumi/search?" + q.toString();
}

const SEARCH_PAGE_SIZE = 20;
const SEARCH_STATE = {
  filter: defaultSearchFilter(""),
  submitted: null,     // 已提交的筛选；null = 未搜索
  items: [], offset: 0, hasMore: false, loading: false, error: "", generation: 0,
  hideWatched: localStorage.getItem("searchHideWatched") === "1",
  hideAbandoned: localStorage.getItem("searchHideAbandoned") === "1",
  watchedIds: new Set(),
  abandonedIds: new Set(),
};
function filterSearchResults(items) {
  let arr = items;
  if (SEARCH_STATE.hideWatched) arr = arr.filter((it) => !SEARCH_STATE.watchedIds.has(it.id));
  if (SEARCH_STATE.hideAbandoned) arr = arr.filter((it) => !SEARCH_STATE.abandonedIds.has(it.id));
  return arr;
}
function loadSearchHistory() {
  try {
    const arr = JSON.parse(localStorage.getItem("searchHistory") || "[]");
    return Array.isArray(arr) ? arr : [];
  } catch (_) { return []; }
}
function saveSearchHistory(arr) {
  try { localStorage.setItem("searchHistory", JSON.stringify(arr)); } catch (_) {}
}
function pushSearchHistory(keyword) {
  const kw = (keyword || "").trim();
  if (!kw) return;
  let arr = loadSearchHistory().filter((x) => x !== kw);
  arr.unshift(kw);
  if (arr.length > 10) arr.length = 10;
  saveSearchHistory(arr);
}
async function loadCollectIdsForSearch() {
  try {
    const data = await fetchJson("/api/collect/list");
    const watched = new Set(), abandoned = new Set();
    for (const it of data.items || []) {
      if (it.type === 4) watched.add(it.bangumiId);
      else if (it.type === 5) abandoned.add(it.bangumiId);
    }
    SEARCH_STATE.watchedIds = watched;
    SEARCH_STATE.abandonedIds = abandoned;
  } catch (_) {}
}

function buildResultCard(item) {
  const meta = el("div", { class: "meta" });
  if (showRatingEnabled() && item.ratingScore > 0) {
    const score = el("span", { class: "score" });
    score.innerHTML = ICONS.star;
    score.append(el("span", {}, item.ratingScore.toFixed(1)));
    meta.append(score);
  }
  const year = yearOf(item.airDate);
  if (year) meta.append(el("span", { class: "year" }, year));
  return el("div", { class: "result-card sl", onclick: () => go("/bangumi", { id: String(item.id) }) },
    coverImg(bestBangumiImage(item.images)),
    el("div", { class: "title" }, item.nameCn || item.name),
    meta.childNodes.length ? meta : null);
}

async function renderSearch(params) {
  $app.innerHTML = "";
  renderNavRail("");
  window.scrollTo(0, 0);
  const bar = appBar({ title: "番剧搜索", back: true, compact: true });
  const page = el("div", { class: "page search" });
  $app.append(bar, page);

  const input = el("input", { type: "search", placeholder: "搜索番剧名称", autocomplete: "off", autocorrect: "off", spellcheck: "false" });
  const clearBtn = iconBtn("close", { label: "清空搜索", onclick: () => {
    input.value = "";
    SEARCH_STATE.filter = defaultSearchFilter("");
    SEARCH_STATE.submitted = null;
    SEARCH_STATE.items = [];
    syncClear();
    renderIdle();
    input.focus();
  } });
  const syncClear = () => { clearBtn.style.visibility = input.value || SEARCH_STATE.submitted ? "visible" : "hidden"; };
  input.addEventListener("input", syncClear);
  const form = el("form", { class: "search-box is-high is-tall" },
    iconBtn("search", { label: "搜索", onclick: () => form.requestSubmit() }), input, clearBtn);
  const top = el("div", { class: "search-top" }, form);
  const bodyNode = el("div", {});
  page.append(top, bodyNode);
  form.addEventListener("submit", (ev) => {
    ev.preventDefault();
    const kw = input.value.trim();
    const f = cloneFilter(SEARCH_STATE.submitted || SEARCH_STATE.filter);
    f.keyword = kw;
    if (!kw && !hasAdvancedFilters(f)) return;
    applyFilters(f);
  });

  function openFilters() {
    openSearchFilterSheet(cloneFilter(SEARCH_STATE.submitted || SEARCH_STATE.filter), (draft) => {
      draft.keyword = input.value.trim();
      if (!draft.keyword && !hasAdvancedFilters(draft)) {
        SEARCH_STATE.filter = draft;
        if (SEARCH_STATE.submitted) renderResults(); else renderIdle();
        return;
      }
      applyFilters(draft);
    });
  }

  // ---- 搜索前：按条件查找 + 最近搜索 ----
  function renderIdle() {
    page.classList.remove("has-results");
    bodyNode.innerHTML = "";
    bodyNode.append(splitRow(tile({ icon: "tune", title: "按条件查找", desc: "题材、放送时间与评分", chevron: true, onclick: openFilters }), { cls: "filter-entry" }));
    const arr = loadSearchHistory();
    if (!arr.length) return;
    const head = el("div", { class: "recent-head" }, el("span", {}, "最近搜索"),
      el("div", { class: "btns" }, button("清空", { variant: "text", small: true, onclick: () => { saveSearchHistory([]); renderIdle(); } })));
    const list = el("div", { class: "recent-list" });
    for (const kw of arr) {
      const fill = iconBtn("north_west", { label: "填入", cls: "remove", onclick: (ev) => { ev.stopPropagation(); input.value = kw; syncClear(); input.focus(); } });
      list.append(el("button", { class: "recent-item sl", type: "button", onclick: () => { input.value = kw; form.requestSubmit(); } },
        iconSvg("history"), el("span", { class: "text" }, kw), fill));
    }
    bodyNode.append(head, list);
  }

  // ---- 搜索后：结果头 + 摘要 + 网格 + 分页 ----
  let grid = null, footer = null, rendered = 0;
  function renderResults() {
    const S = SEARCH_STATE;
    const f = S.submitted;
    page.classList.add("has-results");
    bodyNode.innerHTML = "";
    rendered = 0;
    const shown = filterSearchResults(S.items);
    const hidden = S.items.length - shown.length;
    const sortBtn = button(SEARCH_SORTS[f.sort] || "热度", { variant: "text", small: true, trailingIcon: "expand_more" });
    sortBtn.addEventListener("click", () => openMenu(sortBtn, Object.keys(SEARCH_SORTS).map((k) => ({
      label: SEARCH_SORT_MENU[k], selected: k === f.sort, onclick: () => applyFilters(Object.assign(cloneFilter(f), { sort: k })),
    }))));
    const filterBtn = iconBtn("tune", { label: "筛选番剧", dot: hasAdvancedFilters(f) || S.hideWatched || S.hideAbandoned, onclick: openFilters });
    const summary = filterSummary(f);
    bodyNode.append(
      el("div", { class: "results-head" }, el("div", { class: "results-title" }, "搜索结果"), el("div", { class: "ctrls" }, sortBtn, filterBtn)),
      el("div", { class: "results-sub" }, S.loading && !S.items.length ? "正在搜索…" : shown.length + " 部番剧" + (hidden > 0 ? " · 隐藏 " + hidden + " 部" : "")));
    if (summary) bodyNode.append(el("div", { class: "results-summary" }, summary));
    if (S.loading && !S.items.length) { bodyNode.append(loadingNode("正在搜索番剧", "medium")); return; }
    if (S.error && !S.items.length) {
      bodyNode.append(errorState({ title: "搜索失败", message: S.error, onRetry: () => loadPage(true) }));
      return;
    }
    if (!S.items.length) { bodyNode.append(emptyState({ icon: "search_off", title: "没有找到番剧" })); return; }
    if (!shown.length) {
      bodyNode.append(emptyState({
        icon: "filter_alt_off", title: "这些番剧被筛选隐藏了",
        actions: [button("显示全部", { onclick: () => {
          S.hideWatched = S.hideAbandoned = false;
          localStorage.setItem("searchHideWatched", "0");
          localStorage.setItem("searchHideAbandoned", "0");
          renderResults();
        } })],
      }));
      return;
    }
    grid = el("div", { class: "results-grid" });
    for (const item of shown) grid.append(buildResultCard(item));
    rendered = S.items.length;
    footer = el("div", { class: "results-more" });
    bodyNode.append(grid, footer);
    renderFooter();
  }
  function renderFooter() {
    if (!footer) return;
    const S = SEARCH_STATE;
    footer.innerHTML = "";
    if (S.loading) footer.append(el("div", { class: "loader is-medium" }));
    else if (S.error) footer.append(button("重试", { variant: "text", icon: "refresh", onclick: () => loadPage(false) }));
    else if (S.hasMore) footer.append(button("加载更多", { variant: "text", onclick: () => loadPage(false) }));
    else footer.append(document.createTextNode("已经看到全部结果"));
  }
  function appendNew() {
    const S = SEARCH_STATE;
    if (!grid) { renderResults(); return; }
    const sub = bodyNode.querySelector(".results-sub");
    const shown = filterSearchResults(S.items);
    if (sub) sub.textContent = shown.length + " 部番剧" + (S.items.length - shown.length > 0 ? " · 隐藏 " + (S.items.length - shown.length) + " 部" : "");
    for (; rendered < S.items.length; rendered++) {
      const it = S.items[rendered];
      if (filterSearchResults([it]).length) grid.append(buildResultCard(it));
    }
    renderFooter();
  }

  // 分页：offset 按原始条数推进；去重后本页没有新条目时自动续拉，最多 3 页
  async function loadPage(reset) {
    const S = SEARCH_STATE;
    if (S.loading) return;
    if (reset) { S.items = []; S.offset = 0; S.hasMore = true; grid = null; }
    if (!S.hasMore) return;
    S.loading = true; S.error = "";
    const gen = S.generation;
    if (reset) renderResults(); else renderFooter();
    try {
      for (let pages = 0; pages < 3; pages++) {
        const data = await fetchJson(searchQueryUrl(S.submitted, S.offset));
        if (S.generation !== gen) return;
        const raw = data.items || [];
        const rawCount = typeof data.rawCount === "number" ? data.rawCount : raw.length;
        const known = new Set(S.items.map((x) => x.id));
        const fresh = raw.filter((x) => !known.has(x.id));
        S.items = S.items.concat(fresh);
        S.offset += rawCount;
        S.hasMore = typeof data.hasMore === "boolean" ? data.hasMore : rawCount === SEARCH_PAGE_SIZE;
        if (fresh.length || !S.hasMore) break;
      }
    } catch (e) {
      if (S.generation !== gen) return;
      S.error = e.message;
    } finally {
      if (S.generation === gen) S.loading = false;
    }
    if (reset || !grid) renderResults(); else appendNew();
  }
  function applyFilters(f) {
    const S = SEARCH_STATE;
    S.filter = f;
    S.submitted = cloneFilter(f);
    S.generation++;
    S.loading = false;
    input.value = f.keyword || "";
    syncClear();
    if (f.keyword) pushSearchHistory(f.keyword);
    loadPage(true);
  }
  onScrollBottom(bodyNode, () => { if (SEARCH_STATE.submitted && grid) loadPage(false); });
  loadCollectIdsForSearch().then(() => { if (SEARCH_STATE.submitted && !SEARCH_STATE.loading) renderResults(); });

  if (params && params.q) {
    const f = defaultSearchFilter(params.q);
    applyFilters(f);
  } else if (params && params.tag) {
    const f = defaultSearchFilter("");
    f.tags = [params.tag];
    applyFilters(f);
  } else if (SEARCH_STATE.submitted) {
    input.value = SEARCH_STATE.submitted.keyword || "";
    syncClear();
    renderResults();
  } else {
    syncClear();
    renderIdle();
    setTimeout(() => { try { input.focus(); } catch (_) {} }, 50);
  }
}

// 筛选 sheet（search_filter_sheet.dart）：排序 / 题材 / 放送时间 / 评分排名 / 收藏状态
function openSearchFilterSheet(initial, onApply) {
  const draft = cloneFilter(initial);
  let hideWatched = SEARCH_STATE.hideWatched, hideAbandoned = SEARCH_STATE.hideAbandoned;
  openSheet({ title: "筛选番剧" }, (body, close) => {
    const content = el("div", {});
    body.append(content);
    function render() {
      content.innerHTML = "";
      // 排序
      const sortChips = el("div", { class: "chips" });
      for (const k of Object.keys(SEARCH_SORTS)) {
        sortChips.append(filterChip(SEARCH_SORT_MENU[k], draft.sort === k, () => { draft.sort = k; render(); }));
      }
      content.append(section({ title: "排序方式", body: sortChips }));

      // 题材标签
      const tagChips = el("div", { class: "chips" });
      for (const t of [...new Set([...SEARCH_DEFAULT_TAGS, ...draft.tags])]) {
        const on = draft.tags.includes(t);
        tagChips.append(filterChip(t, on, () => { draft.tags = on ? draft.tags.filter((x) => x !== t) : draft.tags.concat(t); render(); }));
      }
      const tagInput = el("input", { class: "text-field", type: "text", placeholder: "自定义标签", autocomplete: "off" });
      const addTag = () => {
        const v = tagInput.value.trim();
        if (!v || draft.tags.includes(v)) return;
        draft.tags = draft.tags.concat(v);
        render();
      };
      tagInput.addEventListener("keydown", (ev) => { if (ev.key === "Enter") { ev.preventDefault(); addTag(); } });
      content.append(section({
        title: "题材标签", desc: draft.tags.length ? draft.tags.join("、") : "不限题材",
        body: el("div", {}, tagChips, el("div", { class: "field-row" }, tagInput, iconBtn("add", { label: "添加标签", cls: "is-tonal", onclick: addTag }))),
      }));

      // 放送时间
      const seasonSel = el("select", { class: "btn btn-surface season-select" });
      seasonSel.append(el("option", { value: "" }, "不限季度"));
      const opts = seasonOptions();
      if (draft.season && !opts.some((o) => o.value === draft.season)) opts.unshift({ value: draft.season, label: draft.season });
      for (const o of opts) {
        const opt = el("option", { value: o.value }, o.label);
        if (o.value === draft.season) opt.setAttribute("selected", "");
        seasonSel.append(opt);
      }
      seasonSel.addEventListener("change", () => { draft.season = seasonSel.value; draft.dateRange = null; render(); });
      const dr = draft.dateRange || { start: "", end: "" };
      const startIn = el("input", { class: "text-field", type: "date", value: dr.start });
      const endIn = el("input", { class: "text-field", type: "date", value: dr.end });
      const onDate = () => {
        if (startIn.value && endIn.value) { draft.dateRange = { start: startIn.value, end: endIn.value }; draft.season = ""; render(); }
      };
      startIn.addEventListener("change", onDate);
      endIn.addEventListener("change", onDate);
      const weekChips = el("div", { class: "chips" });
      for (let d = 1; d <= 7; d++) {
        const on = draft.weekdays.includes(d);
        weekChips.append(filterChip("周" + WEEKDAY_NAMES[d - 1], on, () => {
          draft.weekdays = (on ? draft.weekdays.filter((x) => x !== d) : draft.weekdays.concat(d)).sort((a, b) => a - b);
          render();
        }));
      }
      const dateDesc = (draft.season || (draft.dateRange ? draft.dateRange.start + " 至 " + draft.dateRange.end : "不限日期")) +
        (draft.weekdays.length ? " · 已选 " + draft.weekdays.length + " 天" : "");
      content.append(section({
        title: "放送时间", desc: dateDesc,
        body: el("div", {},
          el("div", { class: "field-row" }, seasonSel,
            draft.season || draft.dateRange ? button("清除日期", { variant: "text", small: true, onclick: () => { draft.season = ""; draft.dateRange = null; render(); } }) : null),
          el("div", { class: "field-label" }, "自定义日期"),
          el("div", { class: "field-row" }, startIn, el("span", { class: "c-variant" }, "至"), endIn),
          el("div", { class: "field-label" }, "放送星期"),
          weekChips),
      }));

      // 评分与排名
      const scoreOn = rangeValid(draft.scoreRange), rankOn = rangeValid(draft.rankRange);
      const rows = [
        splitRow(switchTile({ title: "限定评分", checked: scoreOn, onChange: (v) => { draft.scoreRange = v ? { min: 7, max: 10 } : null; render(); } })),
      ];
      if (scoreOn) {
        rows.push(splitRow(sliderTile({ label: "最低评分", min: 0, max: 10, step: 0.5, value: draft.scoreRange.min ?? 0, format: (v) => v.toFixed(1),
          onInput: (v) => { draft.scoreRange.min = Math.min(v, draft.scoreRange.max ?? 10); } })));
        rows.push(splitRow(sliderTile({ label: "最高评分", min: 0, max: 10, step: 0.5, value: draft.scoreRange.max ?? 10, format: (v) => v.toFixed(1),
          onInput: (v) => { draft.scoreRange.max = Math.max(v, draft.scoreRange.min ?? 0); } })));
      }
      rows.push(splitRow(switchTile({ title: "限定排名", checked: rankOn, onChange: (v) => { draft.rankRange = v ? { min: 1, max: 5000 } : null; render(); } })));
      if (rankOn) {
        rows.push(splitRow(sliderTile({ label: "最前排名", min: 1, max: 10000, step: 1, value: draft.rankRange.min ?? 1, format: (v) => "#" + v,
          onInput: (v) => { draft.rankRange.min = Math.min(v, draft.rankRange.max ?? 10000); } })));
        rows.push(splitRow(sliderTile({ label: "最后排名", min: 1, max: 10000, step: 1, value: draft.rankRange.max ?? 10000, format: (v) => "#" + v,
          onInput: (v) => { draft.rankRange.max = Math.max(v, draft.rankRange.min ?? 1); } })));
      }
      const srDesc = [scoreOn ? "评分 " + rangeToken(draft.scoreRange, true) : "", rankOn ? "排名 " + rangeToken(draft.rankRange) : ""].filter(Boolean).join(" · ") || "不限";
      content.append(section({ title: "评分与排名", desc: srDesc, rows }));

      // 收藏状态（仅客户端）
      content.append(section({
        title: "收藏状态", desc: [hideWatched ? "隐藏已看" : "", hideAbandoned ? "隐藏已弃" : ""].filter(Boolean).join(" · ") || "显示全部",
        rows: [
          splitRow(switchTile({ icon: "task_alt", title: "隐藏看过的番剧", checked: hideWatched, onChange: (v) => { hideWatched = v; } })),
          splitRow(switchTile({ icon: "heart_broken", title: "隐藏抛弃的番剧", checked: hideAbandoned, onChange: (v) => { hideAbandoned = v; } })),
        ],
      }));

      content.append(el("div", { class: "sheet-actions filter-actions" },
        button("重置", { variant: "text", onclick: () => {
          Object.assign(draft, defaultSearchFilter(draft.keyword));
          hideWatched = hideAbandoned = false;
          render();
        } }),
        button("查看结果", { variant: "filled", cls: "is-tall", onclick: () => {
          SEARCH_STATE.hideWatched = hideWatched;
          SEARCH_STATE.hideAbandoned = hideAbandoned;
          localStorage.setItem("searchHideWatched", hideWatched ? "1" : "0");
          localStorage.setItem("searchHideAbandoned", hideAbandoned ? "1" : "0");
          close();
          onApply(draft);
        } })));
    }
    render();
  });
}

// ============================================================
// 规则检索（Host API /api/search；423=captcha，502=search_failed）
// ============================================================
async function pluginSearchSingle(pluginName, keyword) {
  // 网络瞬时抖动下 5xx/网络错误重试一次（服务端已自带一次重试，两层叠加
  // 覆盖更长的抖动窗口）；423 验证码是确定性结果不重试。
  let res;
  for (let attempt = 0; ; attempt++) {
    try {
      res = await fetch("/api/search?plugin=" + encodeURIComponent(pluginName) + "&keyword=" + encodeURIComponent(keyword));
    } catch (e) {
      if (attempt === 0) { await new Promise((r) => setTimeout(r, 800)); continue; }
      const err = new Error("网络错误");
      err.code = "error";
      throw err;
    }
    if (res.status >= 500 && attempt === 0) {
      await new Promise((r) => setTimeout(r, 800));
      continue;
    }
    break;
  }
  if (res.status === 423) {
    const err = new Error("captcha required");
    err.code = "captcha";
    throw err;
  }
  if (!res.ok) {
    let detail = res.statusText;
    try { const body = await res.json(); if (body && body.message) detail = body.message; } catch (_) {}
    const err = new Error(detail);
    err.code = "error";
    throw err;
  }
  const data = await res.json();
  return data.items || [];
}

// ============================================================
// 详情（info_page.dart / bangumi_info_card.dart / info_tabview.dart）
// ============================================================
// 保存封面：经镜像拉取为 blob 触发下载；跨域不可读时退回新标签页打开
async function saveCover(cover, title, id) {
  if (!cover) { toast("暂无封面"); return; }
  const safe = (title || "封面").replace(/[\\/:*?"<>|]/g, "_").slice(0, 60);
  try {
    const res = await fetch(bangumiImageUrl(cover));
    if (!res.ok) throw new Error("HTTP " + res.status);
    const blob = await res.blob();
    const ext = (blob.type.split("/")[1] || "jpg").replace("jpeg", "jpg");
    const a = el("a", { href: URL.createObjectURL(blob), download: safe + "-" + id + "." + ext });
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
    toast("封面已保存");
  } catch (_) {
    window.open(bangumiImageUrl(cover), "_blank", "noopener");
  }
}
function starsNode(score) {
  const wrap = el("span", { class: "stars", "aria-hidden": "true" });
  const filled = Math.round(score / 2);
  for (let i = 0; i < 5; i++) {
    const s = iconSvg("star");
    if (i >= filled) s.classList.add("is-empty");
    wrap.append(s);
  }
  return wrap;
}

async function renderBangumiDetail(params) {
  const id = parseInt(params.id, 10);
  if (!id) { replaceRoute("/home"); return; }
  $app.innerHTML = "";
  renderNavRail("");
  window.scrollTo(0, 0);
  const page = el("div", { class: "page" });
  $app.append(page);
  page.append(el("div", { style: "height:56px" }), loadingNode("正在加载番剧详情"));

  let bangumi;
  try {
    bangumi = await fetchJson("/api/bangumi/" + id);
  } catch (e) {
    page.innerHTML = "";
    page.append(appBar({ back: true, compact: true }), errorState({
      title: "暂时无法加载番剧", message: e.message, onRetry: () => renderBangumiDetail(params),
    }));
    return;
  }
  page.innerHTML = "";

  // Hero：SliverAppBar.medium 的模糊封面背景 + BangumiInfoCardV
  const cover = bestBangumiImage(bangumi.images);
  const hero = el("div", { class: "hero" });
  if (cover) hero.append(coverImg(cover, "hero-bg", true, true));
  hero.append(el("div", { class: "hero-leading" }, iconBtn("arrow_back", { label: "返回", cls: "is-overlay", testid: "app-back", onclick: () => kazumiNavigateBack() })));
  const moreBtn = iconBtn("more_horiz", { label: "更多操作", cls: "is-overlay" });
  moreBtn.addEventListener("click", () => openMenu(moreBtn, [
    { label: "保存封面", onclick: () => saveCover(cover, bangumi.nameCn || bangumi.name, id) },
    { label: "复制标题", onclick: async () => {
      const t = bangumi.nameCn || bangumi.name;
      if (!t) return;
      try { await navigator.clipboard.writeText(t); toast("标题已复制"); } catch (_) { toast("复制失败，请重试"); }
    } },
    { label: "外部打开", onclick: () => window.open("https://bangumi.tv/subject/" + id, "_blank", "noopener") },
  ]));
  hero.append(el("div", { class: "hero-trailing" }, moreBtn));

  const heroInfoCol = el("div", { class: "hero-info" });
  if (bangumi.airDate) {
    heroInfoCol.append(el("div", { class: "hero-info-group" },
      el("div", { class: "hero-info-label" }, "放送开始:"), el("div", { class: "hero-info-value" }, bangumi.airDate)));
  }
  if (showRatingEnabled() && bangumi.ratingScore > 0) {
    const ratingValue = el("div", { class: "hero-info-value hero-info-rating" },
      el("span", { class: "score" }, bangumi.ratingScore.toFixed(1)), starsNode(bangumi.ratingScore));
    heroInfoCol.append(el("div", { class: "hero-info-group" },
      el("div", { class: "hero-info-label" }, (bangumi.votes > 0 ? bangumi.votes : 0) + " 人评分:"), ratingValue));
  }
  if (bangumi.rank > 0) {
    heroInfoCol.append(el("div", { class: "hero-info-group" },
      el("div", { class: "hero-info-label" }, "Bangumi Ranked:"), el("div", { class: "hero-info-value" }, "#" + bangumi.rank)));
  }

  // CollectButton：FilledButton.icon 120×40，图标/文案跟随状态
  let currentCollectType = 0;
  const collectBtn = button("未追", { variant: "filled", small: true, icon: "favorite_border", cls: "collect-btn" });
  function refreshCollectBtn(type) {
    const def = collectTypeOf(type);
    collectBtn.querySelector(".icon").innerHTML = ICONS[def.icon];
    collectBtn.querySelector(".label").textContent = def.label;
  }
  fetchJson("/api/collect?bangumiId=" + id).then((data) => {
    currentCollectType = data.type || 0;
    refreshCollectBtn(currentCollectType);
  }).catch(() => {});
  collectBtn.addEventListener("click", () => openCollectMenu(collectBtn, currentCollectType, async (type) => {
    if (type === currentCollectType) return;
    try {
      currentCollectType = await putCollect(id, type);
      refreshCollectBtn(currentCollectType);
      toast(currentCollectType ? "已标记为「" + collectLabel(currentCollectType) + "」" : "已取消收藏");
    } catch (e) {
      toast("保存失败：" + e.message);
    }
  }));

  hero.append(el("div", { class: "hero-inner" },
    el("div", { class: "hero-title" }, bangumi.nameCn || bangumi.name),
    el("div", { class: "hero-row" },
      coverImg(cover, "hero-cover", true, true),
      el("div", { class: "hero-meta" }, heroInfoCol, collectBtn))));
  page.append(hero);

  // Tabs（info_page.dart：概览 / 吐槽 / 角色 / 制作人员）
  const tabBar = el("div", { class: "tabs is-centered no-divider detail-tabs", role: "tablist" });
  const tabBody = el("div", {});
  const tabs = [
    { key: "summary", label: "概览" },
    { key: "tucao", label: "吐槽" },
    { key: "characters", label: "角色" },
    { key: "relations", label: "关联" },
    { key: "staff", label: "制作人员" },
  ];
  const tabNodes = {};
  let activeTab = "summary";
  const switchTab = (key) => {
    activeTab = key;
    for (const k of Object.keys(tabNodes)) tabNodes[k].classList.toggle("is-active", k === key);
    renderTabBody(key);
  };
  for (const t of tabs) {
    const node = el("button", { class: "tab sl" + (t.key === activeTab ? " is-active" : ""), type: "button", role: "tab" }, t.label);
    node.addEventListener("click", () => switchTab(t.key));
    tabNodes[t.key] = node;
    tabBar.append(node);
  }
  page.append(tabBar, tabBody);

  function renderTabBody(key) {
    tabBody.innerHTML = "";
    if (key === "summary") renderSummary();
    else if (key === "tucao") renderTucao();
    else if (key === "characters") renderPersons("/characters", "characters", "暂无角色信息", "角色列表加载失败");
    else if (key === "relations") renderRelations();
    else if (key === "staff") renderPersons("/staff", "items", "暂无制作人员信息", "制作人员加载失败");
  }

  // ---- 概览：简介 + 标签 + 别名 ----
  function renderSummary() {
    if (bangumi.summary) {
      tabBody.append(el("div", { class: "h-section" }, "简介"));
      const card = el("div", { class: "summary-card collapsed" }, bangumi.summary);
      const toggle = button("展开", { variant: "text", small: true, cls: "summary-toggle" });
      toggle.addEventListener("click", () => {
        const collapsed = card.classList.toggle("collapsed");
        toggle.querySelector(".label").textContent = collapsed ? "展开" : "收起";
      });
      tabBody.append(card, toggle);
    } else {
      tabBody.append(emptyState({ icon: "info_outline", title: "暂无简介", compact: true }));
    }
    if (Array.isArray(bangumi.tags) && bangumi.tags.length) {
      tabBody.append(el("div", { class: "h-section" }, "标签"));
      const chips = el("div", { class: "chips" });
      let fullTag = false;
      const renderChips = () => {
        chips.innerHTML = "";
        const showAll = fullTag || bangumi.tags.length < 13;
        const total = showAll ? bangumi.tags.length : 12;
        for (let i = 0; i < total; i++) {
          const t = bangumi.tags[i];
          chips.append(el("button", { class: "chip sl", type: "button", onclick: () => go("/search", { tag: t.name }) },
            el("span", {}, t.name), el("span", { class: "count" }, String(t.count))));
        }
        if (!showAll) {
          chips.append(el("button", { class: "chip sl", type: "button", onclick: () => { fullTag = true; renderChips(); } },
            el("span", { class: "count" }, "更多 +")));
        }
      };
      renderChips();
      tabBody.append(chips);
    }
    if (Array.isArray(bangumi.alias) && bangumi.alias.length) {
      tabBody.append(el("div", { class: "h-section" }, "别名"));
      tabBody.append(el("div", { class: "chips" }, ...bangumi.alias.map((a) => el("span", { class: "chip is-static" }, a))));
    }
  }

  // ---- 吐槽：分页加载（滚到底续翻） ----
  function renderTucao() {
    const list = splitList([], { tight: true });
    const status = el("div", {}, loadingNode("正在加载吐槽", "medium"));
    tabBody.append(list, status);
    let offset = 0, total = -1, exhausted = false, loading = false, hadAny = false;

    const loadMore = async () => {
      if (loading || exhausted) return;
      loading = true;
      try {
        const data = await fetchJson("/api/bangumi/" + id + "/comments?offset=" + offset);
        status.innerHTML = "";
        const items = data.items || [];
        if (!hadAny && !items.length) {
          status.append(emptyState({ icon: "chat_bubble", title: "暂无吐槽", compact: true }));
          exhausted = true;
          return;
        }
        if (items.length) hadAny = true;
        for (const c of items) {
          const head = el("div", { class: "comment-head" },
            coverImg(c.user && c.user.avatar),
            el("span", { class: "username" }, (c.user && (c.user.nickname || c.user.username)) || "用户"));
          if (c.rate > 0) {
            const rate = el("span", { class: "rate" });
            rate.innerHTML = ICONS.star;
            rate.append(el("span", {}, String(c.rate)));
            head.append(rate);
          }
          list.append(splitRow(el("div", { class: "comment-row" }, head, el("div", { class: "comment-body" }, c.comment))));
        }
        offset += items.length;
        if (typeof data.total === "number") total = data.total;
        if (!items.length || (total >= 0 && offset >= total)) exhausted = true;
      } catch (e) {
        status.innerHTML = "";
        if (!hadAny) {
          // 镜像模式下吐槽接口常返 401；软状态 + 重试
          status.append(errorState({ title: "评论加载失败", message: "请检查网络连接后重试。", compact: true, onRetry: () => renderTabBody("tucao") }));
          exhausted = true;
        }
      } finally {
        loading = false;
      }
    };
    onScrollBottom(list, () => { if (activeTab === "tucao") loadMore(); });
    loadMore();
  }

  // ---- 角色 / 制作人员：统一的人物行（b6779400）；角色行点开资料 sheet ----
  async function renderPersons(path, key, emptyTitle, errorTitle) {
    tabBody.append(loadingNode("", "medium"));
    try {
      const data = await fetchJson("/api/bangumi/" + id + path);
      tabBody.innerHTML = "";
      const list = data[key] || [];
      if (!list.length) { tabBody.append(emptyState({ icon: key === "characters" ? "people" : "groups", title: emptyTitle, compact: true })); return; }
      tabBody.append(splitList(list.map((p) => {
        const isChar = key === "characters";
        const sub = isChar
          ? (p.actors && p.actors.length ? p.actors.map((a) => a.name).join(" / ") : "")
          : (p.positions || []).map((x) => x.type).filter(Boolean).join(" / ");
        const row = el("div", { class: "person-row" },
          coverImg(p.image, "avatar"),
          el("div", { class: "body" },
            el("div", { class: "name" }, p.nameCN || p.nameCn || p.name),
            sub ? el("div", { class: "sub" }, sub) : null),
          p.relation ? el("span", { class: "relation" }, p.relation) : null);
        return splitRow(row, isChar && p.id ? { onclick: () => openCharacterSheet(p) } : {});
      }), { tight: true }));
    } catch (e) {
      tabBody.innerHTML = "";
      tabBody.append(errorState({ title: errorTitle, message: "请检查网络连接后重试。", compact: true, onRetry: () => renderTabBody(activeTab) }));
    }
  }

  // ---- 关联：_RelatedBangumiCardH 横向卡片网格 ----
  async function renderRelations() {
    tabBody.append(loadingNode("", "medium"));
    try {
      const data = await fetchJson("/api/bangumi/" + id + "/relations");
      tabBody.innerHTML = "";
      const list = data.items || [];
      if (!list.length) { tabBody.append(emptyState({ icon: "account_tree", title: "暂无关联条目", compact: true })); return; }
      const grid = el("div", { class: "relation-grid" });
      for (const r of list) {
        const b = r.bangumi || {};
        grid.append(el("div", { class: "relation-card sl", onclick: () => go("/bangumi", { id: String(b.id) }) },
          coverImg(bestBangumiImage(b.images)),
          el("div", { class: "body" },
            el("div", { class: "title" }, b.nameCn || b.name),
            el("div", { class: "relation" }, r.relation || "关联"))));
      }
      tabBody.append(grid);
    } catch (e) {
      tabBody.innerHTML = "";
      tabBody.append(errorState({ title: "关联条目加载失败", message: "请检查网络连接后重试。", compact: true, onRetry: () => renderTabBody("relations") }));
    }
  }

  renderTabBody("summary");

  // FAB: 开始观看
  const fab = el("button", { class: "fab sl is-extended", "aria-label": "开始观看" });
  fab.append(iconSvg("play_arrow"), document.createTextNode("开始观看"));
  fab.addEventListener("click", () => openSourcePicker(bangumi));
  page.append(fab);
}

// 角色资料 sheet（character_info_view.dart：头像 + 资料卡 + 基本资料 + 人物简介）
function openCharacterSheet(ch) {
  openSheet({ title: ch.name, compact: true }, async (body) => {
    body.append(loadingNode("", "medium"));
    let c;
    try {
      c = await fetchJson("/api/bangumi/character/" + ch.id);
    } catch (e) {
      body.innerHTML = "";
      body.append(errorState({ title: "角色资料加载失败", message: "请检查网络连接后重试。", compact: true }));
      return;
    }
    body.innerHTML = "";
    const cnName = (c.infobox || []).find((f) => f.key === "简体中文名");
    const actors = (ch.actors || []).map((a) => a.name).join(" / ");
    const profile = el("div", { class: "tonal-card char-profile" },
      el("span", { class: "relation-pill" }, ch.relation || "角色"),
      el("div", { class: "char-name" }, cnName ? cnName.value : c.name),
      cnName ? el("div", { class: "char-orig" }, c.name) : null,
      actors ? el("div", { class: "char-cv" }, "声优 · " + actors) : null);
    const top = el("div", { class: "char-top" });
    if (c.image) top.append(coverImg(c.image, "char-portrait", true, true));
    top.append(profile);
    body.append(top);

    const fields = (c.infobox || []).filter((f) => f.key !== "引用来源" && f.key !== "简体中文名");
    if (fields.length) {
      body.append(section({
        title: "基本资料",
        body: el("div", { class: "char-fields" }, ...fields.map((f) =>
          el("div", { class: "char-field" }, el("div", { class: "k" }, f.key), el("div", { class: "v" }, f.value)))),
      }));
    }
    if (c.summary) {
      body.append(section({ title: "人物简介", body: el("div", { class: "char-summary" }, c.summary) }));
    }
    if (!fields.length && !c.summary) {
      body.append(emptyState({ icon: "info_outline", title: "暂无人物资料", compact: true }));
    }
  });
}

// ============================================================
// 播放来源 sheet（source_sheet_view.dart：分组折叠 + 预览模式 + SplitList 结果行）
// ============================================================
async function openSourcePicker(bangumi) {
  openSheet({ title: "播放来源", desc: "正在加载规则…" }, async (body, close, ctl) => {
    let plugins = [];
    try {
      plugins = await fetchJson("/api/plugins");
    } catch (e) {
      ctl.setDesc("");
      body.append(errorState({ title: "加载规则失败", message: e.message, compact: true, onRetry: () => { close(); openSourcePicker(bangumi); } }));
      return;
    }
    if (!plugins.length) {
      ctl.setDesc("");
      body.append(emptyState({ icon: "info_outline", title: "当前没有可用规则", compact: true }));
      return;
    }

    const defaultKeyword = bangumi.nameCn || bangumi.name;
    // state[name] = { status: pending|success|noResult|captcha|error, items, error, keyword, open, preview }
    const state = {};
    const groups = {};
    for (const p of plugins) state[p.name] = { status: "pending", items: null, keyword: defaultKeyword, open: false, preview: true };
    let autoOpened = false;

    function updateDesc() {
      const all = Object.values(state);
      const pending = all.filter((s) => s.status === "pending").length;
      const results = all.reduce((n, s) => n + (s.items ? s.items.length : 0), 0);
      ctl.setDesc(pending
        ? "检索中 " + (all.length - pending) + "/" + all.length + " · " + results + " 个结果"
        : all.length + " 个来源 · " + results + " 个结果");
    }
    function statusText(s) {
      if (s.status === "pending") return "检索中…";
      if (s.status === "success") return s.items.length + " 个结果";
      if (s.status === "noResult") return "无结果";
      if (s.status === "captcha") return "需要验证";
      return "检索失败";
    }
    function pick(pluginName, item) {
      localStorage.setItem("lastPlugin", pluginName);
      close();
      startPlayback({ plugin: pluginName, src: item.src, title: bangumi.nameCn || bangumi.name, bid: String(bangumi.id) });
    }
    function buildBody(name) {
      const s = state[name];
      if (s.status === "pending") return inlineLoading("正在检索…");
      if (s.status === "captcha" || s.status === "error") {
        const isErr = s.status === "error";
        const inline = el("div", { class: "src-inline" + (isErr ? " is-error" : "") }, iconSvg("error_outline"),
          el("div", { class: "text" },
            el("div", { class: "t" }, isErr ? "检索失败" : "需要人工验证"),
            el("div", { class: "h" }, isErr ? (s.error || "未知错误") : "站点触发了人机验证，完成后会自动重新检索"),
            el("div", { class: "acts" },
              isErr
                ? button("重试", { small: true, icon: "refresh", onclick: () => runOne(name, s.keyword, true) })
                : button("进行验证", { small: true, icon: "done", onclick: () => startCaptchaFlow(name, s.keyword, () => runOne(name, s.keyword, true)) }))));
        return splitList([splitRow(inline)]);
      }
      if (!s.items || !s.items.length) {
        return splitList([splitRow(emptyState({
          icon: "search_off", title: "没有找到匹配结果", compact: true,
          actions: [
            button("修改检索词", { small: true, icon: "edit", onclick: () => openManualSearch(s.keyword, (kw) => runOne(name, kw, true)) }),
            button("使用别名", { variant: "text", small: true, onclick: () => openAliasPicker(bangumi, (a) => runOne(name, a, true)) }),
          ],
        }))]);
      }
      const rows = (s.preview ? s.items.slice(0, 1) : s.items).map((item) => splitRow(
        el("div", { class: "src-row" }, el("span", { class: "name" }, item.name), el("span", { class: "play", style: "display:inline-flex", html: ICONS.play_arrow })),
        { onclick: () => pick(name, item) }));
      if (s.items.length > 1) {
        const more = el("div", { class: "src-more" }, iconSvg(s.preview ? "expand_more" : "unfold_more"),
          el("span", {}, s.preview ? "展开全部 " + s.items.length + " 个结果" : "收起全部条目"));
        rows.push(splitRow(more, { onclick: () => { s.preview = !s.preview; renderGroup(name); } }));
      }
      return splitList(rows);
    }
    function renderGroup(name) {
      const s = state[name];
      const g = groups[name];
      g.classList.toggle("is-open", s.open);
      g.querySelector(".src-status").textContent = statusText(s);
      g.querySelector(".src-status").classList.toggle("is-error", s.status === "error");
      const inner = g.querySelector(".src-body > div");
      inner.innerHTML = "";
      if (s.open) inner.append(buildBody(name));
    }
    function buildGroup(p) {
      const s = state[p.name];
      const more = iconBtn("more_horiz", { label: "更多" });
      more.addEventListener("click", (ev) => {
        ev.stopPropagation();
        openMenu(more, [
          { label: "修改此来源的检索词", icon: "edit", onclick: () => openManualSearch(s.keyword, (kw) => runOne(p.name, kw, true)) },
          { label: "使用别名检索此来源", icon: "label", onclick: () => openAliasPicker(bangumi, (a) => runOne(p.name, a, true)) },
          { label: "重新检索此来源", icon: "refresh", onclick: () => runOne(p.name, s.keyword, true) },
        ]);
      });
      const chev = iconSvg("expand_more");
      chev.classList.add("src-chev");
      const head = el("button", { class: "src-head sl", type: "button" },
        el("span", { class: "src-name" }, p.name), el("span", { class: "src-status" }, statusText(s)), chev);
      head.addEventListener("click", () => { s.open = !s.open; renderGroup(p.name); });
      const headRow = el("div", { style: "display:flex;align-items:center;gap:4px" }, head, more);
      head.style.flex = "1";
      head.style.minWidth = "0";
      const g = el("div", { class: "src-group" }, headRow, el("div", { class: "src-body" }, el("div", {})));
      groups[p.name] = g;
      return g;
    }
    // 手动触发（改词/别名/重试）时展开该来源；初次并发检索保持折叠，
    // 由第一个拿到结果的来源自动展开为预览（对齐 source_sheet_view.dart）。
    async function runOne(name, kw, opened) {
      const s = state[name];
      Object.assign(s, { status: "pending", items: null, error: "", keyword: kw });
      if (opened) s.open = true;
      renderGroup(name);
      updateDesc();
      try {
        const items = await pluginSearchSingle(name, kw);
        s.status = items.length ? "success" : "noResult";
        s.items = items;
      } catch (e) {
        s.status = e.code === "captcha" ? "captcha" : "error";
        s.error = e.message;
      }
      if (s.status === "success" && !autoOpened) { autoOpened = true; s.open = true; s.preview = true; }
      renderGroup(name);
      updateDesc();
    }

    // 上次用过的规则排在最前
    const lastPlugin = localStorage.getItem("lastPlugin");
    const ordered = plugins.slice().sort((a, b) => (a.name === lastPlugin ? -1 : b.name === lastPlugin ? 1 : 0));
    for (const p of ordered) body.append(buildGroup(p));
    for (const p of ordered) runOne(p.name, defaultKeyword, false);
  });
}

// 别名检索：列出 bangumi.alias
function openAliasPicker(bangumi, onPick) {
  const aliases = Array.isArray(bangumi.alias) ? bangumi.alias : [];
  openSheet({ title: "使用别名检索", compact: true }, (body, close) => {
    if (!aliases.length) {
      body.append(emptyState({ icon: "label", title: "这部番剧没有别名", compact: true, actions: [button("知道了", { onclick: close })] }));
      return;
    }
    body.append(splitList(aliases.map((a) => splitRow(tile({ icon: "label", title: a, chevron: true }), { onclick: () => { close(); onPick(a); } }))));
  });
}

// 修改检索词
function openManualSearch(initial, onPick) {
  openSheet({ title: "修改检索词", compact: true }, (body, close) => {
    const input = el("input", { type: "search", placeholder: "输入关键词", autocomplete: "off", autocorrect: "off", spellcheck: "false" });
    input.value = initial || "";
    const form = el("form", { class: "search-box is-high" }, iconSvg("search"), input);
    const submit = () => {
      const v = input.value.trim();
      if (!v) return;
      close();
      onPick(v);
    };
    form.addEventListener("submit", (ev) => { ev.preventDefault(); submit(); });
    body.append(form, el("div", { class: "sheet-actions", style: "border:none;padding:16px 0 0" },
      button("取消", { variant: "text", onclick: close }), button("检索", { variant: "filled", icon: "search", onclick: submit })));
    setTimeout(() => { try { input.focus(); input.select(); } catch (_) {} }, 30);
  });
}

// ============================================================
// 选集（episode_selection_panel.dart）+ 评论（player_content_tabs）
// ============================================================
// ============================================================
// 选集面板 / 分集评论面板（episode_selection_panel.dart）
// 选集页与播放页共用：播放页在视频下方（竖屏）或右侧侧栏（横屏）直接换集。
// ============================================================
async function loadRoadsAndHistory(plugin, src, bid) {
  const historyReq = bid
    ? fetchJson("/api/history?bangumiId=" + encodeURIComponent(bid) + "&pluginName=" + encodeURIComponent(plugin)).catch(() => null)
    : Promise.resolve(null);
  const [data, hist] = await Promise.all([
    fetchJson("/api/episodes?plugin=" + encodeURIComponent(plugin) + "&src=" + encodeURIComponent(src)),
    historyReq,
  ]);
  const roads = data.roads || [];
  let lastWatched = null;
  const h = hist && hist.history;
  if (h && h.lastWatchEpisode > 0) {
    const prog = (h.progresses || {})[String(h.lastWatchEpisode)];
    lastWatched = { episode: h.lastWatchEpisode, road: prog ? prog.road || 0 : 0, progressMs: prog ? prog.progressMs : 0 };
  }
  return { roads, lastWatched, history: h };
}
function playEpisodeParams(ctx, ep, epIdx, roadIdx) {
  const pp = {
    plugin: ctx.plugin, episodeUrl: ep.src,
    title: (ctx.title ? ctx.title + " · " : "") + ep.name,
    episode: String(epIdx + 1), road: String(roadIdx), src: ctx.src,
  };
  if (ctx.bid) pp.bid = ctx.bid;
  // 播放页需要把「番剧名」和「集名」分开：标题栏显示 `番剧名 [集标识]`，
  // 侧栏显示番剧名；旧链接没有这两个参数时 renderPlayer 会从 title 回退解析。
  if (ctx.title) pp.series = ctx.title;
  if (ep.name) pp.epname = ep.name;
  return pp;
}
// 选好来源后直接进播放：上次看到的集优先，否则第一条线路第一集（对齐桌面端）
async function startPlayback(ctx) {
  toast("正在获取选集…");
  let info;
  try {
    info = await loadRoadsAndHistory(ctx.plugin, ctx.src, ctx.bid);
  } catch (e) {
    toast("获取选集失败：" + e.message);
    go("/episodes", { plugin: ctx.plugin, src: ctx.src, title: ctx.title, bid: ctx.bid });
    return;
  }
  const lw = info.lastWatched;
  let roadIdx = lw && info.roads[lw.road] ? lw.road : 0;
  const eps = (info.roads[roadIdx] || {}).episodes || [];
  let epIdx = lw && roadIdx === lw.road && eps[lw.episode - 1] ? lw.episode - 1 : 0;
  if (!eps[epIdx]) {
    toast("没有可用的播放列表");
    go("/episodes", { plugin: ctx.plugin, src: ctx.src, title: ctx.title, bid: ctx.bid });
    return;
  }
  go("/play", playEpisodeParams(ctx, eps[epIdx], epIdx, roadIdx));
}

// ctx: { plugin, src, title, bid, roads, lastWatched, activeRoadIdx, currentRoad, currentEpisode }
// currentRoad/currentEpisode = 播放页正在播放的集（1-based）；选集页传 null
function episodePanel(ctx) {
  const root = el("div", { class: "ep-panel" });
  const roads = ctx.roads;
  let activeRoadIdx = roads[ctx.activeRoadIdx] ? ctx.activeRoadIdx : 0;
  const roadName = (i) => roads[i].name || "播放列表 " + (i + 1);

  function render() {
    root.innerHTML = "";
    const eps = (roads[activeRoadIdx] || {}).episodes || [];
    const routeBtn = el("button", { class: "route-btn sl", type: "button" },
      el("div", { class: "body" }, el("div", { class: "label" }, "播放线路"), el("div", { class: "name" }, roadName(activeRoadIdx))),
      iconSvg("expand_more"));
    if (roads.length < 2) routeBtn.querySelector(".icon").style.visibility = "hidden";
    routeBtn.addEventListener("click", () => {
      if (roads.length < 2) return;
      routeBtn.classList.add("is-open");
      openSheet({ title: "选择播放线路", compact: true }, (body, close) => {
        body.append(splitList(roads.map((r, i) => {
          const sel = i === activeRoadIdx;
          const row = splitRow(tile({ title: roadName(i), desc: (r.episodes ? r.episodes.length : 0) + " 集", trailing: sel ? iconSvg("check_circle") : null }),
            { onclick: () => { close(); activeRoadIdx = i; render(); } });
          if (sel) { row.style.background = "var(--secondary-container)"; row.style.color = "var(--on-secondary-container)"; row.style.borderRadius = "20px"; }
          return row;
        }), { tight: true, r20: true }));
        const obs = new MutationObserver(() => { if (!document.body.contains(body)) { routeBtn.classList.remove("is-open"); obs.disconnect(); } });
        obs.observe(document.body, { childList: true });
      });
    });

    const playing = ctx.currentEpisode && ctx.currentRoad === activeRoadIdx ? ctx.currentEpisode - 1 : -1;
    const lw = ctx.lastWatched;
    const lastIdx = lw && lw.road === activeRoadIdx ? lw.episode - 1 : -1;
    const currentIdx = playing >= 0 ? playing : lastIdx;
    const list = splitList(eps.map((ep, i) => {
      const isCur = i === currentIdx;
      let sub = "";
      if (i === playing) sub = "正在播放";
      else if (i === lastIdx) sub = lw.progressMs > 0 ? "上次看到 " + formatPosition(lw.progressMs) : "上次观看";
      return splitRow(el("div", { class: "ep-row" + (isCur ? " is-current" : "") },
        el("div", { class: "body" }, el("div", { class: "name" }, ep.name), sub ? el("div", { class: "sub" }, sub) : null),
        isCur ? iconSvg("play_arrow") : null),
        { onclick: () => { if (i !== playing) go("/play", playEpisodeParams(ctx, ep, i, activeRoadIdx)); } });
    }), { tight: true, r20: true });
    const locate = button("定位当前集", { variant: "text", small: true, icon: "my_location", onclick: () => {
      const cur = list.querySelector(".ep-row.is-current");
      if (cur) cur.scrollIntoView({ behavior: "smooth", block: "center" });
      else toast("还没有观看记录");
    } });
    root.append(routeBtn,
      el("div", { class: "ep-toolbar" }, el("span", { class: "ep-count" }, "全部剧集 · " + eps.length + " 集"), locate),
      list);
  }
  render();
  return root;
}

// 分集评论：默认当前集，可切换分集、正倒序
function episodeCommentsPanel(bid, initialEpisode) {
  const root = el("div", { class: "ep-comments" });
  if (!bid) { root.append(emptyState({ icon: "subtitles", title: "缺少番剧 ID，无法加载评论", compact: true })); return root; }
  let activeEpisode = initialEpisode || 1;
  let ascending = false;
  let cachedList = [];
  const epInfoTop = el("div", { class: "ep-comments-current-top" }, "第 " + activeEpisode + " 集");
  const epInfoSub = el("div", { class: "ep-comments-current-sub" });
  const switchBtn = button("切换分集", { variant: "text", small: true, icon: "unfold_more", onclick: () => openEpisodePicker() });
  const sortBtn = button("倒序", { variant: "text", small: true, icon: "sort" });
  sortBtn.addEventListener("click", () => {
    ascending = !ascending;
    sortBtn.querySelector(".label").textContent = ascending ? "正序" : "倒序";
    renderList();
  });
  const list = el("div", {});
  root.append(el("div", { class: "ep-comments-header" }, el("div", { class: "ep-comments-current" }, epInfoTop, epInfoSub), switchBtn, sortBtn), list);

  function renderList() {
    list.innerHTML = "";
    if (!cachedList.length) { list.append(emptyState({ icon: "subtitles", title: "这一集还没有评论", compact: true })); return; }
    const sorted = cachedList.slice().sort((a, b) => ascending ? (a.createdAt || 0) - (b.createdAt || 0) : (b.createdAt || 0) - (a.createdAt || 0));
    list.append(splitList(sorted.map(buildEpisodeCommentRow), { tight: true }));
  }
  function load() {
    epInfoTop.textContent = "第 " + activeEpisode + " 集";
    epInfoSub.textContent = "";
    list.innerHTML = "";
    list.append(loadingNode("", "medium"));
    fetchJson("/api/bangumi/" + bid + "/episode-comments?episode=" + activeEpisode).then((data) => {
      cachedList = data.items || [];
      if (data.episode) epInfoSub.textContent = data.episode.readType + "." + data.episode.episode + " " + (data.episode.nameCn || data.episode.name || "");
      renderList();
    }).catch(() => {
      list.innerHTML = "";
      list.append(errorState({ title: "评论获取失败", message: "请稍后重试", compact: true, onRetry: load }));
    });
  }
  function openEpisodePicker() {
    openSheet({ title: "选择分集", compact: true }, (body, close) => {
      body.append(loadingNode("", "medium"));
      fetchJson("/api/bangumi/" + bid + "/episodes").then((data) => {
        body.innerHTML = "";
        const items = data.items || [];
        if (!items.length) { body.append(emptyState({ icon: "subtitles", title: "未找到分集列表", compact: true })); return; }
        body.append(splitList(items.map((it, idx) => {
          const isCur = idx + 1 === activeEpisode;
          return splitRow(el("div", { class: "ep-row" + (isCur ? " is-current" : "") },
            el("div", { class: "body" }, el("div", { class: "name" }, it.readType + "." + it.episode + " " + (it.nameCn || it.name || "")))),
            { onclick: () => { activeEpisode = idx + 1; close(); load(); } });
        }), { tight: true, r20: true }));
      }).catch((e) => {
        body.innerHTML = "";
        body.append(errorState({ title: "加载失败", message: e.message, compact: true }));
      });
    });
  }
  load();
  return root;
}

// 选集页（历史"重新选集"、直接进播放失败时的回退入口）
async function renderEpisodes(params) {
  const { plugin, src, title, bid } = params;
  $app.innerHTML = "";
  renderNavRail("");
  window.scrollTo(0, 0);
  const bar = appBar({ title: title || "选择集数", back: true, compact: true });
  const page = el("div", { class: "page" });
  $app.append(bar, page);

  const tabBar = el("div", { class: "tabs no-divider", role: "tablist" });
  const tabBody = el("div", {});
  const tabNodes = {};
  let activeTab = "episodes";
  let info = null, loading = true, error = null;
  for (const t of [{ key: "episodes", label: "选集" }, { key: "comments", label: "评论" }]) {
    const node = el("button", { class: "tab sl" + (t.key === activeTab ? " is-active" : ""), type: "button", role: "tab" }, t.label);
    node.addEventListener("click", () => {
      activeTab = t.key;
      for (const k of Object.keys(tabNodes)) tabNodes[k].classList.toggle("is-active", k === activeTab);
      renderTabBody();
    });
    tabNodes[t.key] = node;
    tabBar.append(node);
  }
  page.append(el("div", { class: "t-body-small c-variant", style: "padding:0 0 4px 16px" }, "规则 · " + plugin), tabBar, tabBody);

  function renderTabBody() {
    tabBody.innerHTML = "";
    if (activeTab === "comments") { tabBody.append(episodeCommentsPanel(bid, info && info.lastWatched ? info.lastWatched.episode : 1)); return; }
    if (loading) { tabBody.append(loadingNode("正在加载选集")); return; }
    if (error) { tabBody.append(errorState({ title: "加载选集失败", message: error, onRetry: () => renderEpisodes(params) })); return; }
    if (!info.roads.length) { tabBody.append(emptyState({ icon: "live_tv", title: "没有可用的播放列表" })); return; }
    tabBody.append(episodePanel({
      plugin, src, title, bid, roads: info.roads, lastWatched: info.lastWatched,
      activeRoadIdx: info.lastWatched ? info.lastWatched.road : 0, currentRoad: null, currentEpisode: null,
    }));
  }
  renderTabBody();
  try {
    info = await loadRoadsAndHistory(plugin, src, bid);
  } catch (e) {
    error = e.message;
  }
  loading = false;
  if (activeTab === "episodes") renderTabBody();
}

function buildEpisodeCommentRow(c) {
  const head = el("div", { class: "comment-head" },
    coverImg(c.user && c.user.avatar),
    el("span", { class: "username" }, (c.user && (c.user.nickname || c.user.username)) || "用户"));
  if (c.createdAt) head.append(el("span", { class: "time" }, new Date(c.createdAt * 1000).toLocaleString()));
  return splitRow(el("div", { class: "comment-row" }, head, el("div", { class: "comment-body" }, c.content || "")));
}

// ============================================================
// 我的（my_space_view.dart 紧凑布局 × KazumiWeb 能力：历史 / 规则 / 网络 / 外观 / 关于）
// ============================================================
function localDateKey(d) {
  return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
}
function renderWeeklyActivity(node, items, loading) {
  if (!node) return;
  node.innerHTML = "";
  const now = new Date();
  const days = [];
  for (let i = 6; i >= 0; i--) {
    const date = new Date(now.getFullYear(), now.getMonth(), now.getDate() - i);
    days.push({ date, key: localDateKey(date), count: 0 });
  }
  const byKey = new Map(days.map((d) => [d.key, d]));
  const lastPlayed = new Map();
  if (!loading) {
    for (const h of items || []) {
      for (const [ep, progress] of Object.entries(h.progresses || {})) {
        if (!progress || typeof progress !== "object") continue;
        const ts = Number(progress.updatedAt || progress.updatedAtMs || 0);
        if (!Number.isFinite(ts) || ts <= 0) continue;
        const id = h.bangumiId + ":" + ep;
        lastPlayed.set(id, Math.max(lastPlayed.get(id) || 0, ts));
      }
    }
    for (const ts of lastPlayed.values()) {
      const day = byKey.get(localDateKey(new Date(ts)));
      if (day) day.count++;
    }
  }
  const total = days.reduce((n, d) => n + d.count, 0);
  const max = Math.max(1, ...days.map((d) => d.count));
  node.append(
    el("div", { class: "stats-week-head" },
      el("div", { class: "stats-week-head-left" },
        iconSvg("history"),
        el("span", { class: "stats-week-title" }, "近 7 天观看")),
      el("span", { class: "stats-week-total" }, loading ? "—" : total + " 集")),
    el("div", { class: "stats-bars" }, ...days.map((d, i) => {
      const isToday = i === 6;
      const label = isToday ? "今天" : "周" + "日一二三四五六"[d.date.getDay()];
      const wrap = el("div", { class: "stats-bar-wrap" });
      if (!loading && d.count > 0) {
        const bar = el("div", {
          class: "stats-bar",
          style: "height:" + Math.max(24, Math.round(d.count / max * 100)) + "%",
        }, String(d.count));
        wrap.append(bar);
      }
      return el("div", {
        class: "stats-day" + (isToday ? " is-today" : ""),
        title: label + "：" + d.count + " 集",
        "aria-label": label + " " + d.count + " 集",
      }, wrap, el("div", { class: "stats-day-label" }, label));
    })));
}
const RULE_MIRROR_LABELS = { direct: "直连", ghProxy: "gh-proxy", ghfast: "ghfast", gitcode: "GitCode" };
function ruleMirrorLabel(key) { return RULE_MIRROR_LABELS[key] || "直连"; }
function openRuleMirrorPicker(current, onPick) {
  openSheet({ title: "规则仓库镜像", desc: "仅影响官方规则仓库，自定义仓库始终直连。", compact: true }, (body, close) => {
    const opts = [
      ["direct", "直连", "直接访问 GitHub"],
      ["ghProxy", "gh-proxy", "默认镜像"],
      ["ghfast", "ghfast", "备用镜像"],
      ["gitcode", "GitCode", "国内镜像"],
    ];
    body.append(splitList(opts.map(([key, label, desc]) => splitRow(
      tile({ icon: key === current ? "check_circle" : "public", title: label, desc }),
      { onclick: () => { close(); onPick(key); } }))));
  });
}
function openRuleRepositorySheet(current, onSaved) {
  openSheet({ title: "规则仓库地址", desc: "仅添加信任的仓库，第三方规则可以访问任意网站并执行脚本。", compact: true }, (body, close) => {
    const input = el("input", { class: "text-field", type: "url", placeholder: "https://raw.githubusercontent.com/Predidit/KazumiRules/main/", autocomplete: "off", spellcheck: "false" });
    input.value = current || "";
    const hint = el("div", { class: "field-hint" }, "填写 index.json 所在目录，留空使用官方仓库");
    hint.style.color = "var(--on-surface-variant)";
    const save = button("保存", { variant: "filled", icon: "done" });
    save.addEventListener("click", async () => {
      save.disabled = true;
      try {
        const saved = await putServerSettings({ ruleRepositoryUrl: input.value.trim() });
        close();
        toast(saved.ruleRepositoryUrl ? "已切换规则仓库" : "已恢复官方规则仓库");
        if (onSaved) onSaved(saved.ruleRepositoryUrl || "");
      } catch (e) {
        hint.style.color = "var(--error)";
        hint.textContent = e.message || "保存失败，请重试";
        save.disabled = false;
      }
    });
    input.addEventListener("keydown", (ev) => { if (ev.key === "Enter") save.click(); });
    body.append(input, hint, el("div", { class: "sheet-actions", style: "border:none;padding:16px 0 0" },
      button("取消", { variant: "text", onclick: close }), save));
    setTimeout(() => { try { input.focus(); } catch (_) {} }, 30);
  });
}
async function renderTabMy(container) {
  const settingsBtn = button("设置", {
    variant: "surface",
    small: true,
    icon: "tune",
    cls: "my-appbar-settings",
    onclick: () => go("/settings"),
  });
  settingsBtn.setAttribute("aria-label", "设置");
  const bar = appBar({
    title: "我的",
    cls: "is-my",
    actions: [settingsBtn],
  });
  const page = el("div", { class: "page my" });
  container.append(bar, page);

  // ---- Band 1：个人中心概览 + 近 7 天观看 ----
  const bangumiNum = el("div", { class: "stat-num" }, "—");
  const epNum = el("div", { class: "stat-num" }, "—");
  const profileCard = el("div", { class: "my-profile-card" },
    el("div", { class: "my-profile-head" },
      el("span", { class: "my-profile-badge", html: ICONS.live_tv }),
      el("div", { class: "my-profile-meta" },
        el("div", { class: "my-profile-title" }, "个人中心"),
        el("div", { class: "my-profile-sub" }, "观看足迹与偏好管理"))),
    el("div", { class: "my-stats-grid" },
      el("div", { class: "my-stat-pill" }, bangumiNum, el("div", { class: "stat-label" }, "看过番剧")),
      el("div", { class: "my-stat-pill" }, epNum, el("div", { class: "stat-label" }, "观看集数"))));

  const weekChart = el("div", { class: "stats-week" });
  renderWeeklyActivity(weekChart, [], true);
  const weekCard = el("div", { class: "my-week-card" }, weekChart);
  const overview = el("div", { class: "my-overview" }, profileCard, weekCard);

  // ---- Band 2 & 3：Bento 入口 ----
  const historyCap = el("div", { class: "cap" }, "查看观看记录");
  const myTile = (icon, title, cap, cls, onclick) => el("button", {
    class: "my-tile sl" + (cls ? " " + cls : ""),
    type: "button",
    onclick,
  },
  el("div", { class: "top" }, iconSvg(icon), iconSvg("arrow_forward")),
  el("div", { class: "meta" },
    el("div", { class: "title" }, title),
    cap));

  const bigTile = el("button", { class: "my-tile-big sl", type: "button", onclick: () => go("/my/rules") },
    el("div", { class: "text" },
      el("div", { class: "title" }, "规则管理"),
      el("div", { class: "cap" }, "管理番剧资源与规则仓库"),
      el("span", { class: "arrow" }, iconSvg("arrow_forward"))),
    el("span", { class: "shape" }, iconSvg("extension")));
  const historyTile = myTile("history", "历史记录", historyCap, "is-secondary", () => go("/my/history"));
  const networkTile = myTile("public", "网络设置", el("div", { class: "cap" }, "镜像、代理与加速"), "is-tertiary", () => go("/settings/network"));

  const prefItems = [
    { icon: "palette", label: "外观", path: "/settings/theme" },
    { icon: "play_circle", label: "播放", path: "/settings/player" },
    { icon: "subtitles", label: "弹幕", path: "/settings/danmaku" },
    { icon: "keyboard", label: "操作", path: "/settings/keyboard" },
  ];
  const prefsPanel = el("div", { class: "my-prefs-panel" },
    el("div", { class: "my-prefs-head" },
      el("span", { class: "my-prefs-title" }, "偏好设置"),
      el("button", { class: "my-prefs-all sl", type: "button", onclick: () => go("/settings") },
        "全部设置", iconSvg("chevron_right"))),
    el("div", { class: "my-prefs-grid" },
      ...prefItems.map((it) => el("button", {
        class: "my-pref-btn sl",
        type: "button",
        onclick: () => go(it.path),
      }, iconSvg(it.icon), el("span", { class: "my-pref-label" }, it.label)))));

  const syncTile = myTile("sync", "同步设置", el("div", { class: "cap" }, "Bangumi 账号同步"), "is-neutral", () => go("/settings/sync"));
  const storageTile = myTile("storage", "存储与日志", el("div", { class: "cap" }, "本地缓存与错误日志"), "is-neutral", () => go("/settings/storage"));

  // ---- Band 4：关于 ----
  const footer = el("div", { class: "my-footer" },
    el("button", { class: "my-footer-pill sl", type: "button", onclick: () => go("/settings/about") },
      iconSvg("info_outline"),
      el("span", {}, "关于 KazumiWeb")));

  page.append(
    overview,
    el("div", { class: "my-bento-row" }, bigTile, historyTile, networkTile),
    el("div", { class: "my-bento-row my-bento-row-2" }, prefsPanel, syncTile, storageTile),
    footer);

  // 异步：观看统计（历史记录仍为服务端数据）
  try {
    const data = await fetchJson("/api/history/list?device=" + encodeURIComponent(getDeviceId()));
    const bangumiIds = new Set();
    const episodes = new Set();
    for (const h of data.items || []) {
      const keys = Object.keys(h.progresses || {});
      if (!keys.length) continue;
      bangumiIds.add(h.bangumiId);
      for (const k of keys) episodes.add(h.bangumiId + ":" + k);
    }
    bangumiNum.textContent = String(bangumiIds.size);
    epNum.textContent = String(episodes.size);
    renderWeeklyActivity(weekChart, data.items || [], false);
    if (!bangumiIds.size) historyCap.textContent = "暂无观看记录";
  } catch (_) {
    bangumiNum.textContent = "0";
    epNum.textContent = "0";
    renderWeeklyActivity(weekChart, [], false);
  }
}

// ============================================================
// 历史记录（history_page.dart 外观 × KazumiWeb 设备维度历史 / 直达续播 / 清空）
// ============================================================
function formatPosition(ms) {
  const total = Math.floor((ms || 0) / 1000);
  if (total <= 0) return "";
  const s = String(total % 60).padStart(2, "0");
  const m = String(Math.floor(total / 60) % 60).padStart(2, "0");
  const h = Math.floor(total / 3600);
  return h > 0 ? h + ":" + m + ":" + s : Math.floor(total / 60) + ":" + s;
}
function historyDateLabel(date) {
  const now = new Date();
  const d0 = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  const n0 = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const diff = Math.round((n0 - d0) / 86400000);
  if (diff === 0) return "今天";
  if (diff === 1) return "昨天";
  if (date.getFullYear() === now.getFullYear()) return (date.getMonth() + 1) + "月" + date.getDate() + "日";
  return date.getFullYear() + "年" + (date.getMonth() + 1) + "月" + date.getDate() + "日";
}
function timeHm(date) {
  return String(date.getHours()).padStart(2, "0") + ":" + String(date.getMinutes()).padStart(2, "0");
}
// 直达续播：lastSrc = 上次播放的选集地址；src（详情页地址）给播放器的上一集/下一集。
// 旧数据缺 lastSrc 时回退详情页；缺 src 时直达播放仍可用，只是切集按钮不可点。
function resumeHistory(h) {
  const b = h.bangumi || {};
  if (!h.lastSrc) { go("/bangumi", { id: String(h.bangumiId) }); return; }
  const epName = h.lastWatchEpisodeName || ("第 " + h.lastWatchEpisode + " 集");
  const prog = (h.progresses || {})[String(h.lastWatchEpisode)];
  const pp = {
    plugin: h.pluginName, episodeUrl: h.lastSrc,
    title: (b.nameCn || b.name) + " · " + epName,
    episode: String(h.lastWatchEpisode), road: String((prog && prog.road) || 0),
    bid: String(h.bangumiId),
  };
  if (h.src) pp.src = h.src;
  go("/play", pp);
}

async function renderMyHistory() {
  $app.innerHTML = "";
  renderNavRail("my");
  window.scrollTo(0, 0);
  // 编辑模式（history_page.dart）：进入后每条变成删除按钮，标题栏换成 完成 + 清空
  let editing = false;
  const clearBtn = iconBtn("delete_sweep", { label: "清空历史", cls: "is-tonal" });
  const editBtn = iconBtn("edit", { label: "编辑记录", cls: "is-tonal", onclick: () => { editing = true; renderBar(); renderList(); } });
  const doneBtn = button("完成", { onclick: () => { editing = false; renderBar(); renderList(); } });
  let bar = el("div", {});
  const page = el("div", { class: "page history" });
  $app.append(bar, page);
  function renderBar() {
    const next = appBar({ title: "历史记录", back: true, actions: editing ? [doneBtn, clearBtn] : [editBtn] });
    bar.replaceWith(next);
    bar = next;
  }
  renderBar();

  let items = null;
  let keyword = "";
  const input = el("input", { type: "search", placeholder: "搜索番剧、别名或来源", autocomplete: "off" });
  input.addEventListener("input", () => { keyword = input.value.trim().toLowerCase(); renderList(); });
  const searchField = el("div", { class: "hist-search" }, iconSvg("search"), input);
  const summary = el("div", { class: "hist-summary" });
  const listNode = el("div", {});
  page.append(searchField, summary, listNode);

  clearBtn.addEventListener("click", () => openSheet({ title: "清空历史记录", desc: "确认要清除所有历史记录吗？此操作不可撤销。", compact: true }, (body, close) => {
    body.append(el("div", { class: "sheet-actions", style: "border:none;padding:8px 0 0" },
      button("取消", { variant: "text", onclick: close }),
      button("清空", { variant: "filled", cls: "btn-danger", icon: "delete_sweep", onclick: async () => {
        close();
        try {
          await fetch("/api/history/all", { method: "DELETE" });
          items = [];
          renderList();
          toast("已清空历史记录");
        } catch (e) { toast("清空失败：" + e.message); }
      } })));
  }));

  function visible() {
    if (!keyword) return items;
    return items.filter((h) => {
      const b = h.bangumi || {};
      return [b.nameCn, b.name, h.pluginName].concat(b.alias || []).some((s) => (s || "").toLowerCase().includes(keyword));
    });
  }
  async function remove(h) {
    try {
      const res = await fetch("/api/history?bangumiId=" + encodeURIComponent(h.bangumiId) + "&pluginName=" + encodeURIComponent(h.pluginName), { method: "DELETE" });
      if (!res.ok) throw new Error("HTTP " + res.status);
      items = items.filter((x) => x !== h);
      renderList();
      toast("已删除记录");
    } catch (e) { toast("删除失败：" + e.message); }
  }
  function buildTile(h) {
    const b = h.bangumi || {};
    const title = b.nameCn || b.name;
    const epName = h.lastWatchEpisodeName || ("第 " + h.lastWatchEpisode + " 话");
    const prog = (h.progresses || {})[String(h.lastWatchEpisode)];
    const pos = prog ? formatPosition(prog.progressMs) : "";
    const when = new Date(h.lastWatchTime);
    const openDetail = () => go("/bangumi", { id: String(h.bangumiId) });
    const more = iconBtn("more_horiz", { label: "更多" });
    more.addEventListener("click", () => openMenu(more, [
      { label: "番剧详情", icon: "info_outline", onclick: openDetail },
      h.src ? { label: "重新选集", icon: "unfold_more", onclick: () => go("/episodes", { plugin: h.pluginName, src: h.src, title, bid: String(h.bangumiId) }) } : null,
      "divider",
      { label: "删除记录", icon: "delete_outline", danger: true, onclick: () => remove(h) },
    ].filter(Boolean)));
    return splitRow(el("div", { class: "hist-tile" },
      coverImg(bestBangumiImage(b.images), "cover"),
      el("div", { class: "body", onclick: () => resumeHistory(h) },
        el("div", { class: "title" }, title),
        el("div", { class: "ep" }, epName),
        pos ? el("div", { class: "pos" }, "看到 " + pos) : null,
        el("div", { class: "src" }, ["在线", h.pluginName, timeHm(when)].join(" · "))),
      el("div", { class: "actions" }, ...(editing
        ? [iconBtn("delete_outline", { label: "删除记录", cls: "is-error", onclick: () => remove(h) })]
        : [iconBtn("play_arrow", { label: "继续观看", cls: "is-primary", onclick: () => resumeHistory(h) }), more]))));
  }
  function renderList() {
    listNode.innerHTML = "";
    if (!items) return;
    const list = visible().slice().sort((a, b) => (b.lastWatchTime || 0) - (a.lastWatchTime || 0));
    summary.textContent = list.length ? "共 " + list.length + " 条记录 · 最近观看优先 · 仅本设备" : "";
    if (!list.length) {
      listNode.append(emptyState({
        icon: keyword ? "search_off" : "history",
        title: keyword ? "没有匹配的记录" : "还没有观看记录",
        actions: keyword ? [] : [button("去推荐页看看", { icon: "home_outlined", onclick: () => go("/home", { tab: "popular" }) })],
      }));
      return;
    }
    const groups = [];
    for (const h of list) {
      const label = historyDateLabel(new Date(h.lastWatchTime));
      const g = groups[groups.length - 1];
      if (g && g.label === label) g.items.push(h);
      else groups.push({ label, items: [h] });
    }
    for (const g of groups) {
      listNode.append(
        el("div", { class: "hist-group-head" }, el("div", { class: "title" }, g.label), el("div", { class: "count" }, g.items.length + " 条")),
        splitList(g.items.map(buildTile), { tight: true }));
    }
  }

  listNode.append(loadingNode("正在加载历史记录"));
  try {
    const data = await fetchJson("/api/history/list?device=" + encodeURIComponent(getDeviceId()));
    items = (data.items || []).filter((h) => h.bangumi);
    renderList();
  } catch (e) {
    listNode.innerHTML = "";
    listNode.append(errorState({ title: "暂时无法加载历史记录", message: e.message, onRetry: renderMyHistory }));
  }
}

// ============================================================
// 规则管理（plugin_view_page.dart）/ 规则仓库（plugin_catalog_view.dart）
// 上游是两个独立页面：/my/rules 已安装，/my/rules?tab=shop 仓库
// ============================================================
function ruleIntro(opts) {
  return el("div", { class: "rule-intro" },
    el("div", { class: "head" }, el("div", { class: "title" }, opts.title), iconSvg(opts.icon)),
    el("div", { class: "desc" }, opts.desc),
    opts.actions && opts.actions.length ? el("div", { class: "actions" }, ...opts.actions) : null);
}
function ruleSearch(placeholder, onInput) {
  const input = el("input", { type: "search", placeholder, autocomplete: "off" });
  const clear = iconBtn("close", { label: "清除搜索", onclick: () => { input.value = ""; sync(); onInput(""); } });
  const sync = () => { clear.style.visibility = input.value ? "visible" : "hidden"; };
  input.addEventListener("input", () => { sync(); onInput(input.value.trim().toLowerCase()); });
  sync();
  return el("div", { class: "rule-search" }, iconSvg("search"), input, clear);
}
function ruleTag(text, cls) { return el("span", { class: "rule-tag " + cls }, text); }
function filterChip(label, selected, onclick) {
  return el("button", { class: "chip sl" + (selected ? " is-selected" : ""), type: "button", onclick }, selected ? iconSvg("done") : null, label);
}
// RuleCard：独立圆角 28 容器，48px 图标块，标题 / 副标题 / 徽章 / caption，右侧操作区
function ruleCard(opts) {
  const icon = el("span", { class: "rule-icon" + (opts.installed ? " is-installed" : "") + (opts.selected ? " is-selected" : "") },
    iconSvg(opts.selected ? "done" : "extension"));
  const card = el("div", { class: "rule-card" + (opts.selected ? " is-selected" : "") + (opts.onclick ? " sl" : "") },
    icon,
    el("div", { class: "text" },
      el("div", { class: "title" }, opts.title),
      opts.subtitle ? el("div", { class: "sub" }, opts.subtitle) : null,
      opts.tags && opts.tags.length ? el("div", { class: "tags" }, ...opts.tags) : null,
      opts.caption ? el("div", { class: "cap" }, opts.caption) : null),
    opts.trailing && opts.trailing.length ? el("div", { class: "trailing" }, ...opts.trailing) : null);
  if (opts.onclick) card.addEventListener("click", opts.onclick);
  return card;
}
function hostOf(url) {
  try { return new URL(url).host || url; } catch (_) { return url || ""; }
}
async function installRule(name) {
  return fetchJsonPost("/api/rules/install", { name });
}

// ---- 规则管理：已安装 ----
async function renderMyRules(initialTab) {
  if (initialTab === "shop") return renderRuleShop();
  $app.innerHTML = "";
  renderNavRail("my");
  window.scrollTo(0, 0);
  const page = el("div", { class: "page narrow rules" });
  let barNode = el("div", {});
  $app.append(barNode, page);

  let plugins = null;
  let shopVersions = null;      // null = 仓库目录不可用
  let keyword = "";
  let onlyUpdatable = false;
  let selecting = false;
  const selected = new Set();
  const updating = new Set();
  let updatingAll = false;

  const isUpdatable = (p) => !!(shopVersions && shopVersions[p.name] && shopVersions[p.name] !== p.version);
  const visible = () => (plugins || []).filter((p) =>
    (!onlyUpdatable || isUpdatable(p)) &&
    (!keyword || (p.name || "").toLowerCase().includes(keyword) || (p.baseUrl || "").toLowerCase().includes(keyword)));

  function renderBar() {
    const bar = selecting
      ? el("div", { class: "app-bar is-compact has-back" },
          iconBtn("close", { label: "退出多选", onclick: () => { selecting = false; selected.clear(); renderBar(); renderFilters(); renderList(); } }),
          el("div", { class: "app-bar-title" }, "已选择 " + selected.size + " 条"),
          el("div", { class: "app-bar-actions" }, (() => {
            const b = iconBtn("delete_outline", { label: "删除所选规则", onclick: () => confirmDelete([...selected]) });
            b.disabled = !selected.size;
            return b;
          })()))
      : appBar({ title: "规则管理", back: true, compact: true, actions: [
          iconBtn("checklist", { label: "批量选择", onclick: () => { selecting = true; renderBar(); renderFilters(); renderList(); } }),
        ] });
    barNode.replaceWith(bar);
    barNode = bar;
  }

  const intro = ruleIntro({
    title: "我的规则", icon: "extension",
    desc: "管理你的番剧来源。点按规则查看操作，可批量选择删除。",
    actions: [
      button("添加规则", { variant: "filled", icon: "add", onclick: () => openAddRuleSheet(load) }),
      button("规则仓库", { icon: "public", onclick: () => go("/my/rules", { tab: "shop" }) }),
    ],
  });
  const search = ruleSearch("搜索名称或站点", (v) => { keyword = v; renderList(); });
  const filters = el("div", { class: "rule-filters" });
  const note = el("div", { class: "rule-note" });
  const listNode = el("div", { class: "rule-list" });
  page.append(intro, search, filters, note, listNode);

  function renderFilters() {
    filters.innerHTML = "";
    if (!plugins) return;
    const n = plugins.length, u = plugins.filter(isUpdatable).length;
    filters.append(
      filterChip("全部 " + n, !onlyUpdatable, () => { onlyUpdatable = false; renderFilters(); renderList(); }),
      filterChip("可更新 " + u, onlyUpdatable, () => { onlyUpdatable = true; renderFilters(); renderList(); }));
    const all = button(updatingAll ? "正在更新" : "更新全部", { variant: "text", small: true, icon: "sync", onclick: updateAll });
    all.disabled = updatingAll;
    filters.append(all);
    if (selecting) {
      const vis = visible();
      const allSelected = vis.length && vis.every((p) => selected.has(p.name));
      filters.append(button(allSelected ? "取消全选" : "全选当前列表", { variant: "text", small: true, onclick: () => {
        if (allSelected) vis.forEach((p) => selected.delete(p.name));
        else vis.forEach((p) => selected.add(p.name));
        renderBar(); renderFilters(); renderList();
      } }));
    }
    note.textContent = shopVersions === null ? "暂时无法检查更新，已安装的规则仍可使用。" : "";
  }

  function renderList() {
    listNode.innerHTML = "";
    if (!plugins) return;
    if (!plugins.length) {
      listNode.append(emptyState({ icon: "extension", title: "还没有安装规则", actions: [button("规则仓库", { icon: "public", onclick: () => go("/my/rules", { tab: "shop" }) })] }));
      return;
    }
    const list = visible();
    if (!list.length) {
      listNode.append(emptyState({
        icon: "search_off", title: onlyUpdatable && !keyword ? "没有可更新的规则" : "没有符合条件的规则",
        actions: [button("显示全部规则", { onclick: () => { onlyUpdatable = false; keyword = ""; search.querySelector("input").value = ""; renderFilters(); renderList(); } })],
      }));
      return;
    }
    for (const p of list) {
      const tags = [ruleTag(p.version || "?", "tag-version")];
      if (isUpdatable(p)) tags.push(ruleTag("可更新", "tag-update"));
      let trailing;
      if (updating.has(p.name)) trailing = [el("span", { class: "loader is-small", style: "margin:12px" })];
      else if (!selecting) {
        const more = iconBtn("more_horiz", { label: p.name + " 的更多操作" });
        more.addEventListener("click", (ev) => {
          ev.stopPropagation();
          openMenu(more, [
            { label: "检查更新", onclick: () => checkUpdate(p) },
            "divider",
            { label: "删除规则", danger: true, onclick: () => confirmDelete([p.name]) },
          ]);
        });
        trailing = [more];
      }
      listNode.append(ruleCard({
        title: p.name, subtitle: hostOf(p.baseUrl), tags, trailing,
        selected: selecting && selected.has(p.name),
        onclick: selecting ? () => { selected.has(p.name) ? selected.delete(p.name) : selected.add(p.name); renderBar(); renderFilters(); renderList(); } : null,
      }));
    }
  }

  async function checkUpdate(p) {
    if (shopVersions === null) { toast("暂时无法检查更新"); return; }
    const remote = shopVersions[p.name];
    if (!remote) { toast("规则仓库中没有当前规则"); return; }
    if (remote === p.version) { toast("规则已是最新"); return; }
    updating.add(p.name); renderList();
    try { await installRule(p.name); toast("更新成功"); }
    catch (e) { toast("更新规则失败：" + e.message); }
    updating.delete(p.name);
    await load();
  }
  async function updateAll() {
    const targets = (plugins || []).filter(isUpdatable);
    if (!targets.length) { toast("没有可更新的规则"); return; }
    updatingAll = true; renderFilters();
    toast("更新中");
    let ok = 0, fail = 0;
    for (const p of targets) {
      updating.add(p.name); renderList();
      try { await installRule(p.name); ok++; } catch (_) { fail++; }
      updating.delete(p.name);
    }
    updatingAll = false;
    toast(fail ? "更新完成：成功 " + ok + " 条，失败 " + fail + " 条" : "更新成功 " + ok + " 条");
    await load();
  }
  function confirmDelete(names) {
    if (!names.length) return;
    const shown = names.slice(0, 5).join("、") + (names.length > 5 ? " 等" : "");
    openSheet({ title: names.length === 1 ? "删除这条规则？" : "删除 " + names.length + " 条规则？", compact: true }, (body, close) => {
      body.append(
        el("div", { class: "t-title-medium", style: "font-weight:500" }, shown),
        el("div", { class: "t-body-medium c-variant", style: "margin-top:8px" }, "删除后将不再使用这些来源搜索番剧。你可以稍后重新导入规则。"),
        el("div", { class: "sheet-actions", style: "border:none;padding:24px 0 0" },
          button("保留", { variant: "text", onclick: close }),
          button("删除", { variant: "filled", cls: "btn-danger", icon: "delete_outline", onclick: async () => {
            close();
            let fail = 0;
            for (const n of names) {
              try {
                const res = await fetch("/api/rules/" + encodeURIComponent(n), { method: "DELETE" });
                if (!res.ok) fail++;
              } catch (_) { fail++; }
            }
            selecting = false; selected.clear();
            toast(fail ? "删除失败 " + fail + " 条" : "已删除 " + names.length + " 条规则");
            renderBar();
            await load();
          } })));
    });
  }

  async function load() {
    if (!plugins) listNode.append(loadingNode("", "medium"));
    try {
      plugins = await fetchJson("/api/plugins");
    } catch (e) {
      listNode.innerHTML = "";
      listNode.append(errorState({ title: "规则列表加载失败", message: e.message, compact: true, onRetry: load }));
      return;
    }
    try {
      const data = await fetchJson("/api/rules/catalog");
      shopVersions = {};
      for (const it of data.items || []) shopVersions[it.name] = it.version;
    } catch (_) { shopVersions = null; }
    renderFilters(); renderList();
  }
  renderBar();
  await load();
}

// ---- 添加规则：浏览仓库 / 剪贴板导入 / 文件导入 ----
function openAddRuleSheet(onImported) {
  openSheet({ title: "添加规则", desc: "选择一种方式，添加新的番剧来源。", compact: true }, (body, close) => {
    const option = (icon, title, desc, cls, onclick) => el("button", { class: "add-option sl " + cls, type: "button", onclick },
      iconSvg(icon), el("div", { class: "text" }, el("div", { class: "t" }, title), el("div", { class: "d" }, desc)), iconSvg("arrow_forward"));
    const file = el("input", { type: "file", accept: ".json,application/json", style: "display:none" });
    file.addEventListener("change", async () => {
      const f = file.files && file.files[0];
      if (!f) return;
      close();
      importRulesText(await f.text(), onImported);
    });
    body.append(
      option("public", "浏览规则仓库", "发现并安装社区规则", "is-primary", () => { close(); go("/my/rules", { tab: "shop" }); }),
      option("content_paste", "从剪贴板导入", "粘贴规则链接或 JSON", "", async () => {
        let text = "";
        try { text = await navigator.clipboard.readText(); } catch (_) {}
        close();
        if (text && text.trim()) importRulesText(text, onImported);
        else openRuleImportSheet(onImported);
      }),
      option("download_file", "从文件导入", "读取本地 JSON 规则文件", "", () => file.click()),
      file);
  });
}
// 识别 URL / 单条 JSON / JSON 数组，逐条 POST /api/rules/import
async function importRulesText(raw, onImported) {
  const text = (raw || "").trim();
  if (!text) return false;
  const payloads = [];
  if (/^https?:\/\/\S+$/i.test(text)) payloads.push({ url: text });
  else {
    let parsed;
    try { parsed = JSON.parse(text); } catch (_) { toast("没有识别到规则，请粘贴规则链接或 JSON。"); return false; }
    for (const item of Array.isArray(parsed) ? parsed : [parsed]) {
      if (item && typeof item === "object") payloads.push({ json: item });
    }
  }
  if (!payloads.length) { toast("没有识别到规则，请粘贴规则链接或 JSON。"); return false; }
  toast("正在导入");
  let ok = 0, fail = 0;
  for (const p of payloads) {
    try { await fetchJsonPost("/api/rules/import", p); ok++; } catch (_) { fail++; }
  }
  toast("已导入 " + ok + " 条规则" + (fail ? "，失败 " + fail + " 条" : ""));
  if (ok && onImported) onImported();
  return ok > 0;
}
function openRuleImportSheet(onImported) {
  openSheet({ title: "导入规则", desc: "支持规则链接、单条 JSON 或 JSON 数组。同名规则会被替换。" }, (body, close) => {
    const textarea = el("textarea", { class: "text-field", rows: "6", placeholder: "在这里粘贴规则链接或 JSON" });
    const importBtn = button("导入规则", { variant: "filled", icon: "download_file" });
    importBtn.addEventListener("click", async () => {
      importBtn.disabled = true;
      importBtn.querySelector(".label").textContent = "正在导入";
      const ok = await importRulesText(textarea.value, onImported);
      if (ok) close();
      else { importBtn.disabled = false; importBtn.querySelector(".label").textContent = "导入规则"; }
    });
    body.append(textarea, el("div", { class: "sheet-actions", style: "border:none;padding:16px 0 0" }, button("取消", { variant: "text", onclick: close }), importBtn));
    setTimeout(() => { try { textarea.focus(); } catch (_) {} }, 30);
  });
}

// ---- 规则仓库 ----
async function renderRuleShop() {
  $app.innerHTML = "";
  renderNavRail("my");
  window.scrollTo(0, 0);
  let currentRepo = "";
  let mirror = "direct";
  const repoNote = el("div", { class: "rule-note" });
  function updateRepoNote() {
    repoNote.textContent = currentRepo
      ? "当前仓库：" + currentRepo
      : "当前使用官方规则仓库 · 镜像：" + ruleMirrorLabel(mirror);
  }
  const bar = appBar({ title: "规则仓库", back: true, compact: true, actions: [
    iconBtn("link", { label: "规则仓库地址", onclick: () => openRuleRepositorySheet(currentRepo, (repo) => {
      currentRepo = repo;
      updateRepoNote();
      items = null;
      load(true);
    }) }),
  ] });
  const page = el("div", { class: "page narrow rules" });
  $app.append(bar, page);

  let items = null;           // 上次成功获取的目录
  let loading = false;
  let lastError = "";
  let keyword = "";
  let filter = "all";         // all | installed | updatable
  let sortByName = false;
  let busy = new Set();

  const statusOf = (it) => !it.installed ? "install" : (it.version && it.installedVersion !== it.version ? "update" : "installed");
  const visible = () => (items || []).filter((it) =>
    (filter === "all" || (filter === "installed" ? it.installed : statusOf(it) === "update")) &&
    (!keyword || (it.name || "").toLowerCase().includes(keyword) || (it.author || "").toLowerCase().includes(keyword)))
    .sort(sortByName
      ? (a, b) => (a.name || "").toLowerCase().localeCompare((b.name || "").toLowerCase())
      : (a, b) => (b.lastUpdate || 0) - (a.lastUpdate || 0));

  page.append(ruleIntro({ title: "发现更多来源", icon: "public", desc: "浏览社区规则，为你的番剧搜索添加更多选择。" }), repoNote);
  const search = ruleSearch("搜索规则或作者", (v) => { keyword = v; renderList(); });
  const filters = el("div", { class: "rule-filters" });
  const sortBtn = button("最近更新", { variant: "text", icon: "sort", cls: "c-variant" });
  sortBtn.addEventListener("click", () => openMenu(sortBtn, [
    { label: "按更新时间排序", selected: !sortByName, onclick: () => { sortByName = false; sortBtn.querySelector(".label").textContent = "最近更新"; renderList(); } },
    { label: "按名称排序", selected: sortByName, onclick: () => { sortByName = true; sortBtn.querySelector(".label").textContent = "名称排序"; renderList(); } },
  ]));
  const refreshBtn = iconBtn("refresh", { label: "刷新规则列表", cls: "is-tonal", onclick: () => load(true) });
  const progress = el("div", { class: "progress-line", style: "visibility:hidden;margin:8px 0" });
  const note = el("div", { class: "rule-note" });
  const listNode = el("div", { class: "rule-list" });
  page.append(search, filters, el("div", { class: "rule-sort-row" }, sortBtn, el("span", { style: "flex:1" }), refreshBtn), progress, note, listNode);

  function renderFilters() {
    filters.innerHTML = "";
    if (!items) return;
    const n = items.length, i = items.filter((it) => it.installed).length, u = items.filter((it) => statusOf(it) === "update").length;
    for (const [key, label] of [["all", "全部 " + n], ["installed", "已安装 " + i], ["updatable", "可更新 " + u]]) {
      filters.append(filterChip(label, filter === key, () => { filter = key; renderFilters(); renderList(); }));
    }
  }
  function actionOf(it) {
    const st = statusOf(it);
    if (st === "installed" && !busy.has(it.name)) {
      return el("span", { class: "rule-installed-text" }, iconSvg("done"), el("span", {}, "已安装"));
    }
    const working = busy.has(it.name);
    const b = button(working ? (st === "update" ? "更新中" : "安装中") : (st === "update" ? "更新" : "安装"),
      { icon: st === "update" ? "sync" : "add", cls: "rule-action" });
    b.disabled = working;
    b.addEventListener("click", async (ev) => {
      ev.stopPropagation();
      busy.add(it.name); renderList();
      toast(st === "update" ? "更新中" : "导入中");
      try {
        await installRule(it.name);
        it.installed = true; it.installedVersion = it.version;
        toast(st === "update" ? "更新成功" : "导入成功");
      } catch (e) { toast((st === "update" ? "更新规则失败：" : "导入规则失败：") + e.message); }
      busy.delete(it.name);
      renderFilters(); renderList();
    });
    return b;
  }
  function renderList() {
    listNode.innerHTML = "";
    if (!items) return;
    if (!items.length) { listNode.append(emptyState({ icon: "extension", title: "仓库暂无规则" })); return; }
    const list = visible();
    if (!list.length) { listNode.append(emptyState({ icon: "search_off", title: "没有符合条件的规则" })); return; }
    for (const it of list) {
      const tags = [ruleTag(it.version || "?", "tag-version")];
      if (it.antiCrawlerEnabled) tags.push(ruleTag("含验证支持", "tag-captcha"));
      listNode.append(ruleCard({
        title: it.name, subtitle: it.author ? "作者 · " + it.author : "", tags,
        caption: it.lastUpdate > 0 ? "更新于 " + new Date(it.lastUpdate).toLocaleDateString("zh-CN", { year: "numeric", month: "2-digit", day: "2-digit" }).replace(/\//g, "-") : "",
        installed: statusOf(it) === "installed", trailing: [actionOf(it)],
      }));
    }
  }
  async function load(force) {
    if (loading) return;
    loading = true; lastError = "";
    refreshBtn.disabled = true;
    if (items) progress.style.visibility = "visible";
    else { listNode.innerHTML = ""; listNode.append(loadingNode("", "medium")); }
    try {
      const data = await fetchJson("/api/rules/catalog");
      items = data.items || [];
      note.textContent = "";
    } catch (e) {
      lastError = e.message;
      if (items) note.textContent = "刷新失败，正在显示上次获取的规则。";
    }
    loading = false;
    refreshBtn.disabled = false;
    progress.style.visibility = "hidden";
    if (!items) {
      listNode.innerHTML = "";
      const actions = [];
      if (!currentRepo) {
        const mirrorBtn = button("切换规则仓库加速", { icon: "tune", onclick: () => openRuleMirrorPicker(mirror, async (key) => {
          try {
            const saved = await putServerSettings({ rulesMirror: key });
            mirror = saved.rulesMirror || key;
            updateRepoNote();
            items = null;
            load(true);
          } catch (e) { toast("设置失败：" + e.message); }
        }) });
        actions.push(mirrorBtn);
      }
      actions.push(button("规则仓库地址", { icon: "link", onclick: () => openRuleRepositorySheet(currentRepo, (repo) => {
        currentRepo = repo;
        updateRepoNote();
        items = null;
        load(true);
      }) }));
      listNode.append(errorState({
        icon: "cloud_off",
        title: "无法访问规则仓库",
        message: currentRepo ? "请检查自定义仓库地址和网络连接后重试。" : "请检查网络连接，或切换规则仓库镜像后重试。",
        onRetry: () => load(true),
        actions,
      }));
      return;
    }
    renderFilters(); renderList();
  }
  await loadSettings();
  const s = settingsSnapshot();
  currentRepo = s.ruleRepositoryUrl || "";
  mirror = s.rulesMirror || (s.enableGitProxy ? "gitcode" : "direct");
  updateRepoNote();
  await load(false);
}

// ============================================================
// 人机验证（web 化桌面端 source_sheet 的验证码流程）
// 自动类型由服务端 WebView 静默完成；图片验证码透传给浏览器输入。
// 成功后延迟 3 秒重试检索（对齐桌面端，避免验证通过后立刻触发限频）。
// ============================================================
function startCaptchaFlow(pluginName, keyword, onDone) {
  openSheet({ title: "人机验证", desc: pluginName, compact: true }, (body, close) => {
    body.append(loadingNode("正在加载验证页，请稍候…", "medium"));
    function finishSoon() {
      body.innerHTML = "";
      body.append(loadingNode("验证成功，正在重新检索…", "medium"));
      setTimeout(() => { close(); onDone(); }, 3000);
    }
    function showError(msg) {
      body.innerHTML = "";
      body.append(errorState({ title: "验证启动失败", message: msg, compact: true, actions: [button("关闭", { onclick: close })] }));
    }
    (async () => {
      let data;
      try {
        data = await fetchJsonPost("/api/captcha/start", { plugin: pluginName, keyword });
      } catch (e) { showError(e.message); return; }
      if (data.status === "verified") { finishSoon(); return; }
      body.innerHTML = "";
      const input = el("input", { class: "text-field", type: "text", placeholder: "输入图中的验证码", autocomplete: "off" });
      const hint = el("div", { class: "field-hint" }, "");
      const submitBtn = button("提交", { variant: "filled", icon: "done" });
      submitBtn.addEventListener("click", async () => {
        const code = input.value.trim();
        if (!code) return;
        submitBtn.disabled = true;
        try {
          const r = await fetchJsonPost("/api/captcha/submit", { plugin: pluginName, code });
          if (r.ok) { finishSoon(); return; }
          hint.textContent = "未检测到验证通过，验证码可能有误，请重试";
        } catch (e) { hint.textContent = "提交失败：" + e.message; }
        submitBtn.disabled = false;
      });
      input.addEventListener("keydown", (ev) => { if (ev.key === "Enter") submitBtn.click(); });
      // 对齐桌面端：取消也会保存页面已发放的 Cookie 并重试一次检索
      const cancelBtn = button("取消", { variant: "text", onclick: async () => {
        try { await fetchJsonPost("/api/captcha/cancel", {}); } catch (_) {}
        close();
        onDone();
      } });
      body.append(
        el("img", { class: "captcha-image", src: data.image, referrerpolicy: "no-referrer", alt: "验证码" }),
        input, hint,
        el("div", { class: "sheet-actions", style: "border:none;padding:16px 0 0" }, cancelBtn, submitBtn));
      setTimeout(() => { try { input.focus(); } catch (_) {} }, 30);
    })();
  });
}

// ============================================================
// 本地偏好（player.js 共用 localStorage schema，SETTINGS_SPEC 2.2）
// 键名：playerPrefs / danmakuConfig / playerShortcuts（保持与 player.js 完全一致）
// ============================================================
const PLAYER_PREF_DEFAULTS = {
  rate: 1.0,
  fit: "contain",
  skip: 80,
  volume: 1.0,
  muted: false,
  autoNext: true,
  autoPlay: true,
  playResume: true,
  privateMode: false,
  brightness: 1.0,
  pauseOnDanmakuEdit: null,
  arrowKeySkipTime: 10,
  longPressRate: 2.0,
  controllerHideMs: 4000,
  showPlayerError: true,
  playerDebugMode: false,
  playerLogLevel: 2,
  disableAnimations: false,
  brightnessVolumeGesture: true,
};
function clampNumber(v, min, max, fallback, int) {
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  const c = Math.min(max, Math.max(min, n));
  return int ? Math.round(c) : c;
}
function isTouchPrimaryDevice() {
  try { return !window.matchMedia("(hover: hover) and (pointer: fine)").matches; } catch (_) { return false; }
}
function defaultPlayerPrefs() {
  return Object.assign({}, PLAYER_PREF_DEFAULTS, { pauseOnDanmakuEdit: isTouchPrimaryDevice() });
}
function readStoredObject(key) {
  try {
    const raw = JSON.parse(localStorage.getItem(key) || "{}");
    return raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  } catch (_) { return {}; }
}
function loadPlayerPrefs() {
  const stored = readStoredObject("playerPrefs");
  const out = Object.assign({}, defaultPlayerPrefs(), stored);
  const rate = Number(out.rate);
  out.rate = Number.isFinite(rate) && rate >= 0.25 && rate <= 3 ? Math.round(rate * 100) / 100 : 1.0;
  out.fit = ["contain", "cover", "fill", "4:3"].includes(out.fit) ? out.fit : "contain";
  out.skip = Math.round(clampNumber(out.skip, 10, 300, 80));
  out.volume = clampNumber(out.volume, 0, 1, 1.0);
  out.muted = !!out.muted;
  out.autoNext = out.autoNext !== false;
  out.autoPlay = out.autoPlay !== false;
  out.playResume = out.playResume !== false;
  out.privateMode = !!out.privateMode;
  out.brightness = clampNumber(out.brightness, 0.15, 1, 1.0);
  if (out.pauseOnDanmakuEdit == null) out.pauseOnDanmakuEdit = isTouchPrimaryDevice();
  out.pauseOnDanmakuEdit = !!out.pauseOnDanmakuEdit;
  out.arrowKeySkipTime = Math.round(clampNumber(out.arrowKeySkipTime, 0, 15, 10));
  out.longPressRate = Math.round(clampNumber(out.longPressRate, 1.25, 3, 2.0) * 100) / 100;
  out.controllerHideMs = clampNumber(Math.round(clampNumber(out.controllerHideMs, 1500, 15000, 4000) / 500) * 500, 1500, 15000, 4000);
  out.showPlayerError = out.showPlayerError !== false;
  out.playerDebugMode = !!out.playerDebugMode;
  out.playerLogLevel = Math.round(clampNumber(out.playerLogLevel, 0, 3, 2));
  out.disableAnimations = !!out.disableAnimations;
  out.brightnessVolumeGesture = out.brightnessVolumeGesture !== false;
  return out;
}
function savePlayerPrefs(patch) {
  const next = Object.assign({}, loadPlayerPrefs(), patch);
  try { localStorage.setItem("playerPrefs", JSON.stringify(next)); } catch (_) {}
  return next;
}
// 仅重置播放行为/参数/诊断，保留音量、静音、亮度与未知会话字段
function resetPlayerPrefsToDefaults() {
  const cur = loadPlayerPrefs();
  const stored = readStoredObject("playerPrefs");
  const next = Object.assign({}, defaultPlayerPrefs(), {
    volume: cur.volume,
    muted: cur.muted,
    brightness: cur.brightness,
  });
  for (const k of Object.keys(stored)) {
    if (!(k in PLAYER_PREF_DEFAULTS)) next[k] = stored[k];
  }
  try { localStorage.setItem("playerPrefs", JSON.stringify(next)); } catch (_) {}
  return next;
}
function formatSpeedValue(v) {
  return Number(v).toFixed(2).replace(/\.?0+$/, "") + "×";
}

// 弹幕时间校准（与 player.js / 上游一致）：整数秒 -180..180，正值=延后，负值=提前。
// 旧版 Web 的 timeOffset 正值=提前，因此 timeOffsetVersion !== 2 时取反一次并升级为 version 2。
const DANMAKU_TIME_OFFSET_VERSION = 2;
const DANMAKU_TIME_OFFSET_MIN = -180;
const DANMAKU_TIME_OFFSET_MAX = 180;
const DANMAKU_CONFIG_DEFAULTS = {
  enabled: true,
  fontSize: null,
  opacity: 1.0,
  area: 1.0,
  lineHeight: 1.6,
  duration: 8.0,
  followSpeed: true,
  showScroll: true,
  showTop: true,
  showBottom: false,
  border: true,
  borderSize: 1.5,
  color: true,
  fontWeight: 6,
  timeOffset: 0,
  timeOffsetVersion: DANMAKU_TIME_OFFSET_VERSION,
  shield: [],
};
function normalizeDanmakuTimeOffset(value) {
  let n = Number(value);
  if (!Number.isFinite(n)) n = 0;
  n = Math.round(n);
  if (n < DANMAKU_TIME_OFFSET_MIN) n = DANMAKU_TIME_OFFSET_MIN;
  if (n > DANMAKU_TIME_OFFSET_MAX) n = DANMAKU_TIME_OFFSET_MAX;
  return n === 0 ? 0 : n;
}
// 与 player.js 迁移逐字节一致：严格 timeOffsetVersion !== 2 → 旧版取反 → round → clamp ±180
function migrateDanmakuTimeOffset(stored) {
  const s = stored || {};
  let raw = Number(s.timeOffset);
  if (!Number.isFinite(raw)) raw = 0;
  if (s.timeOffsetVersion !== DANMAKU_TIME_OFFSET_VERSION) raw = -raw;
  return normalizeDanmakuTimeOffset(raw);
}
// 显示：0 → 与视频同步；>0 → 延后 mm:ss；<0 → 提前 mm:ss
function formatDanmakuTimeOffset(offset) {
  const v = normalizeDanmakuTimeOffset(offset);
  if (v === 0) return "与视频同步";
  const abs = Math.abs(v);
  const mm = String(Math.floor(abs / 60)).padStart(2, "0");
  const ss = String(abs % 60).padStart(2, "0");
  return (v > 0 ? "延后 " : "提前 ") + mm + ":" + ss;
}
function defaultDanmakuConfig() {
  return Object.assign({}, DANMAKU_CONFIG_DEFAULTS, { fontSize: isTouchPrimaryDevice() ? 16 : 25 });
}
function loadDanmakuConfig() {
  const stored = readStoredObject("danmakuConfig");
  const base = defaultDanmakuConfig();
  const out = Object.assign({}, base, stored);
  // 旧版字段：speed = 滚动时长；兼容迁移（保留原字段，duration 优先）
  if (stored.duration == null && stored.speed != null) out.duration = Number(stored.speed) || base.duration;
  out.shield = Array.isArray(out.shield)
    ? out.shield.map((x) => String(x == null ? "" : x)).filter((x) => x.trim() !== "")
    : [];
  out.fontSize = clampNumber(out.fontSize, 10, 48, base.fontSize);
  out.opacity = clampNumber(out.opacity, 0.1, 1, base.opacity);
  out.area = clampNumber(out.area, 0.1, 1, base.area);
  out.lineHeight = clampNumber(out.lineHeight, 0, 3, base.lineHeight);
  out.duration = clampNumber(out.duration, 2, 16, base.duration);
  out.borderSize = clampNumber(out.borderSize, 0.5, 4, base.borderSize);
  out.fontWeight = Math.round(clampNumber(out.fontWeight, 1, 9, base.fontWeight));
  // 旧数据迁移（只翻转一次；version 2 的整数原样保留）
  out.timeOffset = migrateDanmakuTimeOffset(stored);
  out.timeOffsetVersion = DANMAKU_TIME_OFFSET_VERSION;
  out.enabled = out.enabled !== false;
  out.followSpeed = out.followSpeed !== false;
  out.showScroll = out.showScroll !== false;
  out.showTop = out.showTop !== false;
  out.showBottom = out.showBottom === true;
  out.border = out.border !== false;
  out.color = out.color !== false;
  return out;
}
function saveDanmakuConfig(patch) {
  const next = Object.assign({}, loadDanmakuConfig(), patch);
  // 始终写整数秒 + version 2，确保与 player.js 互读幂等
  next.timeOffset = normalizeDanmakuTimeOffset(next.timeOffset);
  next.timeOffsetVersion = DANMAKU_TIME_OFFSET_VERSION;
  try { localStorage.setItem("danmakuConfig", JSON.stringify(next)); } catch (_) {}
  return next;
}
function resetDanmakuConfigToDefaults() {
  const stored = readStoredObject("danmakuConfig");
  const next = defaultDanmakuConfig();
  next.timeOffset = 0;
  next.timeOffsetVersion = DANMAKU_TIME_OFFSET_VERSION;
  for (const k of Object.keys(stored)) {
    if (!(k in DANMAKU_CONFIG_DEFAULTS) && k !== "speed") next[k] = stored[k];
  }
  try { localStorage.setItem("danmakuConfig", JSON.stringify(next)); } catch (_) {}
  return next;
}
// 旧版弹幕配置迁移写回：旧版（timeOffsetVersion !== 2）取反一次；version 2 但值非规范
// （小数/越界/非数字）时也规整写回。已是规范 version 2 则不写，避免每次启动重复写/二次翻转。
function migrateStoredDanmakuConfigIfNeeded() {
  let raw = null;
  try { raw = JSON.parse(localStorage.getItem("danmakuConfig") || "null"); } catch (_) { return false; }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return false;
  const migrated = loadDanmakuConfig();
  if (raw.timeOffsetVersion === DANMAKU_TIME_OFFSET_VERSION && raw.timeOffset === migrated.timeOffset) return false;
  try {
    localStorage.setItem("danmakuConfig", JSON.stringify(migrated));
    return true;
  } catch (_) { return false; }
}

// 快捷键：与 player.js KP_SHORTCUT_DEFAULTS 对齐；空数组 = 该操作不绑定
const SHORTCUT_GROUPS = [
  { title: "播放控制", actions: [
    { id: "playorpause", label: "播放 / 暂停", desc: "切换播放与暂停", default: [" "] },
    { id: "forward", label: "快进 / 长按倍速", desc: "点按快进，按住临时使用长按倍速", default: ["ArrowRight"] },
    { id: "rewind", label: "快退", desc: "点按或按住持续快退", default: ["ArrowLeft"] },
    { id: "skip", label: "跳过", desc: "按跳过时长快进", default: ["K"] },
    { id: "next", label: "下一集", desc: "切换到下一集", default: ["N"] },
    { id: "prev", label: "上一集", desc: "切换到上一集", default: ["P"] },
  ] },
  { title: "音量", actions: [
    { id: "volumeup", label: "音量加", desc: "提高音量", default: ["ArrowUp"] },
    { id: "volumedown", label: "音量减", desc: "降低音量", default: ["ArrowDown"] },
    { id: "togglemute", label: "静音", desc: "切换静音", default: ["M"] },
  ] },
  { title: "画面与弹幕", actions: [
    { id: "fullscreen", label: "全屏", desc: "进入全屏播放", default: ["F"] },
    { id: "exitfullscreen", label: "退出全屏", desc: "退出全屏或关闭面板", default: ["Escape"] },
    { id: "screenshot", label: "截图", desc: "保存当前画面", default: ["S"] },
    { id: "toggledanmaku", label: "弹幕开关", desc: "显示 / 隐藏弹幕", default: ["D"] },
  ] },
  { title: "倍速", actions: [
    { id: "speed1", label: "倍速：1x", desc: "切换到 1 倍速", default: ["1"] },
    { id: "speed2", label: "倍速：2x", desc: "切换到 2 倍速", default: ["2"] },
    { id: "speed3", label: "倍速：3x", desc: "切换到 3 倍速", default: ["3"] },
    { id: "speedup", label: "倍速加", desc: "提高一档倍速", default: ["X"] },
    { id: "speeddown", label: "倍速减", desc: "降低一档倍速", default: ["Z"] },
  ] },
];
const SHORTCUT_ACTIONS = SHORTCUT_GROUPS.flatMap((g) => g.actions);
const SHORTCUT_NAMES = {};
for (const a of SHORTCUT_ACTIONS) SHORTCUT_NAMES[a.id] = a.label;
const SHORTCUT_KEY_ALIASES = {
  "Arrow Right": "ArrowRight", "Arrow Left": "ArrowLeft", "Arrow Up": "ArrowUp", "Arrow Down": "ArrowDown",
  "Space": " ", "Spacebar": " ", "Esc": "Escape",
};
function normalizeShortcutKey(raw) {
  if (raw == null) return "";
  let k = String(raw);
  if (!k) return "";
  if (Object.prototype.hasOwnProperty.call(SHORTCUT_KEY_ALIASES, k)) k = SHORTCUT_KEY_ALIASES[k];
  if (k === " ") return " ";
  if (k.length === 1) return k.toUpperCase();
  return k;
}
function isModifierOnlyKey(k) {
  return ["Shift", "Control", "Alt", "Meta", "CapsLock", "NumLock", "ScrollLock", "AltGraph", "OS", "Fn", "FnLock", "Symbol", "SymbolLock", "Hyper", "Super"].includes(k);
}
function shortcutKeyLabel(k) {
  const map = {
    " ": "空格", ArrowUp: "↑", ArrowDown: "↓", ArrowLeft: "←", ArrowRight: "→",
    Enter: "回车", Escape: "Esc", Backspace: "退格", Tab: "Tab", Delete: "Del", Insert: "Ins",
    Home: "Home", End: "End", PageUp: "PgUp", PageDown: "PgDn",
  };
  if (map[k]) return map[k];
  return k.length === 1 ? k.toUpperCase() : k;
}
function loadShortcuts() {
  const stored = readStoredObject("playerShortcuts");
  const out = {};
  for (const a of SHORTCUT_ACTIONS) {
    const raw = stored[a.id];
    if (Array.isArray(raw)) {
      const keys = [];
      for (const k of raw) {
        const norm = normalizeShortcutKey(k);
        if (norm && !keys.includes(norm)) keys.push(norm);
      }
      out[a.id] = keys; // 空数组 = 该操作不绑定
    } else {
      out[a.id] = a.default.slice();
    }
  }
  return out;
}
function saveShortcuts(map) {
  const stored = readStoredObject("playerShortcuts");
  const next = Object.assign({}, stored);
  for (const a of SHORTCUT_ACTIONS) {
    if (Array.isArray(map[a.id])) next[a.id] = map[a.id].slice();
  }
  try { localStorage.setItem("playerShortcuts", JSON.stringify(next)); } catch (_) {}
  return next;
}

// ====== 外观配色（与 backend web_settings.dart / 上游 colorThemeTypes 对齐） ======
const THEME_COLOR_PRESETS = [
  { value: "default", label: "默认", color: "#4CAF50" },
  { value: "ff009688", label: "青色", color: "#009688" },
  { value: "ff2196f3", label: "蓝色", color: "#2196F3" },
  { value: "ff3f51b5", label: "靛蓝色", color: "#3F51B5" },
  { value: "ff6750a4", label: "紫罗兰色", color: "#6750A4" },
  { value: "ffe91e63", label: "粉红色", color: "#E91E63" },
  { value: "ffffeb3b", label: "黄色", color: "#FFEB3B" },
  { value: "ffff9800", label: "橙色", color: "#FF9800" },
  { value: "ffff5722", label: "深橙色", color: "#FF5722" },
];
function normalizeThemeColorValue(v) {
  if (v == null || v === "" || v === "default") return "default";
  let hex = String(v).trim().replace(/^#/, "").toLowerCase();
  if (/^[0-9a-f]{6}$/.test(hex)) hex = "ff" + hex;
  if (!/^[0-9a-f]{8}$/.test(hex)) return "default";
  // 桌面端跟随可能存 ff4caf50（默认绿）；高亮「默认」色块，但服务端值保持原样
  if (hex === "ff4caf50") return "default";
  return THEME_COLOR_PRESETS.some((p) => p.value === hex) ? hex : "custom";
}
function isLightHex(hex) {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex || "");
  if (!m) return false;
  const n = parseInt(m[1], 16);
  const r = (n >> 16) & 0xff, g = (n >> 8) & 0xff, b = n & 0xff;
  return (0.299 * r + 0.587 * g + 0.114 * b) > 170;
}
// 与 backend ProxyUtils.isValidProxyUrl 对齐：空串或 [http(s)://]host:port
function isValidProxyUrl(value) {
  const s = String(value || "").trim();
  if (!s) return true;
  let hostPort = s;
  if (/^https?:\/\//i.test(hostPort)) hostPort = hostPort.replace(/^https?:\/\//i, "");
  const parts = hostPort.split(":");
  if (parts.length !== 2) return false;
  if (!parts[0]) return false;
  if (!/^\d+$/.test(parts[1])) return false;
  const port = parseInt(parts[1], 10);
  return port > 0 && port <= 65535;
}

// ====== 设置中心公共工具 ======
const PAGE_CLEANUPS = [];
function registerPageCleanup(fn) { if (typeof fn === "function") PAGE_CLEANUPS.push(fn); }
function runPageCleanups() {
  while (PAGE_CLEANUPS.length) {
    const fn = PAGE_CLEANUPS.pop();
    try { fn(); } catch (_) {}
  }
}
function buildSettingsSidebar(activePath) {
  const nav = el("nav", { class: "settings-sidebar", "aria-label": "设置分类" });
  for (const group of SETTINGS_HUB_GROUPS) {
    const grp = el("div", { class: "settings-nav-group" },
      el("div", { class: "settings-nav-title" }, group.title));
    for (const it of group.items) {
      const isActive = it.path === activePath;
      const item = el("button", {
        class: "settings-nav-item sl" + (isActive ? " is-active" : ""),
        type: "button",
        "data-settings-nav": it.path,
        "aria-current": isActive ? "page" : null,
        onclick: () => {
          if (it.path === activePath) return;
          if (it.path.startsWith("/settings/")) replaceRoute(it.path);
          else go(it.path);
        },
      }, iconSvg(it.icon), el("span", { class: "settings-nav-label" }, it.title));
      grp.append(item);
    }
    nav.append(grp);
  }
  return nav;
}
function settingsScaffold(title, opts) {
  opts = opts || {};
  $app.innerHTML = "";
  renderNavRail("my");
  window.scrollTo(0, 0);
  if (opts.activePath) {
    const titleNode = el("span", { class: "settings-bar-title" },
      el("span", { class: "settings-bar-desktop" }, "设置"),
      el("span", { class: "settings-bar-mobile" }, title));
    const bar = appBar({ titleNode, back: true, compact: true, cls: "is-settings-sub" });
    const page = el("div", { class: "page settings-page" + (opts.cls ? " " + opts.cls : "") });
    const main = el("div", { class: "settings-main" },
      el("h2", { class: "settings-pane-title" }, title),
      page);
    const shell = el("div", { class: "settings-shell" }, buildSettingsSidebar(opts.activePath), main);
    $app.append(bar, shell);
    return page;
  }
  const bar = appBar({ title, back: true, cls: "is-settings-hub" });
  const page = el("div", { class: "page narrow settings-page" + (opts.cls ? " " + opts.cls : "") });
  $app.append(bar, page);
  return page;
}
function settingsIntro(text) {
  return el("div", { class: "settings-intro" }, text);
}
function settingsFootNote(text) {
  return el("div", { class: "settings-note" }, iconSvg("info_outline"), el("span", {}, text));
}
function settingsOfflineBanner(onRetry) {
  if (KZ_SETTINGS_STATE.serverOk) return null;
  const text = KZ_SETTINGS_STATE.fromCache
    ? "无法连接服务器，当前显示本地缓存的设置；修改可能无法保存。"
    : "无法连接服务器，当前显示默认设置；修改可能无法保存。";
  return el("div", { class: "settings-banner", role: "status" },
    iconSvg("cloud_off"),
    el("div", { class: "banner-text" }, text),
    button("重试", { small: true, icon: "refresh", onclick: onRetry }));
}
async function retrySettings(onReload) {
  await loadSettings();
  toast(KZ_SETTINGS_STATE.serverOk ? "已获取最新设置" : "仍然无法连接服务器");
  onReload();
}
// 服务端设置页统一容错：启动时加载失败则进入页面时再补拉一次，成功后重绘；仍失败则 toast 提示
function refreshServerSettingsOnEnter(render) {
  if (KZ_SETTINGS_STATE.serverOk) return;
  loadSettings().then(() => {
    if (KZ_SETTINGS_STATE.serverOk) { render(); return; }
    toast(KZ_SETTINGS_STATE.fromCache ? "无法连接服务器，正在显示缓存的设置" : "无法连接服务器，正在显示默认设置");
  });
}
// 旧本地偏好迁移：webThemeMode → 服务端 themeMode；collectLayout → 服务端 defaultCollectLayout；
// 旧版 danmakuConfig.timeOffset 语义翻转一次（timeOffsetVersion=2 写回，幂等）。
async function migrateLegacyClientPrefs() {
  migrateStoredDanmakuConfigIfNeeded();
  let themeChanged = false;
  const legacyMode = localStorage.getItem("webThemeMode");
  if (legacyMode) {
    if (THEME_MODES.includes(legacyMode)) {
      try {
        await putServerSettings({ themeMode: legacyMode });
        localStorage.removeItem("webThemeMode");
        themeChanged = true;
      } catch (_) { /* 失败保留，下次启动重试 */ }
    } else {
      localStorage.removeItem("webThemeMode");
    }
  }
  const legacyLayout = localStorage.getItem("collectLayout");
  if (legacyLayout) {
    if (legacyLayout === "grid" && settingsSnapshot().defaultCollectLayout !== "grid") {
      try {
        await putServerSettings({ defaultCollectLayout: "grid" });
        localStorage.removeItem("collectLayout");
      } catch (_) { /* 失败保留，下次启动重试 */ }
    } else {
      localStorage.removeItem("collectLayout");
    }
  }
  if (themeChanged) await loadTheme();
}

// 本地缓存清理清单（保留 deviceId、服务端设置缓存 kzSettingsCache 与服务端数据）
const CLEARABLE_LOCAL_KEYS = [
  { key: "playerPrefs", label: "播放偏好（倍速、比例、跳过时长等）" },
  { key: "danmakuConfig", label: "弹幕样式、时间校准与屏蔽规则" },
  { key: "playerShortcuts", label: "播放器按键映射" },
  { key: "danmakuSearchHistory", label: "弹幕检索历史" },
  { key: "danmakuManualSources", label: "手动固定的弹幕源" },
  { key: "searchHistory", label: "搜索历史" },
  { key: "timelineSortType", label: "时间表排序方式" },
  { key: "timelineFilterAbandoned", label: "时间表筛选：隐藏已抛弃" },
  { key: "timelineFilterWatched", label: "时间表筛选：隐藏已看过" },
  { key: "timelineFilterWatching", label: "时间表筛选：只看在追" },
  { key: "searchHideWatched", label: "搜索筛选：隐藏已看" },
  { key: "searchHideAbandoned", label: "搜索筛选：隐藏已弃" },
  { key: "collectActiveType", label: "追番分类选择" },
  { key: "lastPlugin", label: "上次使用的规则" },
  { key: "webImageMirror", label: "图片镜像开关" },
  { key: "webThemeMode", label: "旧版外观设置（已迁移到服务端）" },
  { key: "collectLayout", label: "旧版追番布局（已迁移到服务端）" },
];
function clearLocalCache() {
  for (const item of CLEARABLE_LOCAL_KEYS) {
    try { localStorage.removeItem(item.key); } catch (_) {}
  }
  // 复位内存态，避免当前会话继续使用旧偏好
  APP_SETTINGS.imageMirror = true;
  TIMELINE_STATE.sortType = 3;
  TIMELINE_STATE.filterAbandoned = TIMELINE_STATE.filterWatched = TIMELINE_STATE.filterOnlyWatching = false;
  SEARCH_STATE.hideWatched = false;
  SEARCH_STATE.hideAbandoned = false;
  COLLECT_LAYOUT_SESSION.layout = null;
  COLLECT_LAYOUT_SESSION.defaultKey = null;
}

// ============================================================
// 设置中心：/settings 分类页 + 9 个分类页
// ============================================================
const SETTINGS_HUB_GROUPS = [
  { title: "播放", desc: "播放行为、弹幕与按键", items: [
    { path: "/settings/player", icon: "play_circle", title: "播放设置", desc: "播放行为、参数与诊断" },
    { path: "/settings/danmaku", icon: "subtitles", title: "弹幕设置", desc: "弹幕来源、显示与样式" },
    { path: "/settings/keyboard", icon: "keyboard", title: "操作设置", desc: "播放器按键映射" },
  ] },
  { title: "资源", desc: "番剧来源与规则", items: [
    { path: "/my/rules", icon: "extension", title: "规则管理", desc: "管理番剧资源规则与规则仓库" },
  ] },
  { title: "应用", desc: "外观、界面、同步与网络", items: [
    { path: "/settings/theme", icon: "palette", title: "外观设置", desc: "深色模式、配色与字体" },
    { path: "/settings/interface", icon: "web_asset", title: "界面设置", desc: "启动页、追番布局与评分显示" },
    { path: "/settings/sync", icon: "sync", title: "同步设置", desc: "Bangumi 账号同步" },
    { path: "/settings/network", icon: "public", title: "网络设置", desc: "镜像、代理与图片加速" },
  ] },
  { title: "其他", desc: "存储、日志与关于", items: [
    { path: "/settings/storage", icon: "storage", title: "存储与日志", desc: "本地缓存与错误日志" },
    { path: "/settings/about", icon: "info_outline", title: "关于", desc: "版本与开源信息" },
  ] },
];

async function renderSettingsHub() {
  const page = settingsScaffold("设置", { cls: "settings-hub" });
  const banner = settingsOfflineBanner(() => renderSettingsHub());
  if (banner) page.append(banner);
  page.append(el("div", { class: "settings-hero" },
    el("span", { class: "settings-hero-icon", html: ICONS.settings }),
    el("div", { class: "settings-hero-text" },
      el("div", { class: "title" }, "设置中心"),
      el("div", { class: "desc" }, "服务端设置保存到服务器，本机偏好保存在当前浏览器。"))));

  const groupSection = (group) => {
    const rows = group.items.map((it) => splitRow(tile({
      badge: it.icon, title: it.title, desc: it.desc, chevron: true,
      attrs: { "data-settings-path": it.path },
      onclick: () => go(it.path),
    })));
    return el("div", { class: "settings-hub-group" }, section({ title: group.title, desc: group.desc, rows }));
  };
  const [playGroup, resGroup, appGroup, otherGroup] = SETTINGS_HUB_GROUPS;
  const cols = el("div", { class: "settings-hub-cols" },
    el("div", { class: "settings-hub-col" }, groupSection(playGroup), groupSection(resGroup)),
    el("div", { class: "settings-hub-col" }, groupSection(appGroup)));
  const bottom = el("div", { class: "settings-hub-bottom" }, groupSection(otherGroup));
  page.append(cols, bottom);
  page.append(settingsFootNote("修改即时生效；部分播放参数与按键映射在下次进入播放页时生效。"));
}

// ---------- 播放设置 ----------
function confirmResetPlayerPrefs(onDone) {
  confirmSheet({
    title: "恢复默认播放设置？",
    desc: "播放行为、播放参数与诊断选项将恢复默认值；音量、静音与亮度状态会保留。",
    confirmLabel: "恢复默认", icon: "refresh",
    onConfirm: () => {
      resetPlayerPrefsToDefaults();
      toast("已恢复默认播放设置");
      onDone();
    },
  });
}
async function renderSettingsPlayer() {
  const page = settingsScaffold("播放设置", { activePath: "/settings/player" });
  const state = { prefs: loadPlayerPrefs() };
  function render() {
    page.innerHTML = "";
    const banner = settingsOfflineBanner(() => retrySettings(() => render()));
    if (banner) page.append(banner);
    page.append(settingsIntro("播放行为、播放参数与诊断。Web 版播放内核为 HTML5 video + hls.js。"));
    state.prefs = loadPlayerPrefs();
    const p = state.prefs;
    const setPref = (patch, msg) => {
      state.prefs = savePlayerPrefs(patch);
      if (msg) toast(msg);
    };
    // 播放行为
    page.append(section({
      title: "播放行为",
      rows: [
        splitRow(switchTile({ icon: "play_arrow", title: "自动播放", desc: "解析完成后自动开始播放", checked: p.autoPlay, attrs: { "data-setting": "autoPlay" }, onChange: (v) => setPref({ autoPlay: v }) })),
        splitRow(switchTile({ icon: "skip_next", title: "自动连播", desc: "当前集结束后自动播放下一集", checked: p.autoNext, attrs: { "data-setting": "autoNext" }, onChange: (v) => setPref({ autoNext: v }) })),
        splitRow(switchTile({ icon: "history", title: "自动跳转上次位置", desc: "打开剧集时续播到上次观看位置", checked: p.playResume, attrs: { "data-setting": "playResume" }, onChange: (v) => setPref({ playResume: v }) })),
        splitRow(switchTile({ icon: "filter_alt_off", title: "广告过滤", desc: "强制启用规则中的广告过滤（部分片源可跳过贴片）", checked: !!settingValue("forceAdBlocker"), attrs: { "data-setting": "forceAdBlocker" }, onChange: async (v) => {
          try { await putServerSettings({ forceAdBlocker: v }); toast(v ? "已开启广告过滤" : "已关闭广告过滤"); }
          catch (e) { toast("保存失败：" + e.message); render(); }
        } })),
        splitRow(switchTile({ icon: "lock", title: "隐身模式", desc: "不上报观看进度，也不从历史记录续播", checked: p.privateMode, attrs: { "data-setting": "privateMode" }, onChange: (v) => setPref({ privateMode: v }) })),
        splitRow(switchTile({ icon: "tune", title: "滑动手势", desc: "触摸屏上下滑动调节亮度与音量", checked: p.brightnessVolumeGesture, attrs: { "data-setting": "brightnessVolumeGesture" }, onChange: (v) => setPref({ brightnessVolumeGesture: v }) })),
        splitRow(switchTile({ icon: "speed", title: "禁用过渡动画", desc: "关闭播放器控制栏与面板的过渡动画", checked: p.disableAnimations, attrs: { "data-setting": "disableAnimations" }, onChange: (v) => setPref({ disableAnimations: v }) })),
      ],
    }));
    // 播放参数
    const fitOptions = [
      { value: "contain", label: "自动" },
      { value: "cover", label: "裁切填充" },
      { value: "fill", label: "拉伸填充" },
      { value: "4:3", label: "4:3" },
    ];
    page.append(section({
      title: "播放参数",
      desc: "参数在下次进入播放页时生效",
      rows: [
        splitRow(sliderTile({ label: "默认倍速", min: 0.25, max: 3, step: 0.25, value: p.rate, format: formatSpeedValue, attrs: { "data-setting": "rate" }, onInput: (v) => setPref({ rate: v }) })),
        splitRow(sliderTile({ label: "长按倍速", min: 1.25, max: 3, step: 0.25, value: p.longPressRate, format: formatSpeedValue, attrs: { "data-setting": "longPressRate" }, onInput: (v) => setPref({ longPressRate: v }) })),
        splitRow(sliderTile({ label: "方向键快进 / 快退", min: 0, max: 15, step: 1, value: p.arrowKeySkipTime, format: (v) => v + " 秒", attrs: { "data-setting": "arrowKeySkipTime" }, onInput: (v) => setPref({ arrowKeySkipTime: v }) })),
        splitRow(sliderTile({ label: "跳过时长", min: 10, max: 300, step: 5, value: p.skip, format: (v) => v + " 秒", attrs: { "data-setting": "skip" }, onInput: (v) => setPref({ skip: v }) })),
        splitRow(sliderTile({ label: "控制栏自动隐藏", min: 1500, max: 15000, step: 500, value: p.controllerHideMs, format: (v) => (v / 1000).toFixed(1).replace(/\.0$/, "") + " 秒", attrs: { "data-setting": "controllerHideMs" }, onInput: (v) => setPref({ controllerHideMs: v }) })),
        splitRow(el("div", { class: "slider-tile choice-tile", "data-setting": "fit" },
          el("div", { class: "slider-head" }, el("span", { class: "slider-label" }, "默认视频比例")),
          choiceChips(fitOptions, p.fit, (v) => { setPref({ fit: v }, "默认视频比例已保存"); render(); }))),
      ],
    }));
    // 诊断
    const logLevels = [{ value: 0, label: "关闭" }, { value: 1, label: "错误" }, { value: 2, label: "信息" }, { value: 3, label: "调试" }];
    page.append(section({
      title: "诊断",
      desc: "用于排查播放问题",
      rows: [
        splitRow(switchTile({ icon: "error_outline", title: "详细错误提示", desc: "播放失败时显示具体错误信息；关闭后仅显示友好提示", checked: p.showPlayerError, attrs: { "data-setting": "showPlayerError" }, onChange: (v) => setPref({ showPlayerError: v }) })),
        splitRow(switchTile({ icon: "bug_report", title: "调试模式", desc: "强制输出调试日志（等效日志等级 3）", checked: p.playerDebugMode, attrs: { "data-setting": "playerDebugMode" }, onChange: (v) => { setPref({ playerDebugMode: v }); render(); } })),
        splitRow(el("div", { class: "slider-tile choice-tile", "data-setting": "playerLogLevel" },
          el("div", { class: "slider-head" }, el("span", { class: "slider-label" }, "日志等级"),
            p.playerDebugMode ? el("span", { class: "c-variant t-body-small" }, "调试模式生效中") : null),
          choiceChips(logLevels, p.playerLogLevel, (v) => { setPref({ playerLogLevel: v }, "日志等级已保存"); render(); }))),
      ],
    }));
    page.append(section({
      title: "恢复默认",
      rows: [splitRow(tile({ icon: "refresh", title: "恢复默认播放设置", desc: "重置播放行为、播放参数与诊断选项，保留音量与静音状态", chevron: true, onclick: () => confirmResetPlayerPrefs(render) }))],
    }));
    page.append(settingsFootNote("Web 版播放内核为 HTML5 video + hls.js；硬件解码、渲染器、超分辨率、后台播放等桌面端能力不适用。"));
  }
  render();
  refreshServerSettingsOnEnter(render);
}

// 弹幕时间校准卡片（设置中心）：0=与视频同步；正=延后（弹幕晚出现）；负=提前（弹幕早出现）
function buildDanmakuCalibrationCard(initialOffset, onChange) {
  let offset = normalizeDanmakuTimeOffset(initialOffset);
  const card = el("div", { class: "calib-card", "data-testid": "danmaku-calibration" });
  const minusBtn = button("−1 秒", { variant: "tonal", small: true, cls: "calib-step" });
  minusBtn.setAttribute("aria-label", "提前 1 秒");
  minusBtn.title = "提前 1 秒";
  minusBtn.dataset.offsetDelta = "-1";
  const plusBtn = button("+1 秒", { variant: "tonal", small: true, cls: "calib-step" });
  plusBtn.setAttribute("aria-label", "延后 1 秒");
  plusBtn.title = "延后 1 秒";
  plusBtn.dataset.offsetDelta = "1";
  const status = el("div", { class: "calib-status", "data-testid": "danmaku-time-offset", role: "status", "aria-live": "polite" });
  const slider = el("input", {
    type: "range",
    min: String(DANMAKU_TIME_OFFSET_MIN),
    max: String(DANMAKU_TIME_OFFSET_MAX),
    step: "10",
    "aria-label": "弹幕时间校准（秒）",
    "data-setting": "timeOffset",
  });
  const rangeLabels = el("div", { class: "calib-range-labels" },
    el("span", {}, "提前 3 分钟"), el("span", {}, "延后 3 分钟"));
  const resetBtn = button("恢复同步", { variant: "text", small: true, icon: "sync", cls: "calib-reset" });
  resetBtn.title = "恢复同步（偏移归零）";
  card.append(
    el("div", { class: "calib-top" }, minusBtn, status, plusBtn),
    el("div", { class: "calib-range" }, slider, rangeLabels),
    el("div", { class: "calib-actions" }, resetBtn));

  function syncUI() {
    offset = normalizeDanmakuTimeOffset(offset);
    const label = formatDanmakuTimeOffset(offset);
    const synced = offset === 0;
    status.innerHTML = "";
    status.dataset.offset = String(offset);
    status.dataset.label = label;
    status.setAttribute("aria-label", label);
    status.classList.toggle("is-synced", synced);
    if (synced) {
      status.append(el("div", { class: "calib-state is-synced" }, "与视频同步"));
    } else {
      const abs = Math.abs(offset);
      const mm = String(Math.floor(abs / 60)).padStart(2, "0");
      const ss = String(abs % 60).padStart(2, "0");
      status.append(
        el("div", { class: "calib-state" }, offset > 0 ? "延后" : "提前"),
        el("div", { class: "calib-duration" }, mm + ":" + ss));
    }
    const pct = ((offset - DANMAKU_TIME_OFFSET_MIN) / (DANMAKU_TIME_OFFSET_MAX - DANMAKU_TIME_OFFSET_MIN)) * 100;
    slider.value = String(offset);
    slider.style.setProperty("--pct", pct + "%");
    slider.setAttribute("aria-valuetext", label);
    minusBtn.disabled = offset <= DANMAKU_TIME_OFFSET_MIN;
    plusBtn.disabled = offset >= DANMAKU_TIME_OFFSET_MAX;
    resetBtn.disabled = synced;
  }
  function commit(next, opts) {
    offset = normalizeDanmakuTimeOffset(next);
    syncUI();
    if (onChange) onChange(offset, opts || {});
  }
  minusBtn.addEventListener("click", () => { if (offset > DANMAKU_TIME_OFFSET_MIN) commit(offset - 1); });
  plusBtn.addEventListener("click", () => { if (offset < DANMAKU_TIME_OFFSET_MAX) commit(offset + 1); });
  slider.addEventListener("input", () => { commit(Number(slider.value)); });
  resetBtn.addEventListener("click", () => {
    if (offset === 0) return;
    commit(0);
    toast("已恢复弹幕同步");
  });
  syncUI();
  return card;
}

// ---------- 弹幕设置 ----------
async function renderSettingsDanmaku() {
  const page = settingsScaffold("弹幕设置", { activePath: "/settings/danmaku" });
  migrateStoredDanmakuConfigIfNeeded();
  let shieldDraft = loadDanmakuConfig().shield.join("\n");
  function render() {
    page.innerHTML = "";
    const banner = settingsOfflineBanner(() => retrySettings(() => render()));
    if (banner) page.append(banner);
    page.append(settingsIntro("弹幕来源、显示、时间校准、样式与屏蔽规则。Web 版仅支持弹弹play 弹幕源。"));
    let cfg = loadDanmakuConfig();
    let prefs = loadPlayerPrefs();
    const setCfg = (patch, msg) => { cfg = saveDanmakuConfig(patch); if (msg) toast(msg); };
    const setPref = (patch, msg) => { prefs = savePlayerPrefs(patch); if (msg) toast(msg); };
    // 弹幕来源
    const chOptions = [{ value: 0, label: "不转换" }, { value: 1, label: "繁 → 简" }, { value: 2, label: "简 → 繁" }];
    page.append(section({
      title: "弹幕来源",
      rows: [
        splitRow(tile({ icon: "subtitles", title: "弹幕来源", desc: "Web 版仅支持弹弹play；多源过滤、海量弹幕与去重暂不适用", trailing: el("span", { class: "tile-value" }, "弹弹play") })),
        splitRow(el("div", { class: "slider-tile choice-tile", "data-setting": "danmakuChConvert" },
          el("div", { class: "slider-head" }, el("span", { class: "slider-label" }, "简繁转换"), el("span", { class: "c-variant t-body-small" }, "服务端转换")),
          choiceChips(chOptions, Number(settingValue("danmakuChConvert")) || 0, async (v) => {
            try { await putServerSettings({ danmakuChConvert: v }); toast("简繁转换已保存"); render(); }
            catch (e) { toast("保存失败：" + e.message); render(); }
          }, { setting: "danmakuChConvert" }))),
      ],
    }));
    // 弹幕显示
    page.append(section({
      title: "弹幕显示",
      rows: [
        splitRow(switchTile({ icon: "subtitles", title: "默认开启弹幕", desc: "进入播放页时自动显示弹幕", checked: cfg.enabled, attrs: { "data-setting": "danmakuEnabled" }, onChange: (v) => setCfg({ enabled: v }) })),
        splitRow(sliderTile({ label: "显示区域", min: 0.1, max: 1, step: 0.05, value: cfg.area, format: (v) => Math.round(v * 100) + "%", onInput: (v) => setCfg({ area: v }) })),
        splitRow(sliderTile({ label: "停留时间", min: 2, max: 16, step: 0.5, value: cfg.duration, format: (v) => v + " 秒", onInput: (v) => setCfg({ duration: v }) })),
        splitRow(sliderTile({ label: "行间距", min: 0, max: 3, step: 0.1, value: cfg.lineHeight, format: (v) => v.toFixed(1), onInput: (v) => setCfg({ lineHeight: v }) })),
        splitRow(switchTile({ icon: "speed", title: "跟随倍速", desc: "弹幕移动速度随播放倍速变化", checked: cfg.followSpeed, onChange: (v) => setCfg({ followSpeed: v }) })),
        splitRow(switchTile({ icon: "subtitles", title: "滚动弹幕", desc: "显示从右向左滚动的弹幕", checked: cfg.showScroll, onChange: (v) => setCfg({ showScroll: v }) })),
        splitRow(switchTile({ icon: "arrow_upward", title: "顶部弹幕", desc: "显示固定在顶部的弹幕", checked: cfg.showTop, onChange: (v) => setCfg({ showTop: v }) })),
        splitRow(switchTile({ icon: "arrow_forward", title: "底部弹幕", desc: "显示固定在底部的弹幕", checked: cfg.showBottom, onChange: (v) => setCfg({ showBottom: v }) })),
        splitRow(switchTile({ icon: "pause", title: "编辑弹幕时暂停", desc: "打开弹幕输入框或编辑弹幕时自动暂停播放", checked: !!prefs.pauseOnDanmakuEdit, attrs: { "data-setting": "pauseOnDanmakuEdit" }, onChange: (v) => setPref({ pauseOnDanmakuEdit: v }) })),
      ],
    }));
    // 弹幕时间校准（-180..180 整数秒；正=延后，负=提前；与 player.js / 上游语义一致）
    page.append(section({
      title: "弹幕时间校准",
      desc: "弹幕出现太早就延后，太晚就提前。",
      body: buildDanmakuCalibrationCard(cfg.timeOffset, (next) => {
        cfg = saveDanmakuConfig({ timeOffset: next });
      }),
      foot: "不同片源剪辑、OP/ED 或广告过滤会改变视频时间轴，可能产生固定偏移；自动匹配错误可在播放页切换弹幕源。",
    }));
    // 弹幕样式
    page.append(section({
      title: "弹幕样式",
      rows: [
        splitRow(switchTile({ icon: "edit", title: "弹幕描边", desc: "为弹幕文字添加描边以提升可读性", checked: cfg.border, onChange: (v) => setCfg({ border: v }) })),
        splitRow(sliderTile({ label: "描边粗细", min: 0.5, max: 4, step: 0.5, value: cfg.borderSize, format: (v) => v.toFixed(1), onInput: (v) => setCfg({ borderSize: v }) })),
        splitRow(switchTile({ icon: "palette", title: "彩色弹幕", desc: "关闭后非本地回显弹幕统一显示为白色", checked: cfg.color, onChange: (v) => setCfg({ color: v }) })),
        splitRow(sliderTile({ label: "字体大小", min: 10, max: 48, step: 1, value: cfg.fontSize, format: (v) => Math.round(v) + " px", onInput: (v) => setCfg({ fontSize: v }) })),
        splitRow(sliderTile({ label: "字体字重", min: 1, max: 9, step: 1, value: cfg.fontWeight, format: (v) => v + "（" + (v * 100) + "）", onInput: (v) => setCfg({ fontWeight: v }) })),
        splitRow(sliderTile({ label: "不透明度", min: 0.1, max: 1, step: 0.05, value: cfg.opacity, format: (v) => Math.round(v * 100) + "%", onInput: (v) => setCfg({ opacity: v }) })),
      ],
    }));
    // 弹幕屏蔽（textarea：每行一个关键词或 /regex/）
    const ta = el("textarea", { class: "text-field shield-editor", rows: "5", placeholder: "每行一个关键词，或使用 /正则/ 匹配，例如：\n剧透\n/^广告/" });
    ta.value = shieldDraft;
    const hint = el("div", { class: "field-hint" }, "");
    hint.style.color = "var(--on-surface-variant)";
    hint.textContent = "每行一条；以 / 开头结尾的条目按正则表达式匹配，其余按关键词包含匹配。";
    const validateShield = (text) => {
      const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
      for (const line of lines) {
        if (line.length >= 2 && line.startsWith("/") && line.endsWith("/")) {
          try { new RegExp(line.slice(1, -1)); }
          catch (e) { return { error: "正则表达式无效：" + line + "（" + e.message + "）", lines: null }; }
        }
      }
      return { error: "", lines };
    };
    const saveShieldBtn = button("保存屏蔽规则", { variant: "filled", icon: "done", small: true });
    saveShieldBtn.addEventListener("click", () => {
      const v = validateShield(ta.value);
      if (v.error) {
        hint.style.color = "var(--error)";
        hint.textContent = v.error;
        toast("屏蔽规则格式有误");
        return;
      }
      cfg = saveDanmakuConfig({ shield: v.lines });
      shieldDraft = v.lines.join("\n");
      ta.value = shieldDraft;
      hint.style.color = "var(--on-surface-variant)";
      hint.textContent = v.lines.length ? "已保存 " + v.lines.length + " 条屏蔽规则" : "已清空屏蔽规则";
      toast("屏蔽规则已保存");
    });
    const resetShieldBtn = button("重置", { variant: "text", small: true, onclick: () => {
      ta.value = cfg.shield.join("\n");
      shieldDraft = ta.value;
      hint.style.color = "var(--on-surface-variant)";
      hint.textContent = "已还原为上次保存的屏蔽规则";
    } });
    page.append(section({
      title: "弹幕屏蔽",
      desc: "命中关键词或正则的弹幕将被隐藏；每行一条，/regex/ 表示正则。",
      body: el("div", { class: "shield-editor-wrap" }, ta, hint,
        el("div", { class: "shield-actions" }, resetShieldBtn, saveShieldBtn)),
    }));
    // 恢复默认
    page.append(section({
      title: "恢复默认",
      rows: [splitRow(tile({ icon: "refresh", title: "恢复默认弹幕设置", desc: "重置显示、时间校准、样式与屏蔽规则；编辑时暂停恢复为当前设备默认值", chevron: true, onclick: confirmResetDanmaku }))],
    }));
    page.append(settingsFootNote("Web 版仅支持弹弹play 弹幕源；海量弹幕、去重与多源过滤不适用；发送弹幕为本地回显，不会上传到服务器。"));
  }
  function confirmResetDanmaku() {
    confirmSheet({
      title: "恢复默认弹幕设置？",
      desc: "弹幕显示、时间校准、样式与屏蔽规则将恢复默认值（时间校准归零、已保存的屏蔽规则会被清空）。",
      confirmLabel: "恢复默认", icon: "refresh",
      onConfirm: () => {
        resetDanmakuConfigToDefaults();
        const prefs = savePlayerPrefs({ pauseOnDanmakuEdit: isTouchPrimaryDevice() });
        shieldDraft = "";
        toast("已恢复默认弹幕设置");
        render();
      },
    });
  }
  render();
  refreshServerSettingsOnEnter(render);
}

// ---------- 操作设置（快捷键） ----------
async function renderSettingsKeyboard() {
  const page = settingsScaffold("操作设置", { activePath: "/settings/keyboard" });
  let shortcuts = loadShortcuts();
  let listening = null; // { actionId, index }，index === keys.length 表示新增
  let keyHandler = null;
  let pointerHandler = null;

  function stopListening() {
    if (keyHandler) { window.removeEventListener("keydown", keyHandler, true); keyHandler = null; }
    if (pointerHandler) { document.removeEventListener("pointerdown", pointerHandler, true); pointerHandler = null; }
    listening = null;
  }
  function cancelListening() {
    if (!listening) return;
    stopListening();
    render();
  }
  registerPageCleanup(stopListening);

  function startListening(actionId, index) {
    stopListening();
    listening = { actionId, index };
    render();
    keyHandler = (ev) => {
      if (!listening) return;
      const modifier = isModifierOnlyKey(ev.key);
      ev.preventDefault();
      ev.stopPropagation();
      if (modifier || ev.repeat) return;
      const key = normalizeShortcutKey(ev.key);
      if (!key) return;
      const action = listening.actionId;
      const idx = listening.index;
      // 冲突检测：其他操作或其他键位已占用则 toast 且不保存
      for (const a of SHORTCUT_ACTIONS) {
        const keys = shortcuts[a.id] || [];
        for (let i = 0; i < keys.length; i++) {
          if (a.id === action && i === idx) continue;
          if (keys[i] === key) {
            toast("按键已被【" + a.label + "】占用，请重新输入");
            return;
          }
        }
      }
      const nextKeys = (shortcuts[action] || []).slice();
      if (idx >= nextKeys.length) nextKeys.push(key);
      else nextKeys[idx] = key;
      shortcuts[action] = nextKeys;
      saveShortcuts(shortcuts);
      stopListening();
      render();
      toast("已绑定「" + keyLabelSafe(key) + "」→ " + SHORTCUT_NAMES[action]);
    };
    window.addEventListener("keydown", keyHandler, true);
    pointerHandler = (ev) => {
      if (!listening) return;
      const target = ev.target;
      if (target && target.closest && target.closest(".shortcut-row")) return;
      // 可交互元素交给各自 click 处理（如恢复默认、返回）；点击空白处才取消监听
      if (target && target.closest && target.closest("button, a, input, textarea, select, label, .tile, .chip")) return;
      cancelListening();
    };
    document.addEventListener("pointerdown", pointerHandler, true);
  }
  function keyLabelSafe(k) { return shortcutKeyLabel(k); }
  function removeKey(actionId, index) {
    if (listening) stopListening();
    const keys = (shortcuts[actionId] || []).slice();
    keys.splice(index, 1);
    shortcuts[actionId] = keys;
    saveShortcuts(shortcuts);
    render();
    if (!keys.length) toast("已解除「" + SHORTCUT_NAMES[actionId] + "」的全部按键");
  }
  function confirmResetShortcuts() {
    if (listening) stopListening();
    confirmSheet({
      title: "恢复默认按键映射？",
      desc: "所有操作将恢复为默认键位，自定义绑定会被清除。",
      confirmLabel: "恢复默认", icon: "refresh",
      onConfirm: () => {
        const defaults = {};
        for (const a of SHORTCUT_ACTIONS) defaults[a.id] = a.default.slice();
        saveShortcuts(defaults);
        shortcuts = loadShortcuts();
        render();
        toast("已恢复默认按键映射");
      },
    });
  }
  function buildShortcutRow(action) {
    const keys = shortcuts[action.id] || [];
    const listeningHere = listening && listening.actionId === action.id;
    const caps = el("div", { class: "keycaps" });
    if (!keys.length && !listeningHere) caps.append(el("span", { class: "keycap-empty" }, "未绑定"));
    keys.forEach((k, i) => {
      const listeningThis = listeningHere && listening.index === i;
      caps.append(el("button", {
        class: "keycap sl" + (listeningThis ? " is-listening" : ""),
        type: "button",
        title: listeningThis ? "按下新按键，或点击取消" : "点击重绑（当前：" + shortcutKeyLabel(k) + "）",
        "data-action": action.id,
        "data-key-index": String(i),
        onclick: () => {
          if (listeningThis) { cancelListening(); return; }
          startListening(action.id, i);
        },
      }, listeningThis ? "按键…" : shortcutKeyLabel(k)));
      if (!listeningThis) {
        const del = el("button", {
          class: "keycap-del sl", type: "button",
          "aria-label": "删除按键 " + shortcutKeyLabel(k), title: "删除此按键",
          onclick: (ev) => { ev.stopPropagation(); removeKey(action.id, i); },
        });
        del.innerHTML = ICONS.close;
        caps.append(del);
      }
    });
    if (listeningHere && listening.index >= keys.length) {
      caps.append(el("button", { class: "keycap is-listening sl", type: "button", onclick: cancelListening }, "按键…"));
    }
    if (listeningHere) {
      caps.append(el("button", { class: "keycap-cancel sl", type: "button", onclick: cancelListening }, "取消"));
    } else {
      const add = el("button", { class: "keycap-add sl", type: "button", "aria-label": "添加按键", title: "添加按键", onclick: () => startListening(action.id, keys.length) });
      add.innerHTML = ICONS.add;
      caps.append(add);
    }
    return el("div", { class: "shortcut-row" },
      el("div", { class: "shortcut-info" },
        el("div", { class: "shortcut-label" }, action.label),
        el("div", { class: "shortcut-desc" }, action.desc)),
      caps);
  }
  function render() {
    page.innerHTML = "";
    const banner = settingsOfflineBanner(() => retrySettings(() => render()));
    if (banner) page.append(banner);
    page.append(settingsIntro("播放器快捷键仅在播放页生效；点击键位后按下新按键即可重绑，每个操作可绑定多个按键。不支持组合键。"));
    for (const group of SHORTCUT_GROUPS) {
      page.append(section({ title: group.title, rows: group.actions.map((a) => splitRow(buildShortcutRow(a))) }));
    }
    page.append(section({
      title: "恢复默认",
      rows: [splitRow(tile({ icon: "refresh", title: "恢复默认按键映射", desc: "恢复所有操作的上游默认键位", chevron: true, onclick: confirmResetShortcuts }))],
    }));
    page.append(settingsFootNote("快捷键在播放页生效；输入框聚焦或弹层打开时不会触发。Escape 在面板打开时优先关闭面板、全屏时退出全屏；长按快进键使用长按倍速。"));
  }
  render();
}

// ---------- 外观设置 ----------
async function renderSettingsTheme() {
  const page = settingsScaffold("外观设置", { activePath: "/settings/theme" });
  function render() {
    page.innerHTML = "";
    const banner = settingsOfflineBanner(() => retrySettings(() => render()));
    if (banner) page.append(banner);
    page.append(settingsIntro("深色模式、配色方案与字体。点选后立即保存并生效，配色由服务端生成配套的浅色 / 深色方案。"));
    const s = settingsSnapshot();
    const mode = THEME_MODES.includes(s.themeMode) ? s.themeMode : "system";
    const colorVal = normalizeThemeColorValue(s.themeColor);
    const oled = !!s.oledEnhance;
    const sysFont = !!s.useSystemFont;

    async function saveTheme(patch, msg) {
      try {
        await putServerSettings(patch);
        await loadTheme();
        render();
        if (msg) toast(msg);
      } catch (e) {
        toast("保存失败：" + e.message);
        render();
      }
    }
    // 深色模式
    const modeOptions = [
      { value: "system", label: "跟随系统", desc: "跟随设备外观自动切换", icon: "brightness_auto" },
      { value: "light", label: "浅色", desc: "始终使用浅色外观", icon: "light_mode" },
      { value: "dark", label: "深色", desc: "始终使用深色外观", icon: "dark_mode" },
    ];
    page.append(section({
      title: "深色模式",
      rows: modeOptions.map((m) => splitRow(tile({
        icon: m.icon, title: m.label, desc: m.desc,
        trailing: mode === m.value ? iconSvg("check_circle") : null,
        attrs: { "data-setting": "themeMode", "data-value": m.value },
        onclick: () => { if (mode !== m.value) saveTheme({ themeMode: m.value }, "深色模式已切换为「" + m.label + "」"); },
      }))),
    }));
    // 配色方案
    const swatches = el("div", { class: "theme-swatches" });
    for (const p of THEME_COLOR_PRESETS) {
      const sel = colorVal === p.value;
      const sw = el("button", {
        class: "theme-swatch sl" + (sel ? " is-selected" : "") + (isLightHex(p.color) ? " is-light" : ""),
        type: "button", "aria-label": "配色：" + p.label, "aria-pressed": String(sel),
        "data-setting": "themeColor", "data-value": p.value,
      });
      const dot = el("span", { class: "swatch-dot", style: "background:" + p.color });
      if (sel) dot.innerHTML = ICONS.done;
      sw.append(dot, el("span", { class: "swatch-label" }, p.label));
      sw.addEventListener("click", () => { if (!sel) saveTheme({ themeColor: p.value }, "配色已切换为「" + p.label + "」"); });
      swatches.append(sw);
    }
    const customNote = colorVal === "custom"
      ? el("div", { class: "theme-custom-note" }, "当前使用自定义配色（" + (s.themeColor || "") + "）；选择下方色块可切换为预设配色。")
      : null;
    page.append(section({
      title: "配色方案",
      desc: "选择主题种子色，服务端据此生成整套浅色 / 深色配色",
      body: el("div", { class: "theme-swatches-wrap" }, swatches, customNote),
    }));
    // 字体与显示
    page.append(section({
      title: "字体与显示",
      rows: [
        splitRow(switchTile({ icon: "dark_mode", title: "OLED 优化", desc: "深色模式下使用纯黑背景，适合 OLED 屏幕", checked: oled, attrs: { "data-setting": "oledEnhance" }, onChange: (v) => saveTheme({ oledEnhance: v }, v ? "已开启 OLED 优化" : "已关闭 OLED 优化") })),
        splitRow(switchTile({ icon: "font_download", title: "使用系统字体", desc: "关闭后使用内置 MiSans 字体；开启后使用设备系统字体", checked: sysFont, attrs: { "data-setting": "useSystemFont" }, onChange: (v) => saveTheme({ useSystemFont: v }, v ? "已切换为系统字体" : "已切换为 MiSans 字体") })),
      ],
    }));
    page.append(settingsFootNote("动态配色、系统标题栏、屏幕帧率等桌面端能力不适用于 Web 版。"));
  }
  render();
  refreshServerSettingsOnEnter(render);
}

// ---------- 界面设置 ----------
async function renderSettingsInterface() {
  const page = settingsScaffold("界面设置", { activePath: "/settings/interface" });
  function render() {
    page.innerHTML = "";
    const banner = settingsOfflineBanner(() => retrySettings(() => render()));
    if (banner) page.append(banner);
    page.append(settingsIntro("启动页、追番默认布局与评分显示。点选后立即保存并生效。"));
    const s = settingsSnapshot();
    const startup = startupTab();
    const layout = defaultCollectLayoutSetting();
    const showRating = s.showRating !== false;
    async function save(patch, msg) {
      try { await putServerSettings(patch); render(); if (msg) toast(msg); }
      catch (e) { toast("保存失败：" + e.message); render(); }
    }
    const startupOptions = [
      { value: "popular", label: "推荐", desc: "打开应用时显示热门番组", icon: "home" },
      { value: "timeline", label: "时间表", desc: "打开应用时显示当季放送时间表", icon: "timeline" },
      { value: "collect", label: "追番", desc: "打开应用时显示收藏的番剧", icon: "favorite" },
      { value: "my", label: "我的", desc: "打开应用时显示个人中心", icon: "settings" },
    ];
    page.append(section({
      title: "启动",
      desc: "进入首页且未指定标签页时默认显示的页面",
      rows: startupOptions.map((o) => splitRow(tile({
        icon: o.icon, title: o.label, desc: o.desc,
        trailing: startup === o.value ? iconSvg("check_circle") : null,
        attrs: { "data-setting": "defaultStartupPage", "data-value": o.value },
        onclick: () => { if (startup !== o.value) save({ defaultStartupPage: o.value }, "默认启动页已设为「" + o.label + "」"); },
      }))),
    }));
    const layoutOptions = [
      { value: "list", label: "列表", desc: "每行显示一部番剧与状态", icon: "view_list" },
      { value: "grid", label: "卡片", desc: "以海报网格展示收藏", icon: "grid_view" },
    ];
    page.append(section({
      title: "追番默认布局",
      desc: "进入追番页时使用的初始布局；页内切换仅对本次会话生效",
      rows: layoutOptions.map((o) => splitRow(tile({
        icon: o.icon, title: o.label, desc: o.desc,
        trailing: layout === o.value ? iconSvg("check_circle") : null,
        attrs: { "data-setting": "defaultCollectLayout", "data-value": o.value },
        onclick: () => { if (layout !== o.value) save({ defaultCollectLayout: o.value }, "追番默认布局已设为「" + o.label + "」"); },
      }))),
    }));
    page.append(section({
      title: "展示信息",
      rows: [
        splitRow(switchTile({ icon: "star", title: "显示评分", desc: "关闭后首页、时间表、搜索、追番与详情页不显示评分", checked: showRating, attrs: { "data-setting": "showRating" }, onChange: (v) => save({ showRating: v }, v ? "已显示评分" : "已隐藏评分") })),
      ],
    }));
    page.append(settingsFootNote("桌面端的窗口行为、侧边栏与导航栏样式等设置不适用于 Web 版。"));
  }
  render();
  refreshServerSettingsOnEnter(render);
}

// ---------- 同步设置 ----------
async function renderSettingsSync() {
  const page = settingsScaffold("同步设置", { activePath: "/settings/sync" });
  function render() {
    page.innerHTML = "";
    const banner = settingsOfflineBanner(() => retrySettings(() => render()));
    if (banner) page.append(banner);
    page.append(settingsIntro("Web 端将追番状态推送到 Bangumi 账号；拉取由桌面版同步完成；WebDAV 同步不适用。"));
    const s = settingsSnapshot();
    const enabled = !!s.bangumiSyncEnable;
    const configured = !!s.bangumiTokenConfigured;
    page.append(section({
      title: "Bangumi 账号同步",
      rows: [
        splitRow(switchTile({ icon: "sync", title: "启用 Bangumi 同步", desc: "收藏状态变更时同步到 Bangumi 账号", checked: enabled, attrs: { "data-setting": "bangumiSyncEnable" }, onChange: async (v) => {
          try { await putServerSettings({ bangumiSyncEnable: v }); toast(v ? "已开启 Bangumi 同步" : "已关闭 Bangumi 同步"); render(); }
          catch (e) { toast("保存失败：" + e.message); render(); }
        } })),
      ],
    }));
    const input = el("input", { class: "text-field", type: "password", autocomplete: "new-password", spellcheck: "false", placeholder: configured ? "已配置（留空则不修改）" : "输入 Bangumi Access Token" });
    const hint = el("div", { class: "field-hint" }, "");
    hint.style.color = "var(--on-surface-variant)";
    hint.textContent = configured ? "Token 已配置，输入新 Token 并保存可替换。" : "Token 只保存在服务器，不会回显。";
    const saveBtn = button("保存 Token", { variant: "filled", icon: "done", small: true });
    const clearBtn = button("清除 Token", { variant: "text", icon: "delete_outline", small: true, cls: "is-danger" });
    clearBtn.disabled = !configured;
    saveBtn.addEventListener("click", async () => {
      const token = input.value.trim();
      if (!token) {
        hint.style.color = "var(--error)";
        hint.textContent = "请输入 Access Token";
        try { input.focus(); } catch (_) {}
        return;
      }
      saveBtn.disabled = true;
      try {
        await putServerSettings({ bangumiAccessToken: token });
        toast("Access Token 已保存");
        render();
      } catch (e) {
        saveBtn.disabled = false;
        hint.style.color = "var(--error)";
        hint.textContent = "保存失败：" + e.message;
      }
    });
    clearBtn.addEventListener("click", () => {
      confirmSheet({
        title: "清除 Access Token？",
        desc: "清除后 Web 端将无法向 Bangumi 账号同步追番状态。",
        confirmLabel: "清除", icon: "delete_outline", danger: true,
        onConfirm: async () => {
          try { await putServerSettings({ bangumiAccessToken: "" }); toast("Access Token 已清除"); render(); }
          catch (e) { toast("清除失败：" + e.message); }
        },
      });
    });
    input.addEventListener("keydown", (ev) => { if (ev.key === "Enter") { ev.preventDefault(); saveBtn.click(); } });
    page.append(section({
      title: "Access Token",
      desc: "用于访问 Bangumi API 的个人令牌。Token 只保存在服务器，接口不会返回明文；已配置时留空表示保持不变。",
      body: el("div", { class: "token-card" },
        el("div", { class: "token-status" + (configured ? " is-ok" : "") },
          iconSvg(configured ? "check_circle" : "info_outline"),
          el("span", {}, configured ? "已配置 Access Token" : "尚未配置 Access Token")),
        input, hint,
        el("div", { class: "token-actions" }, clearBtn, saveBtn)),
    }));
    page.append(section({
      title: "说明",
      body: el("div", { class: "info-list" },
        el("div", { class: "info-item" }, iconSvg("sync"), el("span", {}, "Web 端负责将追番状态推送到 Bangumi 账号；从 Bangumi 拉取收藏由桌面版同步完成。")),
        el("div", { class: "info-item" }, iconSvg("cloud_off"), el("span", {}, "WebDAV 同步与多设备同步不适用于 Web 版。")),
        el("div", { class: "info-item" }, iconSvg("lock"), el("span", {}, "Access Token 保存在服务器设置中，不会通过接口返回。"))),
    }));
  }
  render();
  refreshServerSettingsOnEnter(render);
}

// ---------- 网络设置 ----------
function openProxyUrlSheet(current, onSaved) {
  openSheet({ title: "代理地址", desc: "格式：http://host:port 或 host:port；留空表示不使用代理。", compact: true }, (body, close) => {
    const input = el("input", { class: "text-field", type: "url", placeholder: "http://127.0.0.1:7890", autocomplete: "off", spellcheck: "false" });
    input.value = current || "";
    const hint = el("div", { class: "field-hint" }, "");
    hint.style.color = "var(--on-surface-variant)";
    hint.textContent = "仅支持 HTTP 代理，仅作用于服务端请求（视频源检索、Bangumi 数据等）。";
    const save = button("保存", { variant: "filled", icon: "done" });
    save.addEventListener("click", async () => {
      const value = input.value.trim();
      if (value && !isValidProxyUrl(value)) {
        hint.style.color = "var(--error)";
        hint.textContent = "格式不正确：请填写 http://host:port 或 host:port";
        return;
      }
      save.disabled = true;
      try {
        await putServerSettings({ proxyUrl: value });
        close();
        toast(value ? "代理地址已保存" : "已清空代理地址");
        if (onSaved) onSaved(value);
      } catch (e) {
        save.disabled = false;
        hint.style.color = "var(--error)";
        hint.textContent = "保存失败：" + e.message;
      }
    });
    input.addEventListener("keydown", (ev) => { if (ev.key === "Enter") { ev.preventDefault(); save.click(); } });
    body.append(input, hint, el("div", { class: "sheet-actions", style: "border:none;padding:16px 0 0" },
      button("取消", { variant: "text", onclick: close }), save));
    setTimeout(() => { try { input.focus(); } catch (_) {} }, 30);
  });
}
async function renderSettingsNetwork() {
  const page = settingsScaffold("网络设置", { activePath: "/settings/network" });
  function render() {
    page.innerHTML = "";
    const banner = settingsOfflineBanner(() => retrySettings(() => render()));
    if (banner) page.append(banner);
    page.append(settingsIntro("访问加速、规则仓库镜像与 HTTP 代理。图片镜像仅保存在当前浏览器。"));
    const s = settingsSnapshot();
    const mirror = s.rulesMirror || (s.enableGitProxy ? "gitcode" : "direct");
    const repo = s.ruleRepositoryUrl || "";
    const proxyUrl = s.proxyUrl || "";
    async function save(patch, msg) {
      try { await putServerSettings(patch); render(); if (msg) toast(msg); }
      catch (e) { toast("保存失败：" + e.message); render(); }
    }
    page.append(section({
      title: "访问加速",
      rows: [
        splitRow(switchTile({ icon: "open_in_browser", title: "Bangumi 镜像", desc: "通过镜像服务器获取番剧数据（跟随桌面版，改动后独立生效）", checked: !!s.enableBangumiProxy, attrs: { "data-setting": "enableBangumiProxy" }, onChange: (v) => save({ enableBangumiProxy: v }, v ? "已开启 Bangumi 镜像" : "已关闭 Bangumi 镜像") })),
        splitRow(tile({ icon: "extension", title: "规则仓库镜像", desc: "当前：" + ruleMirrorLabel(mirror), chevron: true, attrs: { "data-setting": "rulesMirror" }, onclick: () => openRuleMirrorPicker(mirror, async (key) => {
          try { await putServerSettings({ rulesMirror: key }); toast("规则仓库镜像已切换为 " + ruleMirrorLabel(key)); render(); }
          catch (e) { toast("设置失败：" + e.message); }
        }) })),
        splitRow(tile({ icon: "link", title: "规则仓库地址", desc: repo || "官方规则仓库（默认）", chevron: true, attrs: { "data-setting": "ruleRepositoryUrl" }, onclick: () => openRuleRepositorySheet(repo, () => render()) })),
        splitRow(switchTile({ icon: "label", title: "图片镜像", desc: "封面与头像经 wsrv.nl 转发，绕过 lain.bgm.tv 的 DNS 污染（仅本浏览器）", checked: APP_SETTINGS.imageMirror, attrs: { "data-setting": "webImageMirror" }, onChange: (v) => { setImageMirror(v); toast(v ? "新加载的图片将走镜像" : "新加载的图片将直连 bgm.tv"); } })),
      ],
    }));
    page.append(section({
      title: "HTTP 代理",
      desc: "代理地址支持 http://host:port 或 host:port；仅作用于服务端请求",
      rows: [
        splitRow(switchTile({ icon: "tune", title: "HTTP 代理", desc: "视频源检索经本机代理访问（直连资源站不稳定时开启）", checked: !!s.proxyEnable, attrs: { "data-setting": "proxyEnable" }, onChange: (v) => save({ proxyEnable: v }, v ? "已开启 HTTP 代理" : "已关闭 HTTP 代理") })),
        splitRow(tile({ icon: "link", title: "代理地址", desc: proxyUrl || "未配置", chevron: true, attrs: { "data-setting": "proxyUrl" }, onclick: () => openProxyUrlSheet(proxyUrl, () => render()) })),
      ],
    }));
    page.append(settingsFootNote("修改镜像、代理与规则仓库后，后续请求立即使用新配置；图片镜像仅影响当前浏览器新加载的图片。"));
  }
  render();
  refreshServerSettingsOnEnter(render);
}

// ---------- 存储与日志 ----------
async function renderSettingsStorage() {
  const page = settingsScaffold("存储与日志", { activePath: "/settings/storage" });
  let logs = null;
  let logsError = "";
  let logsLoading = false;
  const logsBody = el("div", { class: "logs-body" });
  const logCount = el("span", { class: "logs-count" });
  const refreshBtn = iconBtn("refresh", { label: "刷新日志", cls: "is-tonal", onclick: () => loadLogs(true) });
  const copyBtn = iconBtn("content_copy", { label: "复制日志", cls: "is-tonal", onclick: copyLogs });
  const clearLogBtn = iconBtn("delete_sweep", { label: "清空日志", cls: "is-tonal", onclick: confirmClearLogs });
  copyBtn.disabled = true;
  clearLogBtn.disabled = true;

  function renderLogs() {
    logsBody.innerHTML = "";
    logCount.textContent = logs ? "最近 " + logs.length + " 条" : "";
    copyBtn.disabled = !logs || !logs.length;
    clearLogBtn.disabled = !logs || !logs.length;
    if (logsLoading && !logs) { logsBody.append(loadingNode("正在加载日志", "medium")); return; }
    if (logsError && !logs) {
      logsBody.append(errorState({ title: "日志加载失败", message: logsError, compact: true, onRetry: () => loadLogs(true) }));
      return;
    }
    if (!logs || !logs.length) {
      logsBody.append(emptyState({ icon: "description", title: "暂无日志", message: "服务器运行日志会显示在这里，最多保留最近 200 条。", compact: true }));
      return;
    }
    const list = el("div", { class: "log-list" });
    for (const raw of logs) {
      const text = String(raw == null ? "" : raw);
      const cls = /\bERROR\b/.test(text) ? " is-error" : /\bWARN\b/.test(text) ? " is-warn" : "";
      list.append(el("div", { class: "log-line" + cls }, text));
    }
    logsBody.append(list);
  }
  async function loadLogs(manual) {
    logsLoading = true;
    logsError = "";
    if (manual) refreshBtn.disabled = true;
    renderLogs();
    try {
      const data = await fetchJson("/api/logs");
      logs = Array.isArray(data.items) ? data.items.map((x) => String(x == null ? "" : x)) : [];
    } catch (e) {
      logsError = e.message;
      if (manual) toast("日志加载失败：" + e.message);
    }
    logsLoading = false;
    refreshBtn.disabled = false;
    renderLogs();
  }
  async function copyLogs() {
    if (!logs || !logs.length) return;
    const ok = await copyTextToClipboard(logs.join("\n"));
    toast(ok ? "日志已复制到剪贴板" : "复制失败，请手动选择复制");
  }
  function confirmClearLogs() {
    if (!logs || !logs.length) { toast("暂无日志可清空"); return; }
    confirmSheet({
      title: "清空服务器日志？",
      desc: "将清空服务器内存日志与日志文件；清空后新的请求日志会继续记录。此操作不可撤销。",
      confirmLabel: "清空", icon: "delete_sweep", danger: true,
      onConfirm: async () => {
        try {
          const res = await fetch("/api/logs", { method: "DELETE" });
          if (!res.ok) throw new Error("HTTP " + res.status);
          logs = [];
          logsError = "";
          renderLogs();
          toast("日志已清空");
        } catch (e) { toast("清空失败：" + e.message); }
      },
    });
  }
  function confirmClearLocalCache() {
    confirmSheet({
      title: "清除本地缓存？",
      desc: "将清除当前浏览器保存的偏好、搜索历史与弹幕检索历史；服务端设置、收藏与观看记录不受影响，图片缓存由浏览器管理。",
      confirmLabel: "清除", icon: "delete_sweep", danger: true,
      body: el("div", { class: "cache-key-list" }, ...CLEARABLE_LOCAL_KEYS.map((item) => el("div", { class: "cache-key-row" },
        el("code", {}, item.key), el("span", {}, item.label)))),
      onConfirm: () => {
        clearLocalCache();
        toast("已清除本地缓存");
      },
    });
  }

  page.append(settingsIntro("管理当前浏览器保存的本地偏好与服务端运行日志。"));
  page.append(section({
    title: "本地缓存",
    desc: "清除后不会影响服务端设置、收藏与观看记录；图片缓存由浏览器管理。",
    body: el("div", { class: "cache-card" },
      el("div", { class: "cache-desc" }, "将清除以下本地键保存的偏好与历史；deviceId 与服务端设置缓存保留，以免丢失观看记录与离线兜底。"),
      el("div", { class: "cache-keys" }, ...CLEARABLE_LOCAL_KEYS.map((item) => el("span", { class: "cache-key" }, item.key))),
      el("div", { class: "cache-actions" }, button("清除本地缓存", { variant: "filled", icon: "delete_sweep", cls: "btn-danger", onclick: confirmClearLocalCache }))),
  }));
  const logCard = el("div", { class: "log-card" },
    el("div", { class: "log-head" },
      el("div", { class: "log-title" }, iconSvg("description"), el("span", {}, "服务器日志"), logCount),
      el("div", { class: "log-actions" }, copyBtn, refreshBtn, clearLogBtn)),
    logsBody);
  page.append(section({
    title: "错误日志",
    desc: "展示服务器最近 200 条内存日志，可用于排查播放、规则与网络问题。",
    body: logCard,
    foot: "日志最多保留 200 条；清空后新的请求日志会继续记录。",
  }));
  page.append(settingsFootNote("图片缓存与浏览器 HTTP 缓存由浏览器自行管理，不在本页清理范围内。"));
  renderLogs();
  loadLogs(false);
}

// ---------- 关于 ----------
async function renderSettingsAbout() {
  const page = settingsScaffold("关于", { activePath: "/settings/about" });
  let info = null;
  let aboutFailed = false;
  const content = el("div", {});
  page.append(content);
  const DEFAULT_REPO = "https://github.com/kaecho/KazumiWeb";
  function render() {
    content.innerHTML = "";
    const version = info && info.version ? String(info.version) : "";
    const repo = (info && info.repository) || DEFAULT_REPO;
    const repoLink = el("a", { class: "about-link", href: repo, target: "_blank", rel: "noreferrer" }, repo);
    content.append(
      el("div", { class: "about-hero" },
        el("img", { class: "about-logo", src: "/assets/icon-192.png", alt: "KazumiWeb", loading: "lazy" }),
        el("div", { class: "about-hero-text" },
          el("div", { class: "about-name" }, "KazumiWeb"),
          el("div", { class: "about-version" }, version ? "版本 " + version : (aboutFailed ? "版本未知" : "版本获取中…")),
          el("div", { class: "about-tagline" }, "Kazumi 的局域网 Web 服务，与桌面版共享规则生态"),
          repoLink)),
      section({ title: "项目", rows: [
        splitRow(tile({ icon: "code", title: "项目地址", desc: repo, trailing: iconSvg("open_in_new"), attrs: { "data-about": "repository" }, onclick: () => window.open(repo, "_blank", "noopener") })),
        splitRow(tile({ icon: "bug_report", title: "问题反馈", desc: "报告问题或提出建议", trailing: iconSvg("open_in_new"), onclick: () => window.open("https://github.com/kaecho/KazumiWeb/issues", "_blank", "noopener") })),
        splitRow(tile({ icon: "link", title: "上游项目", desc: "Predidit/Kazumi · 0Chencc/KazumiWeb", trailing: iconSvg("open_in_new"), onclick: () => window.open("https://github.com/Predidit/Kazumi", "_blank", "noopener") })),
      ] }),
      section({ title: "规则更新", rows: [
        splitRow(tile({ icon: "extension", title: "规则管理", desc: "Web 版无应用内更新；规则与规则仓库请在规则管理中更新", chevron: true, onclick: () => go("/my/rules", { tab: "shop" }) })),
      ] }),
      section({ title: "开源许可", body: el("div", { class: "license-card" },
        el("div", { class: "license-title" }, "GPL-3.0 License"),
        el("div", { class: "license-desc" }, "本项目基于 Predidit/Kazumi 与 0Chencc/KazumiWeb 修改，遵循 GNU General Public License v3.0 开源；你可以自由使用、修改与分发，但需保留相同许可与版权声明。"),
        el("a", { class: "about-link", href: "https://www.gnu.org/licenses/gpl-3.0.html", target: "_blank", rel: "noreferrer" }, "查看 GPL-3.0 许可证全文")) }),
      settingsFootNote("KazumiWeb 是社区维护的 Web 版分支，与上游 Kazumi 桌面版共享规则生态；问题反馈请前往 fork 仓库。"));
  }
  render();
  try { info = await fetchJson("/api/about"); } catch (_) { aboutFailed = true; }
  render();
}

// ====== Dispatch ======
function dispatch() {
  // 路由切换时收掉挂在 body 上的 sheet / menu（浏览器后退不会经过它们的 close）。
  // 走 close() 而不是直接 remove()，否则 openSheet/openMenu 注册的全局监听会泄漏。
  document.querySelectorAll(".sheet-mask").forEach((n) => {
    if (typeof n.__close === "function") n.__close(); else n.remove();
  });
  document.querySelectorAll(".menu").forEach((n) => {
    if (typeof n.__close === "function") n.__close(); else n.remove();
  });
  document.querySelectorAll(".toast").forEach((n) => n.remove());
  runPageCleanups();
  // 离开播放页时释放播放器资源（player.js）：键盘/手势监听、hls.js、弹幕、进度上报
  if (typeof disposePlayerSession === "function") disposePlayerSession();
  document.documentElement.classList.remove("player-mode");

  let raw = location.hash;
  let parsed = parseRouteFromHash(raw || "#/home");
  if (!raw || raw === "#" || raw === "#/" || parsed.path === "/") {
    // 空 hash / #/ 规范化为启动页，并重置栈（不把 #/ 压栈）
    const target = startupHash();
    if (location.hash !== target) {
      try { history.replaceState(history.state, "", target); } catch (_) {}
    }
    navStack = [target];
    navIndex = 0;
    saveNavState();
    parsed = parseRouteFromHash(target);
  } else {
    syncNavStack(raw);
  }
  const { path, params } = parsed;
  if (path === "/home") return renderHome(params);
  if (path === "/search") return renderSearch(params);
  if (path === "/my/history") return renderMyHistory();
  if (path === "/my/rules") return renderMyRules(params && params.tab);
  if (path === "/bangumi") return renderBangumiDetail(params);
  if (path === "/episodes") return renderEpisodes(params);
  if (path === "/play") { if (typeof renderPlayer === "function") return renderPlayer(params); return; }
  if (path === "/settings") return renderSettingsHub();
  if (path === "/settings/player") return renderSettingsPlayer();
  if (path === "/settings/danmaku") return renderSettingsDanmaku();
  if (path === "/settings/keyboard") return renderSettingsKeyboard();
  if (path === "/settings/theme") return renderSettingsTheme();
  if (path === "/settings/interface") return renderSettingsInterface();
  if (path === "/settings/sync") return renderSettingsSync();
  if (path === "/settings/network") return renderSettingsNetwork();
  if (path === "/settings/storage") return renderSettingsStorage();
  if (path === "/settings/about") return renderSettingsAbout();
  // 未知路由：替换当前栈顶为启动页并渲染，避免 [旧路由, 首页] 造成返回循环
  const fallback = startupHash();
  try { history.replaceState(history.state, "", fallback); } catch (_) {}
  navStack = [fallback];
  navIndex = 0;
  saveNavState();
  return renderHome(parseRouteFromHash(fallback).params);
}

window.addEventListener("hashchange", dispatch);

// 启动顺序：并行拉主题与服务端设置（视觉不闪、启动页/评分/镜像就位），
// 迁移旧本地偏好后，等 DOMContentLoaded（player.js 是 app.js 之后的第二个 script，
// 必须等它执行完）再规范化初始 hash、初始化导航栈并 dispatch。
const _bootReady = Promise.all([loadTheme(), loadSettings()]).then(() => migrateLegacyClientPrefs());
function bootRoute() {
  const raw = location.hash;
  const parsed = parseRouteFromHash(raw || "#/home");
  const bareHome = !raw || raw === "#" || raw === "#/" || parsed.path === "/" || (parsed.path === "/home" && !parsed.params.tab);
  const target = bareHome ? startupHash() : raw;
  if (location.hash !== target) {
    try { history.replaceState(history.state, "", target); } catch (_) { location.hash = target; }
  }
  initNavStack(target);
  return dispatch();
}
const _boot = () => _bootReady.then(bootRoute, bootRoute);
if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", _boot, { once: true });
else _boot();
