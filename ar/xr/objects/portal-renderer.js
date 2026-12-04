import {program} from '../../spatial/webgl-scene.js';
import {multiply} from '../../spatial/math.js';
import {portalMatrix} from './portals.js';

const WARP_BURST_MS = 560;

export const portalVertex = `#version 300 es
precision highp float;
layout(location=0) in vec3 position;
uniform mat4 uMvp;
out vec2 vLocal;
void main(){
 vLocal=position.xy*2.;
 gl_Position=uMvp*vec4(position,1.);
}`;

export const portalFragment = `#version 300 es
precision highp float;
in vec2 vLocal;
uniform float uTime,uWarp,uOpacity,uHighlight,uReveal;
uniform vec2 uParallax;
uniform vec3 uColorDeep,uColorMid,uColorHot;
out vec4 outColor;

float sq(float x){return x*x;}

float hash21(vec2 p){
 p=fract(p*vec2(123.34,456.21));
 p+=dot(p,p+45.32);
 return fract(p.x*p.y);
}

float noise(vec2 p){
 vec2 i=floor(p),f=fract(p);
 vec2 u=f*f*(3.-2.*f);
 return mix(
  mix(hash21(i),hash21(i+vec2(1.,0.)),u.x),
  mix(hash21(i+vec2(0.,1.)),hash21(i+vec2(1.,1.)),u.x),
  u.y
 );
}

float fbm(vec2 p){
 float v=0.,a=.5;
 mat2 rot=mat2(.8,.6,-.6,.8);
 for(int i=0;i<4;i++){
  v+=a*noise(p);
  p=rot*p*2.04+vec2(17.1,9.7);
  a*=.5;
 }
 return v;
}

void main(){
 float r=length(vLocal);
 if(r>1.||uReveal<=.001)discard;
 float ang=atan(vLocal.y,vLocal.x);
 float t=uTime;

 // Holographic scan-in (bottom->top as uReveal 0->1) & reverse scan-out (top->bottom as uReveal 1->0).
 float scanning=step(.001,uReveal)*step(uReveal,.999);
 float scanY=mix(-1.14,1.14,uReveal);
 float scanEdge=scanY-vLocal.y;
 float scanBars=.62+.38*sin(68.*vLocal.y-22.*t);
 float scanGlow=exp(-sq(scanEdge/.075))*scanning;
 float scanMask=mix(1.,smoothstep(-.06,.045,scanEdge),scanning);
 if(scanMask+scanGlow<.004)discard;
 vec2 localP=vLocal;
 localP.x+=.035*scanGlow*scanBars*sin(42.*vLocal.y+15.*t);

 // 1. Depth-parallax dimensional void inside the aperture.
 vec2 pv=localP-uParallax*.22*(1.-smoothstep(.0,.85,r));
 float pr=length(pv);
 float pang=atan(pv.y,pv.x);
 float swirl=pang+2.6/(pr+.34)-t*1.35;
 vec2 nebulaUv=vec2(cos(swirl),sin(swirl))*(pr*2.8)+vec2(t*.16,-t*.12);
 float neb1=fbm(nebulaUv);
 float neb2=fbm(nebulaUv*1.9-vec2(t*.32,t*.24));
 float innerMask=1.-smoothstep(.66,.78,r);

 // Subtle starry pinpoints floating deep inside the rift.
 vec2 starGrid=floor(pv*15.+vec2(cos(t*.25),sin(t*.25))*1.2);
 vec2 starCell=fract(pv*15.+vec2(cos(t*.25),sin(t*.25))*1.2)-.5;
 float starSeed=hash21(starGrid);
 float star=step(.92,starSeed)*exp(-dot(starCell,starCell)*28.)*(.55+.45*sin(t*4.5+starSeed*40.));

 vec3 voidCol=mix(vec3(.02,.03,.07),uColorDeep,.38+.42*neb1)+uColorMid*(neb2*neb1*.46*(.3+.7*smoothstep(.15,.72,r)));
 voidCol+=uColorHot*(star*.95);

 // Warp ripple across the dimensional core when an object passes through.
 if(uWarp>0.){
  float waveR=mix(.06,.95,1.-sq(1.-uWarp));
  float ripple=exp(-sq((r-waveR)/.065))*(1.-uWarp);
  voidCol+=uColorHot*(ripple*1.35);
 }

 // 2. Turbulent plasma / arcane fire energy rim.
 vec2 polarUv=vec2(cos(ang),sin(ang));
 float turb1=fbm(polarUv*3.6+vec2(t*1.15,-t*.85));
 float turb2=fbm(polarUv*7.2-vec2(t*1.9,t*1.3));
 float edgeRadius=.76+.036*(turb1-.5)+.02*(turb2-.5);
 float distToEdge=r-edgeRadius;

 // Sharp bright hot filament + softer outer plasma corona + inner bleed.
 float filament=exp(-sq(distToEdge/.024));
 float midFlame=exp(-sq((distToEdge-.022)/(.072+.04*turb1)))*(.65+.55*turb2);
 float outerHalo=exp(-sq((distToEdge-.055)/.13))*(1.-smoothstep(.88,1.,r));

 // Orbiting tangent spark streaks around the portal perimeter.
 float sparks=0.;
 for(int i=0;i<8;i++){
  float fi=float(i);
  float spd=(1.35+.28*mod(fi,3.))*(mod(fi,2.)<.5?1.:-1.);
  float sa=ang-t*spd-fi*.7854;
  float arc=fract(sa/6.2831853);
  float streak=smoothstep(.84,1.,arc)*(1.-smoothstep(.985,1.,arc));
  float sr=.78+.075*fract(fi*.37)+.025*sin(t*3.2+fi*2.1);
  sparks+=streak*exp(-sq((r-sr)/.018));
 }

 float warpBoost=1.+uWarp*1.25*(1.-uWarp)+uHighlight*.55;
 vec3 rimCol=uColorMid*(midFlame*1.25+outerHalo*.58)+uColorHot*((filament*1.18+sparks*1.05)*warpBoost);
 if(uHighlight>.01){
  float selectRing=exp(-sq((r-.90)/.028))*uHighlight;
  rimCol+=vec3(.92,1.,.88)*(selectRing*.85);
 }

 float rimAlpha=clamp(filament*.98+midFlame*.78+outerHalo*.42+sparks*.85,0.,1.);
 float coreAlpha=innerMask*.93;
 float totalAlpha=clamp(max(coreAlpha,rimAlpha),0.,1.)*(1.-smoothstep(.94,1.,r));

 vec3 finalCol=mix(voidCol,rimCol,clamp(rimAlpha,0.,1.))+rimCol*.35;
 // Add crisp holographic cyan/hot scanline energy bar at the scan boundary during entrance/exit.
 vec3 scanCol=mix(vec3(.22,.94,1.32),uColorHot,.45)*(1.+.35*scanBars);
 finalCol=mix(finalCol,scanCol,clamp(scanGlow*.88,0.,1.))+scanCol*(scanGlow*.55);
 float finalAlpha=clamp(totalAlpha*scanMask+scanGlow*smoothstep(1.,.72,r)*.85,0.,1.);
 outColor=vec4(finalCol,finalAlpha*uOpacity);
}`;

