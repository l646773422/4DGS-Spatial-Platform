import {portalMatrix} from './portals.js';

const WARP_BURST_MS = 520;
const TAU = Math.PI * 2;

function makeTexture(overlay, size, paint) {
 const canvas = document.createElement('canvas');
 canvas.width = canvas.height = size;
 const ctx = canvas.getContext('2d');
 ctx.translate(size / 2, size / 2);
 ctx.scale(size / 2, size / 2);
 paint(ctx);
 return overlay.texture(canvas);
}

function paintVortex(ctx, {core, mid, rim, spark}) {
 // Deep dark cosmic aperture core so it reads like a real dimensional rift.
 const bg = ctx.createRadialGradient(0, 0, 0, 0, 0, 1);
 bg.addColorStop(0, 'rgba(7, 10, 22, 0.94)');
 bg.addColorStop(0.56, core);
 bg.addColorStop(0.76, mid);
 bg.addColorStop(0.86, rim);
 bg.addColorStop(0.94, mid);
 bg.addColorStop(1, 'rgba(0,0,0,0)');
 ctx.fillStyle = bg;
 ctx.fillRect(-1, -1, 2, 2);

 // Swirling energy arcs inside the aperture.
 ctx.lineCap = 'round';
 for (let i = 0; i < 6; i++) {
  const base = (i * TAU) / 6;
  ctx.beginPath();
  ctx.strokeStyle = i % 2 === 0 ? rim : spark;
  ctx.lineWidth = i % 2 === 0 ? 0.045 : 0.025;
  ctx.arc(0, 0, 0.72 + (i % 2) * 0.09, base, base + 0.62);
  ctx.stroke();

  ctx.beginPath();
  ctx.strokeStyle = spark;
  ctx.lineWidth = 0.02;
  ctx.arc(0, 0, 0.44 + (i % 3) * 0.08, base + 0.4, base + 0.95);
  ctx.stroke();
 }

 // Crisp luminous inner lip.
 ctx.beginPath();
 ctx.strokeStyle = rim;
 ctx.lineWidth = 0.055;
 ctx.arc(0, 0, 0.84, 0, TAU);
 ctx.stroke();
}

function paintBurstRing(ctx, rim, glow) {
 const g = ctx.createRadialGradient(0, 0, 0, 0, 0, 1);
 g.addColorStop(0, 'rgba(0,0,0,0)');
 g.addColorStop(0.65, 'rgba(0,0,0,0)');
 g.addColorStop(0.80, glow);
 g.addColorStop(0.89, rim);
 g.addColorStop(0.96, glow);
 g.addColorStop(1, 'rgba(0,0,0,0)');
 ctx.fillStyle = g;
 ctx.fillRect(-1, -1, 2, 2);
}

const PALETTES = {
 a: {
  core: 'rgba(12, 42, 86, 0.88)',
  mid: 'rgba(34, 184, 255, 0.78)',
  rim: 'rgba(196, 248, 255, 0.98)',
  spark: 'rgba(116, 232, 255, 0.75)',
  glow: 'rgba(42, 198, 255, 0.42)',
 },
 b: {
  core: 'rgba(72, 28, 8, 0.88)',
  mid: 'rgba(255, 134, 34, 0.80)',
  rim: 'rgba(255, 240, 188, 0.98)',
  spark: 'rgba(255, 192, 92, 0.78)',
  glow: 'rgba(255, 142, 38, 0.44)',
 },
};

export class XRPortalRenderer {
 constructor(overlay) {
  this.overlay = overlay;
  this.textures = null;
 }

 ensureTextures() {
  if (this.textures) return this.textures;
  this.textures = {
   a: makeTexture(this.overlay, 256, ctx => paintVortex(ctx, PALETTES.a)),
   b: makeTexture(this.overlay, 256, ctx => paintVortex(ctx, PALETTES.b)),
   burstA: makeTexture(this.overlay, 128, ctx => paintBurstRing(ctx, PALETTES.a.rim, PALETTES.a.glow)),
   burstB: makeTexture(this.overlay, 128, ctx => paintBurstRing(ctx, PALETTES.b.rim, PALETTES.b.glow)),
  };
  return this.textures;
 }

 draw(vp, portals, preview, time) {
  const list = [];
  if (portals?.a) list.push({portal: portals.a, preview: false});
  if (portals?.b) list.push({portal: portals.b, preview: false});
  if (preview) list.push({portal: preview, preview: true});
  if (!list.length) return;
  const tex = this.ensureTextures();
  const gl = this.overlay.gl;
  const depthWrite = gl.getParameter(gl.DEPTH_WRITEMASK);
  const seconds = (time ?? 0) / 1000;
  gl.depthMask(false);
  try {
   for (const {portal, preview: isPreview} of list) {
    const spin = (portal.id === 'a' ? 1 : -1) * seconds * 1.45;
    const warpElapsed = time - (portal.lastWarp ?? -Infinity);
    const warpT = warpElapsed >= 0 && warpElapsed < WARP_BURST_MS ? warpElapsed / WARP_BURST_MS : null;
    const breathe = 1 + 0.03 * Math.sin(seconds * 3.8 + (portal.id === 'a' ? 0 : 1.7));
    const pulseScale = warpT !== null ? breathe + 0.18 * Math.sin(warpT * Math.PI) : breathe;
    const opacity = isPreview ? 0.62 : 0.96;
    this.overlay.drawTexture(tex[portal.id], vp, portalMatrix(portal, pulseScale, spin), opacity);

    if (warpT !== null && !isPreview) {
     gl.blendFunc(gl.SRC_ALPHA, gl.ONE);
     const ease = 1 - (1 - warpT) * (1 - warpT);
     const burstAlpha = (1 - warpT) * 0.92;
     const burstTex = portal.id === 'a' ? tex.burstA : tex.burstB;
     this.overlay.drawTexture(burstTex, vp, portalMatrix(portal, 1 + ease * 1.25, -spin * 1.6), burstAlpha);
     gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    }
   }
  } finally {
   gl.depthMask(depthWrite);
  }
 }
}
