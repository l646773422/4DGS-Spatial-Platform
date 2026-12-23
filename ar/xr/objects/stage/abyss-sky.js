import * as T from '../../../vendor/three/build/three.module.min.js';
import {additive} from './lens.js';

// The auroral oval is a set of folded, translucent curtains. Control points
// are the lower emission boundary in StageRoot metres. The magnetic field
// extends each sheet up and towards the same vanishing point near the zenith.
const paths=[
 // A low, advancing fold to the left and a long arch across the back.
 [335,1,[
  [10,11,17],[11,7,29],[2,4,31],[-6,5,36],[-15,9,29],
  [-11,7,19],[-17,5,15],[-27,5,16],[-30,7,5],[-23,8,-1],
  [-29,9,-10],[-32,8,-20],[-21,4,-18],[-11.4,5.9,-14],[-9.8,5.1,-20],
  [-14,5.3,-27],[-17,6,-34],[-10,9,-39],[0,12,-42],[17,17,-32]
 ]],
 // A return fold, opening between the columns at camera right.
 [310,.91,[
  [6,19,-18],[4,14,-25],[6,9,-32],[11,4.7,-36],[17.3,6.1,-33],[20,8.1,-28],
  [17,8.9,-22],[12.2,7.9,-18],[14.2,7.5,-14],[23,7.6,-17],[34,7,-10],
  [27,7,2],[23,5,5],[24,6,13],[26,7,24],[19,9,30],
  [9,9,27],[4,6,21],[-1,4,17],[-6,4,18],[-9,5,26],[-18,7,32]
 ]],
 // A second, higher arc passes over the observer's shoulder.
 [210,.56,[
  [-24,11,-28],[-15,10,-21],[-15,11,-13],[-11,13,-11],[-3,16,-11],
  [7,21,-5],[8,18,3],[2,15,9],[8,12,15],[20,9,14],[36,7,6]
 ]],
 [132,.42,[
  [-23,6,20],[-31,5,11],[-38,4,-2],[-34,3,-13],[-23,3,-24],
  [-14,4,-35],[-8,5,-36],[-3,6,-37]
 ]]
];

function curtains(){
 const p=[],uv=[],flow=[],indices=[],along=[];
 for(const [count,energy,points] of paths){
  const curve=new T.CatmullRomCurve3(points.map(a=>new T.Vector3(...a)));
  curve.arcLengthDivisions=count*2;
  const length=curve.getLength(),base=p.length/3;
  for(let i=0;i<=count;i++){
   const t=i/count,q=curve.getPointAt(t),tangent=curve.getTangentAt(t);
   const envelope=T.MathUtils.smoothstep(Math.min(t,1-t),0,.145);
   for(const h of [-.14,.1,.76]){
    p.push(...q.toArray());
    uv.push(base*.013+t*length/16,h);
    flow.push(energy*envelope);
    along.push(...tangent.toArray());
   }
   if(i===count)break;
   const a=base+i*3;
   indices.push(a,a+1,a+3,a+1,a+4,a+3,a+1,a+2,a+4,a+2,a+5,a+4);
  }
 }
 const geo=new T.BufferGeometry();
 geo.setAttribute('position',new T.Float32BufferAttribute(p,3));
 geo.setAttribute('uv',new T.Float32BufferAttribute(uv,2));
 geo.setAttribute('flow',new T.Float32BufferAttribute(flow,1));
 geo.setAttribute('along',new T.Float32BufferAttribute(along,3));
 geo.setIndex(indices);
 return geo;
}

