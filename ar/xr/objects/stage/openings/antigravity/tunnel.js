import {createRng} from './noise.js';
import {VIEWER_Y, VIEWER_Z, PEAK_TIME, travelAt, smoothstep} from './timeline.js';

const PEAK_TRAVEL = travelAt(PEAK_TIME);
const NEBULA_SLICES_HIGH = 42;
const NEBULA_SLICES_LITE = 14;
const NEBULA_SPAN = 168.0;

// A single finite wave crosses the viewer. Its depth never wraps.
const streakVertex = /* glsl */`
 attribute vec4 aStar;  // x, y, z0, radiusScale
 attribute vec3 aTint;  // rgb tint
 attribute float aSeed;

 uniform float uTravel, uSpeed, uAlpha, uGain;

 varying vec2 vUv;
 varying vec3 vColor;
 varying float vAlpha;

 void main() {
  vUv = uv;
  float z = aStar.z + uTravel;
  vec3 head = vec3(aStar.x, ${VIEWER_Y.toFixed(2)} + aStar.y, z);

  float streakLen = uSpeed * (0.042 + 0.048 * aSeed);
  vec3 tail = head - vec3(0.0, 0.0, streakLen);

  vec4 headW = modelMatrix * vec4(head, 1.0);
  vec4 tailW = modelMatrix * vec4(tail, 1.0);
  vec3 midW = 0.5 * (headW.xyz + tailW.xyz);
  vec3 axis = normalize(headW.xyz - tailW.xyz);
  vec3 toCam = normalize(cameraPosition - midW);
  vec3 side = cross(toCam, axis);
  float sideLen = length(side);
  side = sideLen > 1e-4 ? side / sideLen : vec3(1.0, 0.0, 0.0);

  float dist = length(cameraPosition - midW);
  float width = aStar.w * (0.012 + 0.00076 * dist) * (1.0 + 0.30 * min(1.0, uSpeed / 55.0));
  float ribbon = max(width, 0.0031 * dist);

  float along = position.y + 0.5;
  vec3 worldPos = mix(tailW.xyz, headW.xyz, along) + side * (position.x * ribbon);

  float ahead = ${VIEWER_Z.toFixed(1)} - z;
  float depthFade = smoothstep(-3.0, 2.0, ahead) * (1.0 - smoothstep(35.0, 68.0, ahead));
  float peripheral = smoothstep(0.085, 0.24, length(aStar.xy) / max(1.0, ahead));
  vColor = aTint * uGain;
  vAlpha = uAlpha * depthFade * peripheral * width / ribbon;

  gl_Position = projectionMatrix * viewMatrix * vec4(worldPos, 1.0);
 }
`;

const streakFragment = /* glsl */`
 varying vec2 vUv;
 varying vec3 vColor;
 varying float vAlpha;

 void main() {
  if (vAlpha < 0.002) discard;
  float across = abs(vUv.x - 0.5) * 2.0;
  float core = exp(-across * across * 6.8);
  float tailProfile = smoothstep(0.0, 0.88, vUv.y) * (1.0 - smoothstep(0.90, 1.0, vUv.y));
  float headHot = exp(-pow(abs(vUv.y - 0.90) * 9.5, 2.0)) * exp(-across * across * 4.8);
  float energy = (core * tailProfile * 0.92 + headHot * 0.82) * vAlpha;
  if (energy < 0.003) discard;
  vec3 col = vColor * (0.82 + 0.65 * headHot);
  float sdr = step(0.3, linearToOutputTexel(vec4(0.25)).r);
  if (sdr > 0.5) {
   col = linearToOutputTexel(vec4(col * 1.35, 1.0)).rgb;
   energy = min(1.0, energy * 1.35);
  }
  gl_FragColor = vec4(col, energy);
 }
`;

