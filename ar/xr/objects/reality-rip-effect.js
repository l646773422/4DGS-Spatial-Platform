import {cross,norm,scale,sub,unit} from '../../objects/hand-space.js';
import {multiply} from '../../spatial/math.js';
import {program} from '../../spatial/webgl-scene.js';

const RIP_VERTEX = `#version 300 es
precision highp float;
layout(location=0) in vec3 position;
uniform mat4 mvp;
out vec2 vUv;
void main(){
 vUv=position.xy*2.;
 gl_Position=mvp*vec4(position,1.);
}`;

const RIP_FRAGMENT = `#version 300 es
precision highp float;
in vec2 vUv;
uniform vec3 uAccent;
uniform float uProgress;
uniform float uBurst;
uniform float uPrime;
uniform float uTime;
out vec4 outColor;

float hash11(float p){
 p=fract(p*.1031);
 p*=p+33.33;
 return fract(p*(p+p));
}

void main(){
 vec2 p=vUv;
 if(abs(p.x)>1.||abs(p.y)>1.)discard;
 float xSpan=mix(.24,1.,max(uProgress,uBurst));
 float nx=abs(p.x)/max(xSpan,.05);
 if(nx>1.05)discard;

 float edgeFade=smoothstep(1.05,.68,nx);
 float taper=max(.04,1.-nx*.88);
 float jagged=.06*sin(p.x*18.+uTime*14.)+.035*sin(p.x*37.-uTime*22.);
 float yOff=p.y-jagged*(.25+.75*uProgress);

 float slitW=.045+.18*uProgress+.26*uBurst;
 float slitCore=exp(-pow(yOff/(slitW*.26*taper+.012),2.));
 float slitHalo=exp(-pow(yOff/(slitW*.75*taper+.045),2.));

 float vSeam=exp(-pow(p.x/.045,2.))*exp(-pow(p.y/.72,2.))*(1.-uProgress*.7);
 float shock=uBurst>0.?exp(-pow((length(p)-mix(.12,1.02,1.-uBurst))/.09,2.))*uBurst:0.;

 float sparkGrid=hash11(floor(p.x*24.+uTime*19.)+floor(p.y*12.));
 float sparks=step(.84,sparkGrid)*slitHalo*(.35+.65*uProgress);

 float alpha=clamp((vSeam*.68*uPrime+slitCore*.98+slitHalo*.46+sparks*.65+shock*1.1)*edgeFade,0.,1.);
 if(alpha<.008)discard;
 vec3 hot=mix(uAccent,vec3(1.,.98,.95),clamp(slitCore*.85+shock*.6,0.,1.));
 vec3 col=uAccent*(vSeam*.75+slitHalo*.85)+hot*(slitCore*1.3+sparks+shock*1.4);
 outColor=vec4(col,alpha);
}`;

export class XRRealityRipEffect {
 constructor(overlay) {
  this.overlay = overlay;
  this.gl = overlay.gl;
  this.program = null;
  this.u = null;
  this.mat = new Float32Array(16);
 }

 ensureProgram() {
  if (this.program) return;
  const gl = this.gl;
  this.program = program(gl, RIP_VERTEX, RIP_FRAGMENT);
  this.overlay.programs.push(this.program);
  this.u = Object.fromEntries(
   ['mvp', 'uAccent', 'uProgress', 'uBurst', 'uPrime', 'uTime']
    .map(name => [name, gl.getUniformLocation(this.program, name)])
  );
 }

 draw(vp, viewerMatrix, ui, isInVr, time) {
  if (!ui?.left || !ui?.right || !ui?.center) return;
  this.ensureProgram();
  const gl = this.gl;
  const eye = viewerMatrix ? viewerMatrix.slice(12, 15) : [0, 1.6, 0];
  const rightRaw = viewerMatrix ? [viewerMatrix[0], viewerMatrix[1], viewerMatrix[2]] : [1, 0, 0];
  const span = sub(ui.right, ui.left);
  const spanLen = norm(span);
  const roughX = spanLen > 0.04 ? scale(span, 1 / spanLen) : unit(rightRaw);
  const toEye = sub(eye, ui.center);
  const zAxis = norm(toEye) > 1e-4 ? unit(toEye) : [0, 0, 1];
  const yAxisRaw = cross(zAxis, roughX);
  const yAxis = norm(yAxisRaw) > 1e-4 ? unit(yAxisRaw) : [0, 1, 0];
  const xAxis = unit(cross(yAxis, zAxis));

  const burstBoost = ui.burst ?? 0;
  const progress = ui.progress ?? 0;
  const primeRatio = ui.primeRatio ?? 1;
  const w = Math.max(0.18, spanLen * (1.22 + burstBoost * 0.42));
  const h = 0.14 + 0.18 * progress + 0.24 * burstBoost;

  const m = this.mat;
  m[0] = xAxis[0] * w; m[1] = xAxis[1] * w; m[2] = xAxis[2] * w; m[3] = 0;
  m[4] = yAxis[0] * h; m[5] = yAxis[1] * h; m[6] = yAxis[2] * h; m[7] = 0;
  m[8] = zAxis[0]; m[9] = zAxis[1]; m[10] = zAxis[2]; m[11] = 0;
  m[12] = ui.center[0]; m[13] = ui.center[1]; m[14] = ui.center[2]; m[15] = 1;

  const accent = isInVr ? [1.26, 0.82, 0.26] : [0.24, 0.92, 1.28];
  gl.useProgram(this.program);
  gl.bindVertexArray(this.overlay.vao);
  gl.uniformMatrix4fv(this.u.mvp, false, multiply(vp, m));
  gl.uniform3f(this.u.uAccent, accent[0], accent[1], accent[2]);
  gl.uniform1f(this.u.uProgress, progress);
  gl.uniform1f(this.u.uBurst, burstBoost);
  gl.uniform1f(this.u.uPrime, primeRatio);
  gl.uniform1f(this.u.uTime, (time ?? 0) / 1000);
  gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE, gl.ZERO, gl.ONE);
  gl.depthMask(false);
  gl.bindBuffer(gl.ARRAY_BUFFER, this.overlay.quad.handle);
  gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 0, 0);
  gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  gl.depthMask(true);
  gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
 }
}
