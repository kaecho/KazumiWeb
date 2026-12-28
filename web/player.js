"use strict";

/* ============================================================================
 * KazumiWeb 播放页（Kazumi 官方播放页 1:1 复刻）
 *
 * 结构：
 *   - DanmakuLayer：Canvas 弹幕层（滚动/顶部/底部、屏蔽、时间校准、跟随倍速）
 *   - PlayerPage：播放页实例（video/hls/自绘控制层/手势/快捷键/HUD/侧栏/评论）
 *   - renderPlayer()：路由入口，挂载 PlayerPage
 *   - disposePlayerSession()：app.js dispatch() 统一调用的清理入口
 *
 * 说明：官方 Kazumi 的播放内核是 media_kit/libmpv；浏览器无法直接运行 libmpv，
 * 因此这里用 HTML5 <video> + hls.js 承载，界面/交互按官方播放页复刻。
 * 超分辨率、系统亮度、桌面 PiP 等原生能力在 Web 端降级或给出说明。
 * ========================================================================== */

// ====== 播放页补充图标（ICONS 由 app.js 定义） ======
const KP_DANMAKU_OFF_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path fill="currentColor" fill-rule="evenodd" d="m8.085 4.891-.999-1.499a1.008 1.008 0 0 1 1.679-1.118l1.709 2.566c.54-.008 1.045-.012 1.515-.012h.13c.345 0 .707.003 1.088.007l1.862-2.59a1.008 1.008 0 0 1 1.637 1.177l-1.049 1.46c.788.02 1.631.046 2.53.078 1.958.069 3.468 1.6 3.74 3.507.088.613.13 2.158.16 3.276l.001.027c.01.333.017.63.025.856a.987.987 0 0 1-1.974.069c-.008-.23-.016-.539-.025-.881v-.002c-.028-1.103-.066-2.541-.142-3.065-.143-1.004-.895-1.78-1.854-1.813a179.14 179.14 0 0 0-6.064-.131c-1.598 0-3.619.044-6.063.13a2.037 2.037 0 0 0-1.945 1.748c-.15 1.04-.225 2.341-.225 3.904 0 1.874.11 3.474.325 4.798.154.949.95 1.66 1.91 1.708a97.58 97.58 0 0 0 5.416.139.988.988 0 0 1 0 1.975 99.78 99.78 0 0 1-5.513-.141A4.012 4.012 0 0 1 2.197 17.7c-.236-1.446-.351-3.151-.351-5.116 0-1.64.08-3.035.245-4.184A4.013 4.013 0 0 1 5.92 4.96c.761-.027 1.483-.05 2.164-.069Zm4.436 4.707h-1.32v4.63h2.222v.848h-2.618v1.078h2.431a5.01 5.01 0 0 1 3.575-3.115V9.598h-1.276a8.59 8.59 0 0 0 .748-1.42l-1.089-.384a14.232 14.232 0 0 1-.814 1.804h-1.518l.693-.308a8.862 8.862 0 0 0-.814-1.408l-1.045.352c.297.396.572.847.825 1.364Zm-4.18 3.564.154-1.485h1.98V8.289h-3.2v.979h2.067v1.43H7.483l-.308 3.454h2.277c0 1.166-.044 1.925-.12 2.277-.078.352-.386.528-.936.528-.308 0-.616-.022-.902-.055l.297 1.067.062.004c.285.02.551.04.818.04 1.001-.066 1.562-.418 1.694-1.056.11-.638.176-1.903.176-3.795h-2.2Zm7.458.11v-.858h-1.254v.858H15.8Zm-2.376-.858v.858h-1.199v-.858h1.2Zm-1.199-.946h1.2v-.902h-1.2v.902Zm2.321 0v-.902H15.8v.902h-1.254Zm3.517 10.594a4 4 0 1 0 0-8 4 4 0 0 0 0 8Zm-.002-1.502a2.5 2.5 0 0 1-2.217-3.657l3.326 3.398a2.49 2.49 0 0 1-1.109.259Zm2.5-2.5c0 .42-.103.815-.286 1.162l-3.328-3.401a2.5 2.5 0 0 1 3.614 2.239Z" clip-rule="evenodd"/></svg>';

const KP_DANMAKU_ON_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path fill="currentColor" fill-rule="evenodd" d="M11.989 4.828c-.47 0-.975.004-1.515.012l-1.71-2.566a1.008 1.008 0 0 0-1.678 1.118l.999 1.5c-.681.018-1.403.04-2.164.068a4.013 4.013 0 0 0-3.83 3.44c-.165 1.15-.245 2.545-.245 4.185 0 1.965.115 3.67.35 5.116a4.012 4.012 0 0 0 3.763 3.363l.906.046c1.205.063 1.808.095 3.607.095a.988.988 0 0 0 0-1.975c-1.758 0-2.339-.03-3.501-.092l-.915-.047a2.037 2.037 0 0 1-1.91-1.708c-.216-1.324-.325-2.924-.325-4.798 0-1.563.076-2.864.225-3.904.14-.977.96-1.713 1.945-1.747 2.444-.087 4.465-.13 6.063-.131 1.598 0 3.62.044 6.064.13.96.034 1.71.81 1.855 1.814.075.524.113 1.962.141 3.065v.002c.01.342.017.65.025.88a.987.987 0 1 0 1.974-.068c-.008-.226-.016-.523-.025-.856v-.027c-.03-1.118-.073-2.663-.16-3.276-.273-1.906-1.783-3.438-3.74-3.507-.9-.032-1.743-.058-2.531-.078l1.05-1.46a1.008 1.008 0 0 0-1.638-1.177l-1.862 2.59c-.38-.004-.744-.007-1.088-.007h-.13Zm.521 4.775h-1.32v4.631h2.222v.847h-2.618v1.078h2.618l.003.678c.36.026.714.163 1.01.407h.11v-1.085h2.694v-1.078h-2.695v-.847H16.8v-4.63h-1.276a8.59 8.59 0 0 0 .748-1.42L15.183 7.8a14.232 14.232 0 0 1-.814 1.804h-1.518l.693-.308a8.862 8.862 0 0 0-.814-1.408l-1.045.352c.297.396.572.847.825 1.364Zm-4.18 3.564.154-1.485h1.98V8.294h-3.2v.98H9.33v1.43H7.472l-.308 3.453h2.277c0 1.166-.044 1.925-.12 2.277-.078.352-.386.528-.936.528-.308 0-.616-.022-.902-.055l.297 1.067.062.005c.285.02.551.04.818.04 1.001-.067 1.562-.419 1.694-1.057.11-.638.176-1.903.176-3.795h-2.2Zm7.458.11v-.858h-1.254v.858h1.254Zm-2.376-.858v.858h-1.199v-.858h1.2Zm-1.199-.946h1.2v-.902h-1.2v.902Zm2.321 0v-.902h1.254v.902h-1.254Z" clip-rule="evenodd"/><path fill="#BCF0B4" fill-rule="evenodd" d="M22.846 14.627a1 1 0 0 0-1.412.075l-5.091 5.703-2.216-2.275-.097-.086-.008-.005a1 1 0 0 0-1.322 1.493l2.963 3.041.093.083.007.005a1 1 0 0 0 1.354-.124l5.81-6.505.08-.102.005-.008a1 1 0 0 0-.166-1.295Z" clip-rule="evenodd"/></svg>';

const KP_DANMAKU_SETTING_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path fill="currentColor" fill-rule="evenodd" d="m15.645 4.881 1.06-1.473a.998.998 0 1 0-1.622-1.166L13.22 4.835a110.67 110.67 0 0 0-1.1-.007h-.131c-.47 0-.975.004-1.515.012L8.783 2.3A.998.998 0 0 0 7.12 3.408l.988 1.484c-.688.019-1.418.042-2.188.069a4.013 4.013 0 0 0-3.83 3.44c-.165 1.15-.245 2.545-.245 4.185 0 1.965.115 3.67.35 5.116a4.012 4.012 0 0 0 3.763 3.363 99.78 99.78 0 0 0 5.513.141.988.988 0 0 0 0-1.975 97.58 97.58 0 0 1-5.416-.139 2.037 2.037 0 0 1-1.91-1.708c-.216-1.324-.325-2.924-.325-4.798 0-1.563.076-2.864.225-3.904.14-.977.96-1.713 1.945-1.747 2.444-.087 4.465-.13 6.063-.131 1.598 0 3.62.044 6.064.13.96.034 1.71.81 1.855 1.814.075.524.113 1.962.141 3.065v.002c.005.183.01.07.014-.038.004-.096.008-.189.011-.081a.987.987 0 1 0 1.974-.069c-.004-.105-.007-.009-.011.09a2.175 2.175 0 0 1-.007.135l-.002.01a.574.574 0 0 1-.005-.091v-.027c-.03-1.118-.073-2.663-.16-3.276-.273-1.906-1.783-3.438-3.74-3.507-.905-.032-1.752-.058-2.543-.079Zm-3.113 4.703h-1.307v4.643h2.2v.04l.651-1.234c.113-.215.281-.389.482-.509v-.11h.235c.137-.049.283-.074.433-.074h1.553V9.584h-1.264a8.5 8.5 0 0 0 .741-1.405l-1.078-.381c-.24.631-.501 1.23-.806 1.786h-1.503l.686-.305a8.613 8.613 0 0 0-.806-1.394l-1.034.348c.294.392.566.839.817 1.35Zm-1.7 5.502h2.16l-.564 1.068h-1.595v-1.068Zm-2.498-1.863.152-1.561h1.96V8.289H7.277v.969h2.048v1.435h-1.84l-.306 3.51h2.254c0 1.155-.043 1.906-.12 2.255-.076.348-.38.523-.925.523-.305 0-.61-.022-.893-.055l.294 1.056.061.005c.282.02.546.039.81.039.991-.065 1.547-.414 1.677-1.046.11-.631.175-1.883.175-3.757H8.334Zm5.09-.8v.85h-1.188v-.85h1.187Zm-1.188-.955h1.187v-.893h-1.187v.893Zm2.322.007v-.893h1.241v.893h-1.241Zm.528 2.757a1.26 1.26 0 0 1 1.087-.627l4.003-.009a1.26 1.26 0 0 1 1.094.63l1.721 2.982c.226.39.225.872-.001 1.263l-1.743 3a1.26 1.26 0 0 1-1.086.628l-4.003.009a1.26 1.26 0 0 1-1.094-.63l-1.722-2.982a1.26 1.26 0 0 1 .002-1.263l1.742-3Zm1.967.858a1.26 1.26 0 0 0-1.08.614l-.903 1.513a1.26 1.26 0 0 0-.002 1.289l.885 1.492c.227.384.64.62 1.086.618l2.192-.005a1.26 1.26 0 0 0 1.08-.615l.904-1.518a1.26 1.26 0 0 0 .001-1.288l-.884-1.489a1.26 1.26 0 0 0-1.086-.616l-2.193.005Zm2.517 2.76a1.4 1.4 0 1 1-2.8 0 1.4 1.4 0 0 1 2.8 0Z" clip-rule="evenodd"/></svg>';

const KP_ROAD_SVG =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 4v6.2c0 1.1.9 2 2 2h8c1.1 0 2 .9 2 2V20"/><path d="M3.5 6.5 6 4l2.5 2.5M15.5 17.5 18 20l2.5-2.5"/></svg>';

const KP_FORWARD_80_SVG =
  '<svg viewBox="0 0 24 24"><path fill="currentColor" d="M12 5V2L8 6l4 4V7c3.31 0 6 2.69 6 6 0 2.97-2.17 5.43-5 5.91v2.02c3.95-.49 7-3.85 7-7.93 0-4.42-3.58-8-8-8z"/><text x="6.7" y="16.4" font-family="MiSans, Roboto, sans-serif" font-size="7.2" font-weight="700" fill="currentColor">80</text></svg>';

Object.assign(ICONS, {
  pause: '<svg viewBox="0 0 24 24"><path d="M6 19h4V5H6v14zm8-14v14h4V5h-4z"/></svg>',
  fullscreen: '<svg viewBox="0 0 24 24"><path d="M7 14H5v5h5v-2H7v-3zm-2-4h2V7h3V5H5v5zm12 7h-3v2h5v-5h-2v3zM14 5v2h3v3h2V5h-5z"/></svg>',
  fullscreen_exit: '<svg viewBox="0 0 24 24"><path d="M5 16h3v3h2v-5H5v2zm3-8H5v2h5V5H8v3zm6 11h2v-3h3v-2h-5v5zm2-11V5h-2v5h5V8h-3z"/></svg>',
  photo_camera: '<svg viewBox="0 0 24 24"><path d="M9 2 7.17 4H4c-1.1 0-2 .9-2 2v12c0 1.1.9 2 2 2h16c1.1 0 2-.9 2-2V6c0-1.1-.9-2-2-2h-3.17L15 2H9zm3 15c-2.76 0-5-2.24-5-5s2.24-5 5-5 5 2.24 5 5-2.24 5-5 5zm0-8c-1.66 0-3 1.34-3 3s1.34 3 3 3 3-1.34 3-3-1.34-3-3-3z"/></svg>',
  more_vert: '<svg viewBox="0 0 24 24"><path d="M12 8c1.1 0 2-.9 2-2s-.9-2-2-2-2 .9-2 2 .9 2 2 2zm0 2c-1.1 0-2 .9-2 2s.9 2 2 2 2-.9 2-2-.9-2-2-2zm0 6c-1.1 0-2 .9-2 2s.9 2 2 2 2-.9 2-2-.9-2-2-2z"/></svg>',
  menu_open: '<svg viewBox="0 0 24 24"><path d="M3 18h13v-2H3v2zm0-5h10v-2H3v2zm0-7v2h13V6H3zm18 9.59L17.42 12 21 8.41 19.59 7l-5 5 5 5L21 15.59z"/></svg>',
  aspect_ratio: '<svg viewBox="0 0 24 24"><path d="M19 12h-2v3h-3v2h5v-5zM7 9h3V7H5v5h2V9zm14-6H3c-1.1 0-2 .9-2 2v14c0 1.1.9 2 2 2h18c1.1 0 2-.9 2-2V5c0-1.1-.9-2-2-2zm0 16.01H3V4.99h18v14.02z"/></svg>',
  speed: '<svg viewBox="0 0 24 24"><path d="M20.38 8.57l-1.23 1.85a8 8 0 0 1-.22 7.58H5.07A8 8 0 0 1 15.58 6.85l1.85-1.23A10 10 0 0 0 3.35 19a2 2 0 0 0 1.72 1h13.85a2 2 0 0 0 1.74-1 10 10 0 0 0-.27-10.44zm-9.79 6.84a2 2 0 0 0 2.83 0l5.66-8.49-8.49 5.66a2 2 0 0 0 0 2.83z"/></svg>',
  send: '<svg viewBox="0 0 24 24"><path d="M2.01 21 23 12 2.01 3 2 10l15 2-15 2z"/></svg>',
  volume_up: '<svg viewBox="0 0 24 24"><path d="M3 9v6h4l5 5V4L7 9H3zm13.5 3c0-1.77-1.02-3.29-2.5-4.03v8.05c1.48-.73 2.5-2.25 2.5-4.02zM14 3.23v2.06c2.89.86 5 3.54 5 6.71s-2.11 5.85-5 6.71v2.06c4.01-.91 7-4.49 7-8.77s-2.99-7.86-7-8.77z"/></svg>',
  volume_down: '<svg viewBox="0 0 24 24"><path d="M18.5 12c0-1.77-1.02-3.29-2.5-4.03v8.05c1.48-.73 2.5-2.25 2.5-4.02zM5 9v6h4l5 5V4L9 9H5z"/></svg>',
  volume_off: '<svg viewBox="0 0 24 24"><path d="M16.5 12c0-1.77-1.02-3.29-2.5-4.03v2.21l2.45 2.45c.03-.2.05-.41.05-.63zm2.5 0c0 .94-.2 1.82-.54 2.64l1.51 1.51C20.63 14.91 21 13.5 21 12c0-4.28-2.99-7.86-7-8.77v2.06c2.89.86 5 3.54 5 6.71zM4.27 3 3 4.27 7.73 9H3v6h4l5 5v-6.73l4.25 4.25c-.67.52-1.42.93-2.25 1.18v2.06c1.38-.31 2.63-.95 3.69-1.81L19.73 21 21 19.73l-9-9L4.27 3zM12 4 9.91 6.09 12 8.18V4z"/></svg>',
  brightness_high: '<svg viewBox="0 0 24 24"><path d="M20 8.69V4h-4.69L12 .69 8.69 4H4v4.69L.69 12 4 15.31V20h4.69L12 23.31 15.31 20H20v-4.69L23.31 12 20 8.69zM12 18c-3.31 0-6-2.69-6-6s2.69-6 6-6 6 2.69 6 6-2.69 6-6 6zm0-10c-2.21 0-4 1.79-4 4s1.79 4 4 4 4-1.79 4-4-1.79-4-4-4z"/></svg>',
  fast_forward: '<svg viewBox="0 0 24 24"><path d="M4 18l8.5-6L4 6v12zm9-12v12l8.5-6L13 6z"/></svg>',
  fast_rewind: '<svg viewBox="0 0 24 24"><path d="M11 18V6l-8.5 6 8.5 6zm.5-6l8.5 6V6l-8.5 6z"/></svg>',
  arrow_downward: '<svg viewBox="0 0 24 24"><path d="M20 12l-1.41-1.41L13 16.17V4h-2v12.17l-5.58-5.59L4 12l8 8 8-8z"/></svg>',
  videocam_off: '<svg viewBox="0 0 24 24"><path d="M21 6.5l-4 4V7c0-.55-.45-1-1-1H9.82L21 17.18V6.5zM3.27 2 2 3.27 4.73 6H4c-.55 0-1 .45-1 1v10c0 .55.45 1 1 1h12c.21 0 .39-.08.54-.18L19.73 21 21 19.73 3.27 2z"/></svg>',
  photo_library: '<svg viewBox="0 0 24 24"><path d="M22 16V4c0-1.1-.9-2-2-2H8c-1.1 0-2 .9-2 2v12c0 1.1.9 2 2 2h12c1.1 0 2-.9 2-2zm-11-4 2.03 2.71L16 11l4 5H8l3-4zM2 6v14c0 1.1.9 2 2 2h14v-2H4V6H2z"/></svg>',
  auto_awesome: '<svg viewBox="0 0 24 24"><path d="M19 9l1.25-2.75L23 5l-2.75-1.25L19 1l-1.25 2.75L15 5l2.75 1.25L19 9zm-7.5.5L9 4 6.5 9.5 1 12l5.5 2.5L9 20l2.5-5.5L17 12l-5.5-2.5zM19 15l-1.25 2.75L15 19l2.75 1.25L19 23l1.25-2.75L23 19l-2.75-1.25L19 15z"/></svg>',
  video_library: '<svg viewBox="0 0 24 24"><path d="M4 6H2v14c0 1.1.9 2 2 2h14v-2H4V6zm16-4H8c-1.1 0-2 .9-2 2v12c0 1.1.9 2 2 2h12c1.1 0 2-.9 2-2V4c0-1.1-.9-2-2-2zm-8 12.5v-9l6 4.5-6 4.5z"/></svg>',
  lock: '<svg viewBox="0 0 24 24"><path d="M18 8h-1V6c0-2.76-2.24-5-5-5S7 3.24 7 6v2H6c-1.1 0-2 .9-2 2v10c0 1.1.9 2 2 2h12c1.1 0 2-.9 2-2V10c0-1.1-.9-2-2-2zm-6 9c-1.1 0-2-.9-2-2s.9-2 2-2 2 .9 2 2-.9 2-2 2zm3.1-9H8.9V6c0-1.71 1.39-3.1 3.1-3.1 1.71 0 3.1 1.39 3.1 3.1v2z"/></svg>',
  lock_open: '<svg viewBox="0 0 24 24"><path d="M12 17c1.1 0 2-.9 2-2s-.9-2-2-2-2 .9-2 2 .9 2 2 2zm6-9h-1V6c0-2.76-2.24-5-5-5S7 3.24 7 6h1.9c0-1.71 1.39-3.1 3.1-3.1 1.71 0 3.1 1.39 3.1 3.1v2H6c-1.1 0-2 .9-2 2v10c0 1.1.9 2 2 2h12c1.1 0 2-.9 2-2V10c0-1.1-.9-2-2-2zm0 12H6V10h12v10z"/></svg>',
});

