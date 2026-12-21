// Sunlit rocky cavern / grotto (open dark sides — NO giant side boulders):
// - Physically glides in from -Z as the tunnel decelerates to 0 m/s
// - Clean dark overhead rocky cavern skylight rim framing an unobstructed organic sky opening
// - Volumetric cool-white sunlight shaft + drifting dust motes
// - Moody deep violet floor mist + floating luminescent iridescent crystal shards
// - High-craft hardcover linen & silver-tooling prism book (GPT/Codex craft) bathed in the sunbeam

import {createRng} from './noise.js';
import {smoothstep} from './timeline.js';

const SKYLIGHT_POS = [-0.10, 2.92, -0.30];
const BOOK_POS = [0.0, 1.42, 1.02];

function hash3(x, y, z) {
 const n = Math.sin(x * 127.1 + y * 311.7 + z * 74.7) * 43758.5453123;
 return n - Math.floor(n);
}
function noise3(x, y, z) {
 const ix = Math.floor(x), iy = Math.floor(y), iz = Math.floor(z);
 let fx = x - ix, fy = y - iy, fz = z - iz;
 fx = fx * fx * (3 - 2 * fx);
 fy = fy * fy * (3 - 2 * fy);
 fz = fz * fz * (3 - 2 * fz);
 const n000 = hash3(ix, iy, iz), n100 = hash3(ix + 1, iy, iz);
 const n010 = hash3(ix, iy + 1, iz), n110 = hash3(ix + 1, iy + 1, iz);
 const n001 = hash3(ix, iy, iz + 1), n101 = hash3(ix + 1, iy, iz + 1);
 const n011 = hash3(ix, iy + 1, iz + 1), n111 = hash3(ix + 1, iy + 1, iz + 1);
 const nx00 = n000 + (n100 - n000) * fx;
 const nx10 = n010 + (n110 - n010) * fx;
 const nx01 = n001 + (n101 - n001) * fx;
 const nx11 = n011 + (n111 - n011) * fx;
 const nxy0 = nx00 + (nx10 - nx00) * fy;
 const nxy1 = nx01 + (nx11 - nx01) * fy;
 return nxy0 + (nxy1 - nxy0) * fz;
}
function fbm3(x, y, z) {
 return 0.52 * noise3(x, y, z) + 0.31 * noise3(x * 2.17 + 13.7, y * 2.17, z * 2.17) + 0.17 * noise3(x * 4.4, y * 4.4 + 7.1, z * 4.4);
}
function ridged3(x, y, z) {
 const a = 1.0 - Math.abs(noise3(x, y, z) * 2.0 - 1.0);
 const b = 1.0 - Math.abs(noise3(x * 2.3 + 5.1, y * 2.3, z * 2.3) * 2.0 - 1.0);
 return a * a * 0.65 + b * b * 0.35;
}

// ---------------- 1. Overhead Skylight Rock Rim ONLY (No Giant Side Boulders!) ----------------
const archVertex = /* glsl */`
 varying vec3 vLocal;
 varying vec3 vNormal;
 varying vec3 vWorldPos;
 void main() {
  vLocal = position;
  vNormal = normalize(mat3(modelMatrix) * normal);
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vWorldPos = wp.xyz;
  gl_Position = projectionMatrix * viewMatrix * wp;
 }
`;

const archFragment = /* glsl */`
 uniform sampler2D uCloud;
 uniform float uAlpha, uBeam, uGain;
 uniform vec3 uSkylightWorld;

 varying vec3 vLocal;
 varying vec3 vNormal;
 varying vec3 vWorldPos;

 void main() {
  if (uAlpha < 0.002) discard;
  vec3 N = normalize(vNormal);
  vec3 V = normalize(cameraPosition - vWorldPos);
  vec3 toSky = uSkylightWorld - vWorldPos;
  float skyDist = length(toSky);
  vec3 L = toSky / max(0.15, skyDist);

  vec4 rockA = texture2D(uCloud, vLocal.xy * 0.55 + vec2(0.12, 0.27));
  vec4 rockB = texture2D(uCloud, vLocal.zy * 0.92 + vec2(0.41, 0.63));
  float grain = rockA.r * 0.6 + rockB.g * 0.4;
  vec3 bumpN = normalize(N + (vec3(rockA.r, rockB.r, rockA.g) - 0.5) * 0.65);

  float ndl = max(0.0, dot(bumpN, L));
  float rim = pow(1.0 - abs(dot(bumpN, V)), 2.6);

  float nearHole = exp(-skyDist * 1.45);
  float edgeGlow = nearHole * (0.16 + 0.82 * pow(ndl, 2.2) + 0.52 * rim);

  vec3 col = vec3(0.002, 0.0025, 0.006) * (0.4 + 0.85 * grain);
  col += vec3(0.68, 0.82, 1.0) * edgeGlow * 0.28 * uBeam;
  // Soft fade out along outer edges so the ceiling rock dissolves seamlessly into dark space
  float outerFade = 1.0 - smoothstep(2.4, 4.6, length(vLocal.xz - vec2(${SKYLIGHT_POS[0]}, ${SKYLIGHT_POS[2]})));
  float sdr = step(0.3, linearToOutputTexel(vec4(0.25)).r);
  vec3 outCol = col * uGain;
  if (sdr > 0.5) outCol = linearToOutputTexel(vec4(outCol * 1.25, 1.0)).rgb;
  gl_FragColor = vec4(outCol, uAlpha * outerFade);
 }
`;

