// Continuous rock from skylight lip to floor. The positive-Z entrance
// stays open for the last few metres of travel.
function limestone(T, random) {
 const points = [], faces = [];
 const steps = 80;
 for (let i = 0; i < steps; i++) {
  const a = i * Math.PI * 2 / steps, c = Math.cos(a), s = Math.sin(a);
  const lip = 1 + .11*Math.sin(5*a) + .074*Math.cos(9*a) + .12*random();
  const x = -.67 + 1.3*c*lip, z = -1.88 + 3.22*s*lip;
  const h = 4.16 + .44*s + .14*random() + .07*Math.sin(7*a);
  const wall = 6 + .5*Math.cos(5*a) + random()*.36;
  for (let j = 0; j < 15; j++) {
   const f = Math.min(1, j/8);
   const jitter = random() * .44;
   const radius = wall + jitter + (j === 14 ? -1 : 0);
   const y = j < 9 ? h + Math.sin(f*Math.PI)*.63 + jitter*f :
    4.5 - (j-8)*.83 + jitter;
   points.push(x*(1-f) + c*radius*f, y, z*(1-f) + (s*radius*1.54-.6)*f);
   if (j === 14 || (j >= 8 && s > .28)) continue;
   const k = i*15+j, w = (i+1)%steps*15+j;
   faces.push(k,w,k+1,k+1,w,w+1);
  }
 }
 const rock = new T.IcosahedronGeometry(1,1);
 const attr = rock.attributes.position;
 function crag(x, y, z, w, h, d, lean) {
  const first = points.length/3;
  for (let i = 0; i < attr.count; i++) {
   const u = attr.getX(i), v = attr.getY(i), q = attr.getZ(i);
   const f = 1 + .17*Math.sin(11*u+8*v+3*q+x) + .09*Math.sin(5*v-6*q+z);
   points.push(x+w*u*f+lean*v, y+h*v*f, z+d*q*f);
   faces.push(first+i);
  }
 }
 // Basalt outcrops, long split fins and a talus slope on both sides.
 for (let i = 0; i < 96; i++) {
  const side = i%2 ? -1 : 1, z = random()*12-7;
  const w = .42+random()*1.25, h = .5+random()*2.8;
  crag(side*(3.65+random()*2.1), random()*2.6, z, w,h,.46+random(),side*random()*.6);
 }
 for (let i = 0; i < 52; i++) {
  const x = random()*10-5;
  crag(x, .08, -5.4+random()*2.1, .28+random(), .4+random()*2.3, .7, x*.08);
 }
 for (let i = 0; i < 35; i++) {
  const side = i%2 ? -1 : 1;
  crag(side*(1.2+random()*2), -.06, random()*7-4, .28+random()*.68, .22+random()*.75, .65, .12);
 }
 rock.dispose();
 const k = points.length/3;
 points.push(-8,-.09,-12, 8,-.09,-12, 8,-.09,10, -8,-.09,10);
 faces.push(k,k+1,k+2,k,k+2,k+3);
 const g = new T.BufferGeometry();
 g.setAttribute('position', new T.Float32BufferAttribute(points,3));
 g.setIndex(faces);
 const daylight = new T.BufferGeometry();
 const aperture = [-.67,4.64,-1.88], fan = [];
 for (let i=0; i<steps; i++) {
  const j = i*45;
  aperture.push(points[j], points[j+1], points[j+2]);
  fan.push(0,i+1,(i+1)%steps+1);
 }
 daylight.setAttribute('position',new T.Float32BufferAttribute(aperture,3));
 daylight.setIndex(fan);
 return { g, daylight };
}

const vertex = `
 varying vec3 p;
 varying vec3 eye;
 void main() {
  p = position;
  eye = -modelViewMatrix[3].xyz * mat3(modelViewMatrix);
  gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.);
 }`;

const stone = `
 uniform float arrival;
 varying vec3 p, eye;
 void main() {
  vec3 view = normalize(eye-p);
  vec3 n = normalize(cross(dFdx(p),dFdy(p)));
  vec2 st = abs(n.x) > .7 ? p.zy : (abs(n.y) > .7 ? p.xz : p.xy);
  float density = fbm(st*.41) + .22*fbm(3.*st);
  float rough = fbm(vec2(st.x*.7,st.y*2.3)+density*.34);
  vec3 bump = vec3(dFdx(rough),dFdy(rough),0.);
  n = normalize(n + clamp(bump*4.,-.32,.32));
  vec3 sun = vec3(-.67,4.1,-2.8)-p;
  float side = max(0.,dot(n,normalize(sun)));
  float rim = pow(1.-abs(clamp(dot(n,view),-1.,1.)),3.);
  float shade = (.15+rough) * (.42+density) * (.095+side*.64+rim*.37);
  float pool = exp(-.64*dot(p.xz,p.xz)) * max(n.y,0.);
  vec3 rock = vec3(.165,.185,.32) * shade * (2.8/(1.+dot(sun,sun))+.28);
  rock += vec3(.14,.12,.26)*pool*rough;
  rock += vec3(.011,.011,.028)*smoothstep(2.,8.,length(eye-p));
  gl_FragColor = light(rock*arrival*smoothstep(0.,1.,arrival),1.);
 }`;