// Bake a periodic plasma field once. RG contain differently scaled turbulence,
// B contains high-frequency striation, and A drives sparse dust in the galaxy.
function plasma(random){
 const n=256,bytes=new Uint8ClampedArray(n*n*4),field=new Float32Array(n*n);
 function octave(size,weight){
  const grid=Float32Array.from({length:size*size},()=>random()-.5);
  for(let y=0;y<n;y++){
   const v=y*size/n,j=Math.floor(v),row=j*size,next=((j+1)%size)*size;
   const b=(v-j)**2*(3-2*(v-j));
   for(let x=0;x<n;x++){
    const u=x*size/n,k=Math.floor(u),q=(k+1)%size;
    const a=(u-k)**2*(3-2*(u-k));
    const s=grid[row+k]*(1-a)+grid[row+q]*a;
    const t=grid[next+k]*(1-a)+grid[next+q]*a;
    field[y*n+x]+=(s+(t-s)*b)*weight;
   }
  }
 }
 for(let size=4;size<=128;size*=2)octave(size,(4/size)**.635);
 for(let i=0;i<field.length;i++){
  bytes[i*4]=128+156*field[i];
  bytes[i*4+1]=128+160*field[(i+6703)%field.length];
  bytes[i*4+2]=255*random();
  bytes[i*4+3]=255*random();
 }
 const map=new T.DataTexture(new Uint8Array(bytes.buffer),n,n,T.RGBAFormat);
 map.name='Magnetic filaments';
 map.wrapS=map.wrapT=T.RepeatWrapping;
 map.magFilter=T.LinearFilter;
 map.minFilter=T.LinearMipmapLinearFilter;
 map.generateMipmaps=true;
 map.needsUpdate=true;
 return map;
}

const common=`
 uniform float gain,fade,clock;
 uniform vec4 viewport;
 uniform sampler2D plasma;
 float bell(float x){return exp2(-x*x);}
 vec4 emit(vec3 light){
  float sdr=step(.3,linearToOutputTexel(vec4(.25)).r);
  vec3 c=max(vec3(0.),light*gain);
  vec3 mapped=(c*(2.51*c+.03))/(c*(2.43*c+.59)+.14);
  vec3 rgb=linearToOutputTexel(vec4(mix(c,mapped,sdr),1.)).rgb;
  float grain=fract(52.982*fract(dot(gl_FragCoord.xy-viewport.xy,vec2(.06711056,.00583715))))-.5;
  return vec4(max(vec3(0.),rgb+grain*mix(.00033,.00392,sdr)),fade);
 }`;

const skyVertex=`
 varying vec3 direction;
 void main(){
  direction=position;
  gl_Position=(projectionMatrix*vec4(mat3(modelViewMatrix)*position,1.)).xyww;
 }`;
const skyFragment=common+`
 varying vec3 direction;
 void main(){
  vec3 d=normalize(direction);
  vec2 x=vec2(d.x+.52*d.z,d.y-.27*d.x);
  vec2 nebula=texture2D(plasma,x*.68).rg-.5;
  vec4 dust=texture2D(plasma,x*2.42+nebula*.175);
  vec4 grit=texture2D(plasma,x*8.+dust.rg*.21);
  float lane=d.y-.22*d.x+.41*d.z-.09+.23*nebula.r+.053*(dust.g-.5);
  float filament=bell(lane*4.6)*smoothstep(.006,.087,abs(lane+.044*(grit.r-.5)));
  float density=max(0.,.13+nebula.g*.5+dust.r*.34+grit.g*.21);
  vec3 milky=vec3(.018,.041,.079)*filament*density;
  milky+=vec3(.063,.032,.079)*bell((lane-.078)*11.)*dust.g*grit.r;
  milky+=vec3(.055,.06,.1)*smoothstep(.84,1.,grit.a)*filament*density;
  vec3 c=vec3(.00075,.002,.0063)+vec3(.006,.020,.034)*bell(d.y*5.);
  c+=milky*smoothstep(-.12,.1,d.y);
  c*=.24+.76*smoothstep(-.58,.03,d.y);
  gl_FragColor=emit(c);
 }`;

