// Deterministic seeded PRNG & procedural volumetric smoke / sparkle textures.

export function createRng(seed = 0x7a93c51b) {
 let s = seed >>> 0;
 return () => {
  s = (Math.imul(1664525, s) + 1013904223) >>> 0;
  return s / 4294967296;
 };
}

function periodicFbm(n, rng, octaves) {
 const out = new Float32Array(n * n);
 let ampSum = 0;
 for (let o = 0; o < octaves.length; o++) {
  const [freq, amp] = octaves[o];
  ampSum += amp;
  const grid = new Float32Array(freq * freq);
  for (let i = 0; i < grid.length; i++) grid[i] = rng();
  const step = n / freq;
  const mask = freq - 1;
  for (let y = 0; y < n; y++) {
   const gy = Math.floor(y / step);
   const ny = (gy + 1) & mask;
   let fy = y / step - gy;
   fy = fy * fy * (3 - 2 * fy);
   for (let x = 0; x < n; x++) {
    const gx = Math.floor(x / step);
    const nx = (gx + 1) & mask;
    let fx = x / step - gx;
    fx = fx * fx * (3 - 2 * fx);
    const a = grid[gy * freq + gx] * (1 - fx) + grid[gy * freq + nx] * fx;
    const b = grid[ny * freq + gx] * (1 - fx) + grid[ny * freq + nx] * fx;
    out[y * n + x] += (a * (1 - fy) + b * fy) * amp;
   }
  }
 }
 for (let i = 0; i < out.length; i++) out[i] /= ampSum;
 return out;
}

// Tileable RGBA volumetric cloud noise:
// R = soft billowing cloud FBM, G = wispy domain-warped filaments,
// B = iridescent color phase, A = fine high-frequency mist grain.
export function makeCloudTexture(THREE, size = 256) {
 const rng = createRng(0x41a7e823);
 const base = periodicFbm(size, rng, [[4, 1.0], [8, 0.55], [16, 0.28], [32, 0.14]]);
 const warpX = periodicFbm(size, rng, [[4, 1.0], [8, 0.5], [16, 0.25]]);
 const warpY = periodicFbm(size, rng, [[4, 1.0], [8, 0.5], [16, 0.25]]);
 const ridge = periodicFbm(size, rng, [[8, 1.0], [16, 0.55], [32, 0.3], [64, 0.16]]);

 const data = new Uint8Array(size * size * 4);
 const mask = size - 1;
 for (let y = 0; y < size; y++) {
  for (let x = 0; x < size; x++) {
   const idx = y * size + x;
   const ox = Math.round((warpX[idx] - 0.5) * size * 0.18);
   const oy = Math.round((warpY[idx] - 0.5) * size * 0.18);
   const wx = (x + ox) & mask;
   const wy = (y + oy) & mask;
   const wIdx = wy * size + wx;

   const billow = Math.max(0, Math.min(1, base[wIdx] * 1.25 - 0.12));
   const wisp = Math.max(0, Math.min(1, 1.0 - Math.abs(ridge[wIdx] * 2.0 - 1.0)));
   const phase = Math.max(0, Math.min(1, 0.5 * warpX[idx] + 0.5 * base[idx]));
   const grain = Math.max(0, Math.min(1, ridge[idx]));

   data[idx * 4 + 0] = Math.round(billow * 255);
   data[idx * 4 + 1] = Math.round(wisp * 255);
   data[idx * 4 + 2] = Math.round(phase * 255);
   data[idx * 4 + 3] = Math.round(grain * 255);
  }
 }
 const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
 tex.name = 'Antigravity nebula cloud noise';
 tex.wrapS = THREE.RepeatWrapping;
 tex.wrapT = THREE.RepeatWrapping;
 tex.minFilter = THREE.LinearMipmapLinearFilter;
 tex.magFilter = THREE.LinearFilter;
 tex.generateMipmaps = true;
 tex.needsUpdate = true;
 return tex;
}

// High-clarity 4-point diffraction star sprite (Ref Image #4 hero sparkles).
export function makeSparkleTexture(THREE, size = 128) {
 const data = new Uint8Array(size * size * 4);
 const half = (size - 1) * 0.5;
 for (let y = 0; y < size; y++) {
  const dy = (y - half) / half;
  for (let x = 0; x < size; x++) {
   const dx = (x - half) / half;
   const r = Math.hypot(dx, dy);
   const core = Math.exp(-r * r * 26.0);
   const halo = Math.exp(-r * r * 5.2) * 0.34;
   const spikeH = Math.exp(-Math.abs(dy) * 28.0) * Math.exp(-Math.abs(dx) * 3.1);
   const spikeV = Math.exp(-Math.abs(dx) * 28.0) * Math.exp(-Math.abs(dy) * 3.1);
   const edge = Math.max(0, 1.0 - Math.max(0, (r - 0.72) / 0.28));
   const v = Math.min(1, (core + halo + (spikeH + spikeV) * 0.85) * edge);
   const idx = (y * size + x) * 4;
   data[idx + 0] = Math.round(v * 255);
   data[idx + 1] = Math.round(Math.min(1, v * 1.04) * 255);
   data[idx + 2] = Math.round(Math.min(1, v * 1.12) * 255);
   data[idx + 3] = Math.round(v * 255);
  }
 }
 const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
 tex.name = 'Antigravity 4-point sparkle';
 tex.minFilter = THREE.LinearMipmapLinearFilter;
 tex.magFilter = THREE.LinearFilter;
 tex.generateMipmaps = true;
 tex.needsUpdate = true;
 return tex;
}
