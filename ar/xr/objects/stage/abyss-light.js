import * as T from '../../../vendor/three/build/three.module.min.js';
import {additive} from './lens.js';

// The light starts at the centre of the sunken altar. Geometry, air and
// density are described in StageRoot metres. Both eyes share this field.
const AXIS_Z=-7.15,ALTAR=-1.35,TOP=30;
function seeded(){
 let seed=0x5a7f202d;
 return ()=>((seed=(Math.imul(1664525,seed)+1013904223)>>>0)/4294967296);
}

// Periodic, band-limited density and an independent warp field. No iterative
// noise in the pixel shader, even when the viewer steps into the light.
function frost(){
 const n=128,random=seeded(),bytes=new Uint8ClampedArray(n*n*4);
 for(let channel=0;channel<3;channel++){
  const vapor=new Float32Array(n*n);
  for(let level=4;level<=n;level*=2){
   const values=Float32Array.from({length:level*level},()=>random()-.5);
   const amplitude=(4/level)**(channel===2?.45:.72);
   for(let y=0;y<n;y++){
    const v=y*level/n,k=Math.floor(v),row=k*level,next=((k+1)%level)*level;
    const t=(v-k)**2*(3-2*(v-k));
    for(let x=0;x<n;x++){
     const u=x*level/n,j=Math.floor(u),r=(j+1)%level;
     const s=(u-j)**2*(3-2*(u-j));
     const a=values[row+j]*(1-s)+values[row+r]*s;
     const b=values[next+j]*(1-s)+values[next+r]*s;
     vapor[y*n+x]+=(a*(1-t)+b*t)*amplitude;
    }
   }
  }
  for(let i=0;i<vapor.length;i++)bytes[i*4+channel]=128+176*vapor[i];
 }
 for(let i=3;i<bytes.length;i+=4)bytes[i]=255*random();
 const map=new T.DataTexture(new Uint8Array(bytes.buffer),n,n);
 map.wrapS=map.wrapT=T.RepeatWrapping;
 map.magFilter=T.LinearFilter;
 map.minFilter=T.LinearMipmapLinearFilter;
 map.generateMipmaps=true;
 map.needsUpdate=true;map.name='Glacial mist';
 return map;
}

const atmosphere=`
 uniform float gain;
 uniform vec4 viewport;
 uniform vec4 air;    // time, musical energy, assembly, tier
 uniform sampler2D frost;
 vec3 lightColor(vec3 linear){
  vec3 c=max(linear*gain,vec3(0.));
  float display=step(.3,linearToOutputTexel(vec4(.25)).r);
  // Match the display curve used by the desktop HDR resolve. The XR layer
  // receives photons only: blend alpha remains entirely owned by Pass A.
  vec3 mapped=clamp(c*(2.51*c+.03)/(c*(2.43*c+.59)+.14),0.,1.);
  vec3 color=linearToOutputTexel(vec4(mix(c,mapped,display),1.)).rgb;
  float ign=fract(52.982*fract(dot(gl_FragCoord.xy-viewport.xy,vec2(.06711056,.00583715))))-.5;
  return max(vec3(0.),color+ign*mix(1./1800.,1./255.,display));
 }
 float bell(float x){return exp2(-x*x);}
 vec3 mist(vec2 uv){return texture2D(frost,uv).rgb-.5;}
`;
const shaftVertex=`
 uniform mat4 stageInverse;
 uniform vec4 air;
 varying vec3 nearEye,exitPoint;
 void main(){
  const vec3 base=vec3(0.,-1.325,-7.15);
  nearEye=(stageInverse*vec4(cameraPosition,1.)).xyz-base;
  exitPoint=position;
  exitPoint.xz*=mix(1.56,2.64,air.w);
  exitPoint.y*=max(.003,smoothstep(.08,.95,air.z));
  gl_Position=projectionMatrix*modelViewMatrix*vec4(exitPoint+base,1.);
 }`;