// Each control sample contributes the same three heights to this indexed
// mesh. Use the existing vertex ranges without another attribute or draw.
const firstVertex=i=>paths.slice(0,i).reduce((n,[count])=>n+3*(count+1),0);
const ribbonVertex=`
 uniform vec4 uRitual;
 attribute float flow;
 attribute vec3 along;
 uniform mat4 stageInverse;
 uniform float clock;
 varying vec2 st;
 varying float light,facing;
 const vec3 axis=vec3(.179,1.,.084);
 vec3 shift(vec3 p,float u,float t){
  float ripple=sin(4.42*u-.137*t)+.54*sin(9.9*u+.195*t);
  float drift=sin(1.33*u+.17*t);
  p.y+=.81*drift+.39*ripple;
  p.xz+=vec2(sin(u*2.04+.11*t),cos(u*2.62-.14*t))*(.93+.21*ripple);
  return p;
 }
 void main(){
  float u=uv.x,h=uv.y;
  vec3 p=shift(position,u,clock);
  float extent=clamp(length(p)*.84,15.,32.);
  // A mathematically thin sheet would emit a step discontinuity at each
  // silhouette. Smooth out the unresolved tangency over the apparent fold.
  vec3 edge=shift(position+.24*along,u+.015,clock)-shift(position-.24*along,u-.015,clock);
  vec3 eye=(stageInverse*vec4(cameraPosition,1.)).xyz;
  facing=dot(normalize(cross(edge,axis)),normalize(eye-p));

  p+=axis*h*extent;
  vec4 clip=projectionMatrix*modelViewMatrix*vec4(p,1.);
  clip.z=min(clip.z,clip.w*.999998);
  gl_Position=clip;
  st=uv;
  float wing=smoothstep(.085,.355,abs(position.x)/max(1.,-position.z));
  float rich=position.z<0.?mix(.14,1.,wing):1.;
  light=flow*rich*(.91+.16*sin(1.33*u+.17*clock)+.12*sin(4.42*u-.137*clock));
  float charge=gl_VertexID<${firstVertex(1)}?uRitual.x:gl_VertexID<${firstVertex(2)}?uRitual.y:
   gl_VertexID<${firstVertex(3)}?uRitual.z:uRitual.w;
  light*=1.+1.74*charge;
 }`;
const ribbonFragment=common+`
 varying vec2 st;
 varying float light,facing;
 void main(){
  float u=st.x,t=clock;
  vec2 cloud=texture2D(plasma,vec2(u*.27-.004*t,.26+.012*t)).rg;
  float h=st.y-.024*(cloud.r-.5);
  float up=max(0.,h);
  float warp=.028*(cloud.g-.5)+up*.024*(cloud.r-.5);
  vec4 ion=texture2D(plasma,vec2(u*.83+warp+.006*t,.1+.094*h+.017*t));
  vec4 fine=texture2D(plasma,vec2(u*2.19+warp-.007*t,.45+.04*h+.022*t));
  float bundle=mix(.14,1.54,smoothstep(.18,.81,ion.r));
  float threads=.19+.84*ion.g+.61*fine.g+.34*ion.b;
  float tail=2.3+5.1*(1.-fine.r)+3.2*(1.-ion.r);
  float ray=exp2(-up*tail)*bundle*threads;
  float foot=smoothstep(-.022,.018,h);
  float skirt=bell((h-.016)*43.);
  float volume=bell((h-.039)*11.);
  vec3 green=vec3(.062,1.,.478);
  vec3 blue=vec3(.066,.43,.71);
  vec3 fringe=vec3(.28,.13,.84);
  vec3 spectral=mix(green,blue,smoothstep(.02,.34,h+.21*(cloud.g-.5)));
  spectral=mix(spectral,fringe,smoothstep(.14,.45,up+.12*(ion.r-.5)));
  vec3 glow=spectral*ray*foot*.24;
  glow+=green*(.083+.063*bundle)*skirt;
  glow+=blue*volume*.038;
  glow+=fringe*.075*bell((h+.009)*53.)*cloud.g;
  glow*=smoothstep(-.13,-.051,h)*(1.-smoothstep(.5,.74,h));
  glow*=light*(.21+1.01*cloud.r);
  float fold=smoothstep(.025,.68,abs(facing));
  float sdr=step(.3,linearToOutputTexel(vec4(.25)).r);
  gl_FragColor=emit(glow*fold*mix(1.,.69*(.12+.88*fold),sdr));
 }`;


