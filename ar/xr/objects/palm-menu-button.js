import {scaled} from '../../spatial/math.js';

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

function paintButton(ctx, mode, active) {
 // Soft outer ambient halo.
 const glow = ctx.createRadialGradient(0, 0, 0.45, 0, 0, 1);
 glow.addColorStop(0, active ? 'rgba(184, 246, 126, 0.48)' : 'rgba(72, 214, 242, 0.36)');
 glow.addColorStop(0.62, active ? 'rgba(136, 232, 112, 0.16)' : 'rgba(42, 172, 212, 0.12)');
 glow.addColorStop(1, 'rgba(0, 0, 0, 0)');
 ctx.fillStyle = glow;
 ctx.fillRect(-1, -1, 2, 2);

 // Translucent glass disc.
 const bg = ctx.createRadialGradient(-0.18, -0.22, 0.05, 0, 0, 0.78);
 bg.addColorStop(0, active ? 'rgba(44, 86, 72, 0.92)' : 'rgba(24, 54, 68, 0.90)');
 bg.addColorStop(1, 'rgba(12, 26, 36, 0.92)');
 ctx.beginPath();
 ctx.arc(0, 0, 0.72, 0, TAU);
 ctx.fillStyle = bg;
 ctx.fill();

 // Crisp luminous perimeter ring.
 ctx.beginPath();
 ctx.arc(0, 0, 0.72, 0, TAU);
 ctx.strokeStyle = active ? '#d8ff9e' : '#8ee9fa';
 ctx.lineWidth = 0.068;
 ctx.stroke();

 // Icon: 3-bar menu (when hidden -> open) or crisp X (when visible -> hide).
 ctx.strokeStyle = active ? '#f6ffe6' : '#ecfcff';
 ctx.lineCap = 'round';
 ctx.lineWidth = 0.085;
 if (mode === 'open') {
  for (const y of [-0.24, 0, 0.24]) {
   ctx.beginPath();
   ctx.moveTo(-0.30, y);
   ctx.lineTo(0.30, y);
   ctx.stroke();
  }
 } else {
  ctx.beginPath();
  ctx.moveTo(-0.24, -0.24); ctx.lineTo(0.24, 0.24);
  ctx.moveTo(0.24, -0.24); ctx.lineTo(-0.24, 0.24);
  ctx.stroke();
 }
}

function paintPulseRing(ctx) {
 const g = ctx.createRadialGradient(0, 0, 0, 0, 0, 1);
 g.addColorStop(0, 'rgba(0,0,0,0)');
 g.addColorStop(0.64, 'rgba(0,0,0,0)');
 g.addColorStop(0.78, 'rgba(182, 246, 118, 0.48)');
 g.addColorStop(0.86, 'rgba(244, 255, 192, 0.98)');
 g.addColorStop(0.94, 'rgba(182, 246, 118, 0.44)');
 g.addColorStop(1, 'rgba(0,0,0,0)');
 ctx.fillStyle = g;
 ctx.fillRect(-1, -1, 2, 2);
}

export class XRPalmMenuButton {
 constructor(overlay) {
  this.overlay = overlay;
  this.textures = null;
 }

 ensureTextures() {
  if (this.textures) return this.textures;
  this.textures = {
   openIdle: makeTexture(this.overlay, 128, ctx => paintButton(ctx, 'open', false)),
   openActive: makeTexture(this.overlay, 128, ctx => paintButton(ctx, 'open', true)),
   closeIdle: makeTexture(this.overlay, 128, ctx => paintButton(ctx, 'close', false)),
   closeActive: makeTexture(this.overlay, 128, ctx => paintButton(ctx, 'close', true)),
   pulse: makeTexture(this.overlay, 128, paintPulseRing),
  };
  return this.textures;
 }

 draw(vp, viewerMatrix, button, presentation) {
  if (!button || !(button.open > 0)) return;
  const tex = this.ensureTextures();
  const ease = 1 - (1 - button.open) ** 3;
  const highlighted = button.proximity > 0.35 || button.pulse > 0;
  const baseDiameter = button.radius * 2 * (0.28 + 0.72 * ease) * (1 + button.proximity * 0.14 + button.pulse * 0.12);
  const billboard = new Float32Array(viewerMatrix);
  billboard.set(button.position, 12);

  const icon = presentation
   ? (highlighted ? tex.openActive : tex.openIdle)
   : (highlighted ? tex.closeActive : tex.closeIdle);
  this.overlay.drawTexture(icon, vp, scaled(billboard, baseDiameter, baseDiameter, 1), 0.96 * ease);

  if (button.pulse > 0) {
   const progress = 1 - button.pulse;
   const ringSize = button.radius * 2 * (1.05 + 1.55 * (1 - (1 - progress) ** 2));
   const gl = this.overlay.gl;
   gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE, gl.ZERO, gl.ONE);
   try {
    this.overlay.drawTexture(tex.pulse, vp, scaled(billboard, ringSize, ringSize, 1), button.pulse * 0.95);
   } finally {
    gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
   }
  }
 }
}
