// Silver tooling and type are rasterised only when the credits change.
// The cloth, page edges, cut crystal and moving reflections are shaded in 3D.
function paint(canvas, title, subtitle, cover) {
 const g = canvas.getContext('2d');
 const w = canvas.width, h = canvas.height;
 g.clearRect(0,0,w,h);
 g.save();
 g.translate(w/2,h/2);
 g.textAlign = 'center';
 g.textBaseline = 'middle';
 function rule(x,y,endX,endY) {
  g.beginPath();
  g.moveTo(x,y);
  g.lineTo(endX,endY);
  g.stroke();
 }
 function star(x,y,r) {
  g.beginPath();
  for (let j=0; j<8; j++) {
   const a = j*Math.PI/4, b = j%2 ? .21*r : r;
   g.lineTo(x+Math.cos(a)*b,y+Math.sin(a)*b);
  }
  g.fill();
 }
 g.strokeStyle = '#b6caf5';
 g.fillStyle = '#ffedce';
 g.lineWidth = 2;
 if (cover) {
  g.globalAlpha = .58;
  g.strokeRect(-447,-590,906,1180);
  g.strokeRect(-438,-580,888,1160);
  g.translate(10,0);
  for (const x of [-443,443]) {
   for (const y of [-585,585]) star(x,y,24);
  }
  g.save();
  g.translate(0,-108);
  for (const r of [249,257,305]) {
   g.beginPath();
   g.arc(0,0,r,0,Math.PI*2);
   g.stroke();
  }
  for (let i=0; i<72; i++) {
   g.rotate(Math.PI/36);
   rule(0,258,0,i%6 ? 267 : 291);
   if (!(i%12)) star(0,305,15);
  }
  g.rotate(-.35);
  g.beginPath();
  g.ellipse(0,0,390,88,0,0,2*Math.PI);
  g.stroke();
  star(390,0,19);
  star(-390,0,19);
  g.restore();
  g.globalAlpha = 1;
  rule(-134,494,-20,494);
  rule(20,494,134,494);
  star(0,494,14);
 } else {
  g.lineWidth = 3;
  rule(-401,106,-35,106);
  rule(35,106,401,106);
  star(0,106,22);
 }
 g.fillStyle = '#f7faff';
 g.shadowColor = '#87bdff';
 g.shadowBlur = cover ? 10 : 18;
 g.font = '600 ' + (cover ? 125 : 246) + 'px Georgia,"KaiTi","Songti SC","Noto Serif CJK SC","SimSun","Microsoft YaHei",serif';
 g.letterSpacing = cover ? '20px' : '38px';
 g.fillText(title,cover ? 10 : 19,cover ? 372 : -64,w*.8);
 if (!cover && subtitle) {
  g.font = '500 57px Georgia,"Microsoft YaHei",serif';
  g.fillStyle = '#e0eaff';
  g.letterSpacing = '12px';
  g.fillText(subtitle.toUpperCase(),6,199,w*.85);
 }
 g.restore();
}

function binding(T) {
 const points = [], uv = [], parts = [];
 function block(x,z,w,h,d,part) {
  const box = new T.BoxGeometry(w,h,d).translate(x,0,z);
  for (let i=0; i<box.index.count; i++) {
   const k = box.index.getX(i), { position, uv:st, normal } = box.attributes;
   points.push(position.getX(k),position.getY(k),position.getZ(k));
   uv.push(st.getX(k),st.getY(k));
   parts.push(part === 0 && normal.getZ(k) < .5 ? 1 : part);
  }
  box.dispose();
 }
 block(0,.049,.82,1.025,.023,0);
 block(0,0,.784,1.0,.075,2);
 block(0,-.049,.82,1.025,.023,1);
 block(-.397,0,.034,1.026,.123,3);
 const g = new T.BufferGeometry();
 g.setAttribute('position',new T.Float32BufferAttribute(points,3));
 g.setAttribute('uv',new T.Float32BufferAttribute(uv,2));
 g.setAttribute('part',new T.Float32BufferAttribute(parts,1));
 return g;
}

const bindingVertex = `
 attribute float part;
 varying vec2 st;
 varying float layer;
 void main() {
  st = uv;
  layer = part;
  gl_Position = projectionMatrix*modelViewMatrix*vec4(position,1.);
 }`;

const bindingFragment = `
 varying vec2 st;
 varying float layer;
 uniform float clock, bookAlpha;
 uniform sampler2D coverInk;
 void main() {
  float linen = fbm(12.*st)-.5;
  vec3 rgb = vec3(.105,.119,.18);
  if (layer<.5) {
   float x = st.x-.5, y = st.y-.58;
   float sweep = exp(-abs(x+.33*y-.48*sin(clock*1.23))*9.);
   float well = exp(-(x*x*16.+y*y*11.));
   float lightfall = .38+.64*st.y+.12*linen+.16*sweep;
   rgb = vec3(.235,.287,.425)*lightfall + vec3(.24,.3,.44)*well;
   rgb *= .68+.32*smoothstep(.033,.059,abs(st.x));
   vec4 ink = texture2D(coverInk,st);
   rgb = mix(rgb, ink.rgb*(.85+.41*sweep),ink.a);
  } else if (layer>2.5) {
   rgb = vec3(.35,.325,.34)*(.47+st.y*.33+.16*linen);
   if (abs(abs(st.y-.5)-.42)<.005) rgb = vec3(.86,.8,.62);
  } else if (layer>1.5) {
   rgb = vec3(.49,.47,.48)*(.65+.11*sin(st.y*195.)+.1*linen);
  }
  gl_FragColor = light(rgb,bookAlpha);
 }`;

