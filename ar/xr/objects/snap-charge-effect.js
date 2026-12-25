import {scaled,multiply} from '../../spatial/math.js';
import {program} from '../../spatial/webgl-scene.js';

const BURST_DURATION = 460;
const TAU = Math.PI * 2;

export const snapChargeVertex = `#version 300 es
precision highp float;
layout(location=0) in vec3 position;
uniform mat4 uMvp;
out vec2 vUV;
void main(){
 vUV=position.xy*2.;
 gl_Position=uMvp*vec4(position,1.);
}`;

// Continuous 90fps GPU recreation of the 5 organic asymmetric curling frost-mist wisps
// (no flat radial flower disk, no 16-step canvas choppiness), rendered across 3 depth-staggered
// translucent volumetric planes wrapping around the fingertips in stereo XR.
export const snapChargeFragment = `#version 300 es
precision highp float;
in vec2 vUV;
uniform int uPhase;
uniform float uProgress,uTime,uEnergy,uOpacity,uLayer;
out vec4 outColor;

float sq(float x){return x*x;}

float puffCS(vec2 p,vec2 c,float len,float wid,float cs,float sn){
 vec2 d=p-c;
 float rMax=max(len,wid);
 if(dot(d,d)>=rMax*rMax)return 0.;
 vec2 q=vec2(d.x*cs+d.y*sn,-d.x*sn+d.y*cs)/max(vec2(len,wid),vec2(1e-4));
 float r2=dot(q,q);
 return r2>=1.?0.:exp(-r2*3.4)*(1.-r2);
}

float puff(vec2 p,vec2 c,float len,float wid,float ang){
 vec2 d=p-c;
 float rMax=max(len,wid);
 if(dot(d,d)>=rMax*rMax)return 0.;
 float cs=cos(ang),sn=sin(ang);
 vec2 q=vec2(d.x*cs+d.y*sn,-d.x*sn+d.y*cs)/max(vec2(len,wid),vec2(1e-4));
 float r2=dot(q,q);
 return r2>=1.?0.:exp(-r2*3.4)*(1.-r2);
}

void evalWisp(vec2 uv,float baseAng,float reach,float curl,float baseWid,float dens,float p,float t,float heat,inout vec3 col,inout float alpha){
 vec3 cool=vec3(.615,.804,.941);
 vec3 mist=vec3(.898,.961,1.);
 vec3 warmWhite=vec3(1.,.957,.776);
 float contraction=1.-pow(max(p,1e-4),1.+curl*.18)*.76;
 // Evaluate 6 smooth overlapping mist puffs with cheap radial reject before trig/exp.
 for(int s=1;s<=6;s++){
  float along=float(s)/7.;
  float dist=reach*contraction*(.18+.74*along);
  float ang=baseAng+curl*pow(max(1.-along,1e-4),1.4)+p*.62+t*.42;
  vec2 pos=vec2(cos(ang),sin(ang))*dist;
  float w=baseWid*(.68+.62*along)*(.58+.42*contraction);
  vec2 delta=uv-pos;
  float bound=w*2.35;
  if(dot(delta,delta)>bound*bound)continue;
  float eddy=sin(float(s)*1.9+baseAng*3.5+t*3.1+p*2.2);
  w*=1.+.20*eddy;
  float tangent=ang-atan(curl*along);
  float cs=cos(tangent),sn=sin(tangent);
  float env=sin(3.14159265*along);
  float op=dens*env*(.76+.32*p);

  float g1=puffCS(uv,pos,w*1.85,w*1.28,cs,sn);
  if(g1>.002){
   col+=cool*(g1*op*.68);
   alpha+=g1*op*.62;
  }
  float drift=w*(.38+.28*eddy);
  vec2 offset=vec2(-sn,cs)*drift;
  float g2=puffCS(uv,pos+offset,w*1.12,w*.68,cs*.94-sn*.34,sn*.94+cs*.34);
  if(g2>.002){
   col+=mist*(g2*op*(.32+.10*eddy));
   alpha+=g2*op*.30;
  }
  if(heat>.02&&(s==2||s==5)){
   float sp=puffCS(uv,pos*.86,.054,.016,cs,sn);
   col+=warmWhite*(sp*op*heat*1.55);
   alpha+=sp*op*heat*.90;
  }
 }
}

void main(){
 float r=length(vUV);
 if(r>1.)discard;
 float t=uTime;

 vec3 cool=vec3(.615,.804,.941);
 vec3 mist=vec3(.898,.961,1.);
 vec3 gold=vec3(1.,.678,.180);
 vec3 amber=vec3(1.,.827,.427);
 vec3 warmWhite=vec3(1.,.957,.776);

 vec3 col=vec3(0.);
 float alpha=0.;

 if(uPhase==0){
  float p=clamp(uProgress,0.,1.);
  float heat=pow(max(p,1e-4),3.8);
  // Layer 0 (center): core + 2 tendrils; Layer -1 (back) & +1 (front): remaining tendrils with 3D parallax!
  if(uLayer< -.5){
   evalWisp(vUV,-2.9,.91,1.31,.126,.77,p,t,heat,col,alpha);
   evalWisp(vUV,.53,.66,-.96,.11,.52,p,t,heat,col,alpha);
  }else if(uLayer>.5){
   evalWisp(vUV,-.27,.91,.78,.096,.77,p,t,heat,col,alpha);
   evalWisp(vUV,2.33,.89,-.82,.148,.82,p,t,heat,col,alpha);
  }else{
   evalWisp(vUV,-1.57,.74,-.95,.071,.54,p,t,heat,col,alpha);
   float c=p*p;
   float c1=puff(vUV,vec2(0.),.24,.20,.35+t*.3);
   float c2=puff(vUV,vec2(0.),.18,.15,-.32-t*.25);
   float c3=puff(vUV,vec2(0.),.11,.09,-.29+t*.2);
   col+=cool*(c1*c*.70)+amber*(c2*heat*.96)+mist*(c3*c*.92);
   alpha+=c1*c*.62+c2*heat*.85+c3*c*.84;
  }
 }else if(uPhase==1){
  // Ready: luminous volumetric golden core + expanding wisp burst on completion.
  if(abs(uLayer)<.5){
   float shimmer=.5+.5*sin(t*6.9);
   float p1=puff(vUV,vec2(0.),.44+.02*shimmer,.35,-.44+t*.35);
   float p2=puff(vUV,vec2(-.035,.018),.27,.19,-.56-t*.4);
   float p3=puff(vUV,vec2(.042,-.032),.18,.14,.80+t*.3);
   float p4=puff(vUV,vec2(-.02,.01),.14,.125,-.27);
   float p5=puff(vUV,vec2(.008,-.014),.078,.07,.40);
   col=gold*(p1*.52+p2*.76)+amber*(p3*.78+p4*1.02)+warmWhite*(p5*1.12);
   alpha=p1*.48+p2*.70+p3*.72+p4*.96+p5;
  }else if(uEnergy>.01){
   float b=1.-uEnergy;
   float spread=.30+.62*b;
   for(int i=0;i<5;i++){
    float fi=float(i);
    float a=fi*1.2566+uLayer*.55+t*.8;
    vec2 pos=vec2(cos(a),sin(a))*spread*(.72+.18*sin(fi*2.1));
    float g=puff(vUV,pos,.19,.11,a+.6*uLayer);
    col+=mix(amber,cool,.35)*g*uEnergy*1.1;
    alpha+=g*uEnergy*.85;
   }
  }
 }else{
  // Released: outward wispy dissipation around the fingertips.
  float p=clamp(uProgress,0.,1.),rem=1.-p;
  if(abs(uLayer)<.5){
   float core=puff(vUV,vec2(0.),.24+.08*p,.21+.07*p,t);
   col=mix(warmWhite,amber,p)*(core*rem*rem*1.1);
   alpha=core*rem*rem;
  }else{
   float spread=.22+.68*(1.-rem*rem);
   for(int i=0;i<5;i++){
    float fi=float(i);
    float a=fi*1.2566+uLayer*.45+p*1.1;
    vec2 pos=vec2(cos(a),sin(a))*spread;
    float g=puff(vUV,pos,.18,.095,a+.5);
    col+=mix(amber,cool,.48)*g*rem*rem;
    alpha+=g*rem*rem*.82;
   }
  }
 }

 alpha=clamp(alpha,0.,1.)*(1.-smoothstep(.90,1.,r));
 if(alpha<.002)discard;
 outColor=vec4(col/max(alpha,.25),alpha*uOpacity);
}`;

