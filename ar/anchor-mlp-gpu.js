// WebGL2 GPU MLP inference engine for i3DV Anchor Gaussians (I3A1 / .gsseq v3).
// Runs view-independent geometry MLPs (offsets + covariance + appearance L1 base) on frame switch,
// and view-dependent appearance MLPs (color + opacity) at low frequency (e.g. 10 Hz) on primary eye.

import {capacityRows} from './sequence-layout.js';

const HIDDEN_WIDTH = 832; // 64 anchors/row * 13 vec4 chunks (50 hidden units padded to 52)
const SPLAT_WIDTH = 1024;
const ANCHOR_POS_WIDTH = 1024;
const ANCHOR_FEAT_WIDTH = 1024; // 64 anchors/row * 16 RGBA16F texels
const WEIGHT_WIDTH = 16;
const WEIGHT_HEIGHT = 340;

const FULLSCREEN_VS = `#version 300 es
precision highp float;
void main() {
  vec2 p = vec2(float((gl_VertexID & 1) * 4 - 1), float((gl_VertexID & 2) * 2 - 1));
  gl_Position = vec4(p, 0.0, 1.0);
}`;

const DOT_ROW_GLSL = `
float dotRow(int row, vec4 v[13]) {
  float acc = texelFetch(uWeights, ivec2(13, row), 0).x;
  acc += dot(v[0],  texelFetch(uWeights, ivec2(0,  row), 0));
  acc += dot(v[1],  texelFetch(uWeights, ivec2(1,  row), 0));
  acc += dot(v[2],  texelFetch(uWeights, ivec2(2,  row), 0));
  acc += dot(v[3],  texelFetch(uWeights, ivec2(3,  row), 0));
  acc += dot(v[4],  texelFetch(uWeights, ivec2(4,  row), 0));
  acc += dot(v[5],  texelFetch(uWeights, ivec2(5,  row), 0));
  acc += dot(v[6],  texelFetch(uWeights, ivec2(6,  row), 0));
  acc += dot(v[7],  texelFetch(uWeights, ivec2(7,  row), 0));
  acc += dot(v[8],  texelFetch(uWeights, ivec2(8,  row), 0));
  acc += dot(v[9],  texelFetch(uWeights, ivec2(9,  row), 0));
  acc += dot(v[10], texelFetch(uWeights, ivec2(10, row), 0));
  acc += dot(v[11], texelFetch(uWeights, ivec2(11, row), 0));
  acc += dot(v[12], texelFetch(uWeights, ivec2(12, row), 0));
  return acc;
}`;

const HIDDEN_FS = `#version 300 es
precision highp float;
precision highp int;
uniform sampler2D uAnchorFeat;
uniform sampler2D uWeights;
uniform int uAnchorCount;
layout(location = 0) out vec4 outOffHidden;
layout(location = 1) out vec4 outCovHidden;
layout(location = 2) out vec4 outColorBase;
layout(location = 3) out vec4 outOpaBase;
${DOT_ROW_GLSL}
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  int localAnchor = p.x / 13;
  int chunk = p.x - localAnchor * 13;
  int a = p.y * 64 + localAnchor;
  if (a >= uAnchorCount) {
    outOffHidden = vec4(0.0);
    outCovHidden = vec4(0.0);
    outColorBase = vec4(0.0);
    outOpaBase = vec4(0.0);
    return;
  }
  int featRow = a >> 6;
  int featCol = (a & 63) << 4;
  vec4 f[13];
  for (int k = 0; k < 13; k++) {
    f[k] = texelFetch(uAnchorFeat, ivec2(featCol + k, featRow), 0);
  }
  vec4 offH = vec4(0.0);
  vec4 covH = vec4(0.0);
  vec4 colB = vec4(0.0);
  vec4 opaB = vec4(0.0);
  int hBase = chunk * 4;
  for (int c = 0; c < 4; c++) {
    int h = hBase + c;
    if (h < 50) {
      offH[c] = max(0.0, dotRow(h, f));
      covH[c] = max(0.0, dotRow(50 + h, f));
      colB[c] = dotRow(100 + h, f);
      opaB[c] = dotRow(150 + h, f);
    }
  }
  outOffHidden = offH;
  outCovHidden = covH;
  outColorBase = colB;
  outOpaBase = opaB;
}`;