// Sculpt ONLY the jagged dark rocky ceiling rim encircling the overhead skylight opening.
// Keeps the central skylight aperture completely unobstructed AND leaves left/right space open!
function buildOverheadSkylightRim(THREE, rng) {
 const positions = [];
 const addRock = (cx, cy, cz, sx, sy, sz, rotX, rotY, rotZ, seed) => {
  const base = new THREE.IcosahedronGeometry(1, 2);
  const raw = base.toNonIndexed();
  base.dispose();
  const pos = raw.attributes.position;
  const m = new THREE.Matrix4().compose(
   new THREE.Vector3(cx, cy, cz),
   new THREE.Quaternion().setFromEuler(new THREE.Euler(rotX, rotY, rotZ)),
   new THREE.Vector3(sx, sy, sz)
  );
  const v = new THREE.Vector3();
  for (let i = 0; i < pos.count; i++) {
   let x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
   const r = ridged3(x * 1.45 + seed, y * 1.45 - seed * 0.7, z * 1.45 + seed * 0.4);
   const f = fbm3(x * 2.4 - seed, y * 2.4, z * 2.4 + seed);
   const disp = 0.68 + 0.42 * r + 0.20 * (f - 0.5);
   v.set(x * disp, y * disp, z * disp).applyMatrix4(m);
   positions.push(v.x, v.y, v.z);
  }
  raw.dispose();
 };

 // Clean overhead cavern ceiling rock ring around the bright skylight (never crossing the hole!)
 const rimRocks = 12;
 for (let i = 0; i < rimRocks; i++) {
  const a = (i / rimRocks) * Math.PI * 2 + (rng() - 0.5) * 0.14;
  // Keep inner opening generously clear (~1.35 m x 1.05 m) so no rock clips across the sunbeam!
  const rx = 1.42 + 0.22 * Math.sin(a * 3.0) + rng() * 0.18;
  const rz = 1.05 + 0.16 * Math.cos(a * 2.0) + rng() * 0.16;
  const x = SKYLIGHT_POS[0] + Math.cos(a) * rx;
  // Keep every rock strictly high up in the cavern roof (y >= 3.05) so sides remain completely open
  const y = SKYLIGHT_POS[1] + 0.38 + Math.max(-0.12, Math.sin(a) * 0.22) + rng() * 0.24;
  const z = SKYLIGHT_POS[2] + Math.sin(a) * rz;
  addRock(
   x, y, z,
   0.62 + rng() * 0.42,
   0.38 + rng() * 0.26,
   0.56 + rng() * 0.36,
   rng() * 3.1, rng() * 3.1, rng() * 3.1,
   i * 3.7 + 1.2
  );
 }

 const geo = new THREE.BufferGeometry();
 geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
 geo.computeVertexNormals();
 return geo;
}

// ---------------- 2. Visible Organic Skylight Opening + Volumetric Sunbeam ----------------
const skyApertureFragment = /* glsl */`
 uniform sampler2D uCloud;
 uniform float uBeam, uTime, uGain;
 varying vec2 vUv;

 void main() {
  if (uBeam < 0.002) discard;
  vec2 q = vUv * 2.0 - 1.0;
  float ang = atan(q.y, q.x);
  // Subtle organic cavern-roof opening silhouette (gentle natural irregularity, never clover-shaped)
  float jag = 0.055 * sin(ang * 2.0 + 0.6) + 0.045 * cos(ang * 3.0 - 0.9) + 0.025 * sin(ang * 5.0 + 1.7);
  float r = length(q * vec2(1.05, 1.38)) - jag;
  float hole = 1.0 - smoothstep(0.18, 0.56, r);
  float rimMist = exp(-pow(max(0.0, r - 0.14) * 2.8, 2.0)) * 0.62;
  vec4 n = texture2D(uCloud, vUv * 1.3 + vec2(uTime * 0.008, -uTime * 0.006));
  vec3 brightSky = mix(vec3(0.58, 0.76, 1.0), vec3(0.95, 0.98, 1.0), pow(hole, 1.4));
  float a = (hole * 0.88 + rimMist * (0.55 + 0.45 * n.r)) * uBeam;
  if (a < 0.003) discard;
  float sdr = step(0.3, linearToOutputTexel(vec4(0.25)).r);
  if (sdr > 0.5) {
   vec3 outCol = linearToOutputTexel(vec4(brightSky * uGain * 1.25, 1.0)).rgb;
   gl_FragColor = vec4(outCol, min(1.0, a * 1.15));
  } else {
   gl_FragColor = vec4(brightSky * a * uGain * 1.08, a);
  }
 }
`;

const beamVertex = /* glsl */`
 varying vec2 vUv;
 varying vec3 vNormal;
 varying vec3 vWorldPos;
 void main() {
  vUv = uv;
  vNormal = normalize(mat3(modelMatrix) * normal);
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vWorldPos = wp.xyz;
  gl_Position = projectionMatrix * viewMatrix * wp;
 }
`;

const beamFragment = /* glsl */`
 uniform sampler2D uCloud;
 uniform float uBeam, uTime, uGain, uIntensity;
 varying vec2 vUv;
 varying vec3 vNormal;
 varying vec3 vWorldPos;

 void main() {
  if (uBeam < 0.002) discard;
  vec3 N = normalize(vNormal);
  vec3 V = normalize(cameraPosition - vWorldPos);
  float edgeSoft = pow(abs(dot(N, V)), 2.25);
  float vertical = smoothstep(0.12, 0.58, vUv.y) * (1.0 - smoothstep(0.91, 1.0, vUv.y));
  float topGlow = pow(vUv.y, 2.3);

  vec4 n1 = texture2D(uCloud, vec2(vUv.x * 3.0, vUv.y * 0.4 - uTime * 0.014));
  vec4 n2 = texture2D(uCloud, vec2(vUv.x * 6.0 + 0.4, vUv.y * 0.85 + uTime * 0.010));
  float streaks = 0.52 + 0.48 * (n1.g * 0.62 + n2.r * 0.38);

  vec3 col = mix(vec3(0.56, 0.72, 1.0), vec3(0.95, 0.98, 1.0), topGlow);
  float energy = edgeSoft * vertical * streaks * uBeam * uIntensity * (0.44 + 0.95 * topGlow);
  if (energy < 0.002) discard;
  float sdr = step(0.3, linearToOutputTexel(vec4(0.25)).r);
  if (sdr > 0.5) {
   vec3 outCol = linearToOutputTexel(vec4(col * uGain * 1.35, 1.0)).rgb;
   gl_FragColor = vec4(outCol * vertical, min(1.0, energy * 0.95));
  } else {
   gl_FragColor = vec4(col * energy * uGain, energy);
  }
 }
`;