function tiltedBillboard(viewerMatrix, position, depthOffset, tiltX, tiltY) {
 const m = new Float32Array(viewerMatrix);
 // Offset slightly along viewer forward/back around the fingertips for true 3D stereo volume!
 const rx = m[0], ry = m[1], rz = m[2];
 const ux = m[4], uy = m[5], uz = m[6];
 const fx = m[8], fy = m[9], fz = m[10];
 const cx = Math.cos(tiltY), sx = Math.sin(tiltY);
 const cy = Math.cos(tiltX), sy = Math.sin(tiltX);
 // Slight 3D tilt around local X & Y so layers wrap volumetrically around the fingers.
 m[0] = rx * cx + fx * sx; m[1] = ry * cx + fy * sx; m[2] = rz * cx + fz * sx;
 m[4] = ux * cy + fx * sy; m[5] = uy * cy + fy * sy; m[6] = uz * cy + fz * sy;
 m[12] = position[0] + fx * depthOffset;
 m[13] = position[1] + fy * depthOffset;
 m[14] = position[2] + fz * depthOffset;
 return m;
}

export class XRSnapChargeEffect {
 constructor(overlay) {
  this.overlay = overlay;
  this.program = null;
  this.u = null;
 }

 ensureProgram() {
  if (this.program) return this.program;
  const gl = this.overlay.gl;
  this.program = program(gl, snapChargeVertex, snapChargeFragment);
  this.overlay.programs.push(this.program);
  this.u = Object.fromEntries(
   ['uMvp', 'uPhase', 'uProgress', 'uTime', 'uEnergy', 'uOpacity', 'uLayer']
    .map(name => [name, gl.getUniformLocation(this.program, name)])
  );
  return this.program;
 }