const shaftFragment=atmosphere+`
 varying vec3 nearEye,exitPoint;

 // Chord integral of (1-rho^2/radius^2)^2 inside a clipped cylinder. Use
 // the closest point on the bounded segment to avoid cancellation for eyes
 // near the axis. Normalisation makes separate concentric lobes composable.
 float chord(vec2 p,vec2 ray,float a,vec2 interval,float radius){
  float r2=radius*radius;
  float c=dot(p,p)-r2;
  if(c>=0.)return 0.;
  float b=dot(p,ray);
  float root=sqrt(max(0.,b*b-a*c));
  float lo=max(interval.x,(-b-root)/a);
  float hi=min(interval.y,(-b+root)/a);
  float halfSpan=max(0.,.5*(hi-lo));
  vec2 center=p+.5*(lo+hi)*ray;
  float u=1.-dot(center,center)/r2;
  float v=-2.*halfSpan*dot(center,ray)/r2;
  float w=-a*halfSpan*halfSpan/r2;
  float path=2.*halfSpan*(u*u+(v*v+2.*u*w)/3.+w*w*.2);
  return 1.-exp2(-1.07*max(0.,path)/radius);
 }
 void main(){
  float t=air.x;
  vec3 delta=exitPoint-nearEye;
  float farT=max(length(delta),.0001);
  vec3 d=delta/farT;
  float height=31.35*smoothstep(.08,.95,air.z);
  float cap=clamp(nearEye.y,0.,height);
  float entry=clamp((cap-nearEye.y)/(abs(d.y)>.000001?d.y:1.),0.,farT);
  // Attenuate the near-eye portion if the visitor walks into the shaft.
  // This finite integration start prevents a frame-filling flash on axis.
  float comfort=1.-smoothstep(.28,2.36,length(nearEye.xz));
  entry=min(farT,max(entry,comfort*.91));
  float a=max(1e-9,dot(d.xz,d.xz));
  float closest=clamp(-dot(nearEye.xz,d.xz)/a,entry,farT);
  vec3 site=nearEye+d*closest;
  vec2 ab=vec2(entry,farT)-closest;
  float axial=1.-smoothstep(.001,.23,a);
  float y=site.y-1.325+d.y*axial*min(5.,.5*(farT-closest));
  float radius=length(site.xz);
  float outer=mix(1.53,2.59,air.w);
  float corona=chord(site.xz,d.xz,a,ab,outer);
  float veil=chord(site.xz,d.xz,a,ab,1.135);
  float beam=chord(site.xz,d.xz,a,ab,.644);
  float core=chord(site.xz,d.xz,a,ab,.091);
  // The rarefied region is fixed in the room, immediately behind the
  // soloist at the front camera. The opaque set and Gaussian pass occlude it.
  vec2 plane=vec2(site.x+.38*site.z,site.z-.25*site.x);
  vec3 wind=mist(plane*.311+vec2(.019*y-.039*t,.083*y-.019*t));
  vec3 strands=mist(plane*vec2(1.51,.97)+wind.xy*.117+vec2(.014*y,.074*y-.037*t));
  float forward=smoothstep(.52,.946,-d.z);
  float quiet=smoothstep(.013,2.48,abs(y-2.43+.35*wind.r));
  quiet=mix(.43+.57*quiet,quiet,forward);
  float high=1.-smoothstep(15.,30.,y);
  float focus=1.-smoothstep(.8,5.4,y);
  float density=.86+.51*wind.y+.32*strands.b;
  float column=.0082+.9918*quiet*quiet;
  float cool=.56+.44*focus;
  vec3 green=vec3(.081,1.,.612);
  vec3 ice=vec3(.664,1.,1.);
  vec3 c=vec3(.011,.051,.056)*corona*(.76+.97*density)*(.21+.79*quiet);
  c+=vec3(.017,.192,.168)*veil*density*(.052+.948*quiet);
  c+=green*beam*column*cool*(.81+.62*density);
  c+=ice*core*column*(3.54+1.61*focus);
  // Vertical shafts of pearl light on the scalloped edges of the core.
  float stripe=bell((radius-.39-.074*wind.x)*43.);
  float ribbon=bell((radius-.816+.16*wind.b)*27.);
  float erosion=bell((plane.x+.082*wind.r+.21)*49.)+bell((plane.x+.11*wind.b-.28)*31.);
  c+=ice*erosion*veil*column*.64;
  c+=vec3(.071,.42,.61)*ribbon*corona*max(.23,quiet)*max(.0,density-.83);
  c+=mix(green,ice,.39)*stripe*veil*column*(.64+.92*strands.r);
  c+=green*ribbon*corona*quiet*(.089+.29*max(.0,strands.b));
  float bottom=bell(site.y*.83);
  c+=vec3(.105,.35,.34)*bottom*corona*max(.05,density);
  c*=air.y*high*(1.-comfort*.54);
  c*=1.-smoothstep(height*.81,height+.001,site.y);
  float coverage=smoothstep(.09,.32,air.z)*smoothstep(.0,.58,farT-entry);
  gl_FragColor=vec4(lightColor(c),coverage);
 }`;

const fogVertex=`
 uniform mat4 stageInverse;
 varying vec3 eye,farPoint;
 void main(){
  eye=(stageInverse*vec4(cameraPosition,1.)).xyz;
  farPoint=position;
  gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);
 }`;