function starField(random){
 const pos=[],seed=[];
 for(let i=0;i<5450;i++){
  const a=random()*Math.PI*2,s=Math.sin(a),c=Math.cos(a);
  let y=random()*1.34-.34;
  if(i%3===2)y=.09+.22*s-.41*c+.42*(random()+random()-1.);
  const r=Math.sqrt(Math.max(0,1-y*y)),l=random()**6;
  pos.push(r*s,y,r*c);
  seed.push(.0013+.0025*l+.010*l**10,.075+.69*l,random()*54.);
 }
 const geo=new T.BufferGeometry();
 geo.setAttribute('position',new T.Float32BufferAttribute(pos,3));
 geo.setAttribute('seed',new T.Float32BufferAttribute(seed,3));
 return geo;
}
const starVertex=`
 attribute vec3 seed;
 uniform vec4 viewport;
 uniform float clock;
 varying vec3 luminosity;
 varying float flare;
 void main(){
  gl_Position=(projectionMatrix*vec4(mat3(modelViewMatrix)*position,1.)).xyww;
  float diameter=seed.x*.5*projectionMatrix[1][1]*viewport.w;
  gl_PointSize=clamp(diameter,2.2,19.);
  flare=smoothstep(4.,11.,diameter);
  vec3 tint=mix(vec3(.26,.6,1.),vec3(.86,.96,1.),fract(seed.z));
  luminosity=tint*seed.y*(.8+.19*sin(.51*clock+seed.z))*smoothstep(-.22,.19,position.y);
 }`;
const starFragment=common+`
 varying vec3 luminosity;
 varying float flare;
 void main(){
  vec2 p=abs(2.*gl_PointCoord-1.);
  float r2=dot(p,p);
  float star=exp2(-r2*mix(5.,72.,flare))+.051*flare;
  float spark=exp2(-55.*min(p.x,p.y))*.15*flare;
  gl_FragColor=emit(luminosity*max(0.,1.-r2)*(star+spark));
 }`;

export function createAbyssSky(back,uniforms){
 let seed=0x709c48;
 const random=()=>((seed=(Math.imul(1664525,seed)+1013904223)>>>0)/4294967296);
 const group=new T.Group();
 group.name='Polar sky';
 back.add(group);
 const shared={...uniforms,clock:{value:0},fade:{value:1},plasma:{value:plasma(random)}};
 const sky=new T.Mesh(new T.BoxGeometry(2,2,2),new T.ShaderMaterial({
  uniforms:shared,vertexShader:skyVertex,fragmentShader:skyFragment,
  transparent:true,depthWrite:false,side:T.BackSide
 }));
 const stars=new T.Points(starField(random),new T.ShaderMaterial({
  ...additive,uniforms:shared,vertexShader:starVertex,fragmentShader:starFragment
 }));
 const fabric=new T.Mesh(curtains(),new T.ShaderMaterial({
  ...additive,uniforms:shared,vertexShader:ribbonVertex,fragmentShader:ribbonFragment,side:T.DoubleSide
 }));
 fabric.material.forceSinglePass=true;
 sky.name='Galactic dust';
 sky.renderOrder=-1000;
 stars.name='Ice stars';
 stars.renderOrder=-997;
 fabric.name='Auroral oval';
 fabric.renderOrder=-990;
 group.add(sky,stars,fabric);
 for(const o of group.children)o.frustumCulled=false;
 return {update(state,scene){
  group.visible=state.reveal>.001;
  shared.fade.value=T.MathUtils.smoothstep(state.reveal,.05,.94);
  shared.clock.value=scene.intro?.reducedMotion?0:scene.evaluated?.tide?.flowTime??scene.clock.time;
  const lite=state.quality==='lite';
  stars.geometry.setDrawRange(0,lite?2170:5450);
  fabric.geometry.setDrawRange(0,lite?12*(paths[0][0]+paths[1][0]):Infinity);
 }};
}