 draw(vp, viewerMatrix, feedback, time) {
  if (!feedback) return;
  const {phase, position} = feedback;
  const progress = Math.max(0, Math.min(1, feedback.progress ?? 0));
  const seconds = (time ?? 0) / 1000;

  let phaseCode = 0, size = 0.24, opacity = 0.9, energy = 0;
  let pos = [position[0], position[1], position[2]];
  if (phase === 'charging') {
   const tremor = Math.max(0, (progress - 0.73) / 0.27) ** 1.6;
   const x = tremor * (0.006 * Math.sin(time * 0.114) + 0.002 * Math.sin(time * 0.191));
   const y = tremor * (0.005 * Math.cos(time * 0.137) + 0.002 * Math.sin(time * 0.179));
   for (let axis = 0; axis < 3; axis++) pos[axis] += x * viewerMatrix[axis] + y * viewerMatrix[4 + axis];
   const pulse = tremor * (0.5 + 0.5 * Math.sin(time * 0.095));
   phaseCode = 0;
   size = 0.23 - 0.052 * progress + 0.019 * pulse;
   opacity = 0.70 + 0.30 * progress;
  } else if (phase === 'ready') {
   const expansion = Math.min(1, (feedback.readyFor ?? 0) / BURST_DURATION);
   energy = 1 - expansion;
   const shimmer = 0.5 + 0.5 * Math.sin(time * TAU / 910);
   phaseCode = 1;
   size = 0.15 + 0.006 * shimmer + 0.095 * energy ** 4;
   opacity = 0.92 + 0.08 * shimmer;
  } else if (phase === 'released' && progress < 1) {
   phaseCode = 2;
   size = 0.14 + 0.16 * progress;
   opacity = 0.90;
  } else {
   return;
  }

  const gl = this.overlay.gl;
  const prog = this.ensureProgram();
  const u = this.u;
  gl.useProgram(prog);
  gl.bindBuffer(gl.ARRAY_BUFFER, this.overlay.quad.handle);
  gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 0, 0);
  gl.uniform1i(u.uPhase, phaseCode);
  gl.uniform1f(u.uProgress, progress);
  gl.uniform1f(u.uTime, seconds);
  gl.uniform1f(u.uEnergy, energy);
  gl.uniform1f(u.uOpacity, opacity);

  // Draw 3 gently depth-staggered & tilted planes wrapping around the fingertips (back -> mid -> front)
  // so the mist feels suspended volumetrically around the hand in both eyes rather than a flat billboard.
  const depthSpread = phaseCode === 0 ? 0.022 * (1 - progress * 0.65) : 0.016;
  const layers = [
   [-1, -depthSpread, 0.28, -0.22, size * 1.04],
   [0, 0, 0, 0, size],
   [1, depthSpread, -0.26, 0.24, size * 0.98],
  ];
  for (const [layer, dz, tx, ty, layerSize] of layers) {
   const model = scaled(tiltedBillboard(viewerMatrix, pos, dz, tx, ty), layerSize, layerSize, 1);
   gl.uniform1f(u.uLayer, layer);
   gl.uniformMatrix4fv(u.uMvp, false, multiply(vp, model));
   gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }
 }
}