// For each eye ray, find the closest approach to a slanting column of
// suspended dust. Integrate Gaussian profiles across the ray in closed
// form, approximating the slowly changing width at the closest height.
const beam = `
 varying vec3 p, eye;
 uniform float clock, arrival;
 void main() {
  vec3 rd = normalize(p-eye);
  vec3 top = vec3(-.69,4.,-3.34);
  vec3 axis = vec3(.21,-1.,1.21);
  vec2 v = rd.xz + rd.y*axis.xz;
  vec2 q = eye.xz-top.xz + (eye.y-top.y)*axis.xz;
  float k = max(dot(v,v),.001);
  float t = clamp(-dot(q,v)/k,0.,length(p-eye));
  vec3 hit = eye+t*rd;
  float h = clamp(top.y-hit.y,0.,4.);
  float w = .56+.12*h;
  vec2 offset = (q+t*v)/w;
  float r = dot(offset,offset);
  float strands = fbm(vec2(offset.x*.95+.025*clock,offset.y*.31+.17));
  float shafts = exp(-r*1.55)*(.37+strands*.91) + .17*exp(-r*12.);
  float halo = exp(-.21*r)*.23;
  float strength = (shafts+halo)*exp(-h*.33)*smoothstep(-.25,.68,hit.y);
  strength *= 1.-smoothstep(3.87,4.85,hit.y);
  float sky = length((eye-top)-dot(eye-top,rd)*rd);
  strength += .16*exp(-sky*sky*.73)*smoothstep(0.,1.,dot(top-eye,rd));
  vec3 color = mix(vec3(.53,.59,1.), vec3(.87,.94,1.), smoothstep(.22,1.25,strength));
  gl_FragColor = light(color*strength,arrival);
 }`;

const mistVertex = `
 attribute vec4 bank;
 uniform float clock;
 varying vec2 st;
 varying float phase;
 void main() {
  st = position.xy;
  phase = bank.w;
  vec3 center = bank.xyz;
  center.x += .24*sin(clock*.26+phase);
  vec4 eye = modelViewMatrix*vec4(center,1.);
  eye.xy += st*vec2(3.8,1.25);
  gl_Position = projectionMatrix*eye;
 }`;

const mistFragment = `
 varying vec2 st;
 varying float phase;
 uniform float arrival, clock;
 void main() {
  vec2 p = st*vec2(.7,.39) + phase + vec2(clock*.012,0.);
  float fold = fbm(p+.36*fbm(p*1.42));
  float fog = smoothstep(-.28,.24,st.y)*(1.-smoothstep(.0,1.,dot(st,st)))*fold*fold;
  gl_FragColor = light(vec3(.35,.23,.58), fog*arrival*.28);
 }`;

const motesVertex = `
 attribute vec4 mote;
 varying vec2 st;
 varying float brightness;
 uniform float clock;
 void main() {
  vec3 c = mote.xyz + .12*sin(clock*vec3(.51,.32,.41)+mote.w*93.);
  float d = length(c.xz-vec2(-.69,-3.34)-(4.-c.y)*vec2(.21,1.21));
  brightness = (.12+.84*exp(-.42*d*d))*(.7+.3*sin(clock+mote.w*47.));
  vec4 eye = modelViewMatrix * vec4(c,1.);
  eye.xy += position.xy*(.004+.016*mote.w);
  gl_Position = projectionMatrix * eye;
  st = position.xy;
 }`;

const motesFragment = `
 uniform float arrival;
 varying float brightness;
 varying vec2 st;
 void main() {
  float r = dot(st,st);
  gl_FragColor = light(vec3(.85,.87,1.),arrival*brightness*(exp(-15.*r)+.14*exp(-4.*r)));
 }`;

export function createCavern({ T, cave, random, mesh, instances }) {
 const add = { blending: T.AdditiveBlending };
 const {g, daylight} = limestone(T,random);
 mesh(cave,'Broken basalt',g,0,vertex,stone,{ side:T.DoubleSide, depthWrite:true });
 mesh(cave,'Daylight',daylight,1,vertex,`
  varying vec3 p, eye;
  uniform float arrival;
  void main(){
   vec3 ray = normalize(p-eye);
   vec2 sky = ray.xz/max(.1,ray.y);
   float haze = fbm(.53*sky + .28*fbm(.95*sky));
   float sun = exp(-.94*dot(sky,sky));
   gl_FragColor = light(vec3(.31,.392,.64)*(.53+.56*sun+.64*haze)*arrival,1.);
  }`,{side:T.DoubleSide});
 const volume = new T.BoxGeometry(9,6.8,12);
 volume.translate(0,2.48,-1.82);
 mesh(cave,'Skylight',volume,4,vertex,beam,{...add,side:T.BackSide,depthTest:false});

 const bank = [], mote = [];
 for (let i=0; i<10; i++) bank.push(random()*4-2,.04+random()*.34,1.9-i*.69,random()*9);
 for (let i=0; i<1200; i++) mote.push(random()*6-3,random()*4.2,random()*7-4.35,random());
 mesh(cave,'Cloud inversion',instances(10,{bank}),5,mistVertex,mistFragment,add);
 const dust = mesh(cave,'Illuminated dust',instances(1200,{mote}),6,motesVertex,motesFragment,add);
 return lite => {
  dust.geometry.instanceCount = lite ? 660 : 1200;
 };
}
