// WebGL2 GPU timing pool (EXT_disjoint_timer_query_webgl2) and offscreen RGBA8 FBO target.

const SOFTWARE_GPU_PATTERN = /(swiftshader|llvmpipe|softpipe|microsoft basic render driver|warp|mesa offscreen|subzero)/i;

export function detectGpuInfo(gl) {
  const dbg = gl.getExtension('WEBGL_debug_renderer_info');
  const vendor = dbg ? gl.getParameter(dbg.UNMASKED_VENDOR_WEBGL) : gl.getParameter(gl.VENDOR);
  const renderer = dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
  const tq = gl.getExtension('EXT_disjoint_timer_query_webgl2');
  const queryCounterBits = tq ? gl.getQuery(tq.TIME_ELAPSED_EXT, tq.QUERY_COUNTER_BITS_EXT) : 0;
  const maxTextureSize = gl.getParameter(gl.MAX_TEXTURE_SIZE);
  const isSoftware = !renderer || SOFTWARE_GPU_PATTERN.test(String(renderer));
  const hardwareConfirmed = Boolean(dbg && renderer && !isSoftware);
  const angleMatch = typeof renderer === 'string' ? renderer.match(/ANGLE \(([^)]+)\)/) : null;
  return {
    debugRendererInfoAvailable: Boolean(dbg),
    vendor: vendor || null,
    renderer: renderer || null,
    angleBackend: angleMatch ? angleMatch[1] : null,
    isSoftware,
    hardwareConfirmed,
    timerQuerySupported: Boolean(tq && queryCounterBits > 0),
    queryCounterBits,
    maxTextureSize,
  };
}

export class GpuTimerPool {
  constructor(gl, capacity = 32) {
    this.gl = gl;
    this.ext = gl.getExtension('EXT_disjoint_timer_query_webgl2');
    this.queryBits = this.ext ? gl.getQuery(this.ext.TIME_ELAPSED_EXT, this.ext.QUERY_COUNTER_BITS_EXT) : 0;
    this.supported = Boolean(this.ext && this.queryBits > 0);
    this.capacity = capacity;
    this.free = [];
    this.inFlight = [];
    this.activeQuery = null;
    this.samples = [];
    this.stats = {
      attempted: 0,
      completed: 0,
      poolExhausted: 0,
      disjointInvalidations: 0,
      invalidatedQueries: 0,
      timedOut: 0,
    };
    if (this.supported) {
      for (let i = 0; i < capacity; i++) {
        this.free.push(gl.createQuery());
      }
      // Clear any stale disjoint bit before measuring.
      gl.getParameter(this.ext.GPU_DISJOINT_EXT);
    }
  }

  reset() {
    this.poll();
    this.samples.length = 0;
    this.stats = {
      attempted: 0,
      completed: 0,
      poolExhausted: 0,
      disjointInvalidations: 0,
      invalidatedQueries: 0,
      timedOut: 0,
    };
    if (this.supported) {
      this.gl.getParameter(this.ext.GPU_DISJOINT_EXT);
    }
  }

  begin(meta = null) {
    if (!this.supported || this.activeQuery) return false;
    this.poll();
    this.stats.attempted++;
    const query = this.free.pop();
    if (!query) {
      this.stats.poolExhausted++;
      return false;
    }
    this.activeQuery = { query, meta, startedAt: performance.now() };
    this.gl.beginQuery(this.ext.TIME_ELAPSED_EXT, query);
    return true;
  }

  end() {
    if (!this.activeQuery) return false;
    this.gl.endQuery(this.ext.TIME_ELAPSED_EXT);
    this.inFlight.push(this.activeQuery);
    this.activeQuery = null;
    return true;
  }

  poll() {
    if (!this.supported || !this.inFlight.length) return;
    const gl = this.gl;
    const disjoint = gl.getParameter(this.ext.GPU_DISJOINT_EXT);
    if (disjoint) {
      this.stats.disjointInvalidations++;
      this.stats.invalidatedQueries += this.inFlight.length;
      while (this.inFlight.length) {
        this.free.push(this.inFlight.shift().query);
      }
      return;
    }
    while (this.inFlight.length) {
      const head = this.inFlight[0];
      const available = gl.getQueryParameter(head.query, gl.QUERY_RESULT_AVAILABLE);
      if (!available) break;
      const ns = gl.getQueryParameter(head.query, gl.QUERY_RESULT);
      this.inFlight.shift();
      this.free.push(head.query);
      const ms = Number(ns) / 1e6;
      if (Number.isFinite(ms) && ms >= 0) {
        this.stats.completed++;
        this.samples.push({ ms, meta: head.meta, resolveLagMs: performance.now() - head.startedAt });
      }
    }
  }

  async drain(timeoutMs = 250) {
    if (!this.supported) return;
    const deadline = performance.now() + timeoutMs;
    while (this.inFlight.length && performance.now() < deadline) {
      this.poll();
      if (!this.inFlight.length) break;
      await new Promise(resolve => setTimeout(resolve, 4));
    }
    if (this.inFlight.length) {
      this.stats.timedOut += this.inFlight.length;
      while (this.inFlight.length) {
        this.free.push(this.inFlight.shift().query);
      }
    }
  }