// ---------------- 3. Moody Deep Violet-Indigo World-Anchored Floor Mist ----------------
// True world-space horizontal strata (no viewMatrix billboarding) so 6DoF head
// rotation/tilt in VR never drags or spins the cavern mist with the viewer.
const mistVertex = /* glsl */`
 attribute vec4 aPuff; // x, y, z, radius
 attribute float aSeed;
 uniform float uTime, uAlpha;
 varying vec2 vUv;
 varying float vSeed;
 varying float vAlpha;
 varying vec3 vWorldPos;
 varying vec3 vNormal;
 void main() {
  vUv = uv;
  vSeed = aSeed;
  float ang = aSeed * 6.28318;
  float ca = cos(ang), sa = sin(ang);
  vec2 rot = vec2(position.x * ca - position.y * sa, position.x * sa + position.y * ca);
  vec2 span = rot * aPuff.w * vec2(1.45, 1.25);
  float waveY = sin(uTime * 0.14 + aSeed * 19.0) * 0.035;
  vec3 drift = vec3(sin(uTime * 0.09 + aSeed * 17.0) * 0.18, waveY, cos(uTime * 0.08 + aSeed * 13.0) * 0.14);
  vec3 localPos = aPuff.xyz + drift + vec3(span.x, 0.0, span.y);
  vec4 wp = modelMatrix * vec4(localPos, 1.0);
  vWorldPos = wp.xyz;
  vNormal = normalize(mat3(modelMatrix) * vec3(0.0, 1.0, 0.0));
  vAlpha = uAlpha;
  gl_Position = projectionMatrix * viewMatrix * wp;
 }
`;

const mistFragment = /* glsl */`
 uniform sampler2D uCloud;
 uniform float uTime, uGain;
 varying vec2 vUv;
 varying float vSeed;
 varying float vAlpha;
 varying vec3 vWorldPos;
 varying vec3 vNormal;
 void main() {
  if (vAlpha < 0.002) discard;
  vec2 q = vUv * 2.0 - 1.0;
  float r = length(q);
  if (r > 1.0) discard;
  vec3 V = normalize(cameraPosition - vWorldPos);
  float viewFade = smoothstep(0.03, 0.24, abs(dot(normalize(vNormal), V)));
  float mask = pow(1.0 - r * r, 2.0) * viewFade;
  vec4 n1 = texture2D(uCloud, vUv * 1.15 + vec2(vSeed * 4.1 + uTime * 0.012, vSeed * 2.7 - uTime * 0.008));
  vec4 n2 = texture2D(uCloud, vUv * 2.15 - vec2(uTime * 0.010, vSeed * 5.3 + uTime * 0.006));
  float smoke = smoothstep(0.24, 0.84, n1.r * 0.62 + n2.r * 0.38);
  vec3 col = mix(vec3(0.11, 0.048, 0.24), vec3(0.32, 0.145, 0.56), n2.g);
  float a = mask * smoke * vAlpha * 0.44;
  if (a < 0.002) discard;
  float sdr = step(0.3, linearToOutputTexel(vec4(0.25)).r);
  if (sdr > 0.5) {
   vec3 outCol = linearToOutputTexel(vec4(col * uGain * 1.45, 1.0)).rgb;
   gl_FragColor = vec4(outCol, min(1.0, a * 0.72));
  } else {
   gl_FragColor = vec4(col * a * uGain, a);
  }
 }
`;

// ---------------- 4. Floating Faceted Iridescent Crystal Shards (with Soft Halo) ----------------
const shardVertex = /* glsl */`
 attribute vec4 aAnchor;
 attribute vec4 aSpin;
 uniform float uTime, uAlpha;
 varying vec3 vNormal;
 varying vec3 vWorldPos;
 varying vec3 vLocalDir;
 varying float vSeed;
 varying float vAlpha;

 mat3 rotY(float a) { float c = cos(a), s = sin(a); return mat3(c,0.,s, 0.,1.,0., -s,0.,c); }
 mat3 rotX(float a) { float c = cos(a), s = sin(a); return mat3(1.,0.,0., 0.,c,-s, 0.,s,c); }

 void main() {
  vSeed = aSpin.x;
  vAlpha = uAlpha;
  vLocalDir = normalize(position);
  mat3 R = rotY(aSpin.x * 6.28 + uTime * aSpin.z) * rotX(aSpin.x * 3.7 + uTime * aSpin.y);
  vec3 lp = R * (position * aAnchor.w);
  vec3 bob = vec3(
   sin(uTime * 0.42 + aSpin.x * 17.0) * 0.045,
   cos(uTime * 0.56 + aSpin.x * 23.0) * aSpin.w,
   sin(uTime * 0.35 + aSpin.x * 11.0) * 0.035
  );
  vec3 p = aAnchor.xyz + bob + lp;
  vNormal = normalize(mat3(modelMatrix) * (R * normal));
  vec4 wp = modelMatrix * vec4(p, 1.0);
  vWorldPos = wp.xyz;
  gl_Position = projectionMatrix * viewMatrix * wp;
 }
`;

const shardFragment = /* glsl */`
 uniform float uGain, uBeam, uTime;
 uniform vec3 uSkylightWorld;
 varying vec3 vNormal;
 varying vec3 vWorldPos;
 varying vec3 vLocalDir;
 varying float vSeed;
 varying float vAlpha;

 void main() {
  if (vAlpha < 0.002) discard;
  vec3 N = normalize(vNormal);
  vec3 V = normalize(cameraPosition - vWorldPos);
  vec3 L = normalize(uSkylightWorld - vWorldPos);
  vec3 H = normalize(L + V);

  float ndv = abs(dot(N, V));
  float fresnel = pow(1.0 - ndv, 2.4);
  float diff = max(0.0, dot(N, L));
  float specSharp = pow(max(0.0, dot(N, H)), 64.0);
  float specBroad = pow(max(0.0, dot(N, H)), 14.0);

  float facetId = dot(N, vec3(0.42, 0.79, 0.44)) * 4.5 + vLocalDir.y * 2.2 + vSeed * 6.28;
  vec3 fire = 0.5 + 0.5 * cos(facetId + uTime * 0.35 + vec3(0.0, 1.9, 3.9));
  vec3 deepCore = vec3(0.09, 0.14, 0.36);
  vec3 iceHighlight = vec3(0.74, 0.90, 1.0);

  vec3 col = mix(deepCore, iceHighlight, pow(diff, 1.4) * 0.72 + specBroad * 0.48);
  col += fire * (0.48 * fresnel + 0.36 * specBroad);
  col += vec3(1.0, 0.99, 1.0) * specSharp * 1.9;
  col *= (0.55 + 0.75 * uBeam) * uGain;

  float sdr = step(0.3, linearToOutputTexel(vec4(0.25)).r);
  if (sdr > 0.5) col = linearToOutputTexel(vec4(col * 1.22, 1.0)).rgb;
  float a = clamp((0.68 + 0.32 * fresnel + specSharp * 0.4) * vAlpha, 0.0, 1.0);
  gl_FragColor = vec4(col, a);
 }
`;

