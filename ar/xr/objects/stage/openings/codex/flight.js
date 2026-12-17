// Each cloud is a tilted, bowed patch of gas. Their centres are distributed
// through a volume, with independent depths, inclinations and optical density.
const cells = 5, bankCount = 197, firstDepth = 34, spacing = 1.62;
const indicesPerBank = cells * cells * 6;

function gasBanks({ T, random }) {
 const xyz = [], uv = [], seeds = [], indices = [];
 for (let i = 0; i < bankCount; i++) {
  const base = xyz.length / 3;
  const a = i * 2.39996 + random() * .82, c = Math.cos(a), s = Math.sin(a);
  const z = firstDepth + i * spacing + random() * 4;
  const r = 7.3 + random() * 4.5 + Math.sin(z * .24);
  const span = 6.3 + random() * 6, slope = (random() - .5) * 13;
  const tilt = random() * 15 - 7.5, phase = random(), hue = random();
  for (let j = 0; j <= cells; j++) {
   for (let k = 0; k <= cells; k++) {
    const x = 2 * k / cells - 1, y = 2 * j / cells - 1;
    const radial = r + y * 7.4 - x * x * 2.8;
    xyz.push(c * radial - s * x * span, s * radial + c * x * span,
     -z + slope * x + tilt * y + 2.6 * (x * x + y * y));
    uv.push(x, y);
    seeds.push(phase, hue);
    if (k < cells && j < cells) {
     const v = base + j * (cells + 1) + k, w = v + cells + 1;
     indices.push(v, v+1, w, w, v+1, w+1);
    }
   }
  }
 }
 const g = new T.BufferGeometry();
 g.setAttribute('position', new T.Float32BufferAttribute(xyz, 3));
 g.setAttribute('uv', new T.Float32BufferAttribute(uv, 2));
 g.setAttribute('seed', new T.Float32BufferAttribute(seeds, 2));
 g.setIndex(indices);
 return g;
}

const gasVertex = `
 attribute vec2 seed;
 uniform float travel;
 varying vec2 st, key;
 varying vec3 local;
 void main() {
  local = position;
  local.z += travel;
  key = seed;
  st = uv;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(local + vec3(0.,1.55,4.2),1.);
 }`;

const gasFragment = `
 varying vec2 st, key;
 varying vec3 local;
 uniform float fogLight, clock;
 void main() {
  float age = 1. - smoothstep(36., 54., abs(local.z));
  float envelope = (1. - smoothstep(.06, .98, dot(st,st))) * age;
  if (envelope < .002) discard;
  vec2 p = st * vec2(.54,.47) + key + clock * vec2(.009,-.005);
  vec2 swirl = vec2(fbm(p), fbm(p.yx + .37)) - .5;
  vec2 q = p + swirl * .33;
  float n = fbm(q*1.08) + .19 * (fbm(q*3.73) - .5);
  float r = length(local.xy) + 5. * swirl.y;
  float d = smoothstep(.26, .82, n) * envelope * smoothstep(2.2,5.4,r);
  float edge = exp(-abs(n-.615)*23.);
  float hue = key.y + swirl.x * .48;
  vec3 iris = mix(vec3(.96,.39,.71),vec3(.26,.84,1.),smoothstep(.38,.65,hue));
  vec3 gas = mix(vec3(.095,.10,.30),vec3(.43,.31,.68),n);
  gas += iris * edge * (.26 + .64 * abs(hue-.5));
  gl_FragColor = light(gas, d * fogLight);
 }`;

