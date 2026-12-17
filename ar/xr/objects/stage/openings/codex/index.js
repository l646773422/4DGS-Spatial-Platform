import { createFlight } from './flight.js';
import { createCavern } from './cavern.js';
import { createFolio } from './folio.js';

function smooth(a, b, t) {
 const u = Math.max(0, Math.min(1, (t - a) / (b - a)));
 return u * u * (3 - 2 * u);
}

// Integral of one smoothstep velocity change, including the constant tail.
function rampDistance(a, b, t) {
 const u = Math.max(0, Math.min(1, (t - a) / (b - a)));
 return (b - a) * u * u * u * (1 - .5 * u) + Math.max(0, t - b);
}

function distance(t) {
 return 18 * rampDistance(1.6, 4.5, t) + 40 * rampDistance(4.5, 7.25, t)
  - 13 * rampDistance(7.25, 10.2, t) - 45 * rampDistance(10.2, 13.4, t);
}
const landing = distance(13.4);

// Periodic fractal noise, baked once. Even the finest folds in the gas and
// strata get hardware mip filtering as they recede from either eye.
function turbulence(T, random) {
 const size = 256, data = new Uint8ClampedArray(size * size);
 const grid = new Float32Array(data.length);
 for (let n = 4; n <= size; n *= 2) {
  for (let i = 0; i < n * n; i++) grid[i] = random();
  const w = 105 * Math.pow(4 / n, .66);
  for (let y = 0; y < size; y++) {
   const py = y * n / size, row = Math.floor(py);
   const dy = smooth(0, 1, py - row), a = row * n, b = ((row + 1) % n) * n;
   for (let x = 0; x < size; x++) {
    const px = x * n / size, l = Math.floor(px), r = (l + 1) % n;
    const dx = smooth(0, 1, px - l);
    const lo = grid[a+l] + dx * (grid[a+r] - grid[a+l]);
    const hi = grid[b+l] + dx * (grid[b+r] - grid[b+l]);
    data[y*size+x] += Math.round(w * (lo + dy * (hi - lo)));
   }
  }
 }
 const tex = new T.DataTexture(data, size, size, T.RedFormat);
 tex.wrapS = tex.wrapT = T.RepeatWrapping;
 tex.generateMipmaps = true;
 tex.minFilter = T.LinearMipmapLinearFilter;
 tex.magFilter = T.LinearFilter;
 tex.needsUpdate = true;
 return tex;
}

export function createOpeningVariant(group, { THREE: T }) {
 let seed = 63017;
 const random = () => ((seed = Math.imul(seed, 1664525) + 1013904223 >>> 0) / 4294967296);
 const root = new T.Group(), cave = new T.Group();
 group.add(root);
 root.add(cave);
 const noise = turbulence(T, random);
 const resources = [noise];
 const uniforms = {
  grain: { value: noise }, clock: { value: 0 }, gain: { value: 1 },
  travel: { value: 0 }, speed: { value: 0 }, arrival: { value: 0 }
 };

 function mesh(parent, name, geometry, order, vertexShader, fragment, options = {}) {
  const material = new T.ShaderMaterial({
   name, uniforms, vertexShader,
   fragmentShader: `
    uniform float gain;
    uniform sampler2D grain;
    float fbm(vec2 p) { return texture2D(grain, p).r; }
    vec4 light(vec3 rgb, float opacity) {
     return linearToOutputTexel(vec4(max(rgb, vec3(0.)) * rgb * gain, opacity));
    }
   ` + fragment,
   transparent: true, depthWrite: false, toneMapped: false, ...options
  });
  material.forceSinglePass = true;
  const item = new T.Mesh(geometry, material);
  item.name = name;
  item.renderOrder = order;
  item.frustumCulled = false;
  parent.add(item);
  resources.push(geometry, material);
  return item;
 }

 function instances(count, data) {
  const plane = new T.PlaneGeometry(2, 2);
  const g = new T.InstancedBufferGeometry().copy(plane);
  plane.dispose();
  g.instanceCount = count;
  for (const key in data) {
   g.setAttribute(key, new T.InstancedBufferAttribute(new Float32Array(data[key]), data[key].length / count));
  }
  return g;
 }

 const kit = { T, root, cave, mesh, uniforms, instances, random, resources, smooth };
 const flight = createFlight(kit);
 const cavern = createCavern(kit);
 const folio = createFolio(kit);
 let disposed = false;

 return {
  update(state) {
   if (disposed) return;
   const t = state.standby ? 0 : state.time;
   root.visible = t < 22.3 && (state.gain ?? 1) > 0;
   if (!root.visible) return;
   const still = !!state.reducedMotion, lite = state.quality === 'lite';
   const scale = still ? .065 : 1;
   const travel = distance(t);
   uniforms.gain.value = state.gain ?? 1;
   uniforms.clock.value = still ? 0 : state.standby ? state.standbyClock ?? 0 : t;
   uniforms.travel.value = travel * scale;
   uniforms.speed.value = scale * (18 * smooth(1.6, 4.5, t) + 40 * smooth(4.5, 7.25, t)
    - 13 * smooth(7.25, 10.2, t) - 45 * smooth(10.2, 13.4, t));
   flight(t, state.standby, lite);
   cave.visible = t > 10.2;
   if (cave.visible) {
    cave.position.z = Math.min(0, travel - landing) * scale;
    uniforms.arrival.value = smooth(10.2, 11.95, t) * (1 - smooth(21.35, 22.3, t));
    cavern(lite);
   }
   // Warm the credit maps during standby, before the braking sequence.
   folio(t, state.config, still);
  },
  dispose() {
   if (disposed) return;
   disposed = true;
   root.removeFromParent();
   for (const item of resources) item.dispose();
   root.clear();
  }
 };
}