function buildCrystalShardGeometry(THREE) {
 const raw = new THREE.OctahedronGeometry(1, 1);
 const geo = raw.toNonIndexed();
 raw.dispose();
 const pos = geo.attributes.position;
 for (let i = 0; i < pos.count; i++) {
  let x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
  const taper = 1.0 - 0.35 * Math.abs(y);
  y *= y > 0 ? 1.85 : 1.35;
  x *= 0.62 * taper;
  z *= 0.48 * taper;
  pos.setXYZ(i, x, y, z);
 }
 geo.computeVertexNormals();
 return geo;
}

// ---------------- 5. Sunbeam Dust Motes ----------------
const moteVertex = /* glsl */`
 attribute float aSeed;
 attribute float aSize;
 uniform float uTime, uAlpha, uGain;
 varying float vAlpha;
 void main() {
  vec3 p = position;
  p.y += mod(uTime * (0.05 + 0.05 * aSeed) + aSeed * 4.2, 3.6) - 1.8;
  p.x += sin(uTime * (0.35 + 0.4 * aSeed) + aSeed * 31.0) * 0.12;
  p.z += cos(uTime * (0.28 + 0.35 * aSeed) + aSeed * 19.0) * 0.12;
  vec4 mv = modelViewMatrix * vec4(p, 1.0);
  float twinkle = 0.4 + 0.6 * sin(uTime * (1.8 + aSeed * 3.0) + aSeed * 41.0);
  gl_PointSize = clamp(aSize * (48.0 / max(1.0, -mv.z)), 1.4, 9.5);
  vAlpha = uAlpha * twinkle * uGain;
  gl_Position = projectionMatrix * mv;
 }
`;

const moteFragment = /* glsl */`
 varying float vAlpha;
 void main() {
  vec2 q = gl_PointCoord * 2.0 - 1.0;
  float r2 = dot(q, q);
  if (r2 > 1.0) discard;
  float glow = exp(-r2 * 5.0);
  float sdr = step(0.3, linearToOutputTexel(vec4(0.25)).r);
  float a = glow * vAlpha;
  if (sdr > 0.5) {
   vec3 outCol = linearToOutputTexel(vec4(vec3(0.84, 0.92, 1.0) * 1.35, 1.0)).rgb;
   gl_FragColor = vec4(outCol, min(1.0, a * 1.25));
  } else {
   gl_FragColor = vec4(vec3(0.84, 0.92, 1.0) * a, a);
  }
 }
`;

// ---------------- 6. High-Craft Hardcover Prism Book (Adopted from Codex/GPT Folio Craft) ----------------
function paintBookCover(canvas, title = '水月引') {
 const g = canvas.getContext('2d');
 const w = canvas.width, h = canvas.height;
 g.clearRect(0, 0, w, h);
 g.save();
 g.translate(w / 2, h / 2);
 g.textAlign = 'center';
 g.textBaseline = 'middle';

 const rule = (x, y, ex, ey) => {
  g.beginPath(); g.moveTo(x, y); g.lineTo(ex, ey); g.stroke();
 };
 const star = (x, y, r) => {
  g.beginPath();
  for (let j = 0; j < 8; j++) {
   const a = j * Math.PI / 4, b = j % 2 ? 0.21 * r : r;
   g.lineTo(x + Math.cos(a) * b, y + Math.sin(a) * b);
  }
  g.fill();
 };

 g.strokeStyle = '#b6caf5';
 g.fillStyle = '#ffedce';
 g.lineWidth = 2;
 g.globalAlpha = 0.58;
 g.strokeRect(-447, -590, 906, 1180);
 g.strokeRect(-438, -580, 888, 1160);
 g.translate(10, 0);
 for (const x of [-443, 443]) {
  for (const y of [-585, 585]) star(x, y, 24);
 }
 g.save();
 g.translate(0, -108);
 for (const r of [249, 257, 305]) {
  g.beginPath(); g.arc(0, 0, r, 0, Math.PI * 2); g.stroke();
 }
 for (let i = 0; i < 72; i++) {
  g.rotate(Math.PI / 36);
  rule(0, 258, 0, i % 6 ? 267 : 291);
  if (!(i % 12)) star(0, 305, 15);
 }
 g.rotate(-0.35);
 g.beginPath();
 g.ellipse(0, 0, 390, 88, 0, 0, 2 * Math.PI);
 g.stroke();
 star(390, 0, 19);
 star(-390, 0, 19);
 g.restore();

 g.globalAlpha = 1;
 rule(-134, 494, -20, 494);
 rule(20, 494, 134, 494);
 star(0, 494, 14);

 g.fillStyle = '#f7faff';
 g.shadowColor = '#87bdff';
 g.shadowBlur = 10;
 const clean = String(title || '星穹剧场').trim();
 const fontSize = clean.length > 6 ? 88 : clean.length > 4 ? 105 : 125;
 g.font = `600 ${fontSize}px Georgia,"KaiTi","Songti SC","Noto Serif CJK SC","SimSun","Microsoft YaHei",serif`;
 g.letterSpacing = '18px';
 g.fillText(clean, 10, 372, w * 0.8);
 g.restore();
}

function buildBookBinding(THREE) {
 const points = [], uv = [], parts = [];
 const block = (x, z, w, h, d, part) => {
  const box = new THREE.BoxGeometry(w, h, d).translate(x, 0, z);
  for (let i = 0; i < box.index.count; i++) {
   const k = box.index.getX(i), {position, uv: st, normal} = box.attributes;
   points.push(position.getX(k), position.getY(k), position.getZ(k));
   uv.push(st.getX(k), st.getY(k));
   parts.push(part === 0 && normal.getZ(k) < 0.5 ? 1 : part);
  }
  box.dispose();
 };
 block(0, 0.049, 0.82, 1.025, 0.023, 0);    // front hardcover
 block(0, 0, 0.784, 1.0, 0.075, 2);         // gilt page block
 block(0, -0.049, 0.82, 1.025, 0.023, 1);   // back hardcover
 block(-0.397, 0, 0.034, 1.026, 0.123, 3);  // bound spine with gold clasps
 const g = new THREE.BufferGeometry();
 g.setAttribute('position', new THREE.Float32BufferAttribute(points, 3));
 g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
 g.setAttribute('part', new THREE.Float32BufferAttribute(parts, 1));
 return g;
}