const PALETTES = {
 a: {
  deep: [0.04, 0.16, 0.44],
  mid: [0.12, 0.72, 1.05],
  hot: [0.76, 0.97, 1.25],
 },
 b: {
  deep: [0.38, 0.10, 0.03],
  mid: [1.05, 0.46, 0.08],
  hot: [1.28, 0.92, 0.48],
 },
};

export class XRPortalRenderer {
 constructor(overlay) {
  this.overlay = overlay;
  this.program = null;
  this.u = null;
 }

 ensureProgram() {
  if (this.program) return this.program;
  const gl = this.overlay.gl;
  this.program = program(gl, portalVertex, portalFragment);
  this.overlay.programs.push(this.program);
  this.u = Object.fromEntries(
   ['uMvp', 'uTime', 'uWarp', 'uOpacity', 'uHighlight', 'uReveal', 'uParallax', 'uColorDeep', 'uColorMid', 'uColorHot']
    .map(name => [name, gl.getUniformLocation(this.program, name)])
  );
  return this.program;
 }

 draw(vp, viewerMatrix, portals, preview, time, highlight = null, exitingPortals = null, globalReveal = 1) {
  const list = [];
  if (portals?.a) list.push({portal: portals.a, preview: false, reveal: (portals.a.reveal ?? 1) * globalReveal});
  if (portals?.b) list.push({portal: portals.b, preview: false, reveal: (portals.b.reveal ?? 1) * globalReveal});
  if (Array.isArray(exitingPortals)) {
   for (const portal of exitingPortals) {
    if ((portal.reveal ?? 0) > 0) list.push({portal, preview: false, reveal: portal.reveal * globalReveal});
   }
  }
  if (preview) list.push({portal: preview, preview: true, reveal: 1});
  if (!list.length) return;

  const gl = this.overlay.gl;
  const prog = this.ensureProgram();
  const u = this.u;
  const depthWrite = gl.getParameter(gl.DEPTH_WRITEMASK);
  const seconds = (time ?? 0) / 1000;
  const viewer = viewerMatrix ? [viewerMatrix[12], viewerMatrix[13], viewerMatrix[14]] : null;

  gl.depthMask(false);
  gl.useProgram(prog);
  gl.bindBuffer(gl.ARRAY_BUFFER, this.overlay.quad.handle);
  gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 0, 0);
  try {
   for (const {portal, preview: isPreview, reveal} of list) {
    if (!(reveal > 0.001)) continue;
    const palette = PALETTES[portal.id] ?? PALETTES.a;
    const warpElapsed = (time ?? 0) - (portal.lastWarp ?? -Infinity);
    const warp = !isPreview && warpElapsed >= 0 && warpElapsed < WARP_BURST_MS ? warpElapsed / WARP_BURST_MS : 0;
    const breathe = 1 + 0.018 * Math.sin(seconds * 3.1 + (portal.id === 'a' ? 0 : 1.7));
    const scaleFactor = (warp > 0 ? breathe + 0.10 * Math.sin(warp * Math.PI) : breathe) * 1.12;

    // Project viewer offset onto portal right/up for genuine 3D depth parallax inside the rift.
    let px = 0, py = 0;
    if (viewer) {
     const dx = viewer[0] - portal.center[0], dy = viewer[1] - portal.center[1], dz = viewer[2] - portal.center[2];
     const dist = Math.max(0.35, Math.hypot(dx, dy, dz));
     px = Math.max(-0.85, Math.min(0.85, (dx * portal.right[0] + dy * portal.right[1] + dz * portal.right[2]) / dist));
     py = Math.max(-0.85, Math.min(0.85, (dx * portal.up[0] + dy * portal.up[1] + dz * portal.up[2]) / dist));
    }

    const hi = isPreview ? 0.35 : highlight?.held === portal.id ? 0.9 : highlight?.aimed === portal.id ? 0.45 : 0;
    gl.uniformMatrix4fv(u.uMvp, false, multiply(vp, portalMatrix(portal, scaleFactor, 0)));
    gl.uniform1f(u.uTime, seconds * (portal.id === 'a' ? 1 : -1));
    gl.uniform1f(u.uWarp, warp);
    gl.uniform1f(u.uOpacity, isPreview ? 0.58 : 0.98);
    gl.uniform1f(u.uHighlight, hi);
    gl.uniform1f(u.uReveal, Math.max(0, Math.min(1, reveal)));
    gl.uniform2f(u.uParallax, px, py);
    gl.uniform3fv(u.uColorDeep, palette.deep);
    gl.uniform3fv(u.uColorMid, palette.mid);
    gl.uniform3fv(u.uColorHot, palette.hot);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
   }
  } finally {
   gl.depthMask(depthWrite);
  }
 }
}