const fogFragment=atmosphere+`
 varying vec3 eye,farPoint;
 // The two density strata occupy a bounded volume under the floating floor.
 // Sampling at physically separate depths gives the mist binocular parallax.
 vec3 stratum(vec3 p,float altitude,float spread){
  float t=air.x;
  vec2 uv=p.xz*.048+vec2(.17,.09)*p.y*.22;
  vec3 low=mist(uv+vec2(.006,-.002)*t);
  vec3 v=mist(uv*2.31+low.rg*.15+vec2(.002,-.011)*t);
  float fold=p.y-altitude+low.r*3.4+v.r*1.21;
  float bank=bell(fold/spread);
  float wet=smoothstep(-.63,.57,low.g+.49*v.g);
  float dist=length(p.xz-vec2(0.,-7.15));
  vec3 cool=mix(vec3(.004,.012,.027),vec3(.001,.027,.037),wet);
  vec3 scatter=cool*(.18+.91*bank)*(.27+wet);
  scatter+=vec3(.004,.071,.064)*bell(dist*.21)*bank*(.37+wet);
  return scatter*(1.-smoothstep(16.,25.,length(p.xz)))*(1.-smoothstep(-4.1,-.87,p.y));
 }
 void main(){
  vec3 delta=farPoint-eye;
  float farT=max(.001,length(delta));
  vec3 d=delta/farT;
  float cap=clamp(eye.y,-25.,-.87);
  float start=(cap-eye.y)/(abs(d.y)>.000001?d.y:1.);
  float a=max(.000001,dot(d.xz,d.xz));
  float b=dot(eye.xz,d.xz),c=dot(eye.xz,eye.xz)-625.;
  float entry=clamp(max(start,(-b-sqrt(max(0.,b*b-a*c)))/a),0.,farT);
  vec3 from=eye+d*entry;
  float thick=farT-entry;
  vec3 haze=stratum(mix(from,farPoint,.22),-5.1,3.1);
  haze+=stratum(mix(from,farPoint,.56),-11.2,5.8)*.73;
  float opacity=(1.-exp2(-thick*.176))*smoothstep(.03,.78,air.z);
  gl_FragColor=vec4(lightColor(haze),opacity);
 }`;

const poolVertex=`
 varying vec2 uvPlane;
 void main(){
  uvPlane=position.xz-vec2(0.,-7.15);
  gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);
 }`;
const poolFragment=atmosphere+`
 varying vec2 uvPlane;
 void main(){
  float r=length(uvPlane);
  vec3 v=mist(uvPlane*.67+vec2(.037,-.049)*air.x);
  float arc=bell((r-.885+v.x*.017)*68.);
  float shear=bell((r-.932+v.y*.021)*54.)*.29;
  float edge=1.-smoothstep(.97,1.37,r);
  vec3 c=vec3(.046,.49,.37)*(arc+shear);
  c+=vec3(.095,.76,.62)*bell(r*1.69)*(.92+.53*v.z);
  c+=vec3(1.5,2.6,2.03)*bell(r*3.32);
  gl_FragColor=vec4(lightColor(c*air.y),edge*smoothstep(.08,.47,air.z));
 }`;

const moteVertex=`
 attribute vec4 seed;
 uniform vec4 air,viewport;
 varying vec3 tint;
 varying vec2 glint;
 void main(){
  float t=air.x;
  vec3 p=position;
  float phase=seed.z;
  float stream=seed.w;
  p.xz+=vec2(sin(.23*t+phase),cos(.26*t+phase*.62))*(.07+.19*stream);
  p.y+=.21*sin(.49*t+phase*2.);
  float dist=length(p.xz-vec2(0.,-7.15));
  float lux=exp2(-dist*1.45);
  vec4 mv=modelViewMatrix*vec4(p,1.);
  float depth=length(mv.xyz);
  gl_Position=projectionMatrix*mv;
  float size=seed.x*.5*viewport.w*projectionMatrix[1][1]/max(.35,-mv.z);
  gl_PointSize=clamp(size,1.86,12.);
  float spark=.67+.33*sin(t*.69+phase);
  float clear=smoothstep(.44,1.73,abs(p.x))+.18;
  float glow=seed.y*spark*(.22+1.26*lux)*clear;
  glow*=smoothstep(.74,1.83,depth)*smoothstep(.19,.94,air.z);
  glint=vec2(glow,smoothstep(5.,12.,size));
  tint=mix(vec3(.09,.52,.87),vec3(.43,1.,.79),fract(phase*.137));
 }`;