const GEOMETRY_FS = `#version 300 es
precision highp float;
precision highp int;
uniform sampler2D uAnchorPos;
uniform sampler2D uAnchorFeat;
uniform sampler2D uCrop;
uniform sampler2D uOffHidden;
uniform sampler2D uCovHidden;
uniform sampler2D uWeights;
uniform int uAnchorCount;
layout(location = 0) out vec4 outPos;
layout(location = 1) out vec4 outQuat;
layout(location = 2) out vec4 outScale;
${DOT_ROW_GLSL}
vec3 sigmoid3(vec3 v) {
  return 1.0 / (1.0 + exp(-clamp(v, vec3(-20.0), vec3(20.0))));
}
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  int splatId = p.y * 1024 + p.x;
  int a = splatId / 10;
  if (a >= uAnchorCount) {
    outPos = vec4(0.0);
    outQuat = vec4(1.0, 0.0, 0.0, 0.0);
    outScale = vec4(0.0);
    return;
  }
  vec4 crop = texelFetch(uCrop, p, 0);
  if (crop.x <= 0.0) {
    outPos = vec4(0.0);
    outQuat = vec4(1.0, 0.0, 0.0, 0.0);
    outScale = vec4(0.0);
    return;
  }
  int s = splatId - a * 10;
  vec3 anchorPos = texelFetch(uAnchorPos, ivec2(a & 1023, a >> 10), 0).xyz;
  int featRow = a >> 6;
  int featCol = (a & 63) << 4;
  vec3 offScale = texelFetch(uAnchorFeat, ivec2(featCol + 13, featRow), 0).xyz;
  vec3 covScale = texelFetch(uAnchorFeat, ivec2(featCol + 14, featRow), 0).xyz;
  int hCol = (a & 63) * 13;
  vec4 offH[13];
  vec4 covH[13];
  for (int k = 0; k < 13; k++) {
    ivec2 hUv = ivec2(hCol + k, featRow);
    offH[k] = texelFetch(uOffHidden, hUv, 0);
    covH[k] = texelFetch(uCovHidden, hUv, 0);
  }
  int offRow = 200 + s * 3;
  vec3 offPred = vec3(
    dotRow(offRow, offH),
    dotRow(offRow + 1, offH),
    dotRow(offRow + 2, offH)
  );
  vec3 pos = anchorPos + offPred * offScale;

  int covRow = 230 + s * 7;
  vec3 scPred = vec3(
    dotRow(covRow, covH),
    dotRow(covRow + 1, covH),
    dotRow(covRow + 2, covH)
  );
  vec3 sc = sigmoid3(scPred) * covScale * crop.yzw;
  vec4 rot = vec4(
    dotRow(covRow + 3, covH),
    dotRow(covRow + 4, covH),
    dotRow(covRow + 5, covH),
    dotRow(covRow + 6, covH)
  );
  float rLen = length(rot);
  rot = rLen > 0.0 ? rot / rLen : vec4(1.0, 0.0, 0.0, 0.0);

  outPos = vec4(pos, 1.0);
  outQuat = rot;
  outScale = vec4(sc, 0.0);
}`;

const APPEARANCE_HIDDEN_FS = `#version 300 es
precision highp float;
precision highp int;
uniform sampler2D uAnchorPos;
uniform sampler2D uColorBase;
uniform sampler2D uOpaBase;
uniform sampler2D uWeights;
uniform vec3 uEye;
uniform int uAnchorCount;
layout(location = 0) out vec4 outColorHidden;
layout(location = 1) out vec4 outOpaHidden;
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  int localAnchor = p.x / 13;
  int chunk = p.x - localAnchor * 13;
  int a = p.y * 64 + localAnchor;
  if (a >= uAnchorCount) {
    outColorHidden = vec4(0.0);
    outOpaHidden = vec4(0.0);
    return;
  }
  vec3 anchorPos = texelFetch(uAnchorPos, ivec2(a & 1023, a >> 10), 0).xyz;
  vec3 d = anchorPos - uEye;
  float len = length(d);
  vec3 dir = len > 0.0 ? d / len : vec3(0.0);
  vec4 cb = texelFetch(uColorBase, p, 0);
  vec4 ob = texelFetch(uOpaBase, p, 0);
  vec4 ch = vec4(0.0);
  vec4 oh = vec4(0.0);
  int hBase = chunk * 4;
  for (int c = 0; c < 4; c++) {
    int h = hBase + c;
    if (h < 50) {
      vec3 cw = texelFetch(uWeights, ivec2(14, 100 + h), 0).xyz;
      vec3 ow = texelFetch(uWeights, ivec2(14, 150 + h), 0).xyz;
      ch[c] = max(0.0, cb[c] + dot(cw, dir));
      oh[c] = max(0.0, ob[c] + dot(ow, dir));
    }
  }
  outColorHidden = ch;
  outOpaHidden = oh;
}`;