// ---------------- Layer 2: Multi-Layer Volumetric Smoky Nebula Tunnel ----------------
const nebulaVertex = /* glsl */`
 attribute vec4 aSlice; // x: zOffset, y: rotOffset, z: scaleJitter, w: seed

 uniform float uTravel, uSpeedNorm, uTime, uNebulaAlpha, uOpenProgress, uPartProgress;

 varying vec2 vUv;
 varying float vDepthFade, vViewDepth;
 varying float vSeed;
 varying float vLayerPhase;
 varying float vOpenRadius;

 void main() {
  vUv = uv;
  vSeed = aSlice.w;

  float zMod = mod(aSlice.x + uTravel * 0.68, ${NEBULA_SPAN.toFixed(1)});
  float z = ${(VIEWER_Z + 4.5).toFixed(1)} - ${NEBULA_SPAN.toFixed(1)} + zMod;

  float angle = aSlice.y + uTime * (0.045 + 0.06 * aSlice.w) * (aSlice.w > 0.5 ? 1.0 : -1.0);
  float ca = cos(angle), sa = sin(angle);
  vec2 p = vec2(position.x * ca - position.y * sa, position.x * sa + position.y * ca);

  float portalScale = mix(0.42, 1.26, uOpenProgress) * aSlice.z;
  float partExpand = 1.0 + uPartProgress * 1.48;
  p *= portalScale * partExpand;

  float distAhead = max(0.0, ${VIEWER_Z.toFixed(1)} - z);
  float bendX = sin(distAhead * 0.022 + uTime * 0.14) * 0.009 * distAhead;
  float bendY = cos(distAhead * 0.018 - uTime * 0.11) * 0.006 * distAhead;

  vec3 worldLocal = vec3(p.x + bendX, ${VIEWER_Y.toFixed(2)} + p.y + bendY, z);

  float farIn = smoothstep(${(VIEWER_Z + 4.5 - NEBULA_SPAN + 4.0).toFixed(1)}, ${(VIEWER_Z + 4.5 - NEBULA_SPAN + 56.0).toFixed(1)}, z);
  float nearOut = 1.0 - smoothstep(${(VIEWER_Z - 7.5).toFixed(1)}, ${(VIEWER_Z - 0.6).toFixed(1)}, z);
  float earlyMask = mix(1.0 - smoothstep(-34.0, -8.0, z), 1.0, uOpenProgress);

  vDepthFade = farIn * nearOut * earlyMask * uNebulaAlpha;
  if (vDepthFade < 0.003) {
   gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
   vViewDepth = 0.0;
   vLayerPhase = 0.0;
   vOpenRadius = 0.0;
   return;
  }
  vLayerPhase = zMod / ${NEBULA_SPAN.toFixed(1)};
  vOpenRadius = mix(0.11, 0.20, uOpenProgress) + uPartProgress * 0.42;

  vec4 mv = modelViewMatrix * vec4(worldLocal, 1.0);
  vViewDepth = -mv.z;
  gl_Position = projectionMatrix * mv;
 }
`;