const moteFragment=atmosphere+`
 varying vec3 tint;
 varying vec2 glint;
 void main(){
  vec2 q=abs(gl_PointCoord*2.-1.);
  float d=dot(q,q);
  float point=exp2(-d*6.1);
  float spike=glint.y*.31*exp2(-22.*min(q.x,q.y));
  gl_FragColor=vec4(lightColor(tint*air.y),glint.x*(point+spike)*max(.0,1.-d));
 }`;

function dust(){
 const random=seeded();
 const pos=[],seed=[];
 for(let i=0;i<832;i++){
  const lit=i%3===0;
  const theta=random()*Math.PI*2;
  const radius=lit?.69+random()*1.69:2.48+random()*10.9;
  const x=radius*Math.sin(theta),z=radius*Math.cos(theta)+(lit?AXIS_Z:0);
  const y=lit?-.99+random()*14.2:-7.29+random()*17;
  const size=random()**3;
  pos.push(x,y,z);
  seed.push(.016+.058*size,.31+.97*size,random()*21,lit?0:1);
 }
 const geometry=new T.BufferGeometry();
 geometry.setAttribute('position',new T.Float32BufferAttribute(pos,3));
 geometry.setAttribute('seed',new T.Float32BufferAttribute(seed,4));
 return geometry;
}

// A viewer inside the bounding sphere can still be looking wholly above
// the fog well. Reject only when one eye-frustum plane excludes the whole
// cylinder, including both end caps. Keep both density strata on any hit.
function fogVisibility(well){
 const root=new T.Matrix4(),localView=new T.Matrix4(),clip=new T.Matrix4(),frustum=new T.Frustum();
 let enabled=false;
 return {
  update(active,matrix){
   enabled=active;
   if(active)root.fromArray(matrix);
  },
  eye(view){
   well.visible=enabled;
   if(!enabled)return;
   localView.fromArray(view.viewMatrix).multiply(root);
   clip.fromArray(view.projection).multiply(localView);
   frustum.setFromProjectionMatrix(clip);
   for(const plane of frustum.planes){
    const {x,y,z}=plane.normal;
    const support=25*Math.hypot(x,z)+y*(y>=0?-.87:-25);
    if(support+plane.constant<-.001){well.visible=false;break;}
   }
  }
 };
}

export function createAbyssLight(back,uniforms,classicOpt=false){
 const group=new T.Group();
 group.name='Aurora sanctuary illumination';
 group.visible=false;back.add(group);
 const air=new T.Vector4();
 const shared={gain:uniforms.gain,viewport:uniforms.viewport,stageInverse:uniforms.stageInverse,
  air:{value:air},frost:{value:frost()}};
 function add(name,geometry,vertexShader,fragmentShader,order,side=T.BackSide,points=false){
  const material=new T.ShaderMaterial({uniforms:shared,vertexShader,fragmentShader,side,...additive});
  const item=points?new T.Points(geometry,material):new T.Mesh(geometry,material);
  item.name=name;item.frustumCulled=false;item.renderOrder=order;
  group.add(item);
  return item;
 }
 const cavity=new T.CylinderGeometry(25,25,24.13,48).translate(0,-12.935,0);
 const well=add('Sunken fog',cavity,fogVertex,fogFragment,-968);
 const visibility=classicOpt?fogVisibility(well):null;
 const inlet=new T.CircleGeometry(1.385,72).rotateX(-Math.PI/2).translate(0,ALTAR+.012,AXIS_Z);
 add('Gathering frost',inlet,poolVertex,poolFragment,-966,T.FrontSide);
 const tube=new T.CylinderGeometry(1,1,TOP-ALTAR,40).translate(0,(TOP-ALTAR)*.5,0);
 const shaft=add('Abyssal skylight',tube,shaftVertex,shaftFragment,-964);
 const flecks=add('Suspended ice',dust(),moteVertex,moteFragment,-962,T.FrontSide,true);
 return {
  eye:visibility?.eye,
  update(state,scene){
   const reveal=T.MathUtils.clamp(state.reveal,0,1);
   group.visible=reveal>.032;
   if(!group.visible){visibility?.update(false);return;}
   const lite=state.quality==='lite',still=scene.intro?.reducedMotion;
   const tight=lite||state.effects?.beams===false;
   const bands=uniforms.music.value;
   const frozen=scene.evaluated?.tide&&scene.clock.time>=scene.line.freezeAtSec&&scene.evaluated.tide.bubbleAge<=.42;
   const energy=still||frozen?1:.927+.084*bands.x+.06*bands.w+.23*(state.pulse??0);
   air.set(still?0:uniforms.clock.value,energy,reveal,tight?0:1);
   shaft.visible=reveal>.09;
   well.visible=!tight;
   visibility?.update(!tight,scene.stageRoot.matrix);
   flecks.geometry.setDrawRange(0,lite?304:832);
  }
 };
}