// Project both ends of a physical shutter trail in each eye. Width stays
// bounded in angular units even when a grain overtakes the viewer.
const dustVertex = `
 attribute vec4 origin;
 attribute vec2 kind;
 uniform float travel, speed, clock, dustLight, wake;
 varying vec2 st;
 varying vec3 tint;
 varying float opacity, sparkle;
 void main() {
  float beacon = step(1.5, kind.x);
  sparkle = step(.5, kind.x);
  float z = mix(mod(origin.z + travel, 62.) - 53., -45., beacon);
  vec3 p = vec3(origin.xy,z) + vec3(0.,1.55,4.2);
  vec3 eye = (modelViewMatrix * vec4(p,1.)).xyz;
  vec3 trail = modelViewMatrix[2].xyz * speed * (.013 + .043 * kind.y) * (1.-sparkle);
  vec3 axis = normalize(eye);
  vec3 across = cross(axis,trail);
  across = dot(across,across) > 1.e-8 ? normalize(across) : vec3(1.,0.,0.);
  vec3 along = cross(across,axis);
  float dist = length(eye);
  // Wide XR projections otherwise leave subpixel gaps in distant trails.
  float minWidth = mix(.0036,.0022,smoothstep(.92,1.8,projectionMatrix[1][1]));
  float size = clamp(origin.w / max(dist,1.), minWidth,.006);
  float pulse = .74 + .26 * sin(clock * 2.7 + origin.z * 7.);
  size = mix(size, (.005 + .024*kind.y) * pulse, sparkle);
  size = mix(size, .028, beacon);
  eye -= (1.-uv.y) * trail;
  eye += (position.x*across + position.y*along) * size * dist;
  st = position.xy;
  float distant = smoothstep(8.,29.,-z);
  float depth = smoothstep(-53.,-42.,z) * (1.-smoothstep(3.,9.,z));
  opacity = depth * dustLight * mix(distant*.54,1.,wake)
   * mix(.15 + .62*kind.y, pulse, sparkle);
  tint = mix(vec3(.48,.66,1.),vec3(.95,.74,1.),fract(origin.w*141.));
  gl_Position = projectionMatrix * vec4(eye,1.);
 }`;

const starFragment = `
 varying vec2 st;
 varying vec3 tint;
 varying float opacity, sparkle;
 void main() {
  vec2 p = abs(st);
  float r = dot(p,p);
  float glow;
  if (sparkle > .5) {
   glow = .23*exp(-6.*r) + 1.5*exp(-65.*r)
    + exp(-p.x*p.y*125.) * (1.-smoothstep(.01,.86,r));
  } else {
   glow = exp(-p.x*p.x*6.5) * (1.-smoothstep(.2,1.,p.y)) * (.8+.3*st.y);
  }
  gl_FragColor = light(tint + sparkle*.24,opacity*glow);
 }`;

export function createFlight(kit) {
 const { T, root, mesh, uniforms, random, instances, smooth } = kit;
 uniforms.fogLight = { value: 0 };
 uniforms.dustLight = { value: 0 };
 uniforms.wake = { value: 0 };
 const settings = { side: T.DoubleSide, depthTest: false, blending: T.AdditiveBlending };
 const fog = mesh(root, 'Cirrus banks', gasBanks(kit), 2, gasVertex, gasFragment, settings);
 const count = 5200, origin = [0,0,0,.02], kind = [2,1];
 for (let i = 1; i < count; i++) {
  const a = random() * Math.PI * 2, r = .85 + 21 * Math.pow(random(), .64);
  origin.push(Math.cos(a)*r, Math.sin(a)*r, random()*62, .011 + random()*.029);
  kind.push(i % 87 === 0 ? 1 : 0, random());
 }
 const dust = mesh(root, 'Shutter trails', instances(count, { origin, kind }), 3,
  dustVertex, starFragment, settings);
 return (t, standby, lite) => {
  const fade = 1 - smooth(10.8,12.5,t);
  const wake = smooth(1.6,4.4,t);
  uniforms.wake.value = wake;
  uniforms.fogLight.value = smooth(1.65,3.85,t) * fade * .43;
  uniforms.dustLight.value = standby ? .18 :
   (.18 * (1-smooth(0,.75,t)) + smooth(.88,3.3,t) * fade * fade) * (lite ? 1.15 : 1);
  fog.visible = uniforms.fogLight.value > .001;
  // Outside +/-54 m all fragments have faded. Allow another 22 m
  // for the inclination, bow and jitter of the patches at either end.
  const center = uniforms.travel.value - firstDepth;
  const first = Math.max(0, Math.floor((center - 76) / spacing));
  const last = Math.min(bankCount, Math.ceil((center + 76) / spacing));
  fog.geometry.setDrawRange(first * indicesPerBank, (last-first) * indicesPerBank);
  dust.visible = uniforms.dustLight.value > .001;
  dust.geometry.instanceCount = lite ? Math.floor(count*.55) : count;
 };
}