const nebulaFragment = /* glsl */`
 uniform sampler2D uCloud;
 uniform float uTime, uGain, uSpeedNorm;

 varying vec2 vUv;
 varying float vDepthFade, vViewDepth;
 varying float vSeed;
 varying float vLayerPhase;
 varying float vOpenRadius;

 void main() {
  // Stage fades hide wrapping slices. Evaluate the eye fade per fragment:
  // a tilted quad can straddle either clip plane even if its centre is safe.
  float eyeFade = smoothstep(2.5, 6.5, vViewDepth) * (1.0 - smoothstep(180.0, 210.0, vViewDepth));
  if (vDepthFade * eyeFade < 0.003) discard;

  vec2 q = vUv * 2.0 - 1.0;
  float r = length(q);
  float minR = max(0.0, vOpenRadius * 0.55 - 0.13);
  if (r > 0.99 || r < minR) discard;

  vec2 driftA = vec2(vSeed * 3.7 + uTime * 0.018, vSeed * 5.3 - uTime * 0.014);
  vec2 driftB = vec2(-vSeed * 4.1 - uTime * 0.022, vSeed * 2.9 + uTime * 0.019);

  vec4 n1 = texture2D(uCloud, q * 0.52 + 0.5 + driftA);
  vec2 warp = (n1.rg - 0.5) * 0.24;
  vec4 n2 = texture2D(uCloud, q * 1.08 + 0.5 + warp + driftB);

  float rPerturbed = r + (n1.r - 0.5) * 0.16 + (n2.g - 0.5) * 0.08;
  float innerHole = smoothstep(vOpenRadius * 0.55, vOpenRadius * 1.48, rPerturbed);
  float outerSkirt = (1.0 - smoothstep(0.42, 0.96, rPerturbed)) * (1.0 - smoothstep(0.84, 0.98, r));

  float smoke = smoothstep(0.24, 0.84, n1.r * 0.62 + n2.r * 0.38);
  float wispRaw = n2.g * 0.65 + n1.a * 0.35;
  float wisps = wispRaw * sqrt(wispRaw);
  float density = innerHole * outerSkirt * (smoke * 0.68 + wisps * 0.42);
  if (density < 0.004) discard;

  float innerRim = exp(-pow(abs(rPerturbed - vOpenRadius * 1.42) * 5.8, 2.0));
  float iridPhase = n1.b * 6.28318 + n2.r * 3.8 + vSeed * 6.28;
  vec3 irid = 0.5 + 0.5 * cos(iridPhase + vec3(0.0, 2.1, 4.2));
  irid = mix(vec3(0.28, 0.65, 0.62), irid, 0.72);

  float alpha = density * vDepthFade * eyeFade * (0.070 + 0.024 * uSpeedNorm);
  float sdr = step(0.3, linearToOutputTexel(vec4(0.25)).r);
  vec3 outCol;
  if (sdr > 0.5) {
   // Direct blends in display space. Weight the sparse foreground more
   // than the overlapping distant rings, with the same integral in lite.
   vec3 violet = mix(vec3(0.22, 0.16, 0.62), vec3(0.64, 0.33, 0.92), smoke);
   vec3 lavender = vec3(0.76, 0.58, 0.94) + (irid - 0.5) * 0.16;
   outCol = mix(violet, lavender, innerRim * (0.48 + 0.48 * wisps));
   alpha = min(0.40, alpha * mix(2.65, 0.92, smoothstep(6.0, 65.0, vViewDepth)));
  } else {
   vec3 deepIndigo = vec3(0.055, 0.048, 0.195);
   vec3 royalViolet = vec3(0.235, 0.145, 0.465);
   vec3 softLavender = vec3(0.46, 0.38, 0.78);

   outCol = mix(deepIndigo, royalViolet, clamp(smoke * 1.15, 0.0, 1.0));
   outCol = mix(outCol, softLavender, wisps * 0.38);
   outCol += irid * innerRim * (0.20 + 0.22 * n2.g);
   outCol += vec3(0.32, 0.24, 0.55) * innerRim * wisps * 0.25;
  }
  gl_FragColor = vec4(outCol * uGain, alpha);
 }
`;