// ====== 小工具 ======
function kpClamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }
function kpIsCompact() { return window.innerWidth < 600; }
function kpIsDesktopLike() {
  try { return window.matchMedia("(hover: hover) and (pointer: fine)").matches; } catch (_) { return true; }
}
function kpPad2(n) { return String(Math.max(0, Math.floor(n))).padStart(2, "0"); }
// 对齐官方 durationToString：HH 为 0 时 MM:SS，否则 HH:MM:SS
function kpFormatClock(sec) {
  if (!isFinite(sec) || sec < 0) sec = 0;
  const total = Math.floor(sec);
  const h = Math.floor(total / 3600), m = Math.floor((total % 3600) / 60), s = total % 60;
  return h > 0 ? kpPad2(h) + ":" + kpPad2(m) + ":" + kpPad2(s) : kpPad2(m) + ":" + kpPad2(s);
}
function kpFormatSpeed(s) {
  if (Number.isInteger(s)) return s.toFixed(1) + "x";
  return String(s) + "x";
}
function kpSpeedButtonLabel(s) { return Math.abs(s - 1) < 1e-6 ? "倍速" : kpFormatSpeed(s); }
function kpFormatDate(ts) {
  if (!ts) return "";
  const now = Math.floor(Date.now() / 1000);
  const d = now - ts;
  if (d <= 60) return "刚刚";
  if (d <= 3600) return Math.floor(d / 60) + "分钟前";
  if (d <= 43200) return Math.floor(d / 3600) + "小时前";
  const date = new Date(ts * 1000);
  const sameYear = date.getFullYear() === new Date().getFullYear();
  return (sameYear ? kpPad2(date.getMonth() + 1) + "月" + kpPad2(date.getDate()) + "日" : String(date.getFullYear()).slice(2) + "年" + kpPad2(date.getMonth() + 1) + "月" + kpPad2(date.getDate()) + "日") + " " + kpPad2(date.getHours()) + ":" + kpPad2(date.getMinutes());
}
// 评论内容按纯文本展示：去掉常见 BBCode，保留可读文本与换行
function kpCommentText(raw) {
  let s = String(raw || "");
  s = s.replace(/\[img\][\s\S]*?\[\/img\]/gi, "[图片]");
  s = s.replace(/\[url=[^\]]*\]([\s\S]*?)\[\/url\]/gi, "$1");
  s = s.replace(/\[url\]([\s\S]*?)\[\/url\]/gi, "$1");
  s = s.replace(/\[br\]/gi, "\n").replace(/\[\/?[a-z]+(?:=[^\]]*)?\]/gi, "");
  return s.trim();
}
async function kpCopyText(text) {
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(text);
      toast("已复制到剪贴板");
      return true;
    }
  } catch (_) {}
  try {
    const ta = el("textarea", { style: "position:fixed;left:-9999px;top:0" });
    ta.value = text;
    document.body.append(ta);
    ta.select();
    document.execCommand("copy");
    ta.remove();
    toast("已复制到剪贴板");
    return true;
  } catch (_) {
    toast("复制失败，请手动复制");
    return false;
  }
}

// ====== 播放偏好（localStorage.playerPrefs 兼容旧版） ======
const KP_PREF_DEFAULTS = {
  rate: 1.0,
  fit: "contain",
  skip: 80,
  volume: 1.0,
  muted: false,
  autoNext: true,
  brightness: 1.0,
  pauseOnDanmakuEdit: null,
};
function kpLoadPrefs() {
  let stored = {};
  try { stored = JSON.parse(localStorage.getItem("playerPrefs") || "{}") || {}; } catch (_) {}
  const out = Object.assign({}, KP_PREF_DEFAULTS, stored);
  out.rate = KP_PLAY_SPEEDS.includes(Number(out.rate)) ? Number(out.rate) : 1.0;
  out.fit = ["contain", "cover", "fill"].includes(out.fit) ? out.fit : "contain";
  out.skip = Number.isFinite(Number(out.skip)) && Number(out.skip) > 0 ? Math.round(Number(out.skip)) : 80;
  out.volume = Number.isFinite(Number(out.volume)) ? kpClamp(Number(out.volume), 0, 1) : 1.0;
  out.muted = !!out.muted;
  out.autoNext = out.autoNext !== false;
  out.brightness = Number.isFinite(Number(out.brightness)) ? kpClamp(Number(out.brightness), 0.15, 1) : 1.0;
  if (out.pauseOnDanmakuEdit == null) {
    try { out.pauseOnDanmakuEdit = !window.matchMedia("(hover: hover) and (pointer: fine)").matches; }
    catch (_) { out.pauseOnDanmakuEdit = false; }
  }
  out.pauseOnDanmakuEdit = !!out.pauseOnDanmakuEdit;
  return out;
}
function kpSavePrefs(prefs) {
  try { localStorage.setItem("playerPrefs", JSON.stringify(prefs)); } catch (_) {}
}

const KP_PLAY_SPEEDS = [0.25, 0.5, 0.75, 1.0, 1.25, 1.5, 1.75, 2.0, 2.25, 2.5, 2.75, 3.0];
const KP_ASPECTS = [
  { value: "contain", label: "自动" },
  { value: "cover", label: "裁切填充" },
  { value: "fill", label: "拉伸填充" },
  { value: "4:3", label: "4:3" },
];
const KP_COLLECT_TYPES = [
  { value: 0, label: "未收藏", icon: "favorite_border" },
  { value: 1, label: "在看", icon: "favorite" },
  { value: 2, label: "想看", icon: "star" },
  { value: 3, label: "搁置", icon: "pending_actions" },
  { value: 4, label: "看过", icon: "done" },
  { value: 5, label: "抛弃", icon: "heart_broken" },
];

// ====== 弹幕层 ======
class DanmakuLayer {
  constructor(video, container) {
    this.video = video;
    this.container = container;
    this.canvas = el("canvas", { class: "kp-danmaku-canvas", "aria-hidden": "true" });
    container.append(this.canvas);
    this.ctx = this.canvas.getContext("2d");
    this.config = this.loadConfig();
    this.items = [];
    this.filtered = [];
    this.cursor = 0;
    this.activeRolling = [];
    this.activeFixed = [];
    this.lanes = { rolling: [], top: [], bottom: [] };
    this.lineH = 40;
    this.lastTime = -Infinity;
    this.cssWidth = 0;
    this.cssHeight = 0;
    this.dpr = 0;
    this.rafId = null;
    this.lastTickAt = 0;
    this.resizeObs = new ResizeObserver(() => this.resize());
    this.resizeObs.observe(container);
    this.resize();
    this.applyVisibility();
    this.start();
  }

  defaultConfig() {
    const compact = kpIsCompact();
    return {
      enabled: true,
      fontSize: compact ? 16 : 25,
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
      timeOffset: 0.0,
      shield: [],
    };
  }

  loadConfig() {
    const base = this.defaultConfig();
    try {
      const stored = JSON.parse(localStorage.getItem("danmakuConfig") || "{}") || {};
      const cfg = Object.assign({}, base, stored);
      // 旧版字段：speed = 滚动时长；兼容迁移
      if (stored.duration == null && stored.speed != null) cfg.duration = Number(stored.speed) || base.duration;
      if (!Array.isArray(cfg.shield)) cfg.shield = [];
      cfg.fontSize = kpClamp(Number(cfg.fontSize) || base.fontSize, 10, 48);
      cfg.opacity = kpClamp(Number(cfg.opacity), 0.1, 1);
      cfg.area = kpClamp(Number(cfg.area), 0, 1);
      cfg.lineHeight = kpClamp(Number(cfg.lineHeight), 0, 3);
      cfg.duration = kpClamp(Number(cfg.duration) || 8, 2, 16);
      cfg.timeOffset = Number(cfg.timeOffset) || 0;
      cfg.enabled = cfg.enabled !== false;
      return cfg;
    } catch (_) {
      return base;
    }
  }

  saveConfig() {
    try { localStorage.setItem("danmakuConfig", JSON.stringify(this.config)); } catch (_) {}
  }

  setConfig(patch, opts) {
    opts = opts || {};
    const before = Object.assign({}, this.config);
    Object.assign(this.config, patch);
    if (opts.save !== false) this.saveConfig();
    this.applyVisibility();
    const layoutChanged = ["fontSize", "area", "lineHeight"].some((k) => before[k] !== this.config[k]);
    const contentChanged = ["timeOffset", "shield", "showScroll", "showTop", "showBottom"].some((k) => JSON.stringify(before[k]) !== JSON.stringify(this.config[k]));
    if (JSON.stringify(before.shield) !== JSON.stringify(this.config.shield)) this.rebuildFiltered();
    if (layoutChanged) this.recomputeLanes();
    if (contentChanged || layoutChanged) this.resetToCurrent();
    if (!this.config.enabled) this.clear();
  }

  applyVisibility() {
    this.canvas.classList.toggle("is-hidden", !this.config.enabled);
    if (this.config.enabled) this.canvas.style.display = "";
    else this.canvas.style.display = "none";
  }

  time() {
    const base = this.video && isFinite(this.video.currentTime) ? this.video.currentTime : 0;
    return base + (Number(this.config.timeOffset) || 0);
  }

  resize() {
    const rect = this.canvas.getBoundingClientRect();
    const w = Math.max(1, Math.round(rect.width));
    const h = Math.max(1, Math.round(rect.height));
    const dpr = Math.max(1, window.devicePixelRatio || 1);
    if (w === this.cssWidth && h === this.cssHeight && dpr === this.dpr) return;
    this.cssWidth = w;
    this.cssHeight = h;
    this.dpr = dpr;
    this.canvas.width = Math.round(w * dpr);
    this.canvas.height = Math.round(h * dpr);
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.recomputeLanes();
    this.resetToCurrent();
  }

  recomputeLanes() {
    const fontSize = Number(this.config.fontSize) || 25;
    this.lineH = Math.max(fontSize + 4, fontSize * Math.max(0.8, Number(this.config.lineHeight) || 1.6));
    const usable = Math.max(40, this.cssHeight * kpClamp(Number(this.config.area), 0.1, 1));
    const count = Math.max(1, Math.floor((usable - 10) / this.lineH));
    this.lanes.rolling = new Array(count).fill(0);
    this.lanes.top = new Array(count).fill(0);
    this.lanes.bottom = new Array(count).fill(0);
    this.activeRolling = [];
    this.activeFixed = [];
  }

  isShielded(text) {
    const s = String(text || "");
    for (const raw of this.config.shield || []) {
      const rule = String(raw || "").trim();
      if (!rule) continue;
      try {
        const m = /^\/(.+)\/([a-z]*)$/.exec(rule);
        if (m) {
          if (new RegExp(m[1], m[2] || "i").test(s)) return true;
        } else if (s.toLowerCase().includes(rule.toLowerCase())) {
          return true;
        }
      } catch (_) {
        if (s.toLowerCase().includes(rule.toLowerCase())) return true;
      }
    }
    return false;
  }

  rebuildFiltered() {
    this.filtered = this.items.filter((it) => !this.isShielded(it.message));
  }

  load(items) {
    this.items = (items || []).slice().filter((it) => it && it.message != null).sort((a, b) => (a.time || 0) - (b.time || 0));
    this.rebuildFiltered();
    this.resetToCurrent();
  }

  resetToCurrent() {
    const now = this.time();
    this.lastTime = now;
    this.activeRolling = [];
    this.activeFixed = [];
    const lanes = this.lanes;
    if (lanes.rolling) lanes.rolling = lanes.rolling.map(() => 0);
    if (lanes.top) lanes.top = lanes.top.map(() => 0);
    if (lanes.bottom) lanes.bottom = lanes.bottom.map(() => 0);
    let lo = 0, hi = this.filtered.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if ((this.filtered[mid].time || 0) < now) lo = mid + 1; else hi = mid;
    }
    this.cursor = lo;
  }

  get count() { return this.filtered.length; }

  start() {
    if (this.rafId != null) return;
    const tick = (now) => {
      if (!this.lastTickAt) this.lastTickAt = now;
      const dt = Math.min(0.1, (now - this.lastTickAt) / 1000);
      this.lastTickAt = now;
      this.update(dt);
      this.render();
      this.rafId = requestAnimationFrame(tick);
    };
    this.rafId = requestAnimationFrame(tick);
  }

  stop() {
    if (this.rafId != null) cancelAnimationFrame(this.rafId);
    this.rafId = null;
    this.lastTickAt = 0;
  }

  dispose() {
    this.stop();
    try { this.resizeObs.disconnect(); } catch (_) {}
    try { this.canvas.remove(); } catch (_) {}
  }

  update(dt) {
    if (!this.config.enabled || !this.filtered.length || !this.video) return;
    const now = this.time();
    const rate = Math.max(1, this.video.playbackRate || 1);
    if (!isFinite(this.lastTime) || now < this.lastTime - 0.5 || now - this.lastTime > Math.max(1.5, rate * 1.2)) {
      this.resetToCurrent();
    }
    this.lastTime = now;
    if (this.video.paused && !this.video.ended) return;

    while (this.cursor < this.filtered.length && (this.filtered[this.cursor].time || 0) <= now) {
      this.emit(this.filtered[this.cursor]);
      this.cursor++;
    }
    for (const d of this.activeRolling) d.x -= d.speed * dt;
    this.activeRolling = this.activeRolling.filter((d) => d.x + d.width > 0);
    this.activeFixed = this.activeFixed.filter((d) => now < d.endTime);
  }

  emit(item) {
    const W = this.cssWidth, H = this.cssHeight;
    if (!W || !H) return;
    const type = Number(item.type) || 1;
    const isBottom = type === 4;
    const isTop = type === 5;
    if (isBottom && !this.config.showBottom) return;
    if (isTop && !this.config.showTop) return;
    if (!isBottom && !isTop && !this.config.showScroll) return;

    const fontSize = Number(this.config.fontSize) || 25;
    this.ctx.font = "600 " + fontSize + 'px "MiSans", "PingFang SC", "Microsoft YaHei", sans-serif';
    const width = this.ctx.measureText(item.message).width;
    let color = "#FFFFFF";
    if (item.self) color = "#BCF0B4";
    else if (item.color != null) {
      const n = Number(item.color) || 0;
      color = "#" + (n & 0xffffff).toString(16).padStart(6, "0");
    }
    const usableH = Math.max(40, H * kpClamp(Number(this.config.area), 0.1, 1));
    const now = this.time();

    if (!isBottom && !isTop) {
      const rate = this.config.followSpeed ? (this.video.playbackRate || 1) : 1;
      const duration = Math.max(1.5, (Number(this.config.duration) || 8) / Math.max(0.25, rate));
      const speed = (W + width) / duration;
      const lanes = this.lanes.rolling;
      let lane = -1;
      for (let i = 0; i < lanes.length; i++) {
        if (lanes[i] <= now) { lane = i; break; }
      }
      if (lane < 0) return;
      lanes[lane] = now + (width + 18) / speed + 0.05;
      const y = 6 + lane * this.lineH + fontSize;
      if (y > usableH + fontSize) return;
      this.activeRolling.push({ message: item.message, x: W, y, width, speed, color, self: !!item.self });
    } else {
      const lanes = isTop ? this.lanes.top : this.lanes.bottom;
      let lane = -1;
      for (let i = 0; i < lanes.length; i++) {
        if (lanes[i] <= now) { lane = i; break; }
      }
      if (lane < 0) return;
      const duration = 4;
      lanes[lane] = now + duration;
      const y = isTop
        ? 6 + lane * this.lineH + fontSize
        : usableH - lane * this.lineH - 8;
      if (y < fontSize) return;
      this.activeFixed.push({ message: item.message, x: Math.max(4, (W - width) / 2), y, width, color, endTime: now + duration, self: !!item.self });
    }
  }

  addLocal(message) {
    if (!message) return;
    const item = { time: this.time(), type: 1, color: 0, message: String(message), self: true };
    this.emit(item);
  }

  clear() {
    this.activeRolling = [];
    this.activeFixed = [];
    if (this.lanes.rolling) this.lanes.rolling = this.lanes.rolling.map(() => 0);
    if (this.lanes.top) this.lanes.top = this.lanes.top.map(() => 0);
    if (this.lanes.bottom) this.lanes.bottom = this.lanes.bottom.map(() => 0);
    this.resetToCurrent();
    this.render();
  }

  render() {
    if (!this.config.enabled || !this.ctx) return;
    const ctx = this.ctx;
    ctx.clearRect(0, 0, this.cssWidth, this.cssHeight);
    if (!this.activeRolling.length && !this.activeFixed.length) return;
    const fontSize = Number(this.config.fontSize) || 25;
    const borderSize = Number(this.config.borderSize) || 1.5;
    ctx.font = "600 " + fontSize + 'px "MiSans", "PingFang SC", "Microsoft YaHei", sans-serif';
    ctx.textBaseline = "alphabetic";
    ctx.globalAlpha = kpClamp(Number(this.config.opacity), 0.1, 1);
    ctx.lineJoin = "round";
    ctx.lineCap = "round";
    const draw = (d) => {
      if (this.config.border) {
        ctx.lineWidth = Math.max(1, borderSize * 2);
        ctx.strokeStyle = "rgba(0,0,0,0.82)";
        ctx.strokeText(d.message, d.x, d.y);
      }
      ctx.fillStyle = d.color;
      ctx.fillText(d.message, d.x, d.y);
    };
    for (const d of this.activeRolling) draw(d);
    for (const d of this.activeFixed) draw(d);
  }
}

// ====== 流媒体接入（HTML5 video + hls.js） ======
let hlsLoaderPromise = null;
function ensureHlsLoaded() {
  if (typeof Hls !== "undefined") return Promise.resolve();
  if (hlsLoaderPromise) return hlsLoaderPromise;
  hlsLoaderPromise = new Promise((resolve, reject) => {
    const s = document.createElement("script");
    s.src = "/assets/hls.min.js";
    s.async = true;
    s.onload = () => resolve();
    s.onerror = () => { hlsLoaderPromise = null; reject(new Error("hls.js 加载失败")); };
    document.head.append(s);
  });
  return hlsLoaderPromise;
}
function nativeHlsSupported(video) {
  return !!(video.canPlayType("application/vnd.apple.mpegurl") || video.canPlayType("application/x-mpegURL") || video.canPlayType("audio/mpegurl"));
}
function kpDisposeVideo(video) {
  if (!video) return;
  try {
    video.pause();
    video.removeAttribute("src");
    while (video.firstChild) video.removeChild(video.firstChild);
    video.load();
  } catch (_) {}
}
function pipSupported(video) {
  return !!((document.pictureInPictureEnabled && video && !video.disablePictureInPicture) || (video && typeof video.webkitSetPresentationMode === "function"));
}
async function togglePictureInPicture(video) {
  try {
    if (video && typeof video.webkitSetPresentationMode === "function" && !document.pictureInPictureEnabled) {
      const mode = video.webkitPresentationMode;
      video.webkitSetPresentationMode(mode === "picture-in-picture" ? "inline" : "picture-in-picture");
      return;
    }
    if (document.pictureInPictureElement === video) await document.exitPictureInPicture();
    else if (video && video.requestPictureInPicture) await video.requestPictureInPicture();
    else toast("当前浏览器不支持画中画");
  } catch (_) {
    toast("进入画中画失败，请再试一次");
  }
}