  getValidityRate() {
    if (!this.supported || this.stats.attempted === 0) return 0;
    return this.stats.completed / this.stats.attempted;
  }

  classifyTier(gpuInfo) {
    if (!gpuInfo?.hardwareConfirmed) return 'C';
    if (this.supported && this.stats.attempted > 0 && this.getValidityRate() >= 0.95) return 'A';
    if (this.supported && this.stats.attempted === 0) return 'A';
    return 'B';
  }

  dispose() {
    if (!this.supported) return;
    const gl = this.gl;
    if (this.activeQuery) {
      try { gl.endQuery(this.ext.TIME_ELAPSED_EXT); } catch {}
      this.free.push(this.activeQuery.query);
      this.activeQuery = null;
    }
    for (const item of this.inFlight) this.free.push(item.query);
    this.inFlight.length = 0;
    for (const q of this.free) gl.deleteQuery(q);
    this.free.length = 0;
  }
}

export class OffscreenRenderTarget {
  constructor(gl, width, height) {
    this.gl = gl;
    this.width = 0;
    this.height = 0;
    this.fbo = gl.createFramebuffer();
    this.texture = gl.createTexture();
    this.resize(width, height);
  }

  resize(width, height) {
    width = Math.max(1, Math.floor(width));
    height = Math.max(1, Math.floor(height));
    if (width === this.width && height === this.height) return;
    const gl = this.gl;
    this.width = width;
    this.height = height;
    gl.bindTexture(gl.TEXTURE_2D, this.texture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.texture, 0);
    const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.bindTexture(gl.TEXTURE_2D, null);
    if (status !== gl.FRAMEBUFFER_COMPLETE) {
      throw new Error(`Offscreen FBO incomplete (${status}) for ${width}x${height}`);
    }
  }

  get byteLength() {
    return this.width * this.height * 4;
  }

  target(viewport = null) {
    return {
      framebuffer: this.fbo,
      viewport: viewport || { x: 0, y: 0, width: this.width, height: this.height },
      depthTest: false,
    };
  }

  clear(r = 0, g = 0, b = 0, a = 0) {
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo);
    gl.disable(gl.SCISSOR_TEST);
    gl.viewport(0, 0, this.width, this.height);
    gl.colorMask(true, true, true, true);
    gl.clearColor(r, g, b, a);
    gl.clear(gl.COLOR_BUFFER_BIT);
  }

  blitToScreen(canvasWidth, canvasHeight) {
    const gl = this.gl;
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, this.fbo);
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, null);
    gl.disable(gl.SCISSOR_TEST);
    gl.blitFramebuffer(0, 0, this.width, this.height, 0, 0, canvasWidth, canvasHeight, gl.COLOR_BUFFER_BIT, gl.LINEAR);
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null);
  }

  readPixelsRGBA() {
    const gl = this.gl;
    const raw = new Uint8Array(this.width * this.height * 4);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo);
    gl.readPixels(0, 0, this.width, this.height, gl.RGBA, gl.UNSIGNED_BYTE, raw);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    // Flip vertically so row 0 is top-left (PNG standard).
    const flipped = new Uint8Array(raw.length);
    const stride = this.width * 4;
    for (let y = 0; y < this.height; y++) {
      const srcOff = (this.height - 1 - y) * stride;
      flipped.set(raw.subarray(srcOff, srcOff + stride), y * stride);
    }
    return flipped;
  }

  rgbaToPngDataUrl(rgba, maxDim = 0) {
    const canvas = document.createElement('canvas');
    canvas.width = this.width;
    canvas.height = this.height;
    const ctx = canvas.getContext('2d');
    const img = ctx.createImageData(this.width, this.height);
    // Un-premultiply for standard PNG viewing only; numeric comparisons use raw RGBA directly.
    const dst = img.data;
    for (let i = 0; i < rgba.length; i += 4) {
      const a = rgba[i + 3];
      if (a > 0 && a < 255) {
        const inv = 255 / a;
        dst[i] = Math.min(255, Math.round(rgba[i] * inv));
        dst[i + 1] = Math.min(255, Math.round(rgba[i + 1] * inv));
        dst[i + 2] = Math.min(255, Math.round(rgba[i + 2] * inv));
        dst[i + 3] = a;
      } else {
        dst[i] = rgba[i];
        dst[i + 1] = rgba[i + 1];
        dst[i + 2] = rgba[i + 2];
        dst[i + 3] = a;
      }
    }
    ctx.putImageData(img, 0, 0);
    if (maxDim > 0 && Math.max(this.width, this.height) > maxDim) {
      const scale = maxDim / Math.max(this.width, this.height);
      const out = document.createElement('canvas');
      out.width = Math.max(1, Math.round(this.width * scale));
      out.height = Math.max(1, Math.round(this.height * scale));
      out.getContext('2d').drawImage(canvas, 0, 0, out.width, out.height);
      return out.toDataURL('image/png');
    }
    return canvas.toDataURL('image/png');
  }

  dispose() {
    const gl = this.gl;
    if (this.fbo) gl.deleteFramebuffer(this.fbo);
    if (this.texture) gl.deleteTexture(this.texture);
    this.fbo = null;
    this.texture = null;
  }
}