// ---------------- Layer 3: Subtle 4-Point Sparkle Stars + Sparse Distant Starfield ----------------
const sparkleVertex = /* glsl */`
 attribute vec4 aPosSize;
 attribute vec3 aTint;
 attribute float aSeed;

 uniform float uTravel, uTime, uAlpha, uDensity, uGain;

 varying vec2 vUv;
 varying vec3 vColor;
 varying float vAlpha;

 void main() {
  vUv = uv;
  float keep = 1.0 - smoothstep(uDensity - 0.18, uDensity + 0.06, aSeed);
  if (keep < 0.005 || uAlpha < 0.002) {
   vAlpha = 0.0;
   gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
   return;
  }

  float zMod = mod(aPosSize.z + uTravel * 0.085, 130.0);
  float z = ${(VIEWER_Z + 2.0).toFixed(1)} - 130.0 + zMod;

  vec3 center = vec3(aPosSize.x, ${VIEWER_Y.toFixed(2)} + aPosSize.y, z);
  vec4 centerW = modelMatrix * vec4(center, 1.0);

  vec3 right = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
  vec3 up = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
  float twinkle = 0.52 + 0.48 * sin(uTime * (0.65 + aSeed * 0.85) + aSeed * 51.0);
  float s = aPosSize.w * (0.72 + 0.42 * twinkle);
  vec3 worldPos = centerW.xyz + (right * position.x + up * position.y) * s;

  float farFade = smoothstep(${(VIEWER_Z + 2.0 - 130.0 + 4.0).toFixed(1)}, ${(VIEWER_Z + 2.0 - 130.0 + 36.0).toFixed(1)}, z);
  float nearFade = 1.0 - smoothstep(${(VIEWER_Z - 3.0).toFixed(1)}, ${(VIEWER_Z + 0.5).toFixed(1)}, z);

  vColor = aTint * uGain;
  vAlpha = uAlpha * keep * farFade * nearFade * (0.65 + 0.35 * twinkle);
  gl_Position = projectionMatrix * viewMatrix * vec4(worldPos, 1.0);
 }
`;

const sparkleFragment = /* glsl */`
 uniform sampler2D uSparkle;
 varying vec2 vUv;
 varying vec3 vColor;
 varying float vAlpha;

 void main() {
  if (vAlpha < 0.004) discard;
  vec4 s = texture2D(uSparkle, vUv);
  float a = s.a * vAlpha;
  if (a < 0.004) discard;
  float sdr = step(0.3, linearToOutputTexel(vec4(0.25)).r);
  if (sdr > 0.5) {
   vec3 outCol = linearToOutputTexel(vec4(vColor * s.rgb * 1.65, 1.0)).rgb;
   gl_FragColor = vec4(outCol, min(1.0, a * 1.35));
  } else {
   gl_FragColor = vec4(vColor * s.rgb * a * 1.35, a);
  }
 }
`;

const distantStarVertex = /* glsl */`
 attribute float aSize;
 attribute float aSeed;
 attribute vec3 aTint;

 uniform float uTime, uTravel, uAlpha, uDensity, uGain, uVanishingBoost;

 varying vec3 vColor;
 varying float vAlpha;
 varying float vIsCenter;

 void main() {
  vec3 p = position;
  float isCenter = step(0.992, aSeed);
  vIsCenter = isCenter;
  // Gentle 3D forward drift matching the silky inertia coast-down (non-dizzy, natural momentum)
  if (isCenter < 0.5) {
   float zMod = mod(p.z + uTravel * 0.24 + 64.0, 64.0);
   p.z = ${(VIEWER_Z - 1.5).toFixed(1)} - 64.0 + zMod;
  }
  vec4 mv = modelViewMatrix * vec4(p, 1.0);
  float twinkle = 0.45 + 0.55 * sin(uTime * (1.3 + aSeed * 2.6) + aSeed * 43.0);
  float keep = mix(1.0 - smoothstep(uDensity - 0.14, uDensity + 0.12, aSeed), 1.0, isCenter);
  float boost = mix(1.0, 1.45 * uVanishingBoost, isCenter);
  float distFade = isCenter > 0.5 ? 1.0 : smoothstep(-62.0, -44.0, p.z) * (1.0 - smoothstep(-4.0, 0.8, p.z));
  float maxPx = isCenter > 0.5 ? 14.0 : 5.2;
  gl_PointSize = clamp(aSize * boost * (72.0 / max(8.0, -mv.z)), 2.2, maxPx);
  vColor = aTint * uGain * boost;
  vAlpha = uAlpha * keep * distFade * mix(twinkle, 0.55 * uVanishingBoost, isCenter);
  gl_Position = projectionMatrix * mv;
 }
`;