function buildBookPrism(THREE) {
 const pos = [], bary = [];
 const face = (a, b, c) => {
  pos.push(...a, ...b, ...c);
  bary.push(1, 0, 0, 0, 1, 0, 0, 0, 1);
 };
 const corner = (i, lower) => {
  const a = i * Math.PI / 4 + (lower ? 0.32 : 0);
  return [Math.cos(a) * (lower ? 0.84 : 1), lower ? -0.35 : -0.13, Math.sin(a) * 0.64];
 };
 for (let i = 0; i < 8; i++) {
  const a = corner(i, false), b = corner(i + 1, false), c = corner(i, true), d = corner(i + 1, true);
  face(a, [0.05, 1, 0], b);
  face(a, b, c);
  face(c, b, d);
  face(c, d, [-0.06, -1, 0]);
 }
 const g = new THREE.BufferGeometry();
 g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
 g.setAttribute('bary', new THREE.Float32BufferAttribute(bary, 3));
 return g;
}

const bookBindingVertex = /* glsl */`
 attribute float part;
 varying vec2 st;
 varying float layer;
 void main() {
  st = uv;
  layer = part;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
 }
`;

const bookBindingFragment = /* glsl */`
 varying vec2 st;
 varying float layer;
 uniform float uTime, uBookAlpha, uGain;
 uniform sampler2D uCoverInk, uCloud;

 vec4 encodeLight(vec3 rgb, float opacity) {
  return linearToOutputTexel(vec4(max(rgb, vec3(0.0)) * rgb * uGain, opacity));
 }

 void main() {
  if (uBookAlpha < 0.002) discard;
  float linen = texture2D(uCloud, 12.0 * st).r - 0.5;
  vec3 rgb = vec3(0.105, 0.119, 0.18);
  if (layer < 0.5) {
   float x = st.x - 0.5, y = st.y - 0.58;
   float sweep = exp(-abs(x + 0.33 * y - 0.48 * sin(uTime * 1.23)) * 9.0);
   float well = exp(-(x * x * 16.0 + y * y * 11.0));
   float lightfall = 0.38 + 0.64 * st.y + 0.12 * linen + 0.16 * sweep;
   rgb = vec3(0.235, 0.287, 0.425) * lightfall + vec3(0.24, 0.30, 0.44) * well;
   rgb *= 0.68 + 0.32 * smoothstep(0.033, 0.059, abs(st.x));
   vec4 ink = texture2D(uCoverInk, st);
   rgb = mix(rgb, ink.rgb * (0.85 + 0.41 * sweep), ink.a);
  } else if (layer > 2.5) {
   rgb = vec3(0.35, 0.325, 0.34) * (0.47 + st.y * 0.33 + 0.16 * linen);
   if (abs(abs(st.y - 0.5) - 0.42) < 0.005) rgb = vec3(0.86, 0.80, 0.62);
  } else if (layer > 1.5) {
   rgb = vec3(0.49, 0.47, 0.48) * (0.65 + 0.11 * sin(st.y * 195.0) + 0.10 * linen);
  }
  gl_FragColor = encodeLight(rgb, uBookAlpha);
 }
`;

const bookPrismVertex = /* glsl */`
 attribute vec3 bary;
 varying vec3 edge, eye, local;
 void main() {
  edge = bary;
  local = position;
  vec3 p = position * vec3(0.134, 0.287, 0.15) + vec3(0.008, 0.084, 0.162);
  eye = (modelViewMatrix * vec4(p, 1.0)).xyz;
  gl_Position = projectionMatrix * vec4(eye, 1.0);
 }
`;

const bookPrismFragment = /* glsl */`
 varying vec3 edge, eye, local;
 uniform float uTime, uBookAlpha, uGain;
 uniform sampler2D uCloud;

 vec4 encodeLight(vec3 rgb, float opacity) {
  return linearToOutputTexel(vec4(max(rgb, vec3(0.0)) * rgb * uGain, opacity));
 }

 void main() {
  if (uBookAlpha < 0.002) discard;
  vec3 n = normalize(cross(dFdx(eye), dFdy(eye)));
  vec3 v = reflect(normalize(eye), n);
  float fire = texture2D(uCloud, local.xy * 0.44 + v.xy * 0.68 + 1.0 + 0.018 * uTime).r;
  float hue = v.x * 2.3 + v.y + fire * 4.0 + local.y * 1.1;
  vec3 spectrum = 0.59 + 0.24 * cos(hue + vec3(0.4, -1.2, -2.45));
  spectrum.b = 0.92;
  float band = abs(sin(v.x * 4.0 + v.z * 3.0 + local.y * 1.34 + uTime * 0.36));
  float vein = texture2D(uCloud, local.yx * 1.31 + v.yz * 0.67 + fire * 0.35).r;
  vec3 c = spectrum * (0.22 + 0.62 * fire + 0.36 * v.y + 0.48 * vein);
  c += vec3(0.61, 0.78, 1.0) * exp(-band * 5.0) * (0.4 + vein);
  vec3 line = edge / max(fwidth(edge), vec3(0.00001));
  float bevel = 1.0 - smoothstep(0.0, 0.9, min(min(line.x, line.y), line.z));
  c += vec3(0.54, 0.65, 0.82) * bevel * 0.28;
  gl_FragColor = encodeLight(c + vec3(0.17, 0.18, 0.26) * abs(local.y), uBookAlpha);
 }
`;

const flareVertex = /* glsl */`
 attribute vec4 aFlare;
 varying vec2 st;
 varying float pulse;
 uniform float uTime;
 void main() {
  st = position.xy;
  pulse = 0.42 + 0.32 * sin(2.6 * uTime + aFlare.x * 19.0);
  vec4 p = modelViewMatrix * vec4(aFlare.xyz, 1.0);
  p.xy += st * aFlare.w;
  gl_Position = projectionMatrix * p;
 }
`;