const APPEARANCE_SPLAT_FS = `#version 300 es
precision highp float;
precision highp int;
uniform sampler2D uCrop;
uniform sampler2D uColorHidden;
uniform sampler2D uOpaHidden;
uniform sampler2D uWeights;
uniform int uAnchorCount;
layout(location = 0) out vec4 outColorAlpha;
${DOT_ROW_GLSL}
vec3 sigmoid3(vec3 v) {
  return 1.0 / (1.0 + exp(-clamp(v, vec3(-20.0), vec3(20.0))));
}
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  int splatId = p.y * 1024 + p.x;
  int a = splatId / 10;
  if (a >= uAnchorCount) {
    outColorAlpha = vec4(0.0);
    return;
  }
  float weight = texelFetch(uCrop, p, 0).x;
  if (weight <= 0.0) {
    outColorAlpha = vec4(0.0);
    return;
  }
  int s = splatId - a * 10;
  int hRow = a >> 6;
  int hCol = (a & 63) * 13;
  vec4 opaH[13];
  for (int k = 0; k < 13; k++) {
    opaH[k] = texelFetch(uOpaHidden, ivec2(hCol + k, hRow), 0);
  }
  float opaPred = clamp(dotRow(330 + s, opaH), -12.0, 12.0);
  float alpha = tanh(opaPred) * weight;
  if (alpha < 1.0 / 255.0) {
    outColorAlpha = vec4(0.0);
    return;
  }
  vec4 colH[13];
  for (int k = 0; k < 13; k++) {
    colH[k] = texelFetch(uColorHidden, ivec2(hCol + k, hRow), 0);
  }
  int colRow = 300 + s * 3;
  vec3 colPred = vec3(
    dotRow(colRow, colH),
    dotRow(colRow + 1, colH),
    dotRow(colRow + 2, colH)
  );
  outColorAlpha = vec4(sigmoid3(colPred), clamp(alpha, 0.0, 1.0));
}`;

function compileProgram(gl, vsSource, fsSource, uniformNames) {
  const prog = gl.createProgram();
  for (const [type, src] of [[gl.VERTEX_SHADER, vsSource], [gl.FRAGMENT_SHADER, fsSource]]) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, src);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      const log = gl.getShaderInfoLog(shader);
      gl.deleteShader(shader);
      gl.deleteProgram(prog);
      throw new Error(`Anchor MLP shader compile failed: ${log}`);
    }
    gl.attachShader(prog, shader);
    gl.deleteShader(shader);
  }
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    const log = gl.getProgramInfoLog(prog);
    gl.deleteProgram(prog);
    throw new Error(`Anchor MLP program link failed: ${log}`);
  }
  const uniforms = Object.fromEntries(uniformNames.map(k => [k, gl.getUniformLocation(prog, k)]));
  return { program: prog, uniforms };
}