const distantStarFragment = /* glsl */`
 uniform sampler2D uSparkle;
 varying vec3 vColor;
 varying float vAlpha;
 varying float vIsCenter;

 void main() {
  if (vAlpha < 0.004) discard;
  float sdr = step(0.3, linearToOutputTexel(vec4(0.25)).r);
  if (vIsCenter > 0.5) {
   vec4 s = texture2D(uSparkle, gl_PointCoord);
   float a = s.a * vAlpha;
   if (a < 0.005) discard;
   vec3 outCol = sdr > 0.5 ? linearToOutputTexel(vec4(vColor * s.rgb * 1.45, 1.0)).rgb : vColor * s.rgb;
   gl_FragColor = vec4(outCol, sdr > 0.5 ? min(1.0, a * 1.25) : a);
   return;
  }
  // Crisp analytic diamond-dust pinpoint (tiny 1-2px bright core, zero muddy blob)
  vec2 q = gl_PointCoord * 2.0 - 1.0;
  float r2 = dot(q, q);
  if (r2 > 1.0) discard;
  float core = exp(-r2 * 11.5);
  float halo = exp(-r2 * 3.8) * 0.28;
  float energy = (core + halo) * vAlpha;
  if (energy < 0.004) discard;
  vec3 starCol = vColor * (0.95 + 0.45 * core);
  if (sdr > 0.5) {
   starCol = linearToOutputTexel(vec4(starCol * 1.35, 1.0)).rgb;
   energy = min(1.0, energy * 1.30);
  }
  gl_FragColor = vec4(starCol, energy);
 }
`;