// A double-terminated prism with a staggered girdle. Separate triangles
// allow different refraction directions and hairline bevels on every facet.
function prism(T) {
 const pos = [], bary = [];
 function face(a,b,c) {
  pos.push(...a,...b,...c);
  bary.push(1,0,0,0,1,0,0,0,1);
 }
 function corner(i,lower) {
  const a = i*Math.PI/4+(lower ? .32 : 0);
  return [Math.cos(a)*(lower ? .84 : 1),lower?-.35:-.13,Math.sin(a)*.64];
 }
 for (let i=0;i<8;i++) {
  const a = corner(i,false), b = corner(i+1,false), c = corner(i,true), d = corner(i+1,true);
  face(a,[.05,1,0],b);
  face(a,b,c);
  face(c,b,d);
  face(c,d,[-.06,-1,0]);
 }
 const g = new T.BufferGeometry();
 g.setAttribute('position',new T.Float32BufferAttribute(pos,3));
 g.setAttribute('bary',new T.Float32BufferAttribute(bary,3));
 return g;
}

const gemVertex = `
 attribute vec3 bary;
 varying vec3 edge, eye, local;
 varying float shade;
 uniform float clock;
 #ifdef SHARDS
  attribute vec4 place;
  attribute vec2 angle;
  mat2 turn(float t) {return mat2(cos(t),sin(t),-sin(t),cos(t));}
 #endif
 void main() {
  edge=bary;
  local=position;
  vec3 p=position;
  #ifdef SHARDS
   shade=angle.y;
   p*=vec3(.59,1.,.72)*place.w;
   p.xz=turn(clock*.46+angle.y)*p.xz;
   p.xy=turn(angle.x+clock*.115)*p.xy;
   p.yz=turn(angle.y+clock*.18)*p.yz;
   p+=place.xyz + .067*sin(clock*vec3(.41,.78,.29)+angle.y);
  #else
   shade=1.;
   p*=vec3(.134,.287,.15);
   p+=vec3(.008,.084,.162);
  #endif
  eye=(modelViewMatrix*vec4(p,1.)).xyz;
  gl_Position=projectionMatrix*vec4(eye,1.);
 }`;

const gemFragment = `
 varying vec3 edge, eye, local;
 varying float shade;
 uniform float clock, bookAlpha, shardAlpha;
 void main() {
  vec3 n = normalize(cross(dFdx(eye),dFdy(eye)));
  vec3 v = reflect(normalize(eye),n);
  float fire = fbm(local.xy*.44+v.xy*.68+shade+.018*clock);
  float hue = v.x*2.3+v.y+fire*4.+local.y*1.1;
  vec3 spectrum = .59+.24*cos(hue+vec3(.4,-1.2,-2.45));
  spectrum.b = .92;
  float band = abs(sin(v.x*4.+v.z*3.+local.y*1.34+clock*.36));
  float vein = fbm(local.yx*1.31 + v.yz*.67 + fire*.35);
  vec3 c = spectrum*(.22+.62*fire+.36*v.y+.48*vein);
  c += vec3(.61,.78,1.)*exp(-band*5.)*(.4+vein);
  vec3 line = edge/max(fwidth(edge),vec3(.00001));
  float bevel = 1.-smoothstep(.0,.9,min(min(line.x,line.y),line.z));
  c += vec3(.54,.65,.82)*bevel*.28;
  #ifdef SHARDS
   gl_FragColor = light(c,shardAlpha*(.65+.29*fire));
  #else
   gl_FragColor = light(c+vec3(.17,.18,.26)*abs(local.y),bookAlpha);
  #endif
 }`;

const shineVertex = `
 attribute vec4 flare;
 varying vec2 st;
 varying float pulse;
 uniform float clock;
 void main() {
  st = position.xy;
  pulse = .42+.32*sin(2.6*clock+flare.x*19.);
  vec4 p = modelViewMatrix*vec4(flare.xyz,1.);
  p.xy += st*flare.w;
  gl_Position = projectionMatrix*p;
 }`;

const shineFragment = `
 varying vec2 st;
 varying float pulse;
 uniform float bookAlpha;
 void main() {
  float r = dot(st,st);
  float bloom = exp(-6.*r)*.65 + exp(-abs(st.x*st.y)*94.-7.*r);
  gl_FragColor = light(vec3(1.,.86,1.),bookAlpha*bloom*pulse);
 }`;

