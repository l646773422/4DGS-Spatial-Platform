const badge = document.getElementById('device-badge');
const badgeText = document.getElementById('device-text');
const originHint = document.getElementById('origin-hint');

if (originHint && location.host) {
 originHint.textContent = `${location.protocol}//${location.host}`;
}

async function detectDevice() {
 if (!badge || !badgeText) return;
 if (!globalThis.isSecureContext) {
  badge.dataset.tone = 'desktop';
  badgeText.textContent = '非 HTTPS · 仅支持桌面预览';
  return;
 }
 const xr = globalThis.navigator?.xr;
 if (typeof xr?.isSessionSupported !== 'function') {
  badge.dataset.tone = 'desktop';
  badgeText.textContent = '桌面 / 普通浏览器';
  return;
 }
 const check = async mode => {
  try {
   return (await xr.isSessionSupported(mode)) === true;
  } catch {
   return false;
  }
 };
 const [ar, vr] = await Promise.all([check('immersive-ar'), check('immersive-vr')]);
 if (ar && vr) {
  badge.dataset.tone = 'xr';
  badgeText.textContent = 'WebXR 头显就绪 · 透视 / VR';
 } else if (ar) {
  badge.dataset.tone = 'xr';
  badgeText.textContent = 'WebXR 头显就绪 · 透视模式';
 } else if (vr) {
  badge.dataset.tone = 'xr';
  badgeText.textContent = 'WebXR 头显就绪 · VR 模式';
 } else {
  badge.dataset.tone = 'desktop';
  badgeText.textContent = '桌面浏览模式';
 }
}

detectDevice();