export function createTunnel(THREE, parent, textures) {
 const root = new THREE.Group();
 root.name = 'Antigravity hyperspace tunnel';
 parent.add(root);

 const rng = createRng(0x91e4c207);

 const maxStreaks = 224;
 const streakBase = new THREE.PlaneGeometry(1, 1, 1, 1);
 const streakGeo = new THREE.InstancedBufferGeometry();
 streakGeo.index = streakBase.index;
 streakGeo.attributes.position = streakBase.attributes.position;
 streakGeo.attributes.uv = streakBase.attributes.uv;
 streakBase.dispose();

 const aStar = new Float32Array(maxStreaks * 4);
 const aTint = new Float32Array(maxStreaks * 3);
 const aSeed = new Float32Array(maxStreaks);
 for (let i = 0; i < maxStreaks; i++) {
  const angle = rng() * Math.PI * 2;
  const u = rng();
  const radius = 1.85 + Math.pow(u, 1.18) * 13.0;
  aStar[i * 4 + 0] = Math.cos(angle) * radius;
  aStar[i * 4 + 1] = Math.sin(angle) * radius * 0.82;
  aStar[i * 4 + 2] = VIEWER_Z - 18 + (rng() - 0.5) * 66;
  aStar[i * 4 + 3] = 0.65 + rng() * 1.10;

  const pick = rng();
  if (pick < 0.55) {
   aTint[i * 3 + 0] = 0.88; aTint[i * 3 + 1] = 0.92; aTint[i * 3 + 2] = 1.00;
  } else if (pick < 0.82) {
   aTint[i * 3 + 0] = 0.68; aTint[i * 3 + 1] = 0.82; aTint[i * 3 + 2] = 1.00;
  } else {
   aTint[i * 3 + 0] = 0.84; aTint[i * 3 + 1] = 0.72; aTint[i * 3 + 2] = 1.00;
  }
  aSeed[i] = rng();
 }
 streakGeo.setAttribute('aStar', new THREE.InstancedBufferAttribute(aStar, 4));
 streakGeo.setAttribute('aTint', new THREE.InstancedBufferAttribute(aTint, 3));
 streakGeo.setAttribute('aSeed', new THREE.InstancedBufferAttribute(aSeed, 1));
 streakGeo.instanceCount = maxStreaks;

 const streakUniforms = {
  uTravel: {value: 0},
  uSpeed: {value: 0},
  uAlpha: {value: 0},
  uGain: {value: 1}
 };
 const streakMat = new THREE.ShaderMaterial({
  name: 'Antigravity rushing stardust',
  uniforms: streakUniforms,
  vertexShader: streakVertex,
  fragmentShader: streakFragment,
  transparent: true,
  depthWrite: false,
  blending: THREE.AdditiveBlending,
  side: THREE.DoubleSide,
  toneMapped: false
 });
 streakMat.forceSinglePass = true;
 const streakMesh = new THREE.Mesh(streakGeo, streakMat);
 streakMesh.frustumCulled = false;
 streakMesh.renderOrder = 22;
 root.add(streakMesh);

 // --- 2. Multi-Layer Volumetric Smoky Nebula Tunnel ---
 const sliceBase = new THREE.PlaneGeometry(18.5, 18.5, 1, 1);
 const nebulaGeo = new THREE.InstancedBufferGeometry();
 nebulaGeo.index = sliceBase.index;
 nebulaGeo.attributes.position = sliceBase.attributes.position;
 nebulaGeo.attributes.uv = sliceBase.attributes.uv;
 sliceBase.dispose();

 const aSlice = new Float32Array(NEBULA_SLICES_HIGH * 4);
 for (let i = 0; i < NEBULA_SLICES_HIGH; i++) {
  // 42 = 14 * 3: place every 3rd depth slot first so lite=14 is perfectly uniform across the 168 m tunnel.
  const slot = (i % NEBULA_SLICES_LITE) * 3 + Math.floor(i / NEBULA_SLICES_LITE);
  const offset = i * 4;
  aSlice[offset] = slot / NEBULA_SLICES_HIGH * NEBULA_SPAN + (rng() - 0.5) * 1.4;
  aSlice[offset + 1] = rng() * Math.PI * 2;
  aSlice[offset + 2] = 0.86 + rng() * 0.34;
  aSlice[offset + 3] = rng();
 }
 nebulaGeo.setAttribute('aSlice', new THREE.InstancedBufferAttribute(aSlice, 4));
 nebulaGeo.instanceCount = NEBULA_SLICES_HIGH;

 const nebulaUniforms = {
  uCloud: {value: textures.cloud},
  uTravel: {value: 0},
  uSpeedNorm: {value: 0},
  uTime: {value: 0},
  uNebulaAlpha: {value: 0},
  uOpenProgress: {value: 0},
  uPartProgress: {value: 0},
  uGain: {value: 1}
 };
 const nebulaMat = new THREE.ShaderMaterial({
  name: 'Antigravity volumetric nebula slices',
  uniforms: nebulaUniforms,
  vertexShader: nebulaVertex,
  fragmentShader: nebulaFragment,
  transparent: true,
  depthWrite: false,
  blending: THREE.AdditiveBlending,
  side: THREE.DoubleSide,
  toneMapped: false
 });
 nebulaMat.forceSinglePass = true;
 const nebulaMesh = new THREE.Mesh(nebulaGeo, nebulaMat);
 nebulaMesh.frustumCulled = false;
 nebulaMesh.renderOrder = 16;
 root.add(nebulaMesh);

 // --- 3. Restrained 4-Point Diamond Sparkle Stars (32 high / 20 lite) ---
 const maxSparkles = 32;
 const spBase = new THREE.PlaneGeometry(1, 1, 1, 1);
 const spGeo = new THREE.InstancedBufferGeometry();
 spGeo.index = spBase.index;
 spGeo.attributes.position = spBase.attributes.position;
 spGeo.attributes.uv = spBase.attributes.uv;
 spBase.dispose();

 const aPosSize = new Float32Array(maxSparkles * 4);
 const aSpTint = new Float32Array(maxSparkles * 3);
 const aSpSeed = new Float32Array(maxSparkles);
 for (let i = 0; i < maxSparkles; i++) {
  const ang = rng() * Math.PI * 2;
  const rad = 1.8 + rng() * 6.4;
  aPosSize[i * 4 + 0] = Math.cos(ang) * rad;
  aPosSize[i * 4 + 1] = Math.sin(ang) * rad * 0.85;
  aPosSize[i * 4 + 2] = rng() * 130.0;
  aPosSize[i * 4 + 3] = 0.14 + rng() * 0.22;
  const cool = rng();
  aSpTint[i * 3 + 0] = 0.84 + 0.16 * cool;
  aSpTint[i * 3 + 1] = 0.90 + 0.10 * cool;
  aSpTint[i * 3 + 2] = 1.0;
  aSpSeed[i] = rng();
 }
 spGeo.setAttribute('aPosSize', new THREE.InstancedBufferAttribute(aPosSize, 4));
 spGeo.setAttribute('aTint', new THREE.InstancedBufferAttribute(aSpTint, 3));
 spGeo.setAttribute('aSeed', new THREE.InstancedBufferAttribute(aSpSeed, 1));
 spGeo.instanceCount = maxSparkles;

 const sparkleUniforms = {
  uSparkle: {value: textures.sparkle},
  uTravel: {value: 0},
  uTime: {value: 0},
  uAlpha: {value: 0},
  uDensity: {value: 1},
  uGain: {value: 1}
 };
 const sparkleMat = new THREE.ShaderMaterial({
  name: 'Antigravity 4-point sparkles',
  uniforms: sparkleUniforms,
  vertexShader: sparkleVertex,
  fragmentShader: sparkleFragment,
  transparent: true,
  depthWrite: false,
  blending: THREE.AdditiveBlending,
  side: THREE.DoubleSide,
  toneMapped: false
 });
 sparkleMat.forceSinglePass = true;
 const sparkleMesh = new THREE.Mesh(spGeo, sparkleMat);
 sparkleMesh.frustumCulled = false;
 sparkleMesh.renderOrder = 24;
 root.add(sparkleMesh);

 // --- 4. Delicate Tiny Pinpoint Accent Stars + Single Vanishing-Point Star (260 stars) ---
 const distantCount = 260;
 const dPos = new Float32Array(distantCount * 3);
 const dSize = new Float32Array(distantCount);
 const dSeed = new Float32Array(distantCount);
 const dTint = new Float32Array(distantCount * 3);
 for (let i = 0; i < distantCount; i++) {
  if (i === 0) {
   dPos[0] = 0; dPos[1] = VIEWER_Y; dPos[2] = -78.0;
   dSize[0] = 5.4; dSeed[0] = 0.999;
   dTint[0] = 0.92; dTint[1] = 0.96; dTint[2] = 1.0;
  } else {
   const ang = rng() * Math.PI * 2;
   // Distributed across the nebula tunnel & dark night cavern sky as tiny crisp starlight dust
   const rad = 1.65 + Math.pow(rng(), 1.15) * 16.5;
   dPos[i * 3 + 0] = Math.cos(ang) * rad;
   dPos[i * 3 + 1] = VIEWER_Y + Math.sin(ang) * rad * 0.72;
   dPos[i * 3 + 2] = -4.0 - rng() * 60.0;
   dSize[i] = 0.85 + rng() * 1.45;
   dSeed[i] = rng() * 0.98;
   const t = rng();
   dTint[i * 3 + 0] = 0.76 + 0.22 * t;
   dTint[i * 3 + 1] = 0.82 + 0.16 * t;
   dTint[i * 3 + 2] = 1.0;
  }
 }
 const dGeo = new THREE.BufferGeometry();
 dGeo.setAttribute('position', new THREE.BufferAttribute(dPos, 3));
 dGeo.setAttribute('aSize', new THREE.BufferAttribute(dSize, 1));
 dGeo.setAttribute('aSeed', new THREE.BufferAttribute(dSeed, 1));
 dGeo.setAttribute('aTint', new THREE.BufferAttribute(dTint, 3));
 const dUniforms = {
  uSparkle: {value: textures.sparkle},
  uTime: {value: 0},
  uTravel: {value: 0},
  uAlpha: {value: 0},
  uDensity: {value: 1},
  uGain: {value: 1},
  uVanishingBoost: {value: 0}
 };
 const dMat = new THREE.ShaderMaterial({
  name: 'Antigravity distant star cluster',
  uniforms: dUniforms,
  vertexShader: distantStarVertex,
  fragmentShader: distantStarFragment,
  transparent: true,
  depthWrite: false,
  blending: THREE.AdditiveBlending,
  toneMapped: false
 });
 dMat.forceSinglePass = true;
 const dPoints = new THREE.Points(dGeo, dMat);
 dPoints.frustumCulled = false;
 dPoints.renderOrder = 19;
 root.add(dPoints);

 return {
  update(tl, gain, lite) {
   const vis = tl.starsAlpha + tl.nebulaAlpha + (tl.accentStarsAlpha ?? 0) > 0.002;
   root.visible = vis;
   if (!vis) return;

   streakGeo.instanceCount = lite ? 136 : maxStreaks;
   nebulaGeo.instanceCount = lite ? NEBULA_SLICES_LITE : NEBULA_SLICES_HIGH;
   spGeo.instanceCount = lite ? 20 : maxSparkles;

   streakUniforms.uTravel.value = tl.travel - PEAK_TRAVEL;
   streakUniforms.uSpeed.value = tl.speed;
   streakUniforms.uAlpha.value = tl.rush;
   streakUniforms.uGain.value = gain;
   streakMesh.visible = tl.rush > 0.002;

   nebulaUniforms.uTravel.value = tl.travel;
   nebulaUniforms.uSpeedNorm.value = tl.speedNorm;
   nebulaUniforms.uTime.value = tl.clock;
   nebulaUniforms.uNebulaAlpha.value = tl.nebulaAlpha * Math.pow(NEBULA_SLICES_HIGH / nebulaGeo.instanceCount, 0.94);
   nebulaUniforms.uOpenProgress.value = tl.still ? 0.65 : smoothstep(1.55, 4.70, tl.t);
   nebulaUniforms.uPartProgress.value = tl.still ? 0 : smoothstep(7.90, 10.60, tl.t);
   nebulaUniforms.uGain.value = gain;
   nebulaMesh.visible = tl.nebulaAlpha > 0.002;

   sparkleUniforms.uTravel.value = tl.travel;
   sparkleUniforms.uTime.value = tl.clock;
   sparkleUniforms.uAlpha.value = tl.nebulaAlpha * 0.56;
   sparkleUniforms.uDensity.value = tl.starDensity;
   sparkleUniforms.uGain.value = gain;
   sparkleMesh.visible = tl.nebulaAlpha > 0.002;

   dUniforms.uTime.value = tl.clock;
   dUniforms.uTravel.value = tl.travel;
   dUniforms.uAlpha.value = tl.standby ? 0.42 : (tl.accentStarsAlpha ?? tl.starsAlpha) * 0.78;
   dUniforms.uDensity.value = tl.standby ? 0.42 : (lite ? 0.52 : 0.78);
   dUniforms.uGain.value = gain;
   dUniforms.uVanishingBoost.value = tl.nebulaAlpha;
   dPoints.visible = dUniforms.uAlpha.value > 0.002;
  },
  dispose() {
   root.removeFromParent();
   streakGeo.dispose(); streakMat.dispose();
   nebulaGeo.dispose(); nebulaMat.dispose();
   spGeo.dispose(); sparkleMat.dispose();
   dGeo.dispose(); dMat.dispose();
   root.clear();
  }
 };
}