// ====== 播放页实例 ======
class PlayerPage {
  constructor(params) {
    this.params = Object.assign({}, params || {});
    this.plugin = this.params.plugin || "";
    this.episodeUrl = this.params.episodeUrl || "";
    this.src = this.params.src || "";
    this.bid = this.params.bid || "";
    this.episode = Math.max(1, parseInt(this.params.episode || "1", 10) || 1);
    this.road = Math.max(0, parseInt(this.params.road || "0", 10) || 0);
    const rawTitle = this.params.title || "";
    const parts = rawTitle.split(" · ");
    this.seriesTitle = this.params.series || (parts.length > 1 ? parts.slice(0, -1).join(" · ") : rawTitle) || "播放";
    this.episodeName = this.params.epname || (parts.length > 1 ? parts[parts.length - 1] : "");

    this.prefs = kpLoadPrefs();
    this.brightness = this.prefs.brightness;
    this.roads = [];
    this.roadsError = "";
    this.history = null;
    this.source = null;
    this.ready = false;
    this.loading = false;
    this.error = null;
    this.hls = null;
    this.danmaku = null;
    this.danmakuLoading = false;
    this.danmakuError = false;
    this.danmakuSourceLabel = "";
    this.collectType = 0;
    this.collectAvailable = false;
    this.tab = "episodes";
    this.panelOpen = false;
    this.visibleRoad = this.road;
    this.viewMode = null;
    this.rangeIndex = 0;
    this.commentsEpisode = null;
    this.comments = { items: [], info: null, loading: false, error: "", loadedKey: "", failedKey: "", ascending: false };
    this.commentsCache = new Map();
    this.logs = [];
    this.switchSeq = 0;
    this.destroyed = false;
    this.controlsVisible = true;
    this.hideTimer = null;
    this.holds = new Set();
    this.pointer = null;
    this.tapTimer = null;
    this.lastTap = 0;
    this.progressDrag = null;
    this.hudTimer = null;
    this.ticker = null;
    this.progressTimer = null;
    this.rightKey = null;
    this.fullscreenPseudo = false;
    this.shotTimer = null;
    this.lastProgressSent = 0;
    this.listeners = [];
    this.openSheets = [];
    this.pipActive = false;
    this.danmakuEditPaused = false;
    this.danmakuEditWasPlaying = false;
    this.dom = {};
  }

  // ---------- DOM 构建 ----------
  iconBtn(icon, label, cls) {
    const b = el("button", {
      class: "kp-icon-btn sl" + (cls ? " " + cls : ""),
      type: "button",
      "aria-label": label || "",
      title: label || "",
    });
    b.innerHTML = ICONS[icon] || icon || "";
    return b;
  }

  mount() {
    document.documentElement.classList.add("player-mode");
    $app.innerHTML = "";
    window.scrollTo(0, 0);

    this.root = el("div", { class: "kp-root kp-controls-visible", tabindex: "-1" });
    this.stage = el("div", { class: "kp-stage" });
    this.frame = el("div", { class: "kp-video-frame" });
    this.video = el("video", {
      class: "kp-video",
      playsinline: true,
      "webkit-playsinline": true,
      "x5-playsinline": "true",
      preload: "metadata",
    });
    this.video.controls = false;
    this.video.playsInline = true;
    this.frame.append(this.video);

    this.buildTopBar();
    this.buildBottomBar();
    this.buildHud();
    this.buildLoadingError();

    this.dom.scrimTop = el("div", { class: "kp-scrim kp-scrim-top" });
    this.dom.scrimBottom = el("div", { class: "kp-scrim kp-scrim-bottom" });
    this.dom.buffering = el("div", { class: "kp-buffering" }, el("div", { class: "kp-spinner" }));
    this.dom.feedback = el("div", { class: "kp-shot-feedback" },
      el("span", { class: "c tl" }), el("span", { class: "c tr" }),
      el("span", { class: "c bl" }), el("span", { class: "c br" }));
    this.dom.backdrop = el("div", { class: "kp-backdrop" });
    this.dom.panel = el("aside", { class: "kp-panel", role: "dialog", "aria-modal": "true", "aria-label": "选集与评论" });
    this.dom.panelHead = el("div", { class: "kp-panel-head" });
    this.dom.panelBody = el("div", { class: "kp-panel-body" });
    this.dom.panel.append(this.dom.panelHead, this.dom.panelBody);
    this.buildPanelHead();

    this.stage.append(
      this.frame,
      this.dom.scrimTop,
      this.top,
      this.bottom,
      this.hud.root,
      this.dom.buffering,
      this.loadingEl,
      this.errorEl,
      this.dom.feedback,
    );
    this.root.append(this.stage, this.dom.backdrop, this.dom.panel);
    $app.append(this.root);
    this._fillsWindow = this.isFillsWindow();

    // 弹幕层必须在容器可见后构造，否则 rect=0
    this.danmaku = new DanmakuLayer(this.video, this.stage);

    this.bindEvents();
    this.applyInitialUI();
    this.updateTitle();
    this.showLoading("视频资源解析中");
    this.start();
  }

  buildTopBar() {
    this.top = el("div", { class: "kp-top" });
    this.backBtn = this.iconBtn("arrow_back", "返回");
    this.titleEl = el("div", { class: "kp-title" });
    const actions = el("div", { class: "kp-top-actions" });

    this.forwardBtn = this.iconBtn(KP_FORWARD_80_SVG, "快进 " + this.prefs.skip + " 秒，长按修改时间");
    this.bindSkipButton(this.forwardBtn);

    this.shotBtn = this.iconBtn("photo_camera", "截图");
    this.shotBtn.addEventListener("click", () => this.captureScreenshot());
    if (!kpIsDesktopLike()) this.shotBtn.style.display = "none";

    this.pipBtn = this.iconBtn("picture_in_picture", "画中画");
    this.pipBtn.addEventListener("click", () => this.togglePiP());
    if (!pipSupported(this.video)) this.pipBtn.style.display = "none";

    this.topDanmakuBtn = this.iconBtn("subtitles", "弹幕开关", "kp-only-compact");
    this.topDanmakuBtn.addEventListener("click", () => this.toggleDanmaku());

    this.collectBtn = this.iconBtn("favorite_border", "未收藏");
    this.collectBtn.addEventListener("click", (ev) => this.openCollectMenu(this.collectBtn));
    this.collectBtn.style.display = "none";

    this.moreBtn = this.iconBtn("more_vert", "更多选项");
    this.moreBtn.addEventListener("click", () => this.openMoreMenu(this.moreBtn));

    actions.append(this.forwardBtn, this.shotBtn, this.pipBtn, this.topDanmakuBtn, this.collectBtn, this.moreBtn);
    this.top.append(this.backBtn, this.titleEl, actions);
  }

  buildBottomBar() {
    this.bottom = el("div", { class: "kp-bottom" });

    this.progressWrap = el("div", { class: "kp-progress-wrap" });
    this.progressEl = el("div", {
      class: "kp-progress", role: "slider", tabindex: "0",
      "aria-label": "播放进度", "aria-valuemin": "0", "aria-valuemax": "100", "aria-valuenow": "0",
    });
    this.progressTrack = el("div", { class: "kp-progress-track" });
    this.bufferedEl = el("div", { class: "kp-progress-buffered" });
    this.playedEl = el("div", { class: "kp-progress-played" });
    this.thumbEl = el("div", { class: "kp-progress-thumb" });
    this.progressTrack.append(this.bufferedEl, this.playedEl, this.thumbEl);
    this.progressEl.append(this.progressTrack);
    this.previewEl = el("div", { class: "kp-progress-preview" });
    this.progressWrap.append(this.progressEl, this.previewEl);

    this.transport = el("div", { class: "kp-transport" });
    this.playBtn = this.iconBtn("play_arrow", "播放", "kp-play");
    this.playBtn.addEventListener("click", () => this.togglePlay());
    this.nextBtn = this.iconBtn("skip_next", "下一集", "kp-next");
    this.nextBtn.addEventListener("click", () => this.nextEpisode());

    this.timeEl = el("div", { class: "kp-time" },
      this.timeCurEl = el("span", { class: "kp-time-cur" }, "00:00"),
      document.createTextNode(" / "),
      this.timeDurEl = el("span", { class: "kp-time-dur" }, "00:00"));

    this.wide = el("div", { class: "kp-wide" });
    this.danmakuCtl = el("div", { class: "kp-danmaku-ctl" });
    this.danmakuToggle = this.iconBtn(KP_DANMAKU_ON_SVG, "关闭弹幕", "kp-danmaku-toggle");
    this.danmakuToggle.addEventListener("click", () => this.toggleDanmaku());
    this.danmakuSettingBtn = this.iconBtn(KP_DANMAKU_SETTING_SVG, "弹幕设置");
    this.danmakuSettingBtn.addEventListener("click", () => this.openDanmakuSettings());
    this.danmakuInputWrap = el("div", { class: "kp-danmaku-input-wrap" });
    this.danmakuInput = el("input", {
      class: "kp-danmaku-input", type: "text", maxlength: "100",
      placeholder: "发个友善的弹幕见证当下", autocomplete: "off", enterkeyhint: "send",
    });
    this.sendBtn = el("button", { class: "kp-send sl", type: "button" }, "发送");
    this.sendBtn.addEventListener("click", () => this.submitDanmaku());
    this.danmakuInputWrap.append(this.danmakuInput, this.sendBtn);
    this.danmakuCtl.append(this.danmakuToggle, this.danmakuSettingBtn, this.danmakuInputWrap);

    this.superresBtn = el("button", { class: "kp-text-btn sl", type: "button" }, "超分辨率");
    this.superresBtn.addEventListener("click", () => this.openSuperResolution());
    this.speedBtn = el("button", { class: "kp-text-btn sl", type: "button" }, "倍速");
    this.speedBtn.addEventListener("click", () => this.openSpeedMenu(this.speedBtn));
    this.aspectBtn = this.iconBtn("aspect_ratio", "视频比例");
    this.aspectBtn.addEventListener("click", () => this.openAspectMenu(this.aspectBtn));
    this.panelBtn = this.iconBtn("menu_open", "选集面板", "kp-panel-btn");
    this.panelBtn.addEventListener("click", () => this.togglePanel());

    this.fullscreenBtn = this.iconBtn("fullscreen", "全屏", "kp-fullscreen");
    this.fullscreenBtn.addEventListener("click", () => this.toggleFullscreen());

    this.wide.append(this.danmakuCtl, this.superresBtn, this.speedBtn, this.aspectBtn, this.panelBtn);
    this.transport.append(this.playBtn, this.nextBtn, this.timeEl, this.wide, this.fullscreenBtn);
    this.bottom.append(this.progressWrap, this.transport);
  }

  buildHud() {
    this.hud = {};
    this.hud.icon = el("div", { class: "kp-hud-icon" });
    this.hud.title = el("div", { class: "kp-hud-title" });
    this.hud.sub = el("div", { class: "kp-hud-sub" });
    this.hud.fill = el("div", { class: "kp-hud-fill" });
    this.hud.bar = el("div", { class: "kp-hud-bar" }, this.hud.fill);
    const body = el("div", { class: "kp-hud-body" }, this.hud.title, this.hud.sub);
    this.hud.root = el("div", { class: "kp-hud" }, this.hud.icon, body, this.hud.bar);
  }

  buildLoadingError() {
    this.loadingEl = el("div", { class: "kp-loading" });
    this.loadingText = el("div", { class: "kp-loading-text" }, "视频资源解析中");
    this.loadingEl.append(el("div", { class: "loader kp-loader" }), this.loadingText);

    this.errorEl = el("div", { class: "kp-error" });
    this.errorIcon = el("div", { class: "kp-error-icon" });
    this.errorIcon.innerHTML = ICONS.videocam_off || "";
    this.errorTitle = el("div", { class: "kp-error-title" }, "暂时无法播放");
    this.errorMsg = el("div", { class: "kp-error-msg" });
    this.errRetry = button("重试", { variant: "filled", icon: "refresh", onclick: () => this.reload() });
    this.errBack = button("返回", { variant: "text", onclick: () => this.back() });
    this.errorEl.append(this.errorIcon, this.errorTitle, this.errorMsg, el("div", { class: "kp-error-actions" }, this.errRetry, this.errBack));
  }

  buildPanelHead() {
    this.panelTabs = el("div", { class: "ctabs kp-panel-tabs", role: "tablist" });
    this.tabBtns = {};
    for (const t of [{ key: "episodes", label: "选集" }, { key: "comments", label: "评论" }]) {
      const b = el("button", { class: "ctab sl" + (t.key === this.tab ? " is-active" : ""), type: "button", role: "tab" }, t.label);
      b.addEventListener("click", () => {
        this.tab = t.key;
        this.updatePanelTabs();
        this.renderPanel();
        if (t.key === "episodes") this.revealCurrentEpisode();
      });
      this.tabBtns[t.key] = b;
      this.panelTabs.append(b);
    }
    this.panelClose = el("button", { class: "kp-panel-close sl", type: "button", "aria-label": "关闭面板", title: "关闭面板" });
    this.panelClose.innerHTML = ICONS.close || "";
    this.panelClose.addEventListener("click", () => this.closePanel());
    this.dom.panelHead.append(this.panelTabs, this.panelClose);
  }

  updatePanelTabs() {
    for (const k of Object.keys(this.tabBtns)) this.tabBtns[k].classList.toggle("is-active", k === this.tab);
  }

  applyInitialUI() {
    this.video.playbackRate = this.prefs.rate;
    this.video.volume = this.prefs.volume;
    this.video.muted = this.prefs.muted;
    this.applyAspect();
    this.applyBrightness();
    this.updateSpeedUI();
    this.updatePlayUI();
    this.updateTimeUI();
    this.updateBufferUI();
    this.updateFullscreenUI();
    this.updatePiPUI();
    this.updateDanmakuUI();
    this.updateCollectUI();
    this.updatePanelTabs();
    this.renderPanel();
  }

  on(target, type, fn, opts) {
    target.addEventListener(type, fn, opts);
    this.listeners.push([target, type, fn, opts]);
  }

  bindEvents() {
    const v = this.video;
    this.on(v, "loadedmetadata", () => { this.updateTimeUI(); this.updateBufferUI(); });
    this.on(v, "durationchange", () => { this.updateTimeUI(); this.updateBufferUI(); });
    this.on(v, "timeupdate", () => { this.updateProgressUI(); });
    this.on(v, "progress", () => this.updateBufferUI());
    this.on(v, "play", () => { this.updatePlayUI(); this.hideBuffering(); this.log("play"); });
    this.on(v, "pause", () => { this.updatePlayUI(); if (this.ready) this.reportProgress(); this.log("pause"); });
    this.on(v, "playing", () => { this.hideBuffering(); this.updatePlayUI(); });
    this.on(v, "waiting", () => { if (this.ready && !this.video.paused) this.showBuffering(); });
    this.on(v, "canplay", () => this.hideBuffering());
    this.on(v, "seeked", () => {
      this.updateProgressUI();
      if (this.danmaku) {
        const now = this.danmaku.time();
        if (!isFinite(this.danmaku.lastTime) || Math.abs(now - this.danmaku.lastTime) > 1.0) {
          this.danmaku.clear();
        }
      }
    });
    this.on(v, "ended", () => this.onEnded());
    this.on(v, "error", () => this.onVideoError());
    this.on(v, "ratechange", () => this.updateSpeedUI());
    this.on(v, "enterpictureinpicture", () => { this.pipActive = true; this.updatePiPUI(); });
    this.on(v, "leavepictureinpicture", () => { this.pipActive = false; this.updatePiPUI(); });

    this.on(this.backBtn, "click", () => this.back());
    this.on(this.panelClose, "click", () => this.closePanel());
    this.on(this.dom.backdrop, "click", () => this.closePanel());

    // 控制条 hover 保持显示
    for (const [node, key] of [[this.top, "top"], [this.bottom, "bottom"]]) {
      this.on(node, "pointerenter", (ev) => { if (ev.pointerType === "mouse") this.holdControls(key); });
      this.on(node, "pointerleave", (ev) => { if (ev.pointerType === "mouse") this.releaseControls(key); });
    }

    this.on(this.root, "pointermove", (ev) => {
      if (ev.pointerType !== "mouse") return;
      if (ev.target && ev.target.closest && ev.target.closest(".kp-panel,.kp-backdrop")) return;
      this.showControls();
    });

    // 弹幕输入
    this.on(this.danmakuInput, "focus", () => {
      this.holdControls("input");
      if (!this.prefs.pauseOnDanmakuEdit || !this.video) return;
      this.danmakuEditWasPlaying = !this.video.paused && !this.video.ended;
      if (this.danmakuEditWasPlaying) {
        this.danmakuEditPaused = true;
        try { this.video.pause(); } catch (_) {}
      }
    });
    this.on(this.danmakuInput, "blur", () => {
      this.releaseControls("input");
      if (!this.danmakuEditPaused) return;
      this.danmakuEditPaused = false;
      if (this.danmakuEditWasPlaying && this.video && this.video.paused &&
          !this.video.ended && !this.destroyed) {
        const p = this.video.play();
        if (p && p.catch) p.catch(() => {});
      }
      this.danmakuEditWasPlaying = false;
    });
    this.on(this.danmakuInput, "keydown", (ev) => {
      if (ev.key === "Enter") { ev.preventDefault(); this.submitDanmaku(); }
      else if (ev.key === "Escape") { this.danmakuInput.blur(); }
    });

    // 舞台手势 / 滚轮
    this.on(this.stage, "pointerdown", (ev) => this.onStagePointerDown(ev));
    this.on(this.stage, "wheel", (ev) => this.onWheel(ev), { passive: false });
    this.on(this.stage, "contextmenu", (ev) => ev.preventDefault());

    // 进度条
    this.bindProgressEvents();

    // 键盘
    this.on(document, "keydown", (ev) => this.onKeyDown(ev));
    this.on(document, "keyup", (ev) => this.onKeyUp(ev));

    // 窗口 / 生命周期
    this.on(window, "pointermove", (ev) => this.onWindowPointerMove(ev), { passive: true });
    this.on(window, "pointerup", (ev) => this.onWindowPointerUp(ev, false));
    this.on(window, "pointercancel", (ev) => this.onWindowPointerUp(ev, true));
    this.on(window, "resize", () => this.onResize());
    this.on(window, "orientationchange", () => setTimeout(() => this.onResize(), 120));
    this.on(window, "pagehide", () => { this.reportProgress(true); });
    this.on(document, "visibilitychange", () => { if (document.visibilityState === "hidden") this.reportProgress(true); });
    this.on(document, "fullscreenchange", () => this.onFullscreenChange());
    this.on(this.video, "webkitbeginfullscreen", () => this.updateFullscreenUI());
    this.on(this.video, "webkitendfullscreen", () => this.updateFullscreenUI());
  }

  bindSkipButton(btn) {
    let timer = null, longFired = false, suppressClick = false;
    const clear = () => { if (timer) { clearTimeout(timer); timer = null; } };
    btn.addEventListener("pointerdown", (ev) => {
      if (ev.button !== 0 && ev.pointerType === "mouse") return;
      longFired = false;
      suppressClick = false;
      clear();
      timer = setTimeout(() => {
        longFired = true;
        this.openSkipDialog();
      }, 600);
    });
    btn.addEventListener("pointerup", (ev) => {
      clear();
      suppressClick = true;
      if (longFired) { ev.preventDefault(); return; }
      this.skipForward();
    });
    btn.addEventListener("pointercancel", clear);
    btn.addEventListener("pointerleave", clear);
    btn.addEventListener("click", () => {
      if (suppressClick) { suppressClick = false; return; }
      this.skipForward();
    });
  }

  // ---------- 数据加载 ----------
  async loadContext() {
    const epJob = (this.plugin && this.src)
      ? fetchJson("/api/episodes?plugin=" + encodeURIComponent(this.plugin) + "&src=" + encodeURIComponent(this.src))
      : Promise.resolve({ roads: [] });
    const histJob = (this.bid && this.plugin)
      ? fetchJson("/api/history?bangumiId=" + encodeURIComponent(this.bid) + "&pluginName=" + encodeURIComponent(this.plugin))
      : Promise.resolve(null);
    const [epRes, histRes] = await Promise.allSettled([epJob, histJob]);
    if (this.destroyed) return;
    if (epRes.status === "fulfilled") {
      this.roads = (epRes.value && epRes.value.roads) || [];
      this.roadsError = "";
    } else {
      this.roads = [];
      this.roadsError = (epRes.reason && epRes.reason.message) || "获取选集失败";
    }
    if (histRes.status === "fulfilled" && histRes.value) {
      this.history = histRes.value.history || null;
    }
    if (this.roads.length) {
      if (this.road >= this.roads.length) this.road = 0;
      const eps = (this.roads[this.road] && this.roads[this.road].episodes) || [];
      if (this.episode > eps.length) this.episode = Math.max(1, eps.length);
      const cur = eps[this.episode - 1];
      if (cur && cur.name && !this.episodeName) this.episodeName = cur.name;
    }
    this.visibleRoad = this.road;
    this.commentsEpisode = this.episodeNumber();
    this.updateTitle();
    this.renderPanel();
  }

  async fetchResolve(url) {
    if (!url) throw new Error("缺少剧集地址");
    return fetchJson("/api/resolve?plugin=" + encodeURIComponent(this.plugin) + "&episodeUrl=" + encodeURIComponent(url));
  }