export class AnchorMlpGpuEngine {
  constructor(renderer, { deferCompile = false } = {}) {
    this.renderer = renderer;
    const gl = renderer.gl;
    this.gl = gl;
    const floatExt = gl.getExtension('EXT_color_buffer_float');
    const halfFloatExt = floatExt ? null : gl.getExtension('EXT_color_buffer_half_float');
    if (!floatExt && !halfFloatExt) {
      const err = new Error('当前设备的 WebGL2 不支持浮点帧缓冲 (EXT_color_buffer_float / EXT_color_buffer_half_float)，无法运行 GPU Anchor MLP 推理');
      err.sourceExhausted = true;
      throw err;
    }
    this.posInternalFormat = floatExt ? gl.RGBA32F : gl.RGBA16F;
    this.posBytesPerTexel = floatExt ? 16 : 8;
    this.disposed = false;
    this.emptyVao = gl.createVertexArray();
    this.fboHidden = gl.createFramebuffer();
    this.fboGeometry = gl.createFramebuffer();
    this.fboAppHidden = gl.createFramebuffer();
    this.fboAppSplat = gl.createFramebuffer();

    this.progHidden = null;
    this.progGeometry = null;
    this.progAppHidden = null;
    this.progAppSplat = null;
    if (!deferCompile) {
      this._compileProgramsSync();
    }

    // Shared transient hidden textures (reused across all slots; only 1 active frame expanded at a time)
    this.hiddenCapRows = 0;
    this.offHiddenTex = null;   // Also reused as colorHidden in Pass 3A
    this.covHiddenTex = null;   // Also reused as opaHidden in Pass 3A
    this.colorBaseTex = null;
    this.opaBaseTex = null;

    // Shared active expanded Gaussian output textures (1 set = ~14 MB total)
    this.splatCapRows = 0;
    this.posTex = null;         // RGBA32F (1024 x splatRows)
    this.quatTex = null;        // RGBA16F (1024 x splatRows)
    this.scaleTex = null;       // RGBA16F (1024 x splatRows)
    this.colorAlphaTex = null;  // RGBA8   (1024 x splatRows)
    this.dummyShTex = null;     // 1x1 RGBA32F

    this.activeResource = renderer.cloneResidentOrder({
      isStaticSlot: true,
      isAnchorTarget: true,
      anchorColorAlpha: true,
      quantized: false,
      halfFloat: true,
      count: 0,
      shCoeffs: 0,
      shStride: 1,
      textures: [null, null, null, null, null, null],
      sampledGeometry: null,
    });
    this.expandedSlot = null;
    this.expandedFrameIndex = -1;
    this.expandedGen = -1;
  }

  _compileProgramsSync() {
    const gl = this.gl;
    if (!this.progHidden) {
      this.progHidden = compileProgram(gl, FULLSCREEN_VS, HIDDEN_FS, ['uAnchorFeat', 'uWeights', 'uAnchorCount']);
    }
    if (!this.progGeometry) {
      this.progGeometry = compileProgram(gl, FULLSCREEN_VS, GEOMETRY_FS, [
        'uAnchorPos', 'uAnchorFeat', 'uCrop', 'uOffHidden', 'uCovHidden', 'uWeights', 'uAnchorCount',
      ]);
    }
    if (!this.progAppHidden) {
      this.progAppHidden = compileProgram(gl, FULLSCREEN_VS, APPEARANCE_HIDDEN_FS, [
        'uAnchorPos', 'uColorBase', 'uOpaBase', 'uWeights', 'uEye', 'uAnchorCount',
      ]);
    }
    if (!this.progAppSplat) {
      this.progAppSplat = compileProgram(gl, FULLSCREEN_VS, APPEARANCE_SPLAT_FS, [
        'uCrop', 'uColorHidden', 'uOpaHidden', 'uWeights', 'uAnchorCount',
      ]);
    }
  }

  async compileProgramsAsync(signal = null) {
    const gl = this.gl;
    const yieldTick = () => new Promise(r => setTimeout(r, 0));
    const steps = [
      ['progHidden', HIDDEN_FS, ['uAnchorFeat', 'uWeights', 'uAnchorCount']],
      ['progGeometry', GEOMETRY_FS, ['uAnchorPos', 'uAnchorFeat', 'uCrop', 'uOffHidden', 'uCovHidden', 'uWeights', 'uAnchorCount']],
      ['progAppHidden', APPEARANCE_HIDDEN_FS, ['uAnchorPos', 'uColorBase', 'uOpaBase', 'uWeights', 'uEye', 'uAnchorCount']],
      ['progAppSplat', APPEARANCE_SPLAT_FS, ['uCrop', 'uColorHidden', 'uOpaHidden', 'uWeights', 'uAnchorCount']],
    ];
    for (const [key, fs, uniforms] of steps) {
      if (this.disposed || signal?.aborted || gl.isContextLost?.()) return;
      if (!this[key]) {
        this[key] = compileProgram(gl, FULLSCREEN_VS, fs, uniforms);
        await yieldTick();
      }
    }
  }