const typeVertex = `
 varying vec2 st;
 void main() {
  st = uv;
  gl_Position = projectionMatrix*modelViewMatrix*vec4(position,1.);
 }`;

const typeFragment = `
 varying vec2 st;
 uniform sampler2D lettering;
 uniform float titleAlpha;
 void main() {
  vec4 ink = texture2D(lettering,st);
  gl_FragColor = light(ink.rgb,titleAlpha*ink.a);
 }`;

export function createFolio({ T, cave, mesh, uniforms, resources, instances, smooth, random }) {
 const book = new T.Group();
 cave.add(book);
 function ink(width,height) {
  const canvas = document.createElement('canvas');
  canvas.width=width;
  canvas.height=height;
  const map = new T.CanvasTexture(canvas);
  resources.push(map);
  return { value:map };
 }
 uniforms.coverInk=ink(1024,1280);
 uniforms.lettering=ink(2048,600);
 uniforms.bookAlpha={value:0};
 uniforms.shardAlpha={value:0};
 uniforms.titleAlpha={value:0};
 mesh(book,'Bound slate',binding(T),8,bindingVertex,bindingFragment,{depthWrite:true});
 mesh(book,'Crown jewel',prism(T),9,gemVertex,gemFragment,{depthWrite:true});
 const flare = [.015,.368,.172,.105, -.126,.047,.169,.144, .142,.047,.169,.104, 0,-.203,.175,.085];
 mesh(book,'Dispersion',instances(4,{flare}),10,shineVertex,shineFragment,
  {blending:T.AdditiveBlending,depthTest:false});
 const place = [
  -.74,2.16,.53,.132, 1.09,1.12,.35,.123, 1.85,1.94,-.6,.099,
  -.92,1.03,.12,.068, -1.67,1.81,.38,.112, .73,2.03,.25,.061,
  1.43,1.56,1.72,.064, -1.11,1.35,1.94,.076
 ];
 for (let i=0; i<20; i++) {
  place.push((i%2?1:-1)*(1.1+random()*2.15),.52+random()*2.14,-2.4+random()*3.5,.027+random()*.075);
 }
 const count=place.length/4, angle=[];
 for (let i=0; i<count; i++) angle.push(random()*6.28,random()*6.28);
 const cut=prism(T);
 const shards=new T.InstancedBufferGeometry().copy(cut);
 cut.dispose();
 shards.instanceCount=count;
 shards.setAttribute('place',new T.InstancedBufferAttribute(new Float32Array(place),4));
 shards.setAttribute('angle',new T.InstancedBufferAttribute(new Float32Array(angle),2));
 mesh(cave,'Prism scatter',shards,7,gemVertex,gemFragment,{defines:{SHARDS:1},depthWrite:true});
 const phases=[];
 for (let i=0; i<count; i++) phases.push(angle[i*2+1]);
 mesh(cave,'Scattered light',instances(count,{center:place,phase:phases}),7,`
  attribute vec4 center;
  attribute float phase;
  uniform float clock;
  varying vec2 st;
  void main() {
   vec3 p = center.xyz + .067*sin(clock*vec3(.41,.78,.29)+phase);
   vec4 eye = modelViewMatrix*vec4(p,1.);
   eye.xy += position.xy*center.w*2.;
   st = position.xy;
   gl_Position = projectionMatrix*eye;
  }`,`
  uniform float shardAlpha;
  varying vec2 st;
  void main() {
   gl_FragColor = light(vec3(.47,.56,1.),shardAlpha*.34*exp(-5.*dot(st,st)));
  }`,{blending:T.AdditiveBlending});
 const title = mesh(cave,'Inscription',new T.PlaneGeometry(2.92,2.92*600/2048),11,typeVertex,typeFragment,
  {depthTest:false});
 title.position.set(0,1.47,1.05);

 let lastTitle, lastSubtitle;
 return (t,config,still) => {
  const text = config?.title || '星穹剧场', sub = config?.subtitle || '';
  if (lastTitle!==text || lastSubtitle!==sub) {
   paint(uniforms.coverInk.value.image,text,sub,true);
   paint(uniforms.lettering.value.image,text,sub,false);
   uniforms.coverInk.value.needsUpdate = uniforms.lettering.value.needsUpdate = true;
   lastTitle=text;
   lastSubtitle=sub;
  }
  if (t <= 10.2) return;
  const time = still ? 0 : t-13.4;
  const reveal = smooth(19.2,19.92,t);
  uniforms.bookAlpha.value = smooth(11.85,13.34,t)*(1-smooth(19.04,19.64,t));
  uniforms.shardAlpha.value = smooth(11.65,13.22,t)*uniforms.arrival.value*(1-.76*reveal);
  uniforms.titleAlpha.value = reveal*uniforms.arrival.value;
  title.visible = t>19.2;
  book.visible = uniforms.bookAlpha.value>.001;
  book.position.set(0,1.44+.033*Math.sin(time*1.3),1);
  book.rotation.set(-.155+.034*Math.sin(time),.26-.15*Math.sin(time*.66),.067*Math.cos(time*.75));
 };
}