  mapResolveError(e) {
    const status = e && e.status;
    if (status === 504) return "视频解析超时，请重试";
    if (status === 404) return "未找到可播放的视频源";
    if (status === 499) return "视频解析已取消";
    return "视频解析失败：" + ((e && e.message) || "未知错误");
  }

  mapPlayError(e) {
    const msg = (e && e.message) || "播放器错误";
    return "加载失败，请尝试更换其他视频来源（" + msg + "）";
  }

  async start() {
    const seq = ++this.switchSeq;
    this.showLoading("视频资源解析中");
    const contextPromise = this.loadContext();
    let data = null, err = null;
    try {
      data = await this.fetchResolve(this.episodeUrl);
    } catch (e) {
      err = e;
    }
    await contextPromise;
    if (this.destroyed || seq !== this.switchSeq) return;
    if (err) {
      this.showError("暂时无法播放", this.mapResolveError(err));
      this.log("resolve error", err.message);
      return;
    }
    await this.applySource(data, seq);
  }

  async switchEpisode(idx, roadIdx, opts) {
    opts = opts || {};
    const road = roadIdx == null ? this.road : roadIdx;
    const roadData = this.roads[road];
    const eps = (roadData && roadData.episodes) || [];
    const ep = eps[idx];
    if (!ep) {
      toast("没有可用的播放列表");
      return;
    }
    if (!opts.force && road === this.road && idx === this.episode - 1) return;
    const seq = ++this.switchSeq;
    this.reportProgress();
    this.stopTicker();
    document.querySelectorAll(".sheet-mask").forEach((n) => { try { if (n.__close) n.__close(); } catch (_) {} });
    if (this.panelOpen && this.isFillsWindow()) this.closePanel();
    this.road = road;
    this.episode = idx + 1;
    this.episodeUrl = ep.src || "";
    this.episodeName = ep.name || "";
    this.visibleRoad = road;
    this.rangeIndex = 0;
    this.commentsEpisode = this.episodeNumber();
    this.comments = { items: [], info: null, loading: false, error: "", loadedKey: "", failedKey: "", ascending: this.comments.ascending };
    this.danmakuError = false;
    this.danmakuSourceLabel = "";
    this.lastProgressSent = 0;
    this.updateTitle();
    this.updateURL();
    this.resetForEpisode();
    this.renderPanel();
    if (!this.isFillsWindow()) this.revealCurrentEpisode();
    this.log("switch", "第 " + this.episode + " 集");
    let data;
    try {
      data = await this.fetchResolve(this.episodeUrl);
    } catch (e) {
      if (this.destroyed || seq !== this.switchSeq) return;
      this.showError("暂时无法播放", this.mapResolveError(e));
      this.log("resolve error", e.message);
      return;
    }
    if (this.destroyed || seq !== this.switchSeq) return;
    await this.applySource(data, seq);
  }

  resetForEpisode() {
    this.ready = false;
    this.root.classList.remove("kp-ready");
    this.disposeMedia();
    if (this.danmaku) this.danmaku.clear();
    this.hideBuffering();
    this.updatePlayUI();
    this.updateTimeUI();
    this.updateBufferUI();
    this.showLoading("视频资源解析中");
  }

  disposeMedia() {
    if (this.hls) {
      try { this.hls.destroy(); } catch (_) {}
      this.hls = null;
    }
    if (this.video) kpDisposeVideo(this.video);
  }