const flareFragment = /* glsl */`
 varying vec2 st;
 varying float pulse;
 uniform float uBookAlpha, uGain;
 void main() {
  if (uBookAlpha < 0.002) discard;
  float r = dot(st, st);
  float bloom = exp(-6.0 * r) * 0.65 + exp(-abs(st.x * st.y) * 94.0 - 7.0 * r);
  vec3 col = vec3(1.0, 0.86, 1.0);
  gl_FragColor = linearToOutputTexel(vec4(col * col * uGain, uBookAlpha * bloom * pulse));
 }
`;

export function createGrotto(THREE, parent, textures) {
 const root = new THREE.Group();
 root.name = 'Antigravity sunlit grotto';
 root.visible = false;
 parent.add(root);

 const rng = createRng(0x3f8c2a91);
 const skylightWorld = new THREE.Vector3(...SKYLIGHT_POS);

 // 1. Clean overhead rocky skylight rim ONLY (NO side boulders!)
 const rockGeo = buildOverheadSkylightRim(THREE, rng);
 const rockUniforms = {
  uCloud: {value: textures.cloud},
  uAlpha: {value: 0},
  uBeam: {value: 0},
  uGain: {value: 1},
  uSkylightWorld: {value: skylightWorld}
 };
 const rockMat = new THREE.ShaderMaterial({
  name: 'Antigravity overhead skylight rim',
  uniforms: rockUniforms,
  vertexShader: archVertex,
  fragmentShader: archFragment,
  transparent: true,
  depthWrite: true,
  toneMapped: false
 });
 rockMat.forceSinglePass = true;
 const rockMesh = new THREE.Mesh(rockGeo, rockMat);
 rockMesh.renderOrder = 10;
 rockMesh.frustumCulled = false;
 root.add(rockMesh);

 // 2. Unobstructed visible organic skylight aperture glow
 const skyGlowGeo = new THREE.PlaneGeometry(2.4, 1.85, 1, 1);
 const skyGlowUniforms = {
  uCloud: {value: textures.cloud},
  uBeam: {value: 0},
  uTime: {value: 0},
  uGain: {value: 1}
 };
 const skyGlowMat = new THREE.ShaderMaterial({
  name: 'Antigravity skylight aperture',
  uniforms: skyGlowUniforms,
  vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.); }',
  fragmentShader: skyApertureFragment,
  transparent: true,
  depthWrite: false,
  blending: THREE.AdditiveBlending,
  side: THREE.DoubleSide,
  toneMapped: false
 });
 skyGlowMat.forceSinglePass = true;
 const skyGlow = new THREE.Mesh(skyGlowGeo, skyGlowMat);
 skyGlow.position.set(SKYLIGHT_POS[0], SKYLIGHT_POS[1] + 0.04, SKYLIGHT_POS[2] - 0.10);
 skyGlow.rotation.set(0.28, 0.03, 0.04);
 skyGlow.renderOrder = 14;
 root.add(skyGlow);

 // 3. Volumetric cool-white sunlight shaft pouring onto the book
 const beamOuterGeo = new THREE.CylinderGeometry(0.68, 1.95, 3.65, 32, 1, true);
 const beamInnerGeo = new THREE.CylinderGeometry(0.32, 1.02, 3.55, 28, 1, true);
 const makeBeamMat = (intensity) => {
  const m = new THREE.ShaderMaterial({
   name: 'Antigravity volumetric sunbeam',
   uniforms: {
    uCloud: {value: textures.cloud},
    uBeam: {value: 0},
    uTime: {value: 0},
    uGain: {value: 1},
    uIntensity: {value: intensity}
   },
   vertexShader: beamVertex,
   fragmentShader: beamFragment,
   transparent: true,
   depthWrite: false,
   blending: THREE.AdditiveBlending,
   side: THREE.DoubleSide,
   toneMapped: false
  });
  m.forceSinglePass = true;
  return m;
 };
 const beamOuterMat = makeBeamMat(0.26);
 const beamInnerMat = makeBeamMat(0.46);

 const beamGroup = new THREE.Group();
 beamGroup.position.set((SKYLIGHT_POS[0] + BOOK_POS[0]) * 0.5, 1.50, (SKYLIGHT_POS[2] + BOOK_POS[2]) * 0.5);
 beamGroup.rotation.set(0.36, 0, -0.04);
 const beamOuter = new THREE.Mesh(beamOuterGeo, beamOuterMat);
 const beamInner = new THREE.Mesh(beamInnerGeo, beamInnerMat);
 beamOuter.renderOrder = 26;
 beamInner.renderOrder = 27;
 beamGroup.add(beamOuter, beamInner);
 root.add(beamGroup);

 // 4. Moody deep violet-indigo low floor mist (world-anchored horizontal strata)
 const mistCount = 14;
 const mistBase = new THREE.PlaneGeometry(1, 1);
 const mistGeo = new THREE.InstancedBufferGeometry();
 mistGeo.index = mistBase.index;
 mistGeo.attributes.position = mistBase.attributes.position;
 mistGeo.attributes.uv = mistBase.attributes.uv;
 mistBase.dispose();

 const aPuff = new Float32Array(mistCount * 4);
 const aMistSeed = new Float32Array(mistCount);
 for (let i = 0; i < mistCount; i++) {
  const frac = i / (mistCount - 1);
  const spread = (frac - 0.5) * 5.2 + (rng() - 0.5) * 0.8;
  aPuff[i * 4 + 0] = spread;
  aPuff[i * 4 + 1] = 0.06 + frac * 0.74 + (rng() - 0.5) * 0.06;
  aPuff[i * 4 + 2] = -1.2 + rng() * 3.4;
  aPuff[i * 4 + 3] = 2.6 + rng() * 1.7;
  aMistSeed[i] = rng();
 }
 mistGeo.setAttribute('aPuff', new THREE.InstancedBufferAttribute(aPuff, 4));
 mistGeo.setAttribute('aSeed', new THREE.InstancedBufferAttribute(aMistSeed, 1));
 mistGeo.instanceCount = mistCount;

 const mistUniforms = {
  uCloud: {value: textures.cloud},
  uTime: {value: 0},
  uAlpha: {value: 0},
  uGain: {value: 1}
 };
 const mistMat = new THREE.ShaderMaterial({
  name: 'Antigravity violet floor mist',
  uniforms: mistUniforms,
  vertexShader: mistVertex,
  fragmentShader: mistFragment,
  transparent: true,
  depthWrite: false,
  blending: THREE.AdditiveBlending,
  side: THREE.DoubleSide,
  toneMapped: false
 });
 mistMat.forceSinglePass = true;
 const mistMesh = new THREE.Mesh(mistGeo, mistMat);
 mistMesh.frustumCulled = false;
 mistMesh.renderOrder = 24;
 root.add(mistMesh);

 // 5. Floating faceted iridescent crystal shards
 const maxShards = 22;
 const shardBase = buildCrystalShardGeometry(THREE);
 const shardGeo = new THREE.InstancedBufferGeometry();
 shardGeo.attributes.position = shardBase.attributes.position;
 shardGeo.attributes.normal = shardBase.attributes.normal;
 shardBase.dispose();

 const aAnchor = new Float32Array(maxShards * 4);
 const aSpin = new Float32Array(maxShards * 4);
 for (let i = 0; i < maxShards; i++) {
  const ang = (i / maxShards) * Math.PI * 2 + (rng() - 0.5) * 0.3;
  const rx = 0.86 + rng() * 2.15;
  const ry = 0.45 + rng() * 1.15;
  let x = Math.cos(ang) * rx;
  let y = 1.42 + Math.sin(ang) * ry * 0.72;
  const z = 0.35 + rng() * 1.95;
  if (Math.abs(x) < 0.72 && Math.abs(y - 1.42) < 0.75 && z > 0.65) {
   x = x < 0 ? -0.92 : 0.92;
  }
  aAnchor[i * 4 + 0] = x;
  aAnchor[i * 4 + 1] = Math.max(0.55, Math.min(2.55, y));
  aAnchor[i * 4 + 2] = z;
  aAnchor[i * 4 + 3] = 0.032 + Math.pow(rng(), 1.4) * 0.054;

  aSpin[i * 4 + 0] = rng();
  aSpin[i * 4 + 1] = (rng() - 0.5) * 0.42;
  aSpin[i * 4 + 2] = (rng() > 0.5 ? 1 : -1) * (0.24 + rng() * 0.36);
  aSpin[i * 4 + 3] = 0.038 + rng() * 0.055;
 }
 shardGeo.setAttribute('aAnchor', new THREE.InstancedBufferAttribute(aAnchor, 4));
 shardGeo.setAttribute('aSpin', new THREE.InstancedBufferAttribute(aSpin, 4));
 shardGeo.instanceCount = maxShards;

 const shardUniforms = {
  uTime: {value: 0},
  uAlpha: {value: 0},
  uGain: {value: 1},
  uBeam: {value: 0},
  uSkylightWorld: {value: skylightWorld}
 };
 const shardMat = new THREE.ShaderMaterial({
  name: 'Antigravity iridescent crystal shards',
  uniforms: shardUniforms,
  vertexShader: shardVertex,
  fragmentShader: shardFragment,
  transparent: true,
  depthWrite: true,
  toneMapped: false
 });
 shardMat.forceSinglePass = true;
 const shardMesh = new THREE.Mesh(shardGeo, shardMat);
 shardMesh.frustumCulled = false;
 shardMesh.renderOrder = 29;
 root.add(shardMesh);

 // 6. Sunbeam dust motes
 const moteCount = 120;
 const mPos = new Float32Array(moteCount * 3);
 const mSeed = new Float32Array(moteCount);
 const mSize = new Float32Array(moteCount);
 for (let i = 0; i < moteCount; i++) {
  const a = rng() * Math.PI * 2;
  const r = Math.sqrt(rng()) * 1.65;
  mPos[i * 3 + 0] = Math.cos(a) * r;
  mPos[i * 3 + 1] = 1.6 + (rng() - 0.5) * 2.8;
  mPos[i * 3 + 2] = 0.65 + Math.sin(a) * r * 0.75;
  mSeed[i] = rng();
  mSize[i] = 1.2 + rng() * 1.9;
 }
 const moteGeo = new THREE.BufferGeometry();
 moteGeo.setAttribute('position', new THREE.BufferAttribute(mPos, 3));
 moteGeo.setAttribute('aSeed', new THREE.BufferAttribute(mSeed, 1));
 moteGeo.setAttribute('aSize', new THREE.BufferAttribute(mSize, 1));
 const moteUniforms = {
  uTime: {value: 0},
  uAlpha: {value: 0},
  uGain: {value: 1}
 };
 const moteMat = new THREE.ShaderMaterial({
  name: 'Antigravity sunbeam dust motes',
  uniforms: moteUniforms,
  vertexShader: moteVertex,
  fragmentShader: moteFragment,
  transparent: true,
  depthWrite: false,
  blending: THREE.AdditiveBlending,
  toneMapped: false
 });
 moteMat.forceSinglePass = true;
 const motePoints = new THREE.Points(moteGeo, moteMat);
 motePoints.frustumCulled = false;
 motePoints.renderOrder = 28;
 root.add(motePoints);

 // 7. High-Craft Hardcover Prism Book (Codex/GPT linen binding + 32-facet staggered prism + 4 flares)
 const bookGroup = new THREE.Group();
 bookGroup.name = 'Antigravity bound prism book';
 bookGroup.position.fromArray(BOOK_POS);
 root.add(bookGroup);

 const coverCanvas = document.createElement('canvas');
 coverCanvas.width = 1024;
 coverCanvas.height = 1280;
 paintBookCover(coverCanvas, '水月引');
 const coverTex = new THREE.CanvasTexture(coverCanvas);

 const bookUniforms = {
  uCoverInk: {value: coverTex},
  uCloud: {value: textures.cloud},
  uTime: {value: 0},
  uBookAlpha: {value: 0},
  uGain: {value: 1}
 };

 const bindingGeo = buildBookBinding(THREE);
 const bindingMat = new THREE.ShaderMaterial({
  name: 'Bound linen hardcover',
  uniforms: bookUniforms,
  vertexShader: bookBindingVertex,
  fragmentShader: bookBindingFragment,
  transparent: true,
  depthWrite: true,
  toneMapped: false
 });
 bindingMat.forceSinglePass = true;
 const bindingMesh = new THREE.Mesh(bindingGeo, bindingMat);
 bindingMesh.renderOrder = 30;
 bindingMesh.frustumCulled = false;
 bookGroup.add(bindingMesh);

 const prismGeo = buildBookPrism(THREE);
 const prismMat = new THREE.ShaderMaterial({
  name: 'Bound crown prism',
  uniforms: bookUniforms,
  vertexShader: bookPrismVertex,
  fragmentShader: bookPrismFragment,
  transparent: true,
  depthWrite: true,
  toneMapped: false
 });
 prismMat.forceSinglePass = true;
 const prismMesh = new THREE.Mesh(prismGeo, prismMat);
 prismMesh.renderOrder = 31;
 prismMesh.frustumCulled = false;
 bookGroup.add(prismMesh);

 const flarePlane = new THREE.PlaneGeometry(2, 2);
 const flareGeo = new THREE.InstancedBufferGeometry().copy(flarePlane);
 flarePlane.dispose();
 const flareData = new Float32Array([
  0.015, 0.368, 0.172, 0.105,
  -0.126, 0.047, 0.169, 0.144,
  0.142, 0.047, 0.169, 0.104,
  0.0, -0.203, 0.175, 0.085
 ]);
 flareGeo.instanceCount = 4;
 flareGeo.setAttribute('aFlare', new THREE.InstancedBufferAttribute(flareData, 4));
 const flareMat = new THREE.ShaderMaterial({
  name: 'Bound prism flares',
  uniforms: bookUniforms,
  vertexShader: flareVertex,
  fragmentShader: flareFragment,
  transparent: true,
  depthWrite: false,
  depthTest: false,
  blending: THREE.AdditiveBlending,
  toneMapped: false
 });
 flareMat.forceSinglePass = true;
 const flareMesh = new THREE.Mesh(flareGeo, flareMat);
 flareMesh.renderOrder = 32;
 flareMesh.frustumCulled = false;
 bookGroup.add(flareMesh);

 let lastTitle = '';

 return {
  update(tl, cfg, gain, lite) {
   const show = tl.grottoAlpha > 0.002;
   root.visible = show;
   if (!show) return;

   const approachZ = -Math.min(48.0, tl.remain * 0.85);
   root.position.set(0, 0, approachZ);

   skylightWorld.set(SKYLIGHT_POS[0], SKYLIGHT_POS[1], SKYLIGHT_POS[2] + approachZ);
   if (parent.parent) skylightWorld.applyMatrix4(parent.parent.matrixWorld);

   const ga = tl.grottoAlpha;
   const ba = tl.beamAlpha;
   const ha = tl.heroAlpha;

   rockUniforms.uAlpha.value = ga;
   rockUniforms.uBeam.value = ba;
   rockUniforms.uGain.value = gain;
   rockMat.depthWrite = ga > 0.92;

   skyGlowUniforms.uBeam.value = ba;
   skyGlowUniforms.uTime.value = tl.clock;
   skyGlowUniforms.uGain.value = gain;
   skyGlow.visible = ba > 0.002;

   beamOuterMat.uniforms.uBeam.value = ba;
   beamOuterMat.uniforms.uTime.value = tl.clock;
   beamOuterMat.uniforms.uGain.value = gain;
   beamInnerMat.uniforms.uBeam.value = ba;
   beamInnerMat.uniforms.uTime.value = tl.clock;
   beamInnerMat.uniforms.uGain.value = gain;
   beamGroup.visible = ba > 0.002;

   mistUniforms.uAlpha.value = ga;
   mistUniforms.uTime.value = tl.clock;
   mistUniforms.uGain.value = gain;

   shardGeo.instanceCount = lite ? 14 : maxShards;
   const quiet = 1 - smoothstep(17.55, 18.75, tl.t);
   shardMesh.visible = quiet > 0;
   shardUniforms.uAlpha.value = ga * smoothstep(8.9, 11.1, tl.t) * quiet;
   shardUniforms.uBeam.value = ba;
   shardUniforms.uGain.value = gain;
   shardUniforms.uTime.value = tl.clock;

   moteUniforms.uAlpha.value = ba * 0.72 * quiet;
   moteUniforms.uTime.value = tl.clock;
   moteUniforms.uGain.value = gain;

   // High-craft hardcover prism book
   bookGroup.visible = ha > 0.002;
   if (bookGroup.visible) {
    const titleText = cfg?.title || '水月引';
    if (titleText !== lastTitle) {
     lastTitle = titleText;
     paintBookCover(coverCanvas, titleText);
     coverTex.needsUpdate = true;
    }
    const bt = tl.still ? 0 : (tl.t - 10.95);
    const rise = tl.still ? 0 : 1.0 - smoothstep(9.85, 11.45, tl.t);
    bookGroup.position.set(
     BOOK_POS[0],
     BOOK_POS[1] + 0.032 * Math.sin(bt * 1.25) - rise * 0.22,
     BOOK_POS[2] - rise * 0.55
    );
    bookGroup.rotation.set(
     -0.145 + 0.032 * Math.sin(bt),
     0.24 - 0.14 * Math.sin(bt * 0.64),
     0.062 * Math.cos(bt * 0.72)
    );
    bookGroup.scale.setScalar(0.90 + 0.10 * (1.0 - rise));

    bookUniforms.uTime.value = tl.clock;
    bookUniforms.uBookAlpha.value = ha;
    bookUniforms.uGain.value = gain;
   }
  },
  dispose() {
   root.removeFromParent();
   rockGeo.dispose(); rockMat.dispose();
   skyGlowGeo.dispose(); skyGlowMat.dispose();
   beamOuterGeo.dispose(); beamInnerGeo.dispose(); beamOuterMat.dispose(); beamInnerMat.dispose();
   mistGeo.dispose(); mistMat.dispose();
   shardGeo.dispose(); shardMat.dispose();
   moteGeo.dispose(); moteMat.dispose();
   bindingGeo.dispose(); bindingMat.dispose();
   prismGeo.dispose(); prismMat.dispose();
   flareGeo.dispose(); flareMat.dispose();
   coverTex.dispose();
   root.clear();
  }
 };
}