  ensureHiddenCapacity(anchorRows64) {
    if (this.hiddenCapRows >= anchorRows64 && this.offHiddenTex) return;
    const gl = this.gl;
    const peak = this.renderer.optics?.peakAnchors;
    const cap = peak ? Math.max(anchorRows64, Math.ceil(peak / 64)) : capacityRows(anchorRows64);
    for (const tex of [this.offHiddenTex, this.covHiddenTex, this.colorBaseTex, this.opaBaseTex]) {
      this.renderer.deleteOwnedTexture(tex);
    }
    this.renderer.restoreUnpack();
    this.offHiddenTex = this.renderer.allocTexture(HIDDEN_WIDTH, cap, gl.RGBA16F, 8);
    this.covHiddenTex = this.renderer.allocTexture(HIDDEN_WIDTH, cap, gl.RGBA16F, 8);
    this.colorBaseTex = this.renderer.allocTexture(HIDDEN_WIDTH, cap, gl.RGBA16F, 8);
    this.opaBaseTex = this.renderer.allocTexture(HIDDEN_WIDTH, cap, gl.RGBA16F, 8);
    gl.bindTexture(gl.TEXTURE_2D, null);
    this.hiddenCapRows = cap;

    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fboHidden);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.offHiddenTex, 0);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT1, gl.TEXTURE_2D, this.covHiddenTex, 0);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT2, gl.TEXTURE_2D, this.colorBaseTex, 0);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT3, gl.TEXTURE_2D, this.opaBaseTex, 0);
    gl.drawBuffers([gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1, gl.COLOR_ATTACHMENT2, gl.COLOR_ATTACHMENT3]);
    const st1 = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
    if (st1 !== gl.FRAMEBUFFER_COMPLETE) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      throw new Error(`Anchor MLP hidden FBO incomplete (0x${st1.toString(16)})`);
    }

    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fboAppHidden);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.offHiddenTex, 0);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT1, gl.TEXTURE_2D, this.covHiddenTex, 0);
    gl.drawBuffers([gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1]);
    const st2 = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    if (st2 !== gl.FRAMEBUFFER_COMPLETE) {
      throw new Error(`Anchor MLP appearance-hidden FBO incomplete (0x${st2.toString(16)})`);
    }
  }

  ensureSplatCapacity(splatRows) {
    if (this.splatCapRows >= splatRows && this.posTex) {
      if (!this.renderer.optics) this.activeResource.textures[1] = this.renderer.ensureStaticVelGate(splatRows);
      return;
    }
    const gl = this.gl;
    const peak = this.renderer.optics?.peakAnchors;
    const cap = peak ? Math.max(splatRows, Math.ceil(10 * peak / SPLAT_WIDTH)) : capacityRows(splatRows);
    globalThis.__xrRecorder?.mark?.('anchor-mlp-alloc-splat',{splatRows,cap,hiddenCapRows:this.hiddenCapRows},true);
    for (const tex of [this.posTex, this.quatTex, this.scaleTex, this.colorAlphaTex]) {
      this.renderer.deleteOwnedTexture(tex);
    }
    this.renderer.restoreUnpack();
    this.posTex = this.renderer.allocTexture(SPLAT_WIDTH, cap, this.posInternalFormat, this.posBytesPerTexel);
    this.quatTex = this.renderer.allocTexture(SPLAT_WIDTH, cap, gl.RGBA16F, 8);
    this.scaleTex = this.renderer.allocTexture(SPLAT_WIDTH, cap, gl.RGBA16F, 8);
    this.colorAlphaTex = this.renderer.allocTexture(SPLAT_WIDTH, cap, gl.RGBA8, 4);
    if (!this.dummyShTex) {
      this.dummyShTex = this.renderer.allocTexture(1, 1, gl.RGBA32F, 16);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 1, 1, gl.RGBA, gl.FLOAT, new Float32Array(4));
    }
    gl.bindTexture(gl.TEXTURE_2D, null);
    this.splatCapRows = cap;

    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fboGeometry);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.posTex, 0);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT1, gl.TEXTURE_2D, this.quatTex, 0);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT2, gl.TEXTURE_2D, this.scaleTex, 0);
    gl.drawBuffers([gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1, gl.COLOR_ATTACHMENT2]);
    const st1 = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
    if (st1 !== gl.FRAMEBUFFER_COMPLETE) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      throw new Error(`Anchor MLP geometry FBO incomplete (0x${st1.toString(16)})`);
    }

    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fboAppSplat);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.colorAlphaTex, 0);
    gl.drawBuffers([gl.COLOR_ATTACHMENT0]);
    const st2 = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    if (st2 !== gl.FRAMEBUFFER_COMPLETE) {
      throw new Error(`Anchor MLP appearance-splat FBO incomplete (0x${st2.toString(16)})`);
    }

    this.activeResource.textures[0] = this.posTex;
    // ANCHOR_COLOR_ALPHA reads no velocity. Reuse the complete inert 1x1
    // binding on Premiere, retaining the historical allocation on legacy.
    this.activeResource.textures[1] = this.renderer.optics ? this.dummyShTex : this.renderer.ensureStaticVelGate(cap);
    this.activeResource.textures[2] = this.quatTex;
    this.activeResource.textures[3] = this.scaleTex;
    this.activeResource.textures[4] = this.colorAlphaTex;
    this.activeResource.textures[5] = this.dummyShTex;
  }

  _beginComputeState() {
    const gl = this.gl;
    gl.disable(gl.BLEND);
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.SCISSOR_TEST);
    gl.disable(gl.CULL_FACE);
    gl.disable(gl.RASTERIZER_DISCARD);
    gl.depthMask(false);
    gl.colorMask(true, true, true, true);
    gl.bindVertexArray(this.emptyVao);
  }

  _endComputeState() {
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight);
    gl.useProgram(null);
    gl.bindVertexArray(null);
    gl.bindBuffer(gl.ARRAY_BUFFER, null);
    for (let i = 0; i < 6; i++) {
      gl.activeTexture(gl.TEXTURE0 + i);
      gl.bindTexture(gl.TEXTURE_2D, null);
    }
    gl.activeTexture(gl.TEXTURE0);
    gl.depthMask(true);
  }

  _bindTex(unit, tex, loc) {
    const gl = this.gl;
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindSampler(unit, null);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.uniform1i(loc, unit);
  }

  /**
   * Expand full geometry + initial appearance for an uploaded anchor slot.
   * Runs Pass 1 (hidden), Pass 2 (pos/quat/scale), Pass 3A (view hidden), Pass 3B (colorAlpha).
   */
  expandSlot(slot, eye) {
    if (this.disposed || !slot || slot.released || !slot.anchorCount) return;
    const gl = this.gl;
    const anchorCount = slot.anchorCount;
    const hiddenRows = Math.max(1, Math.ceil(anchorCount / 64));
    const splatRows = Math.max(1, Math.ceil((anchorCount * 10) / SPLAT_WIDTH));

    this.ensureHiddenCapacity(hiddenRows);
    this.ensureSplatCapacity(splatRows);
    this._beginComputeState();

    try {
      // Pass 1: Anchor feature hidden layer (offsets, covariance, colorBase, opaBase)
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.fboHidden);
      gl.viewport(0, 0, HIDDEN_WIDTH, hiddenRows);
      gl.useProgram(this.progHidden.program);
      this._bindTex(0, slot.anchorFeatTex, this.progHidden.uniforms.uAnchorFeat);
      this._bindTex(1, slot.weightsTex, this.progHidden.uniforms.uWeights);
      gl.uniform1i(this.progHidden.uniforms.uAnchorCount, anchorCount);
      gl.drawArrays(gl.TRIANGLES, 0, 3);

      // Pass 2: Splat geometry (pos, quat, scale) directly into active Gaussian textures
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.fboGeometry);
      gl.viewport(0, 0, SPLAT_WIDTH, splatRows);
      gl.useProgram(this.progGeometry.program);
      this._bindTex(0, slot.anchorPosTex, this.progGeometry.uniforms.uAnchorPos);
      this._bindTex(1, slot.anchorFeatTex, this.progGeometry.uniforms.uAnchorFeat);
      this._bindTex(2, slot.cropTex, this.progGeometry.uniforms.uCrop);
      this._bindTex(3, this.offHiddenTex, this.progGeometry.uniforms.uOffHidden);
      this._bindTex(4, this.covHiddenTex, this.progGeometry.uniforms.uCovHidden);
      this._bindTex(5, slot.weightsTex, this.progGeometry.uniforms.uWeights);
      gl.uniform1i(this.progGeometry.uniforms.uAnchorCount, anchorCount);
      gl.drawArrays(gl.TRIANGLES, 0, 3);

      // Pass 3A + 3B: Appearance for current primary eye
      this._runAppearancePasses(slot, eye, hiddenRows, splatRows);

      this.activeResource.count = anchorCount * 10;
      this.activeResource.sampledGeometry = slot.sampledGeometry;
      this.expandedSlot = slot;
      this.expandedFrameIndex = slot.frameIndex;
      this.expandedGen = slot.uploadGen;
    } finally {
      this._endComputeState();
    }
  }

  /**
   * Update ONLY view-dependent color + alpha for the currently expanded slot (10 Hz path).
   */
  updateAppearance(slot, eye) {
    if (this.disposed || !slot || slot.released || !slot.anchorCount) return;
    if (this.expandedSlot !== slot || this.expandedFrameIndex !== slot.frameIndex || this.expandedGen !== slot.uploadGen) {
      this.expandSlot(slot, eye);
      return;
    }
    const anchorCount = slot.anchorCount;
    const hiddenRows = Math.max(1, Math.ceil(anchorCount / 64));
    const splatRows = Math.max(1, Math.ceil((anchorCount * 10) / SPLAT_WIDTH));

    this._beginComputeState();
    try {
      this._runAppearancePasses(slot, eye, hiddenRows, splatRows);
    } finally {
      this._endComputeState();
    }
  }

  _runAppearancePasses(slot, eye, hiddenRows, splatRows) {
    const gl = this.gl;
    const anchorCount = slot.anchorCount;
    const ex = eye?.[0] ?? 0;
    const ey = eye?.[1] ?? 0;
    const ez = eye?.[2] ?? 3;

    // Pass 3A: View-dependent hidden layer (reuses offHiddenTex/covHiddenTex as colorHidden/opaHidden)
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fboAppHidden);
    gl.viewport(0, 0, HIDDEN_WIDTH, hiddenRows);
    gl.useProgram(this.progAppHidden.program);
    this._bindTex(0, slot.anchorPosTex, this.progAppHidden.uniforms.uAnchorPos);
    this._bindTex(1, this.colorBaseTex, this.progAppHidden.uniforms.uColorBase);
    this._bindTex(2, this.opaBaseTex, this.progAppHidden.uniforms.uOpaBase);
    this._bindTex(3, slot.weightsTex, this.progAppHidden.uniforms.uWeights);
    gl.uniform3f(this.progAppHidden.uniforms.uEye, ex, ey, ez);
    gl.uniform1i(this.progAppHidden.uniforms.uAnchorCount, anchorCount);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    // Pass 3B: Per-splat opacity + early-out color -> RGBA8 colorAlphaTex
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fboAppSplat);
    gl.viewport(0, 0, SPLAT_WIDTH, splatRows);
    gl.useProgram(this.progAppSplat.program);
    this._bindTex(0, slot.cropTex, this.progAppSplat.uniforms.uCrop);
    this._bindTex(1, this.offHiddenTex, this.progAppSplat.uniforms.uColorHidden);
    this._bindTex(2, this.covHiddenTex, this.progAppSplat.uniforms.uOpaHidden);
    this._bindTex(3, slot.weightsTex, this.progAppSplat.uniforms.uWeights);
    gl.uniform1i(this.progAppSplat.uniforms.uAnchorCount, anchorCount);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    const gl = this.gl;
    for (const tex of [
      this.offHiddenTex, this.covHiddenTex, this.colorBaseTex, this.opaBaseTex,
      this.posTex, this.quatTex, this.scaleTex, this.colorAlphaTex, this.dummyShTex,
    ]) {
      this.renderer.deleteOwnedTexture(tex);
    }
    this.offHiddenTex = this.covHiddenTex = this.colorBaseTex = this.opaBaseTex = null;
    this.posTex = this.quatTex = this.scaleTex = this.colorAlphaTex = this.dummyShTex = null;
    if (this.activeResource && !this.activeResource.released) {
      // Texture ownership stays with the MLP. The actor owns the order VAOs.
      this.activeResource.textures = [];
      this.renderer.releaseResidents([this.activeResource]);
    }
    for (const fbo of [this.fboHidden, this.fboGeometry, this.fboAppHidden, this.fboAppSplat]) {
      if (fbo) gl.deleteFramebuffer(fbo);
    }
    if (this.emptyVao) gl.deleteVertexArray(this.emptyVao);
    for (const p of [this.progHidden, this.progGeometry, this.progAppHidden, this.progAppSplat]) {
      if (p?.program) gl.deleteProgram(p.program);
    }
    this.expandedSlot = null;
  }
}

export {
  HIDDEN_WIDTH,
  SPLAT_WIDTH,
  ANCHOR_POS_WIDTH,
  ANCHOR_FEAT_WIDTH,
  WEIGHT_WIDTH,
  WEIGHT_HEIGHT,
};