  attachAndWait(data, seq) {
    this.disposeMedia();
    const video = this.video;
    const looksHls = data.streamType === "hls" || /\.m3u8(\?|#|$)/i.test(data.originalUrl || "");
    return new Promise((resolve, reject) => {
      let settled = false;
      let timer = null;
      const cleanup = () => {
        if (timer) clearTimeout(timer);
        video.removeEventListener("loadedmetadata", onMeta);
        video.removeEventListener("error", onErr);
      };
      const finish = (fn, arg) => {
        if (settled) return;
        settled = true;
        cleanup();
        fn(arg);
      };
      const onMeta = () => finish(resolve);
      const onErr = () => {
        const err = video.error;
        const map = { 1: "播放被中止", 2: "网络错误", 3: "视频解码失败", 4: "浏览器不支持该视频格式" };
        finish(reject, new Error(err && map[err.code] ? map[err.code] : "视频加载失败"));
      };
      video.addEventListener("loadedmetadata", onMeta);
      video.addEventListener("error", onErr);
      timer = setTimeout(() => finish(reject, new Error("播放器加载超时")), 30000);

      (async () => {
        try {
          let useHlsJs = false;
          if (looksHls) {
            try {
              await ensureHlsLoaded();
              if (settled || this.destroyed || (seq != null && seq !== this.switchSeq)) return;
              useHlsJs = typeof Hls !== "undefined" && Hls.isSupported();
            } catch (e) {
              if (!nativeHlsSupported(video)) throw e;
              this.log("hls", "hls.js load failed, fallback to native");
            }
          }
          if (looksHls && useHlsJs) {
            const hls = new Hls({
              enableWorker: true,
              lowLatencyMode: false,
              maxBufferLength: 30,
              maxMaxBufferLength: 60,
              backBufferLength: 30,
            });
            this.hls = hls;
            let netRetry = 0, mediaRetry = 0;
            hls.on(Hls.Events.ERROR, (_, info) => {
              if (!info.fatal) return;
              this.log("hls", info.type + " / " + info.details);
              if (info.type === Hls.ErrorTypes.NETWORK_ERROR && netRetry < 2) { netRetry++; hls.startLoad(); return; }
              if (info.type === Hls.ErrorTypes.MEDIA_ERROR && mediaRetry < 2) { mediaRetry++; hls.recoverMediaError(); return; }
              const msg = "HLS 错误：" + (info.details || info.type);
              if (settled) {
                if (!this.destroyed && (seq == null || seq === this.switchSeq)) this.showError("暂时无法播放", "加载失败，请尝试更换其他视频来源（" + msg + "）");
                return;
              }
              finish(reject, new Error(msg));
            });
            hls.on(Hls.Events.MANIFEST_PARSED, () => this.log("hls", "manifest parsed"));
            hls.loadSource(data.playUrl);
            hls.attachMedia(video);
          } else {
            if (looksHls) this.log("hls", "using native hls");
            video.src = data.playUrl;
            video.load();
          }
        } catch (e) {
          finish(reject, e);
        }
      })();
    });
  }

  async applySource(data, seq) {
    this.source = data;
    this.log("resolve", (data.pluginName || "") + " / " + (data.streamType || "unknown"));
    this.showLoading("视频资源解析成功, 播放器加载中");
    try {
      await this.attachAndWait(data, seq);
    } catch (e) {
      if (this.destroyed || seq !== this.switchSeq) return;
      this.showError("暂时无法播放", this.mapPlayError(e));
      this.log("error", e.message);
      return;
    }
    if (this.destroyed || seq !== this.switchSeq) return;

    this.video.playbackRate = this.prefs.rate;
    this.video.volume = this.prefs.volume;
    this.video.muted = this.prefs.muted;
    this.applyAspect();
    this.applyBrightness();
    this.updateSpeedUI();
    this.updatePlayUI();
    this.updateTimeUI();
    this.updateBufferUI();
    this.hideError();
    this.ready = true;
    this.root.classList.add("kp-ready");
    this.hideLoading();
    this.updateTitle();
    this.showControls();
    this.startTicker();
    this.startProgressTimer();
    this.tryResume();
    try {
      await this.video.play();
    } catch (_) {
      this.log("autoplay", "浏览器阻止自动播放，等待用户点击播放");
      this.updatePlayUI();
      this.showControls();
    }
    this.loadDanmaku(seq);
    if (!this.collectAvailable) this.loadCollect();
    if (this.tab === "comments" && !this.isFillsWindow()) this.ensureComments();
    this.log("ready", "第 " + this.episode + " 集");
  }

  tryResume() {
    if (!this.history || !this.history.progresses) return;
    const prog = this.history.progresses[String(this.episode)];
    if (!prog || !(prog.progressMs > 5000)) return;
    if (prog.road != null && Number(prog.road) !== Number(this.road)) return;
    const dur = this.video.duration || 0;
    let target = prog.progressMs / 1000;
    if (dur && target >= dur - 5) target = 0;
    if (target <= 1) return;
    try {
      this.video.currentTime = target;
      toast("已从 " + kpFormatClock(target) + " 继续播放");
      this.log("resume", kpFormatClock(target));
    } catch (_) {}
  }

  // ---------- 加载 / 错误 ----------
  showLoading(text) {
    this.loading = true;
    this.ready = false;
    this.root.classList.remove("kp-ready");
    this.root.classList.add("kp-loading-active");
    this.root.classList.remove("kp-error-active");
    this.loadingText.textContent = text || "视频资源解析中";
    this.loadingEl.style.display = "flex";
    this.errorEl.style.display = "none";
    this.hideBuffering();
    this.controlsVisible = true;
    this.root.classList.add("kp-controls-visible");
    this.root.classList.remove("kp-cursor-hidden");
    this.clearHideTimer();
  }

  hideLoading() {
    this.loading = false;
    this.loadingEl.style.display = "none";
    this.root.classList.remove("kp-loading-active");
    this.resetHideTimer();
  }

  showError(title, msg) {
    this.loading = false;
    this.ready = false;
    this.error = { title, msg };
    this.root.classList.remove("kp-ready", "kp-loading-active");
    this.root.classList.add("kp-error-active");
    this.loadingEl.style.display = "none";
    this.errorTitle.textContent = title || "暂时无法播放";
    this.errorMsg.textContent = msg || "";
    this.errorEl.style.display = "flex";
    this.hideBuffering();
    this.controlsVisible = true;
    this.root.classList.add("kp-controls-visible");
    this.root.classList.remove("kp-cursor-hidden");
    this.clearHideTimer();
  }

  hideError() {
    this.error = null;
    this.errorEl.style.display = "none";
    this.root.classList.remove("kp-error-active");
  }

  showBuffering() {
    if (!this.dom || !this.dom.buffering) return;
    this.dom.buffering.classList.add("is-active");
  }

  hideBuffering() {
    if (this.dom && this.dom.buffering) this.dom.buffering.classList.remove("is-active");
  }

  onVideoError() {
    if (!this.ready) return;
    const err = this.video.error;
    const map = { 1: "播放被中止", 2: "网络错误", 3: "视频解码失败", 4: "浏览器不支持该视频格式" };
    const msg = err && map[err.code] ? map[err.code] : "播放器报告错误";
    this.showError("暂时无法播放", "加载失败，请尝试更换其他视频来源（" + msg + "）");
    this.log("video error", msg);
  }

  // ---------- 控件显隐 ----------
  showControls(restart) {
    if (restart === undefined) restart = true;
    this.controlsVisible = true;
    this.root.classList.add("kp-controls-visible");
    this.root.classList.remove("kp-cursor-hidden");
    if (restart) this.resetHideTimer();
  }

  hideControls() {
    if (!this.canHideControls()) return;
    this.controlsVisible = false;
    this.root.classList.remove("kp-controls-visible");
    if (this.isFullscreen()) this.root.classList.add("kp-cursor-hidden");
  }

  toggleControls() {
    if (this.controlsVisible) this.hideControls();
    else this.showControls();
  }

  canHideControls() {
    if (!this.ready || this.loading || this.error) return false;
    if (this.holds.size) return false;
    if (this.panelOpen) return false;
    if (this.progressDrag || this.pointer) return false;
    if (document.querySelector(".sheet-mask, .menu")) return false;
    const ae = document.activeElement;
    if (ae && (ae.tagName === "INPUT" || ae.tagName === "TEXTAREA" || ae.tagName === "SELECT" || ae.isContentEditable)) return false;
    return true;
  }

  clearHideTimer() {
    if (this.hideTimer) { clearTimeout(this.hideTimer); this.hideTimer = null; }
  }

  resetHideTimer() {
    this.clearHideTimer();
    const tick = (delay) => {
      this.hideTimer = setTimeout(() => {
        this.hideTimer = null;
        if (this.destroyed) return;
        if (this.canHideControls()) this.hideControls();
        else if (this.controlsVisible) tick(700);
      }, delay);
    };
    tick(4000);
  }

  holdControls(key) {
    this.holds.add(key);
    this.clearHideTimer();
    this.showControls(false);
  }

  releaseControls(key) {
    this.holds.delete(key);
    if (!this.holds.size) this.resetHideTimer();
  }

  onResize() {
    if (!this.root) return;
    const wasFills = this._fillsWindow;
    this._fillsWindow = this.isFillsWindow();
    if (wasFills !== this._fillsWindow && this.panelOpen && this._fillsWindow === false) {
      this.closePanel();
    }
    if (this.danmaku) this.danmaku.resize();
    this.showControls();
  }

  isFillsWindow() {
    return window.innerWidth > window.innerHeight;
  }

  // ---------- 播放控制 ----------
  togglePlay() {
    if (!this.ready) return;
    this.showControls();
    if (this.video.paused || this.video.ended) {
      if (this.video.ended) this.video.currentTime = 0;
      const p = this.video.play();
      if (p && p.catch) p.catch(() => { toast("播放失败，请重试"); this.updatePlayUI(); });
    } else {
      this.video.pause();
    }
  }

  updatePlayUI() {
    if (!this.playBtn) return;
    const playing = !this.video.paused && !this.video.ended;
    this.playBtn.innerHTML = ICONS[playing ? "pause" : "play_arrow"] || "";
    const label = playing ? "暂停" : "播放";
    this.playBtn.title = label;
    this.playBtn.setAttribute("aria-label", label);
  }

  nextEpisode() {
    if (!this.roads.length) { toast("选集尚未加载"); return; }
    const eps = (this.roads[this.road] && this.roads[this.road].episodes) || [];
    if (this.episode >= eps.length) { toast("已经是最新一集"); return; }
    toast("正在加载" + (eps[this.episode].name || ("第" + (this.episode + 1) + "集")));
    this.switchEpisode(this.episode, this.road);
  }

  prevEpisode() {
    if (!this.roads.length) return;
    if (this.episode <= 1) { toast("已经是第一集"); return; }
    this.switchEpisode(this.episode - 2, this.road);
  }

  onEnded() {
    this.updatePlayUI();
    this.showControls();
    this.reportProgress();
    if (this.prefs.autoNext && this.roads.length) {
      const eps = (this.roads[this.road] && this.roads[this.road].episodes) || [];
      if (this.episode < eps.length) {
        const next = eps[this.episode];
        toast("正在加载" + (next.name || ("第" + (this.episode + 1) + "集")));
        this.switchEpisode(this.episode, this.road);
        return;
      }
    }
    toast("已播放完毕");
  }

  setRate(s) {
    s = Number(s) || 1;
    if (!KP_PLAY_SPEEDS.includes(s)) s = 1;
    this.prefs.rate = s;
    kpSavePrefs(this.prefs);
    if (this.video) this.video.playbackRate = s;
    this.updateSpeedUI();
    this.log("speed", kpFormatSpeed(s));
    this.showSpeedHud(s);
  }

  updateSpeedUI() {
    if (this.speedBtn) this.speedBtn.textContent = kpSpeedButtonLabel(this.prefs.rate);
  }

  applyAspect() {
    const fit = this.prefs.fit;
    this.frame.classList.toggle("is-43", fit === "4:3");
    this.video.style.objectFit = fit === "4:3" ? "fill" : fit;
    const label = (KP_ASPECTS.find((a) => a.value === fit) || KP_ASPECTS[0]).label;
    if (this.aspectBtn) { this.aspectBtn.title = "视频比例：" + label; this.aspectBtn.setAttribute("aria-label", "视频比例：" + label); }
  }

  setAspect(v) {
    this.prefs.fit = ["contain", "cover", "fill", "4:3"].includes(v) ? v : "contain";
    kpSavePrefs(this.prefs);
    this.applyAspect();
    this.log("aspect", this.prefs.fit);
  }

  applyBrightness() {
    if (this.video) this.video.style.filter = this.brightness == null ? "" : "brightness(" + kpClamp(Number(this.brightness), 0.15, 1).toFixed(3) + ")";
  }

  setVolume(v, opts) {
    opts = opts || {};
    if (!this.video) return;
    const val = kpClamp(Number(v), 0, 1);
    try { this.video.volume = val; } catch (_) {}
    if (val > 0 && this.video.muted) this.video.muted = false;
    this.prefs.volume = val;
    this.prefs.muted = this.video.muted;
    kpSavePrefs(this.prefs);
    if (!opts.silent) this.showAdjustHud("volume", val);
  }

  toggleMute() {
    if (!this.video) return;
    this.video.muted = !this.video.muted;
    this.prefs.muted = this.video.muted;
    kpSavePrefs(this.prefs);
    this.showAdjustHud("volume", this.video.muted ? 0 : this.video.volume);
    this.log("mute", this.video.muted ? "on" : "off");
  }

  seekTo(t, showHud) {
    if (!this.ready) return;
    const dur = this.video.duration || 0;
    const target = kpClamp(Number(t) || 0, 0, dur > 0 ? dur : Number(t) || 0);
    try { this.video.currentTime = target; } catch (_) {}
    if (this.danmaku) this.danmaku.clear();
    if (showHud !== false) this.showSeekHud(0, target, dur);
    this.updateProgressUI();
    this.showControls();
  }

  seekBy(delta, showHud) {
    if (!this.ready) return;
    const dur = this.video.duration || 0;
    const target = kpClamp((this.video.currentTime || 0) + delta, 0, dur > 0 ? dur : 0);
    try { this.video.currentTime = target; } catch (_) {}
    if (this.danmaku) this.danmaku.clear();
    if (showHud !== false) this.showSeekHud(delta, target, dur);
    this.updateProgressUI();
    this.showControls();
  }

  skipForward() {
    this.seekBy(this.prefs.skip, true);
    this.showControls();
  }

  back() {
    this.reportProgress(true);
    try { if (document.fullscreenElement) document.exitFullscreen().catch(() => {}); } catch (_) {}
    if (window.history.length > 1) window.history.back();
    else if (this.bid) go("/bangumi", { id: this.bid });
    else go("/home");
  }

  reload() {
    renderPlayer(this.buildParams());
  }

  // ---------- HUD ----------
  showHud(opts) {
    if (!this.hud || !this.hud.root) return;
    this.hud.root.className = "kp-hud is-visible" + (opts.kind ? " is-" + opts.kind : "");
    this.hud.icon.innerHTML = ICONS[opts.icon] || "";
    this.hud.title.textContent = opts.title || "";
    this.hud.sub.textContent = opts.sub || "";
    const hasBar = typeof opts.progress === "number" && isFinite(opts.progress);
    this.hud.bar.style.display = hasBar ? "" : "none";
    if (hasBar) this.hud.fill.style.width = kpClamp(opts.progress, 0, 1) * 100 + "%";
    clearTimeout(this.hudTimer);
    this.hudTimer = setTimeout(() => this.hideHud(), opts.duration || 900);
  }

  hideHud() {
    if (this.hud && this.hud.root) this.hud.root.classList.remove("is-visible");
  }

  showSeekHud(delta, target, duration) {
    const forward = delta >= 0;
    let title;
    if (Math.abs(delta) < 0.5) title = "跳转";
    else title = (forward ? "+" : "−") + Math.round(Math.abs(delta)) + " 秒";
    this.showHud({
      kind: "seek",
      icon: forward ? "fast_forward" : "fast_rewind",
      title,
      sub: kpFormatClock(target) + " / " + kpFormatClock(duration),
      progress: duration > 0 ? target / duration : 0,
      duration: 900,
    });
  }

  showSpeedHud(speed) {
    this.showHud({
      kind: "speed",
      icon: "speed",
      title: kpFormatSpeed(speed),
      sub: "倍速播放",
      duration: 800,
    });
  }

  showAdjustHud(kind, value) {
    const v = kpClamp(Number(value) || 0, 0, 1);
    const pct = Math.round(v * 100);
    if (kind === "brightness") {
      this.showHud({ kind: "brightness", icon: "brightness_high", title: "亮度 " + pct + "%", sub: "上下滑动调整画面亮度", progress: v, duration: 900 });
    } else {
      const icon = v <= 0 ? "volume_off" : v < 0.45 ? "volume_down" : "volume_up";
      this.showHud({ kind: "volume", icon, title: "音量 " + pct + "%", sub: "上下滑动 / 滚轮调整", progress: v, duration: 900 });
    }
  }

  // ---------- 全屏 / PiP / 截图 ----------
  isIOS() {
    return /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  }

  isFullscreen() {
    return !!(document.fullscreenElement || this.fullscreenPseudo);
  }

  async toggleFullscreen() {
    if (!this.root) return;
    if (this.isFullscreen()) {
      if (document.fullscreenElement) { try { await document.exitFullscreen(); } catch (_) {} }
      this.fullscreenPseudo = false;
      this.root.classList.remove("is-fs");
      this.updateFullscreenUI();
      return;
    }
    if (document.documentElement.requestFullscreen && !this.isIOS()) {
      try {
        await document.documentElement.requestFullscreen();
        this.fullscreenPseudo = false;
        this.root.classList.add("is-fs");
        this.updateFullscreenUI();
        this.onFullscreenChange();
        return;
      } catch (_) {}
    }
    // iOS / 不支持原生全屏：CSS 伪全屏（保留自绘控制层）
    this.fullscreenPseudo = true;
    this.root.classList.add("is-fs");
    this.updateFullscreenUI();
    this.onFullscreenChange();
    if (this.isIOS()) toast("已进入网页全屏（iOS 浏览器不会隐藏地址栏）");
  }

  onFullscreenChange() {
    const fs = this.isFullscreen();
    this.root.classList.toggle("is-fs", fs);
    if (fs) {
      if (this.panelOpen && this.isFillsWindow()) this.closePanel();
      if (this.danmaku) this.danmaku.clear();
      if (screen.orientation && screen.orientation.lock && kpIsCompact()) {
        try { screen.orientation.lock("landscape").catch(() => {}); } catch (_) {}
      }
    } else {
      this.fullscreenPseudo = false;
      if (screen.orientation && screen.orientation.unlock) {
        try { screen.orientation.unlock(); } catch (_) {}
      }
    }
    this.updateFullscreenUI();
    this.showControls();
    this.log("fullscreen", fs ? "on" : "off");
  }

  updateFullscreenUI() {
    if (!this.fullscreenBtn) return;
    const fs = this.isFullscreen();
    this.fullscreenBtn.innerHTML = ICONS[fs ? "fullscreen_exit" : "fullscreen"] || "";
    const label = fs ? "退出全屏" : "全屏";
    this.fullscreenBtn.title = label;
    this.fullscreenBtn.setAttribute("aria-label", label);
  }

  async togglePiP() {
    if (!pipSupported(this.video)) { toast("当前浏览器不支持画中画"); return; }
    await togglePictureInPicture(this.video);
    this.pipActive = document.pictureInPictureElement === this.video || this.video.webkitPresentationMode === "picture-in-picture";
    this.updatePiPUI();
    this.log("pip", this.pipActive ? "on" : "off");
  }

  updatePiPUI() {
    if (!this.pipBtn) return;
    if (!pipSupported(this.video)) { this.pipBtn.style.display = "none"; return; }
    this.pipBtn.title = this.pipActive ? "退出画中画" : "画中画";
    this.pipBtn.setAttribute("aria-label", this.pipBtn.title);
  }

  async captureScreenshot() {
    if (!this.ready || !this.video || this.video.readyState < 2 || !this.video.videoWidth) {
      toast("暂未获取到画面，请等视频显示后重试");
      return;
    }
    try {
      const canvas = document.createElement("canvas");
      canvas.width = this.video.videoWidth;
      canvas.height = this.video.videoHeight;
      const ctx = canvas.getContext("2d");
      ctx.drawImage(this.video, 0, 0, canvas.width, canvas.height);
      const blob = await new Promise((resolve, reject) => {
        try { canvas.toBlob((b) => b ? resolve(b) : reject(new Error("截图失败")), "image/png"); }
        catch (e) { reject(e); }
      });
      const url = URL.createObjectURL(blob);
      const a = el("a", { href: url, download: this.screenshotFilename() });
      document.body.append(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
      this.playShotFeedback();
      toast("截图已保存");
      this.log("screenshot", this.screenshotFilename());
    } catch (e) {
      toast("截图失败：" + ((e && e.message) || "浏览器限制"));
    }
  }

  screenshotFilename() {
    const series = (this.seriesTitle || "Kazumi").replace(/[\\/:*?"<>|\s]+/g, "_").slice(0, 40);
    const ep = (this.episodeName || ("第" + this.episode + "集")).replace(/[\\/:*?"<>|\s]+/g, "_").slice(0, 20);
    return "Kazumi_" + series + "_" + ep + "_" + kpFormatClock(this.video.currentTime || 0).replace(/:/g, "-") + ".png";
  }

  playShotFeedback() {
    if (!this.dom.feedback) return;
    this.dom.feedback.classList.remove("is-active");
    void this.dom.feedback.offsetWidth;
    this.dom.feedback.classList.add("is-active");
    clearTimeout(this.shotTimer);
    this.shotTimer = setTimeout(() => this.dom.feedback.classList.remove("is-active"), 480);
  }

  // ---------- 收藏 ----------
  async loadCollect() {
    if (!this.bid) { this.collectAvailable = false; this.updateCollectUI(); return; }
    try {
      const data = await fetchJson("/api/collect?bangumiId=" + encodeURIComponent(this.bid));
      if (this.destroyed) return;
      this.collectType = Number(data.type) || 0;
      this.collectAvailable = true;
    } catch (_) {
      if (this.destroyed) return;
      this.collectAvailable = false;
    }
    this.updateCollectUI();
  }

  updateCollectUI() {
    if (!this.collectBtn) return;
    if (!this.bid || !this.collectAvailable) { this.collectBtn.style.display = "none"; return; }
    const t = KP_COLLECT_TYPES.find((x) => x.value === this.collectType) || KP_COLLECT_TYPES[0];
    this.collectBtn.style.display = "";
    this.collectBtn.innerHTML = ICONS[t.icon] || ICONS.favorite_border || "";
    this.collectBtn.title = "收藏：" + t.label;
    this.collectBtn.setAttribute("aria-label", "收藏：" + t.label);
  }

  async setCollect(type) {
    if (!this.bid) return;
    try {
      const data = await fetchJson("/api/collect", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ bangumiId: parseInt(this.bid, 10), type }),
      });
      this.collectType = Number(data.type) || 0;
      this.collectAvailable = true;
      this.updateCollectUI();
      const t = KP_COLLECT_TYPES.find((x) => x.value === this.collectType) || KP_COLLECT_TYPES[0];
      toast(this.collectType ? "已标记为「" + t.label + "」" : "已取消收藏");
    } catch (e) {
      toast("收藏失败：" + ((e && e.message) || "请稍后重试"));
    }
  }

  // ---------- 进度 / 标题 / 日志 ----------
  currentEpisode() {
    const eps = (this.roads[this.road] && this.roads[this.road].episodes) || [];
    return eps[this.episode - 1] || null;
  }

  episodeNumber() {
    const ep = this.currentEpisode();
    const name = (ep && ep.name) || this.episodeName || "";
    const m = /第?\s*0*(\d+)/.exec(name);
    if (m) return parseInt(m[1], 10) || this.episode;
    return this.episode;
  }

  updateTitle() {
    const ep = this.currentEpisode();
    const label = ep ? kpShortEpisodeLabel(ep, this.episode - 1) : (this.episodeName || String(this.episode));
    if (this.titleEl) this.titleEl.textContent = " " + this.seriesTitle + " [" + label + "]";
    document.title = this.seriesTitle + " [" + label + "] - Kazumi";
  }

  buildParams() {
    const ep = this.currentEpisode();
    const pp = {
      plugin: this.plugin,
      episodeUrl: this.episodeUrl,
      title: (this.seriesTitle ? this.seriesTitle + " · " : "") + (this.episodeName || (ep && ep.name) || ""),
      episode: String(this.episode),
      road: String(this.road),
      src: this.src,
    };
    if (this.bid) pp.bid = this.bid;
    if (this.seriesTitle) pp.series = this.seriesTitle;
    if (this.episodeName) pp.epname = this.episodeName;
    return pp;
  }

  updateURL() {
    const pp = this.buildParams();
    const qs = Object.entries(pp).map(([k, v]) => encodeURIComponent(k) + "=" + encodeURIComponent(v)).join("&");
    try { history.replaceState(history.state, "", "#/play?" + qs); } catch (_) {}
  }

  reportProgress(beacon) {
    if (!this.bid || !this.plugin || !this.video || !this.episodeUrl) return;
    const t = this.video.currentTime || 0;
    if (!(t >= 5)) return;
    const epName = this.episodeName || ((this.currentEpisode() || {}).name) || "";
    const payload = {
      bangumiId: parseInt(this.bid, 10),
      pluginName: this.plugin,
      episode: this.episode,
      road: this.road,
      progressMs: Math.floor(t * 1000),
      lastSrc: this.episodeUrl,
      episodeName: epName,
      deviceId: getDeviceId(),
      src: this.src || "",
    };
    const body = JSON.stringify(payload);
    if (beacon && navigator.sendBeacon) {
      try {
        navigator.sendBeacon("/api/history/progress", new Blob([body], { type: "application/json" }));
        return;
      } catch (_) {}
    }
    fetch("/api/history/progress", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body,
      keepalive: true,
    }).catch(() => {});
  }

  startProgressTimer() {
    if (this.progressTimer) clearInterval(this.progressTimer);
    this.progressTimer = setInterval(() => {
      if (!this.video || this.video.paused || !this.ready) return;
      const t = Math.floor(this.video.currentTime || 0);
      if (t === this.lastProgressSent) return;
      this.lastProgressSent = t;
      this.reportProgress();
    }, 5000);
  }

  log(msg, detail) {
    const line = detail ? msg + " · " + detail : msg;
    this.logs.push({ t: Date.now(), msg: line });
    if (this.logs.length > 200) this.logs.shift();
  }

  // ---------- 进度条 ----------
  updateTimeUI() {
    if (!this.video || !this.timeCurEl) return;
    const cur = this.video.currentTime || 0;
    const dur = isFinite(this.video.duration) ? this.video.duration : 0;
    this.timeCurEl.textContent = kpFormatClock(cur);
    this.timeDurEl.textContent = kpFormatClock(dur);
    if (this.progressEl) {
      this.progressEl.setAttribute("aria-valuemax", String(Math.round(dur)));
      this.progressEl.setAttribute("aria-valuenow", String(Math.round(cur)));
      this.progressEl.setAttribute("aria-valuetext", kpFormatClock(cur) + " / " + kpFormatClock(dur));
    }
  }

  updateBufferUI() {
    if (!this.video || !this.bufferedEl) return;
    const dur = isFinite(this.video.duration) ? this.video.duration : 0;
    let end = 0;
    try {
      const ranges = this.video.buffered;
      const cur = this.video.currentTime || 0;
      for (let i = 0; i < ranges.length; i++) {
        if (ranges.start(i) <= cur + 0.25 && ranges.end(i) >= cur) end = Math.max(end, ranges.end(i));
      }
      if (!end && ranges.length) end = ranges.end(ranges.length - 1);
    } catch (_) {}
    this.bufferedEl.style.width = dur > 0 ? kpClamp(end / dur, 0, 1) * 100 + "%" : "0%";
  }

  updateProgressUI() {
    if (!this.video || !this.playedEl) return;
    if (this.progressDrag) return;
    const dur = isFinite(this.video.duration) ? this.video.duration : 0;
    const cur = this.video.currentTime || 0;
    const frac = dur > 0 ? kpClamp(cur / dur, 0, 1) : 0;
    this.playedEl.style.width = frac * 100 + "%";
    this.thumbEl.style.left = frac * 100 + "%";
    this.updateTimeUI();
  }

  startTicker() {
    this.stopTicker();
    this.ticker = setInterval(() => {
      if (!this.video || this.progressDrag) return;
      this.updateProgressUI();
      if (!this.video.paused) this.updateBufferUI();
    }, 250);
  }

  stopTicker() {
    if (this.ticker) { clearInterval(this.ticker); this.ticker = null; }
  }

  bindProgressEvents() {
    const bar = this.progressEl;
    const fracAt = (ev) => {
      const r = bar.getBoundingClientRect();
      return r.width > 0 ? kpClamp((ev.clientX - r.left) / r.width, 0, 1) : 0;
    };
    const dur = () => (isFinite(this.video.duration) ? this.video.duration : 0);
    const paint = (frac) => {
      const d = dur();
      const t = frac * d;
      this.playedEl.style.width = frac * 100 + "%";
      this.thumbEl.style.left = frac * 100 + "%";
      this.timeCurEl.textContent = kpFormatClock(t);
      this.previewEl.textContent = kpFormatClock(t);
      this.previewEl.style.left = frac * 100 + "%";
      this.previewEl.classList.add("is-visible");
    };
    const hidePreview = () => this.previewEl.classList.remove("is-visible");

    this.on(bar, "pointerdown", (ev) => {
      if (ev.button !== undefined && ev.button !== 0) return;
      if (!this.ready || dur() <= 0) return;
      ev.preventDefault();
      ev.stopPropagation();
      const frac = fracAt(ev);
      const target = frac * dur();
      this.progressDrag = {
        pointerId: ev.pointerId,
        wasPlaying: !this.video.paused && !this.video.ended,
        target,
        cancelled: false,
        frac,
      };
      try { bar.setPointerCapture(ev.pointerId); } catch (_) {}
      this.holdControls("progress");
      this.showControls(false);
      try { this.video.pause(); } catch (_) {}
      paint(frac);
    });
    this.on(bar, "pointermove", (ev) => {
      if (this.progressDrag && ev.pointerId === this.progressDrag.pointerId) {
        ev.preventDefault();
        const frac = fracAt(ev);
        this.progressDrag.frac = frac;
        this.progressDrag.target = frac * dur();
        paint(frac);
        return;
      }
      if (ev.pointerType === "mouse" && this.ready && dur() > 0) {
        const frac = fracAt(ev);
        this.previewEl.textContent = kpFormatClock(frac * dur());
        this.previewEl.style.left = frac * 100 + "%";
        this.previewEl.classList.add("is-visible");
      }
    });
    const finishDrag = (ev, cancelled) => {
      const d = this.progressDrag;
      if (!d || (ev && ev.pointerId !== d.pointerId)) return;
      this.progressDrag = null;
      try { bar.releasePointerCapture(d.pointerId); } catch (_) {}
      this.releaseControls("progress");
      hidePreview();
      if (!cancelled && isFinite(d.target)) {
        try { this.video.currentTime = d.target; } catch (_) {}
        if (this.danmaku) this.danmaku.clear();
        this.log("seek", kpFormatClock(d.target));
        this.updateProgressUI();
      }
      if (d.wasPlaying && !cancelled) {
        const p = this.video.play();
        if (p && p.catch) p.catch(() => {});
      } else if (cancelled) {
        this.updateProgressUI();
      }
      this.showControls();
    };
    this.on(bar, "pointerup", (ev) => finishDrag(ev, false));
    this.on(bar, "pointercancel", (ev) => finishDrag(ev, true));
    this.on(bar, "pointerleave", () => { if (!this.progressDrag) hidePreview(); });
    this.on(bar, "keydown", (ev) => {
      if (ev.key === "ArrowLeft") { ev.preventDefault(); ev.stopPropagation(); this.seekBy(-5, true); }
      else if (ev.key === "ArrowRight") { ev.preventDefault(); ev.stopPropagation(); this.seekBy(5, true); }
      else if (ev.key === "Home") { ev.preventDefault(); ev.stopPropagation(); this.seekTo(0, true); }
      else if (ev.key === "End") { ev.preventDefault(); ev.stopPropagation(); this.seekTo(dur(), true); }
    });
  }

  // ---------- 舞台手势 ----------
  onStagePointerDown(ev) {
    if (ev.button !== undefined && ev.button !== 0) return;
    if (this.pointer) return;
    const t = ev.target;
    if (t && t.closest && t.closest(".kp-top,.kp-bottom,.kp-panel,.kp-hud,.kp-loading,.kp-error,.kp-backdrop,.kp-buffering")) return;
    if (!this.ready) return;
    const rect = this.stage.getBoundingClientRect();
    const p = {
      id: ev.pointerId,
      isMouse: ev.pointerType === "mouse",
      x0: ev.clientX,
      y0: ev.clientY,
      rect,
      moved: false,
      mode: null,
      long: false,
      prevRate: null,
      target: null,
      wasControlsVisible: this.controlsVisible,
      startTime: this.video.currentTime || 0,
      startVolume: this.video.volume,
      startBrightness: this.brightness == null ? 1 : this.brightness,
      longTimer: null,
    };
    this.pointer = p;
    if (p.isMouse) this.showControls();
    p.longTimer = setTimeout(() => {
      if (this.pointer !== p || p.moved || p.mode) return;
      p.long = true;
      p.prevRate = this.video.playbackRate || 1;
      try { this.video.playbackRate = 2.0; } catch (_) {}
      this.showSpeedHud(2.0);
      this.log("longpress", "2.0x");
    }, 560);
  }

  endLongPress(p) {
    if (!p) return;
    if (p.prevRate != null) {
      try { this.video.playbackRate = p.prevRate; } catch (_) {}
      p.prevRate = null;
    }
    this.hideHud();
  }

  onWindowPointerMove(ev) {
    const p = this.pointer;
    if (!p || ev.pointerId !== p.id) return;
    const dx = ev.clientX - p.x0;
    const dy = ev.clientY - p.y0;
    if (Math.hypot(dx, dy) > 8) p.moved = true;
    if (p.long) {
      if (p.moved) {
        clearTimeout(p.longTimer);
        this.endLongPress(p);
        p.long = false;
      }
      return;
    }
    if (p.moved && !p.mode) {
      clearTimeout(p.longTimer);
      if (!p.isMouse) {
        if (Math.abs(dx) > Math.abs(dy)) {
          p.mode = "seek";
          p.startTime = this.video.currentTime || 0;
          p.target = p.startTime;
          this.showSeekHud(0, p.startTime, isFinite(this.video.duration) ? this.video.duration : 0);
        } else {
          p.mode = "adjust";
          p.side = (p.x0 - p.rect.left) < p.rect.width / 2 ? "brightness" : "volume";
          p.startVolume = this.video.volume;
          p.startBrightness = this.brightness == null ? 1 : this.brightness;
        }
      }
    }
    if (p.mode === "seek") {
      const dur = isFinite(this.video.duration) ? this.video.duration : 0;
      const target = kpClamp(p.startTime + dx * 180 / Math.max(1, p.rect.width), 0, dur > 0 ? dur : p.startTime);
      p.target = target;
      this.showSeekHud(target - p.startTime, target, dur);
      return;
    }
    if (p.mode === "adjust") {
      const ratio = -dy / Math.max(1, p.rect.height);
      if (p.side === "brightness") {
        this.brightness = kpClamp(p.startBrightness + ratio * 1.2, 0.15, 1);
        this.applyBrightness();
        this.showAdjustHud("brightness", this.brightness);
      } else {
        const val = kpClamp(p.startVolume + ratio * 1.2, 0, 1);
        this.setVolume(val, { silent: true });
        this.showAdjustHud("volume", this.video.volume);
      }
    }
  }

  onWindowPointerUp(ev, cancelled) {
    const p = this.pointer;
    if (!p || ev.pointerId !== p.id) return;
    clearTimeout(p.longTimer);
    if (p.long) {
      this.endLongPress(p);
      this.pointer = null;
      this.showControls();
      return;
    }
    if (p.mode === "seek") {
      if (!cancelled && p.target != null) {
        try { this.video.currentTime = p.target; } catch (_) {}
        if (this.danmaku) this.danmaku.clear();
        this.updateProgressUI();
        this.log("seek", kpFormatClock(p.target));
      }
      this.pointer = null;
      this.hideHud();
      this.showControls();
      return;
    }
    if (p.mode === "adjust") {
      this.prefs.volume = this.video.volume;
      this.prefs.brightness = this.brightness;
      kpSavePrefs(this.prefs);
      this.pointer = null;
      this.hideHud();
      this.showControls();
      return;
    }
    this.pointer = null;
    if (cancelled || p.moved) return;
    const now = performance.now();
    if (now - this.lastTap < 320) {
      clearTimeout(this.tapTimer);
      this.lastTap = 0;
      if (p.isMouse) this.toggleFullscreen();
      else this.togglePlay();
      return;
    }
    this.lastTap = now;
    this.tapTimer = setTimeout(() => {
      this.tapTimer = null;
      this.lastTap = 0;
      if (p.isMouse) {
        this.togglePlay();
      } else if (p.wasControlsVisible) {
        if (this.canHideControls()) this.hideControls();
      } else {
        this.showControls();
      }
    }, 260);
  }

  onWheel(ev) {
    if (!this.ready) return;
    if (ev.ctrlKey) return;
    if (ev.target && ev.target.closest && ev.target.closest(".kp-panel,.kp-bottom,.kp-top")) return;
    ev.preventDefault();
    const delta = -ev.deltaY * 0.002;
    if (!delta) return;
    this.setVolume(this.video.volume + delta);
    this.showAdjustHud("volume", this.video.volume);
    this.showControls();
  }

  // ---------- 键盘快捷键（对齐官方默认键位） ----------
  isTypingTarget(t) {
    if (!t) return false;
    if (t.isContentEditable) return true;
    const tag = (t.tagName || "").toLowerCase();
    return tag === "input" || tag === "textarea" || tag === "select";
  }

  changeSpeed(dir) {
    const idx = KP_PLAY_SPEEDS.indexOf(this.prefs.rate);
    const next = kpClamp(idx < 0 ? 3 : idx + (dir > 0 ? 1 : -1), 0, KP_PLAY_SPEEDS.length - 1);
    if (next === idx) { toast(dir > 0 ? "已达倍速上限" : "已达倍速下限"); return; }
    this.setRate(KP_PLAY_SPEEDS[next]);
  }

  onKeyDown(ev) {
    if (ev.defaultPrevented || ev.metaKey || ev.ctrlKey || ev.altKey || ev.isComposing) return;
    const t = ev.target;
    if (this.isTypingTarget(t)) return;
    if (t && t.closest && t.closest("button,a") && (ev.key === " " || ev.key === "Enter")) return;
    if (document.querySelector(".sheet-mask, .menu")) return;
    if (ev.key === "Escape") {
      if (this.panelOpen) { ev.preventDefault(); this.closePanel(); return; }
      if (this.isFullscreen()) { ev.preventDefault(); this.toggleFullscreen(); return; }
      return;
    }
    if (!this.ready) return;
    if (ev.repeat && !["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(ev.key)) return;
    switch (ev.key) {
      case " ":
        ev.preventDefault();
        this.togglePlay();
        break;
      case "ArrowLeft":
        ev.preventDefault();
        this.seekBy(-10, true);
        break;
      case "ArrowRight":
        ev.preventDefault();
        if (ev.repeat) {
          if (!this.rightKey) this.rightKey = { prevRate: this.video.playbackRate || 1, repeated: false };
          if (!this.rightKey.repeated) {
            this.rightKey.repeated = true;
            try { this.video.playbackRate = 2.0; } catch (_) {}
            this.showSpeedHud(2.0);
          }
        } else if (!this.rightKey) {
          this.rightKey = { prevRate: this.video.playbackRate || 1, repeated: false };
        }
        break;
      case "ArrowUp":
        ev.preventDefault();
        this.setVolume(this.video.volume + 0.1);
        this.showAdjustHud("volume", this.video.volume);
        this.showControls();
        break;
      case "ArrowDown":
        ev.preventDefault();
        this.setVolume(this.video.volume - 0.1);
        this.showAdjustHud("volume", this.video.volume);
        this.showControls();
        break;
      case "m": case "M":
        ev.preventDefault();
        this.toggleMute();
        break;
      case "f": case "F":
        ev.preventDefault();
        this.toggleFullscreen();
        break;
      case "d": case "D":
        ev.preventDefault();
        this.toggleDanmaku();
        break;
      case "n": case "N":
        ev.preventDefault();
        this.nextEpisode();
        break;
      case "p": case "P":
        ev.preventDefault();
        this.prevEpisode();
        break;
      case "s": case "S":
        ev.preventDefault();
        this.captureScreenshot();
        break;
      case "k": case "K":
        ev.preventDefault();
        this.skipForward();
        break;
      case "1": ev.preventDefault(); this.setRate(1.0); break;
      case "2": ev.preventDefault(); this.setRate(2.0); break;
      case "3": ev.preventDefault(); this.setRate(3.0); break;
      case "x": case "X": ev.preventDefault(); this.changeSpeed(1); break;
      case "z": case "Z": ev.preventDefault(); this.changeSpeed(-1); break;
      default: break;
    }
  }

  onKeyUp(ev) {
    if (ev.key !== "ArrowRight") return;
    const r = this.rightKey;
    this.rightKey = null;
    if (!r) return;
    if (this.isTypingTarget(ev.target) || document.querySelector(".sheet-mask, .menu")) return;
    if (r.repeated) {
      try { this.video.playbackRate = r.prevRate; } catch (_) {}
      this.hideHud();
    } else if (this.ready) {
      this.seekBy(10, true);
    }
  }

  // ---------- 弹幕 ----------
  updateDanmakuUI() {
    if (!this.danmakuToggle) return;
    const cfg = this.danmaku ? this.danmaku.config : { enabled: true };
    const loading = this.danmakuLoading;
    const icon = loading ? '<span class="kp-mini-spinner"></span>' : (cfg.enabled ? KP_DANMAKU_ON_SVG : KP_DANMAKU_OFF_SVG);
    const label = loading ? "弹幕加载中..." : (cfg.enabled ? "关闭弹幕" : "打开弹幕");
    this.danmakuToggle.innerHTML = icon;
    this.danmakuToggle.title = label;
    this.danmakuToggle.setAttribute("aria-label", label);
    this.danmakuToggle.disabled = loading;
    if (this.topDanmakuBtn) {
      this.topDanmakuBtn.innerHTML = icon;
      this.topDanmakuBtn.title = label;
      this.topDanmakuBtn.setAttribute("aria-label", label);
      this.topDanmakuBtn.disabled = loading;
    }
    const enabled = !!cfg.enabled;
    if (this.danmakuInput) {
      this.danmakuInput.disabled = !enabled;
      this.danmakuInput.placeholder = enabled ? "发个友善的弹幕见证当下" : "已关闭弹幕";
    }
    if (this.sendBtn) this.sendBtn.disabled = !enabled;
    if (this.danmakuCtl) this.danmakuCtl.classList.toggle("is-off", !enabled);
  }

  setDanmakuEnabled(enabled) {
    if (!this.danmaku) return;
    this.danmaku.setConfig({ enabled: !!enabled });
    this.updateDanmakuUI();
  }

  toggleDanmaku() {
    if (this.danmakuLoading || !this.danmaku) return;
    if (this.danmaku.config.enabled) {
      this.setDanmakuEnabled(false);
      this.log("danmaku", "off");
      return;
    }
    if (this.danmaku.count === 0) {
      toast("当前剧集暂无弹幕，可手动选择弹幕源");
      this.openDanmakuSource();
      return;
    }
    this.setDanmakuEnabled(true);
    this.log("danmaku", "on");
  }

  async loadDanmaku(seq) {
    if (!this.danmaku) return;
    this.danmakuLoading = true;
    this.danmakuError = false;
    this.updateDanmakuUI();
    if (!this.bid) {
      this.danmakuLoading = false;
      this.danmakuSourceLabel = "";
      this.danmaku.load([]);
      this.updateDanmakuUI();
      return;
    }
    try {
      const epNum = this.episodeNumber();
      const data = await fetchJson("/api/danmaku?bangumiId=" + encodeURIComponent(this.bid) + "&episode=" + encodeURIComponent(epNum));
      if (this.destroyed || (seq != null && seq !== this.switchSeq)) return;
      this.danmaku.load(data.items || []);
      this.danmakuSourceLabel = "自动匹配";
      this.log("danmaku", "自动匹配 " + this.danmaku.count + " 条");
    } catch (e) {
      if (this.destroyed || (seq != null && seq !== this.switchSeq)) return;
      this.danmakuError = true;
      this.danmaku.load([]);
      this.danmakuSourceLabel = "加载失败";
      this.log("danmaku error", (e && e.message) || "");
      toast("弹幕加载失败，可手动检索");
    } finally {
      if (!this.destroyed && (seq == null || seq === this.switchSeq)) {
        this.danmakuLoading = false;
        this.updateDanmakuUI();
      }
    }
  }

  async loadDanmakuByEpisodeId(episodeId, animeTitle, episodeTitle) {
    if (!this.danmaku) return;
    const seq = this.switchSeq;
    this.danmakuLoading = true;
    this.updateDanmakuUI();
    try {
      const data = await fetchJson("/api/danmaku/episode?episodeId=" + encodeURIComponent(episodeId));
      if (this.destroyed || seq !== this.switchSeq) return;
      this.danmaku.load(data.items || []);
      this.danmakuSourceLabel = (animeTitle || "") + (episodeTitle ? " · " + episodeTitle : "");
      this.danmakuError = false;
      this.log("danmaku", "手动源 " + this.danmaku.count + " 条");
      toast("已切换弹幕源，共 " + this.danmaku.count + " 条");
    } catch (e) {
      if (this.destroyed || seq !== this.switchSeq) return;
      this.danmakuError = true;
      this.danmaku.load([]);
      toast("弹幕加载失败：" + ((e && e.message) || "请稍后重试"));
    } finally {
      if (!this.destroyed && seq === this.switchSeq) {
        this.danmakuLoading = false;
        this.updateDanmakuUI();
      }
    }
  }

  openDanmakuSource() {
    this.showControls(false);
    openDanmakuSourceSheet({
      keyword: this.seriesTitle,
      onPick: (pick) => {
        this.loadDanmakuByEpisodeId(pick.episodeId, pick.animeTitle, pick.episodeTitle);
      },
    });
  }

  submitDanmaku() {
    if (!this.danmaku) return;
    if (!this.danmaku.config.enabled) { toast("已关闭弹幕"); return; }
    const text = (this.danmakuInput.value || "").trim();
    if (!text) { toast("弹幕内容为空"); return; }
    if (text.length > 100) { toast("弹幕内容过长"); return; }
    if (this.danmaku.count === 0) { toast("当前剧集不支持弹幕发送的说"); return; }
    this.danmaku.addLocal(text);
    this.danmakuInput.value = "";
    if (this.prefs.pauseOnDanmakuEdit) {
      try { this.danmakuInput.blur(); } catch (_) {}
    }
    toast("已作为本地弹幕显示（不会上传）");
    this.log("danmaku send", text);
  }

  // ---------- 侧栏：面板 ----------
  openPanel(tab) {
    if (tab) this.tab = tab;
    this.updatePanelTabs();
    if (!this.isFillsWindow()) {
      this.renderPanel();
      this.revealCurrentEpisode();
      return;
    }
    this.panelOpen = true;
    this.root.classList.add("kp-panel-open");
    this.holdControls("panel");
    this.showControls(false);
    this.renderPanel();
    this.revealCurrentEpisode();
  }

  closePanel() {
    if (!this.isFillsWindow()) return;
    this.panelOpen = false;
    this.root.classList.remove("kp-panel-open");
    this.releaseControls("panel");
    this.showControls(false);
    this.resetHideTimer();
  }

  togglePanel() {
    if (!this.isFillsWindow()) {
      this.revealCurrentEpisode();
      return;
    }
    if (this.panelOpen) this.closePanel();
    else this.openPanel();
  }

  selectEpisode(idx, roadIdx) {
    if (this.isFillsWindow()) this.closePanel();
    this.switchEpisode(idx, roadIdx);
  }

  revealCurrentEpisode() {
    if (this.tab !== "episodes" || !this.roads.length) return;
    const road = this.roads[this.road];
    if (!road) return;
    const ranges = kpEpisodeRanges((road.episodes || []).length);
    const targetRange = ranges.indexOf(this.episode);
    if (this.visibleRoad !== this.road || this.rangeIndex !== targetRange) {
      this.visibleRoad = this.road;
      this.rangeIndex = targetRange;
      this.renderPanel();
    }
    requestAnimationFrame(() => {
      if (!this.dom || !this.dom.panelBody) return;
      const sel = this.dom.panelBody.querySelector(".kp-ep-tile.is-selected, .kp-ep-row.is-selected");
      if (sel && sel.scrollIntoView) {
        try { sel.scrollIntoView({ block: "center", behavior: "smooth" }); } catch (_) {}
      }
    });
  }

  renderPanel() {
    if (!this.dom || !this.dom.panelBody) return;
    this.updatePanelTabs();
    this.dom.panelBody.innerHTML = "";
    if (this.tab === "comments") {
      this.dom.panelBody.append(this.renderCommentsPanel());
      this.ensureComments();
    } else {
      this.dom.panelBody.append(this.renderEpisodesPanel());
    }
  }

  renderEpisodesPanel() {
    const wrap = el("div", { class: "kp-ep-panel" });
    if (!this.roads.length) {
      if (this.roadsError) {
        wrap.append(errorState({
          title: "加载选集失败",
          message: this.roadsError,
          compact: true,
          onRetry: () => {
            this.roadsError = "";
            this.renderPanel();
            this.loadContext().then(() => this.renderPanel()).catch((e) => { this.roadsError = e.message || "获取选集失败"; this.renderPanel(); });
          },
        }));
      } else {
        wrap.append(emptyState({ icon: "live_tv", title: "没有可用的播放列表", compact: true }));
      }
      return wrap;
    }
    if (this.visibleRoad >= this.roads.length) this.visibleRoad = 0;
    const road = this.roads[this.visibleRoad] || this.roads[0];
    const eps = road.episodes || [];
    const ranges = kpEpisodeRanges(eps.length);
    if (!ranges.hasRanges) this.rangeIndex = 0;
    else this.rangeIndex = kpClamp(this.rangeIndex, 0, ranges.rangeCount - 1);
    const bounds = ranges.boundsOf(this.rangeIndex);
    const typicalUnits = kpTypicalLabelUnits(eps);
    const mode = this.viewMode || (typicalUnits <= 10.5 ? "grid" : "list");

    const head = el("div", { class: "kp-ep-head" });
    head.append(el("h2", { class: "kp-ep-title" }, this.seriesTitle || "剧集列表"));
    if (this.roads.length > 1) {
      const roadName = (road.name || "").trim() || "线路 " + (this.visibleRoad + 1);
      const card = el("button", { class: "kp-road-card sl", type: "button" });
      const icon = el("span", { class: "kp-road-icon", html: KP_ROAD_SVG });
      const body = el("span", { class: "kp-road-body" },
        el("span", { class: "kp-road-name" }, roadName),
        el("span", { class: "kp-road-sub" }, "播放线路 · 共 " + this.roads.length + " 条"));
      card.append(icon, body, el("span", { class: "kp-road-chev", html: ICONS.unfold_more || "" }));
      card.addEventListener("click", () => this.openRoadPicker());
      head.append(card);
    }
    wrap.append(head);

    const sticky = el("div", { class: "kp-ep-sticky" });
    const toolbar = el("div", { class: "kp-ep-toolbar" });
    toolbar.append(el("div", { class: "kp-ep-count" }, "共 " + eps.length + " 集"));
    const canLocate = !!(this.roads[this.road] && this.roads[this.road].episodes && this.roads[this.road].episodes[this.episode - 1]);
    const locateBtn = el("button", { class: "kp-ep-tool sl", type: "button", title: "定位当前集", "aria-label": "定位当前集" });
    locateBtn.innerHTML = ICONS.my_location || "";
    locateBtn.disabled = !canLocate;
    locateBtn.addEventListener("click", () => {
      if (!canLocate) { toast("还没有观看记录"); return; }
      this.visibleRoad = this.road;
      this.rangeIndex = kpEpisodeRanges(((this.roads[this.road] || {}).episodes || []).length).indexOf(this.episode);
      this.renderPanel();
      this.revealCurrentEpisode();
    });
    const viewBtn = el("button", { class: "kp-ep-tool sl", type: "button", title: mode === "grid" ? "切换为列表视图" : "切换为网格视图", "aria-label": mode === "grid" ? "切换为列表视图" : "切换为网格视图" });
    viewBtn.innerHTML = ICONS[mode === "grid" ? "view_list" : "grid_view"] || "";
    viewBtn.addEventListener("click", () => {
      this.viewMode = mode === "grid" ? "list" : "grid";
      this.renderPanel();
    });
    const dlBtn = el("button", { class: "kp-ep-tool sl", type: "button", title: "缓存剧集", "aria-label": "缓存剧集" });
    dlBtn.innerHTML = ICONS.download_file || "";
    dlBtn.addEventListener("click", () => toast("Web 版暂不支持离线缓存"));
    toolbar.append(locateBtn, viewBtn, dlBtn);
    sticky.append(toolbar);

    if (ranges.hasRanges) {
      const strip = el("div", { class: "kp-ep-ranges" });
      for (let i = 0; i < ranges.rangeCount; i++) {
        const b = ranges.boundsOf(i);
        const active = canLocate && this.visibleRoad === this.road ? ranges.indexOf(this.episode) : -1;
        const pill = el("button", { class: "kp-range sl" + (i === this.rangeIndex ? " is-selected" : ""), type: "button" }, (i === active && i !== this.rangeIndex ? el("span", { class: "kp-range-dot" }) : null), b.start + "–" + b.end);
        pill.addEventListener("click", () => {
          this.rangeIndex = i;
          this.renderPanel();
          if (this.dom.panelBody) this.dom.panelBody.scrollTop = 0;
        });
        strip.append(pill);
      }
      sticky.append(strip);
    }
    wrap.append(sticky);

    if (!eps.length) {
      wrap.append(emptyState({ icon: "video_library", title: "这条线路暂无剧集", compact: true }));
      return wrap;
    }

    const list = el("div", { class: mode === "grid" ? "kp-ep-grid" : "kp-ep-list" });
    for (let ep = bounds.start; ep <= bounds.end; ep++) {
      const idx = ep - 1;
      const item = eps[idx] || {};
      const selected = this.visibleRoad === this.road && ep === this.episode;
      if (mode === "grid") {
        const tile = el("button", {
          class: "kp-ep-tile sl" + (selected ? " is-selected" : ""),
          type: "button", "data-ep": String(ep),
          title: kpEpisodeTitle(item, idx),
        }, kpShortEpisodeLabel(item, idx));
        tile.addEventListener("click", () => {
          if (selected) return;
          this.selectEpisode(idx, this.visibleRoad);
        });
        list.append(tile);
      } else {
        const badge = el("span", { class: "kp-ep-badge" }, String(ep).padStart(2, "0"));
        const body = el("span", { class: "kp-ep-body" },
          el("span", { class: "kp-ep-name" }, kpEpisodeTitle(item, idx)),
          selected ? el("span", { class: "kp-ep-current-sub" }, "正在播放") : null);
        const row = el("button", {
          class: "kp-ep-row sl" + (selected ? " is-selected" : ""),
          type: "button", "data-ep": String(ep),
        }, badge, body);
        row.addEventListener("click", () => {
          if (selected) return;
          this.selectEpisode(idx, this.visibleRoad);
        });
        list.append(row);
      }
    }
    wrap.append(list);
    return wrap;
  }

  openRoadPicker() {
    const roads = this.roads || [];
    if (roads.length <= 1) return;
    this.showControls(false);
    this.sheet({ title: "选择播放线路", desc: "共 " + roads.length + " 条线路", compact: true }, (body, close) => {
      const list = el("div", { class: "kp-option-list" });
      roads.forEach((r, i) => {
        const selected = i === this.visibleRoad;
        const name = (r.name || "").trim() || "线路 " + (i + 1);
        const row = el("button", { class: "kp-option-row sl" + (selected ? " is-selected" : ""), type: "button" });
        row.append(
          el("span", { class: "kp-option-badge" }, String(i + 1).padStart(2, "0")),
          el("span", { class: "kp-option-body" },
            el("span", { class: "kp-option-title" }, name),
            el("span", { class: "kp-option-sub" }, (r.episodes ? r.episodes.length : 0) + " 集")),
        );
        if (selected) row.append(el("span", { class: "kp-option-check", html: ICONS.done || "" }));
        row.addEventListener("click", () => {
          this.visibleRoad = i;
          this.rangeIndex = 0;
          close();
          this.renderPanel();
          if (this.dom.panelBody) this.dom.panelBody.scrollTop = 0;
        });
        list.append(row);
      });
      body.append(list);
    });
  }

  // ---------- 侧栏：评论 ----------
  commentEpisodeNumber() {
    return this.commentsEpisode || this.episodeNumber();
  }

  ensureComments() {
    if (this.tab !== "comments" || !this.bid) return;
    const epNum = this.commentEpisodeNumber();
    const key = this.bid + ":" + epNum;
    if (this.comments.loadedKey === key && !this.comments.error) return;
    if (this.comments.failedKey === key) return;
    if (this.comments.loading && this.comments.loadingKey === key) return;
    this.loadComments(epNum, false);
  }

  async loadComments(epNum, force) {
    if (!this.bid) return;
    const key = this.bid + ":" + epNum;
    const seq = (this.commentsSeq = (this.commentsSeq || 0) + 1);
    if (!force) {
      const cached = this.commentsCache.get(key);
      if (cached && Date.now() - cached.ts < 60000) {
        this.comments = {
          items: cached.items,
          info: cached.info,
          loading: false,
          loadingKey: key,
          error: "",
          loadedKey: key,
          failedKey: "",
          ascending: this.comments.ascending,
          expanded: this.comments.expanded || new Set(),
        };
        if (this.tab === "comments") this.renderPanel();
        return;
      }
    }
    this.comments.loading = true;
    this.comments.loadingKey = key;
    this.comments.error = "";
    this.comments.failedKey = "";
    if (this.tab === "comments") this.renderPanel();
    try {
      const data = await fetchJson("/api/bangumi/" + encodeURIComponent(this.bid) + "/episode-comments?episode=" + encodeURIComponent(epNum));
      if (this.destroyed || seq !== this.commentsSeq) return;
      this.comments = {
        items: data.items || [],
        info: data.episode || null,
        loading: false,
        loadingKey: key,
        error: "",
        loadedKey: key,
        failedKey: "",
        ascending: this.comments.ascending,
        expanded: this.comments.expanded || new Set(),
      };
      this.commentsCache.set(key, { items: this.comments.items, info: this.comments.info, ts: Date.now() });
      this.log("comments", "第 " + epNum + " 集 " + this.comments.items.length + " 条");
    } catch (e) {
      if (this.destroyed || seq !== this.commentsSeq) return;
      this.comments.loading = false;
      this.comments.loadingKey = key;
      this.comments.error = (e && e.message) || "评论获取失败";
      this.comments.failedKey = key;
      this.comments.loadedKey = this.comments.loadedKey || "";
      this.log("comments error", (e && e.message) || "");
    }
    if (this.tab === "comments") this.renderPanel();
  }

  commentEpisodeInfo() {
    const epNum = this.commentEpisodeNumber();
    const info = this.comments.info;
    if (info) {
      const title = info.nameCn || info.name || ("第 " + epNum + " 集");
      return {
        badge: "第 " + epNum + " 集",
        title,
        sub: info.name && info.name !== title ? info.name : "",
      };
    }
    const ep = this.currentEpisode();
    return {
      badge: "第 " + epNum + " 集",
      title: (ep && ep.name) || ("第 " + epNum + " 集"),
      sub: "",
    };
  }

  renderCommentsPanel() {
    const wrap = el("div", { class: "kp-cm-panel" });
    if (!this.bid) {
      wrap.append(emptyState({ icon: "chat_bubble", title: "缺少番剧 ID，无法加载评论", compact: true }));
      return wrap;
    }
    const state = this.comments;
    const epNum = this.commentEpisodeNumber();
    const info = this.commentEpisodeInfo();
    const head = el("div", { class: "kp-cm-head" });
    const card = el("button", { class: "kp-road-card sl kp-cm-ep-card", type: "button" });
    card.append(
      el("span", { class: "kp-cm-badge" }, info.badge),
      el("span", { class: "kp-road-body" },
        el("span", { class: "kp-road-name" }, info.title),
        info.sub ? el("span", { class: "kp-road-sub" }, info.sub) : null),
      el("span", { class: "kp-road-chev", html: ICONS.unfold_more || "" }),
    );
    card.addEventListener("click", () => this.openCommentEpisodePicker());
    head.append(card);
    wrap.append(head);

    const items = (state.items || []).slice();
    const sorted = items.sort((a, b) => state.ascending ? ((a.createdAt || 0) - (b.createdAt || 0)) : ((b.createdAt || 0) - (a.createdAt || 0)));
    const toolbar = el("div", { class: "kp-cm-toolbar" });
    toolbar.append(
      el("div", { class: "kp-cm-title" }, "讨论",
        state.loading ? null : el("span", { class: "kp-cm-count" }, String(items.length))),
    );
    const sortBox = el("div", { class: "kp-cm-sort" });
    for (const opt of [{ label: "最新", asc: false }, { label: "最早", asc: true }]) {
      const b = el("button", { class: "kp-sort-btn sl" + (state.ascending === opt.asc ? " is-active" : ""), type: "button" }, opt.label);
      b.addEventListener("click", () => {
        if (state.ascending === opt.asc) return;
        state.ascending = opt.asc;
        const st = this.dom.panelBody.scrollTop;
        this.renderPanel();
        this.dom.panelBody.scrollTop = st;
      });
      sortBox.append(b);
    }
    const refreshBtn = el("button", { class: "kp-ep-tool sl", type: "button", title: "刷新评论", "aria-label": "刷新评论" });
    refreshBtn.innerHTML = ICONS.refresh || "";
    refreshBtn.disabled = state.loading;
    refreshBtn.addEventListener("click", () => this.loadComments(epNum, true));
    toolbar.append(sortBox, refreshBtn);
    wrap.append(toolbar);

    if (state.loading && !items.length) {
      wrap.append(loadingNode("正在加载讨论", "medium"));
      return wrap;
    }
    if (state.error && !items.length) {
      wrap.append(errorState({
        title: "评论暂时未能加载",
        message: "请检查网络连接后重试",
        compact: true,
        onRetry: () => this.loadComments(epNum, true),
      }));
      return wrap;
    }
    if (!items.length) {
      wrap.append(emptyState({
        icon: "chat_bubble",
        title: "本集还没有讨论",
        compact: true,
        actions: [button("切换分集", { variant: "tonal", icon: "unfold_more", small: true, onclick: () => this.openCommentEpisodePicker() })],
      }));
      return wrap;
    }
    if (state.error) {
      wrap.append(el("div", { class: "kp-cm-error-banner" },
        el("span", { class: "kp-cm-error-text" }, "刷新失败，已保留当前讨论"),
        el("button", { class: "kp-text-btn sl", type: "button", onclick: () => this.loadComments(epNum, true) }, "重试")));
    }
    const list = el("div", { class: "kp-cm-list" });
    sorted.forEach((c, i) => list.append(this.buildCommentCard(c, i)));
    wrap.append(list);
    wrap.append(el("div", { class: "kp-cm-footer" }, "共 " + items.length + " 条讨论 · 来自 Bangumi"));
    return wrap;
  }

  buildCommentCard(c, index) {
    const user = c.user || {};
    const name = (user.nickname || user.username || "匿名").trim() || "匿名";
    const avatarUrl = user.avatar || "";
    const expandedSet = this.comments.expanded || (this.comments.expanded = new Set());
    const key = String(index) + "|" + name + "|" + (c.createdAt || 0);
    const replies = c.replies || [];
    const expanded = expandedSet.has(key);
    const visible = expanded ? replies : replies.slice(0, 2);
    const card = el("div", { class: "kp-comment" });
    const head = el("div", { class: "kp-cm-head-row" });
    if (avatarUrl) {
      const img = coverImg(avatarUrl, "kp-cm-avatar");
      img.alt = "";
      head.append(img);
    } else {
      head.append(el("div", { class: "kp-cm-avatar is-fallback" }, name.slice(0, 1)));
    }
    const meta = el("div", { class: "kp-cm-meta" },
      el("div", { class: "kp-cm-name" }, name),
      el("div", { class: "kp-cm-date" }, kpFormatDate(c.createdAt || 0)));
    head.append(meta);
    if (replies.length) {
      const badge = el("span", { class: "kp-cm-reply-count" }, "回复 " + replies.length);
      head.append(badge);
    }
    card.append(head);
    const body = el("div", { class: "kp-cm-body" }, kpCommentText(c.content || ""));
    if (!body.textContent.trim()) body.textContent = "该评论已被删除";
    card.append(body);
    if (replies.length) {
      const replyWrap = el("div", { class: "kp-cm-replies" });
      visible.forEach((r, ri) => {
        const ru = r.user || {};
        const rn = (ru.nickname || ru.username || "匿名").trim() || "匿名";
        const item = el("div", { class: "kp-reply" });
        const rh = el("div", { class: "kp-reply-head" },
          el("span", { class: "kp-reply-name" }, rn),
          el("span", { class: "kp-reply-date" }, kpFormatDate(r.createdAt || 0)));
        item.append(rh, el("div", { class: "kp-reply-body" }, kpCommentText(r.content || "")));
        replyWrap.append(item);
      });
      if (replies.length > 2) {
        const more = el("button", { class: "kp-reply-toggle sl", type: "button" },
          expanded ? "收起回复" : "展开其余 " + (replies.length - 2) + " 条回复");
        more.addEventListener("click", () => {
          if (expandedSet.has(key)) expandedSet.delete(key); else expandedSet.add(key);
          const st = this.dom.panelBody.scrollTop;
          this.renderPanel();
          this.dom.panelBody.scrollTop = st;
        });
        replyWrap.append(more);
      }
      card.append(replyWrap);
    }
    return card;
  }

  openCommentEpisodePicker() {
    if (!this.bid) { toast("缺少番剧 ID"); return; }
    this.showControls(false);
    const epNum = this.commentEpisodeNumber();
    this.sheet({ title: "选择讨论分集", compact: true }, (body, close) => {
      body.append(loadingNode("正在加载分集", "medium"));
      fetchJson("/api/bangumi/" + encodeURIComponent(this.bid) + "/episodes").then((data) => {
        if (this.destroyed) return;
        body.innerHTML = "";
        const items = data.items || [];
        if (!items.length) { body.append(emptyState({ icon: "video_library", title: "未找到分集列表", compact: true })); return; }
        const list = el("div", { class: "kp-option-list" });
        items.forEach((it, i) => {
          const n = i + 1;
          const selected = n === epNum;
          const badge = it.readType && it.readType !== "正片" ? it.readType + " " + (it.episode || n) : "第 " + n + " 集";
          const title = it.nameCn || it.name || ("第 " + n + " 集");
          const row = el("button", { class: "kp-option-row sl" + (selected ? " is-selected" : ""), type: "button" });
          row.append(
            el("span", { class: "kp-option-badge" }, String(n).padStart(2, "0")),
            el("span", { class: "kp-option-body" },
              el("span", { class: "kp-option-title" }, title),
              el("span", { class: "kp-option-sub" }, badge)),
          );
          if (selected) row.append(el("span", { class: "kp-option-check", html: ICONS.done || "" }));
          row.addEventListener("click", () => {
            close();
            this.commentsEpisode = n;
            this.comments = { items: [], info: null, loading: false, error: "", loadedKey: "", failedKey: "", ascending: this.comments.ascending, expanded: new Set() };
            this.renderPanel();
          });
          list.append(row);
        });
        body.append(list);
      }).catch((e) => {
        body.innerHTML = "";
        body.append(errorState({ title: "加载失败", message: (e && e.message) || "请稍后重试", compact: true }));
      });
    });
  }

  // ---------- 通用弹层 ----------
  sheet(opts, builder) {
    this.showControls(false);
    const close = openSheet(opts, (body, closeFn, ctl) => builder(body, closeFn, ctl));
    this.openSheets.push(close);
    return close;
  }

  openSkipDialog() {
    this.sheet({ title: "跳过秒数", desc: "快进按钮每次跳过的秒数", compact: true }, (body, close) => {
      const input = el("input", { class: "text-field", type: "number", min: "1", max: "600", step: "1", value: String(this.prefs.skip), inputmode: "numeric" });
      const hint = el("div", { class: "field-hint", style: "color:var(--on-surface-variant)" }, "范围 1–600 秒");
      const submit = () => {
        const n = parseInt(input.value, 10);
        if (!n || n < 1 || n > 600) { hint.textContent = "请输入 1–600 之间的秒数"; hint.style.color = "var(--error)"; return; }
        this.prefs.skip = n;
        kpSavePrefs(this.prefs);
        this.forwardBtn.title = "快进 " + n + " 秒，长按修改时间";
        this.forwardBtn.setAttribute("aria-label", this.forwardBtn.title);
        close();
        toast("快进按钮已改为 " + n + " 秒");
      };
      input.addEventListener("keydown", (ev) => { if (ev.key === "Enter") { ev.preventDefault(); submit(); } });
      body.append(el("div", { class: "kp-dialog-field" }, input, hint),
        el("div", { class: "sheet-actions", style: "border:none;padding:16px 0 0" },
          button("取消", { variant: "text", onclick: close }),
          button("确定", { variant: "filled", icon: "done", onclick: submit })));
      setTimeout(() => { try { input.focus(); input.select(); } catch (_) {} }, 30);
    });
  }

  openSpeedMenu(anchor) {
    this.showControls(false);
    openMenu(anchor, KP_PLAY_SPEEDS.map((s) => ({
      label: kpFormatSpeed(s),
      selected: Math.abs(s - this.prefs.rate) < 1e-6,
      onclick: () => this.setRate(s),
    })));
  }

  openAspectMenu(anchor) {
    this.showControls(false);
    openMenu(anchor, KP_ASPECTS.map((a) => ({
      label: a.label,
      selected: a.value === this.prefs.fit,
      onclick: () => this.setAspect(a.value),
    })));
  }

  openChoiceSheet(title, options, current, onPick) {
    this.sheet({ title, compact: true }, (body, close) => {
      const list = el("div", { class: "kp-option-list" });
      options.forEach((opt) => {
        const selected = opt.value === current;
        const row = el("button", { class: "kp-option-row sl" + (selected ? " is-selected" : ""), type: "button" });
        row.append(
          el("span", { class: "kp-option-body" }, el("span", { class: "kp-option-title" }, opt.label)),
        );
        if (selected) row.append(el("span", { class: "kp-option-check", html: ICONS.done || "" }));
        row.addEventListener("click", () => { close(); onPick(opt.value); });
        list.append(row);
      });
      body.append(list);
    });
  }

  openMoreMenu(anchor) {
    this.showControls(false);
    const compact = kpIsCompact();
    const items = [];
    if (compact) {
      const aspectLabel = (KP_ASPECTS.find((a) => a.value === this.prefs.fit) || KP_ASPECTS[0]).label;
      items.push({
        label: "视频比例", sub: aspectLabel,
        onclick: () => this.openChoiceSheet("视频比例", KP_ASPECTS, this.prefs.fit, (v) => this.setAspect(v)),
      });
      items.push({
        label: "倍速", sub: kpFormatSpeed(this.prefs.rate),
        onclick: () => this.openChoiceSheet("倍速", KP_PLAY_SPEEDS.map((s) => ({ value: s, label: kpFormatSpeed(s) })), this.prefs.rate, (v) => this.setRate(v)),
      });
      items.push("divider");
    }
    items.push({ label: "弹幕切换", onclick: () => this.openDanmakuSource() });
    items.push({ label: "弹幕设置", onclick: () => this.openDanmakuSettings() });
    if (this.isFillsWindow()) items.push({ label: "选集面板", onclick: () => this.openPanel("episodes") });
    items.push({ label: "播放信息", onclick: () => this.openDetails() });
    if (pipSupported(this.video)) items.push({ label: this.pipActive ? "退出画中画" : "画中画", onclick: () => this.togglePiP() });
    items.push({ label: "截图", onclick: () => this.captureScreenshot() });
    items.push({ label: "超分辨率", onclick: () => this.openSuperResolution() });
    items.push("divider");
    items.push({ label: "重新解析", onclick: () => this.reload() });
    openMenu(anchor, items);
  }

  openCollectMenu(anchor) {
    this.showControls(false);
    openMenu(anchor, KP_COLLECT_TYPES.map((t) => ({
      label: t.label,
      selected: t.value === this.collectType,
      onclick: () => this.setCollect(t.value),
    })));
  }

  openSuperResolution() {
    this.sheet({ title: "超分辨率", compact: true }, (body, close) => {
      body.append(
        el("div", { class: "kp-note-card" },
          el("div", { class: "kp-note-title" }, "浏览器版暂不支持 Anime4K 超分辨率"),
          el("div", { class: "kp-note-text" }, "官方 Kazumi 的「仅锐化 / 效率档 / 质量档」依赖 libmpv 的 GLSL 着色器；Web 版使用 HTML5 视频内核，无法加载这些着色器。"),
          el("div", { class: "kp-note-text" }, "如果你需要更清晰的画面，可以使用设备/浏览器自带的视频增强，或等待后续 WebGPU 方案。")),
        el("div", { class: "sheet-actions", style: "border:none;padding:16px 0 0" },
          button("知道了", { variant: "filled", onclick: close })),
      );
    });
  }

  openDetails() {
    this.sheet({ title: "播放信息", compact: true }, (body, close) => {
      let tab = "overview";
      const tabs = el("div", { class: "ctabs kp-detail-tabs", role: "tablist" });
      const content = el("div", { class: "kp-detail-body" });
      const tabBtns = {};
      for (const t of [{ key: "overview", label: "概览" }, { key: "logs", label: "日志" }]) {
        const b = el("button", { class: "ctab sl" + (t.key === tab ? " is-active" : ""), type: "button", role: "tab" }, t.label);
        b.addEventListener("click", () => {
          tab = t.key;
          for (const k of Object.keys(tabBtns)) tabBtns[k].classList.toggle("is-active", k === tab);
          render();
        });
        tabBtns[t.key] = b;
        tabs.append(b);
      }
      body.append(tabs, content);

      const field = (label, value, copy) => {
        const row = el("div", { class: "kp-info-row" },
          el("div", { class: "kp-info-k" }, label),
          el("div", { class: "kp-info-v" }, value || "—"));
        if (copy && value) {
          const b = el("button", { class: "kp-info-copy sl", type: "button", title: "复制", "aria-label": "复制" });
          b.innerHTML = ICONS.content_copy || "";
          b.addEventListener("click", () => kpCopyText(String(value)));
          row.append(b);
        }
        return row;
      };

      const renderOverview = () => {
        content.innerHTML = "";
        const src = this.source || {};
        const road = this.roads[this.road];
        const roadName = (road && road.name) || "—";
        const res = this.video && this.video.videoWidth ? this.video.videoWidth + " × " + this.video.videoHeight : "等待画面";
        const absPlay = src.playUrl ? location.origin + src.playUrl : "";
        const group1 = el("div", { class: "kp-info-group" },
          field("规则", this.plugin),
          field("线路", roadName + (this.roads.length > 1 ? "（" + (this.road + 1) + " / " + this.roads.length + "）" : "")),
          field("集数", this.episodeName || ("第 " + this.episode + " 集")),
          field("流类型", src.streamType || "unknown"),
          field("分辨率", res),
          field("播放倍速", kpFormatSpeed(this.prefs.rate)),
          field("弹幕", this.danmakuSourceLabel ? this.danmakuSourceLabel + " · " + (this.danmaku ? this.danmaku.count : 0) + " 条" : (this.danmakuLoading ? "加载中…" : "暂无")),
        );
        const group2 = el("div", { class: "kp-info-group" },
          field("媒体地址", src.originalUrl || "", true),
          field("代理地址", absPlay, true),
          field("播放列表", this.src || "", true),
        );
        content.append(el("div", { class: "kp-info-section-title" }, "媒体"), group1, el("div", { class: "kp-info-section-title" }, "地址"), group2);
      };

      const renderLogs = () => {
        content.innerHTML = "";
        const bar = el("div", { class: "kp-log-bar" },
          el("div", { class: "kp-log-count" }, this.logs.length + " 条记录"),
          button("复制全部", { variant: "text", small: true, icon: "content_copy", onclick: () => {
            if (!this.logs.length) { toast("还没有运行日志"); return; }
            kpCopyText(this.logs.map((l) => "[" + new Date(l.t).toLocaleTimeString() + "] " + l.msg).join("\n"));
          } }),
        );
        content.append(bar);
        if (!this.logs.length) {
          content.append(emptyState({ icon: "history", title: "还没有运行日志", compact: true }));
          return;
        }
        const list = el("div", { class: "kp-log-list" });
        this.logs.slice().reverse().forEach((l) => {
          const row = el("button", { class: "kp-log-row sl", type: "button" });
          row.append(el("span", { class: "kp-log-time" }, new Date(l.t).toLocaleTimeString()), el("span", { class: "kp-log-msg" }, l.msg));
          row.addEventListener("click", () => kpCopyText(l.msg));
          list.append(row);
        });
        content.append(list);
      };

      function render() {
        if (tab === "logs") renderLogs(); else renderOverview();
      }
      render();
    });
  }

  openDanmakuSettings() {
    this.sheet({ title: "弹幕设置", compact: true }, (body, close) => {
      let tab = "appearance";
      const tabs = el("div", { class: "ctabs kp-detail-tabs", role: "tablist" });
      const content = el("div", { class: "kp-settings-body" });
      const tabBtns = {};
      for (const t of [{ key: "appearance", label: "外观" }, { key: "playback", label: "播放" }]) {
        const b = el("button", { class: "ctab sl" + (t.key === tab ? " is-active" : ""), type: "button", role: "tab" }, t.label);
        b.addEventListener("click", () => {
          tab = t.key;
          for (const k of Object.keys(tabBtns)) tabBtns[k].classList.toggle("is-active", k === tab);
          render();
        });
        tabBtns[t.key] = b;
        tabs.append(b);
      }
      body.append(tabs, content);

      const cfg = () => this.danmaku.config;
      const apply = (patch) => { this.danmaku.setConfig(patch); this.updateDanmakuUI(); };
      const chip = (label, selected, onClick) => {
        const b = el("button", { class: "chip sl" + (selected ? " is-selected" : ""), type: "button" }, label);
        b.addEventListener("click", onClick);
        return b;
      };
      const switchRow = (label, desc, checked, onChange) => {
        const sw = switchNode(checked, onChange);
        const row = el("div", { class: "kp-setting-row" },
          el("div", { class: "kp-setting-text" }, el("div", { class: "kp-setting-title" }, label), desc ? el("div", { class: "kp-setting-desc" }, desc) : null),
          sw);
        row.addEventListener("click", (ev) => { if (ev.target !== sw) sw.click(); });
        return row;
      };

      const renderAppearance = () => {
        content.innerHTML = "";
        const c = cfg();
        const group = el("div", { class: "kp-settings-group" });
        group.append(
          sliderTile({
            label: "字体大小", min: 10, max: 48, step: 1, value: c.fontSize,
            format: (v) => v + " px",
            onInput: (v) => apply({ fontSize: v }),
          }),
          sliderTile({
            label: "不透明度", min: 10, max: 100, step: 5, value: Math.round(c.opacity * 100),
            format: (v) => v + "%",
            onInput: (v) => apply({ opacity: v / 100 }),
          }),
          sliderTile({
            label: "显示区域", min: 10, max: 100, step: 5, value: Math.round(c.area * 100),
            format: (v) => v + "%",
            onInput: (v) => apply({ area: v / 100 }),
          }),
          sliderTile({
            label: "行间距", min: 0, max: 3, step: 0.1, value: c.lineHeight,
            format: (v) => Number(v).toFixed(1),
            onInput: (v) => apply({ lineHeight: v }),
          }),
        );
        content.append(group);
        const types = el("div", { class: "kp-settings-group" },
          el("div", { class: "kp-setting-title kp-group-title" }, "弹幕类型"),
          el("div", { class: "chips kp-type-chips" },
            chip("滚动", c.showScroll, () => { apply({ showScroll: !cfg().showScroll }); renderAppearance(); }),
            chip("顶部", c.showTop, () => { apply({ showTop: !cfg().showTop }); renderAppearance(); }),
            chip("底部", c.showBottom, () => { apply({ showBottom: !cfg().showBottom }); renderAppearance(); }),
          ),
          switchRow("描边", "为弹幕添加黑色描边", c.border, (v) => { apply({ border: v }); }),
        );
        content.append(types);
      };

      const renderPlayback = () => {
        content.innerHTML = "";
        const c = cfg();
        const group = el("div", { class: "kp-settings-group" });
        group.append(
          sliderTile({
            label: "停留时间", min: 2, max: 16, step: 1, value: c.duration,
            format: (v) => v + " 秒",
            onInput: (v) => apply({ duration: v }),
          }),
          switchRow("跟随视频倍速", "倍速播放时弹幕同步加快", c.followSpeed, (v) => { apply({ followSpeed: v }); }),
          switchRow("编辑弹幕时暂停", "聚焦弹幕输入框时暂停播放，输入完成后恢复", this.prefs.pauseOnDanmakuEdit, (v) => { this.prefs.pauseOnDanmakuEdit = v; kpSavePrefs(this.prefs); }),
          sliderTile({
            label: "时间校准", min: -10, max: 10, step: 0.5, value: c.timeOffset,
            format: (v) => (v > 0 ? "+" : "") + Number(v).toFixed(1) + " 秒",
            onInput: (v) => apply({ timeOffset: v }),
          }),
        );
        const shieldDesc = el("div", { class: "kp-setting-desc" }, (c.shield || []).length ? "已设置 " + c.shield.length + " 条规则" : "关键词与正则表达式");
        const shieldRow = el("button", { class: "kp-setting-row sl is-clickable", type: "button" },
          el("div", { class: "kp-setting-text" },
            el("div", { class: "kp-setting-title" }, "屏蔽规则"),
            shieldDesc),
          el("span", { class: "kp-setting-chev", html: ICONS.chevron_right || "" }));
        shieldRow.addEventListener("click", () => this.openShieldEditor(() => { renderPlayback(); }));
        const sourceDesc = el("div", { class: "kp-setting-desc" }, this.danmakuSourceLabel || "自动匹配");
        const sourceRow = el("button", { class: "kp-setting-row sl is-clickable", type: "button" },
          el("div", { class: "kp-setting-text" },
            el("div", { class: "kp-setting-title" }, "弹幕源"),
            sourceDesc),
          el("span", { class: "kp-setting-chev", html: ICONS.chevron_right || "" }));
        sourceRow.addEventListener("click", () => this.openDanmakuSource());
        content.append(group, el("div", { class: "kp-settings-group" }, shieldRow, sourceRow),
          el("div", { class: "kp-note-text" }, "Web 版暂不支持 chConvert 与弹幕来源过滤；发送弹幕为本地回显。"));
      };

      function render() {
        if (tab === "playback") renderPlayback(); else renderAppearance();
      }
      render();
    });
  }

  openShieldEditor(onSaved) {
    this.sheet({ title: "屏蔽规则", desc: "每行一个关键词；用 /正则/ 表示正则", compact: true }, (body, close) => {
      const ta = el("textarea", { class: "text-field kp-shield-input", rows: "8", placeholder: "例如：\n剧透\n/^广告/", spellcheck: "false" });
      ta.value = (this.danmaku.config.shield || []).join("\n");
      const save = () => {
        const lines = ta.value.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
        this.danmaku.setConfig({ shield: lines });
        close();
        toast(lines.length ? "已保存 " + lines.length + " 条屏蔽规则" : "已清空屏蔽规则");
        if (typeof onSaved === "function") onSaved();
      };
      body.append(ta,
        el("div", { class: "kp-note-text", style: "margin-top:8px" }, "普通关键词按包含匹配（忽略大小写）；/正则/ 会按正则表达式匹配。"),
        el("div", { class: "sheet-actions", style: "border:none;padding:16px 0 0" },
          button("取消", { variant: "text", onclick: close }),
          button("保存", { variant: "filled", icon: "done", onclick: save })));
    });
  }

  // ---------- 清理 ----------
  dispose() {
    if (this.destroyed) return;
    this.destroyed = true;
    this.switchSeq++;
    try { this.reportProgress(true); } catch (_) {}
    this.clearHideTimer();
    if (this.tapTimer) { clearTimeout(this.tapTimer); this.tapTimer = null; }
    if (this.hudTimer) { clearTimeout(this.hudTimer); this.hudTimer = null; }
    if (this.shotTimer) { clearTimeout(this.shotTimer); this.shotTimer = null; }
    if (this.pointer && this.pointer.longTimer) clearTimeout(this.pointer.longTimer);
    this.stopTicker();
    if (this.progressTimer) { clearInterval(this.progressTimer); this.progressTimer = null; }
    for (const [target, type, fn, opts] of this.listeners) {
      try { target.removeEventListener(type, fn, opts); } catch (_) {}
    }
    this.listeners = [];
    for (const close of this.openSheets) {
      try { close(); } catch (_) {}
    }
    this.openSheets = [];
    document.querySelectorAll(".menu").forEach((n) => { try { if (n.__close) n.__close(); else n.remove(); } catch (_) {} });
    try { if (document.fullscreenElement) document.exitFullscreen().catch(() => {}); } catch (_) {}
    try { if (this.hls) { this.hls.destroy(); this.hls = null; } } catch (_) {}
    try { if (this.danmaku) this.danmaku.dispose(); } catch (_) {}
    try { kpDisposeVideo(this.video); } catch (_) {}
    try { if (this.root && this.root.parentNode) this.root.remove(); } catch (_) {}
    document.title = "Kazumi";
  }

}

// ====== 剧集显示辅助 ======
function kpEpisodeTitle(ep, idx) {
  const name = String((ep && ep.name) || "").trim();
  return name || ("第" + (idx + 1) + "集");
}
// 官方 AGE 线路的 identifier 是 1、2、3…；Web 接口给的是「第01集」。
// 为了让标题栏 [1] 和选集网格 1、2、3 与官方截图一致，这里把纯集号还原成数字。
function kpShortEpisodeLabel(ep, idx) {
  const name = kpEpisodeTitle(ep, idx);
  let m = /^第?\s*0*(\d+)\s*[话集]?$/.exec(name);
  if (m) return String(parseInt(m[1], 10));
  m = /^0*(\d+)$/.exec(name);
  if (m) return String(parseInt(m[1], 10));
  return name;
}
function kpVisualUnits(text) {
  let units = 0;
  for (const ch of String(text || "")) {
    const cp = ch.codePointAt(0);
    units += cp >= 0x2e80 ? 1.6 : 1.0;
  }
  return units;
}
function kpTypicalLabelUnits(eps) {
  if (!eps || !eps.length) return 6;
  const sample = eps.slice(0, 60).map((ep, i) => kpVisualUnits(kpShortEpisodeLabel(ep, i))).sort((a, b) => a - b);
  return sample[Math.min(sample.length - 1, Math.floor(sample.length * 0.75))] || 6;
}
function kpEpisodeRanges(count) {
  const threshold = 50, smallChunk = 50, largeChunk = 100, largeThreshold = 300;
  const chunkSize = count > largeThreshold ? largeChunk : smallChunk;
  const rangeCount = count <= threshold ? 0 : Math.ceil(count / chunkSize);
  return {
    hasRanges: rangeCount > 0,
    rangeCount,
    chunkSize,
    indexOf(episode) {
      if (!rangeCount) return 0;
      return Math.floor((kpClamp(episode, 1, Math.max(1, count)) - 1) / chunkSize);
    },
    boundsOf(rangeIndex) {
      if (count <= 0) return { start: 1, end: 0 };
      if (!rangeCount) return { start: 1, end: count };
      const safe = kpClamp(rangeIndex, 0, rangeCount - 1);
      return { start: safe * chunkSize + 1, end: Math.min(count, (safe + 1) * chunkSize) };
    },
  };
}

// ====== 弹幕源选择（沿用原三段式 sheet：搜索 → 番剧 → 分集） ======
function danmakuSearchHistory() {
  try { const a = JSON.parse(localStorage.getItem("danmakuSearchHistory") || "[]"); return Array.isArray(a) ? a : []; } catch (_) { return []; }
}
function pushDanmakuSearchHistory(kw) {
  const arr = danmakuSearchHistory().filter((x) => x !== kw);
  arr.unshift(kw);
  try { localStorage.setItem("danmakuSearchHistory", JSON.stringify(arr.slice(0, 5))); } catch (_) {}
}
// opts: { keyword, onPick({ episodeId, animeTitle, episodeTitle }) }
function openDanmakuSourceSheet(opts) {
  let step = 0;           // 0 搜索 1 番剧 2 分集
  let keyword = opts.keyword || "";
  let animes = [];
  let hasMore = false;
  let anime = null;
  let episodes = [];
  openSheet({ title: "选择弹幕源", compact: true }, (body, close, ctl) => {
    const backBtn = iconBtn("arrow_back", { label: "返回" });
    backBtn.style.display = "none";
    ctl.sheet.querySelector(".sheet-header").prepend(backBtn);
    backBtn.addEventListener("click", () => { step = Math.max(0, step - 1); render(); });
    const progress = el("div", { class: "step-bar" }, el("span", {}), el("span", {}), el("span", {}));
    const content = el("div", {});
    body.append(progress, content);

    function setHeader() {
      ctl.setTitle(["选择弹幕源", "选择番剧", "选择分集"][step]);
      ctl.setDesc(step === 0 ? "" : step === 1 ? keyword : (anime ? anime.animeTitle : ""));
      backBtn.style.display = step > 0 ? "" : "none";
      [...progress.children].forEach((seg, i) => {
        seg.className = i < step ? "is-done" : i === step ? "is-current" : "";
      });
    }
    async function doSearch(kw) {
      keyword = kw;
      pushDanmakuSearchHistory(kw);
      step = 1;
      render();
      content.innerHTML = "";
      content.append(loadingNode("正在检索弹幕源", "medium"));
      try {
        const data = await fetchJson("/api/danmaku/search?keyword=" + encodeURIComponent(kw));
        animes = data.items || [];
        hasMore = !!data.hasMore;
      } catch (e) {
        content.innerHTML = "";
        content.append(errorState({ title: "弹幕源检索失败", message: e.message, compact: true, onRetry: () => doSearch(kw),
          actions: [button("返回搜索", { onclick: () => { step = 0; render(); } })] }));
        return;
      }
      if (step === 1) render();
    }
    async function pickAnime(a) {
      anime = a;
      step = 2;
      render();
      content.innerHTML = "";
      content.append(loadingNode("正在获取分集", "medium"));
      try {
        const data = await fetchJson("/api/danmaku/episodes?animeId=" + encodeURIComponent(a.animeId));
        episodes = data.items || [];
      } catch (e) {
        content.innerHTML = "";
        content.append(errorState({ title: "获取分集失败", message: e.message, compact: true, onRetry: () => pickAnime(a),
          actions: [button("返回番剧", { onclick: () => { step = 1; render(); } })] }));
        return;
      }
      if (step === 2) render();
    }

    function renderSearch() {
      const input = el("input", { class: "text-field", type: "search", placeholder: "番剧名称", autocomplete: "off" });
      input.value = keyword;
      const submit = () => { const v = input.value.trim(); if (v) doSearch(v); };
      input.addEventListener("keydown", (ev) => { if (ev.key === "Enter") { ev.preventDefault(); submit(); } });
      content.append(el("div", { class: "field-row", style: "margin-top:0" }, iconSvg("search"), input));
      const recent = danmakuSearchHistory();
      if (recent.length) {
        content.append(el("div", { class: "field-label" }, "最近搜索"),
          el("div", { class: "chips", style: "margin-top:8px" }, ...recent.map((kw) =>
            el("button", { class: "chip sl", type: "button", onclick: () => doSearch(kw) }, iconSvg("history"), kw))));
      }
      content.append(el("div", { class: "sheet-actions", style: "padding:20px 0 0" },
        button("取消", { variant: "text", onclick: close }),
        button("搜索", { variant: "filled", icon: "search", onclick: submit })));
      setTimeout(() => { try { input.focus(); } catch (_) {} }, 30);
    }
    function renderAnimes() {
      if (!animes.length) {
        content.append(emptyState({ icon: "search_off", title: "没有找到匹配的番剧", compact: true, actions: [button("返回搜索", { onclick: () => { step = 0; render(); } })] }));
        return;
      }
      content.append(splitList(animes.map((a) => splitRow(
        tile({ title: a.animeTitle, desc: a.typeDescription || "", chevron: true }),
        { onclick: () => pickAnime(a) })), { tight: true }));
      if (hasMore) {
        content.append(el("div", { class: "t-label-large c-variant", style: "padding:12px 4px 0" }, "结果较多，可换更精确的番剧名再搜"));
      }
    }
    function renderEpisodes() {
      if (!episodes.length) {
        content.append(emptyState({ icon: "subtitles", title: "这部番剧没有分集弹幕", compact: true, actions: [button("返回番剧", { onclick: () => { step = 1; render(); } })] }));
        return;
      }
      let filter = "";
      let range = null;   // [start, end] 1-based inclusive
      const total = episodes.length;
      const listNode = el("div", {});
      const countNode = el("div", { class: "t-label-large c-variant", style: "padding:12px 4px 4px" });
      const rows = () => {
        let list = episodes.map((e, i) => ({ e, n: i + 1 }));
        if (range) list = list.filter((x) => x.n >= range[0] && x.n <= range[1]);
        if (filter) list = list.filter((x) => (x.e.episodeTitle || "").toLowerCase().includes(filter) || String(x.n) === filter);
        return list;
      };
      const renderList = () => {
        listNode.innerHTML = "";
        const list = rows();
        countNode.textContent = list.length === total ? "共 " + total + " 集" : "显示 " + list.length + " 集，共 " + total + " 集";
        if (!list.length) { listNode.append(emptyState({ icon: "search_off", title: "没有匹配的分集", compact: true })); return; }
        listNode.append(splitList(list.map(({ e, n }) => splitRow(
          el("div", { class: "ep-row dm-ep-row" }, el("div", { class: "body" }, el("div", { class: "name" }, e.episodeTitle || ("第 " + n + " 话"))), iconSvg("chevron_right")),
          { onclick: () => { close(); opts.onPick({ episodeId: e.episodeId, animeTitle: anime.animeTitle, episodeTitle: e.episodeTitle }); } })), { tight: true, r20: true }));
      };
      if (total > 25) {
        const f = el("input", { class: "text-field", type: "search", placeholder: "标题或集号", autocomplete: "off" });
        f.addEventListener("input", () => { filter = f.value.trim().toLowerCase(); renderList(); });
        const toolbar = el("div", { class: "field-row", style: "margin-top:0" }, f);
        if (total > 100) {
          const jump = el("input", { class: "text-field dm-jump", type: "number", placeholder: "集号", min: "1", max: String(total) });
          jump.addEventListener("keydown", (ev) => {
            if (ev.key !== "Enter") return;
            const n = parseInt(jump.value, 10);
            if (!n || n < 1 || n > total) { toast("集号范围：1–" + total); return; }
            close();
            const e = episodes[n - 1];
            opts.onPick({ episodeId: e.episodeId, animeTitle: anime.animeTitle, episodeTitle: e.episodeTitle });
          });
          toolbar.append(jump);
          const chips = el("div", { class: "chips", style: "margin-top:8px" });
          const ranges = [null];
          for (let s = 1; s <= total; s += 100) ranges.push([s, Math.min(s + 99, total)]);
          const renderChips = () => {
            chips.innerHTML = "";
            for (const r of ranges) {
              const sel = (r === null && range === null) || (r && range && r[0] === range[0]);
              chips.append(filterChip(r ? r[0] + "-" + r[1] : "全部", sel, () => { range = r; renderChips(); renderList(); }));
            }
          };
          renderChips();
          content.append(toolbar, chips);
        } else {
          content.append(toolbar);
        }
      }
      content.append(countNode, listNode);
      renderList();
    }
    function render() {
      setHeader();
      content.innerHTML = "";
      if (step === 0) renderSearch();
      else if (step === 1) renderAnimes();
      else renderEpisodes();
    }
    render();
  });
}

// ====== 路由入口 / 清理 ======
let kpSession = null;

function disposePlayerSession() {
  const s = kpSession;
  kpSession = null;
  if (s) {
    try { s.dispose(); } catch (e) { console.error("disposePlayerSession failed", e); }
  }
}

function renderPlayer(params) {
  disposePlayerSession();
  document.documentElement.classList.add("player-mode");
  const page = new PlayerPage(params || {});
  kpSession = page;
  try {
    page.mount();
  } catch (e) {
    console.error("renderPlayer mount failed", e);
    kpSession = null;
    try { page.dispose(); } catch (_) {}
    document.documentElement.classList.remove("player-mode");
    $app.innerHTML = "";
    $app.append(errorState({
      title: "播放页加载失败",
      message: (e && e.message) || "请刷新重试",
      onRetry: () => renderPlayer(params),
    }));
  }
}


