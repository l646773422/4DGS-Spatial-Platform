import * as T from '../../../vendor/three/build/three.module.min.js';
import {additive} from './lens.js';
import {lampHousing,lampPanes,driftingGold} from './pavilion-lamps-geometry.js';
import {pavilionBreeze} from './pavilion-life.js';

// Match the cantilevers and eave hooks in build_celestial_pavilion.py.
// Stable ordering lets the two shores light from near to far.
export const PAVILION_LAMPS=Object.freeze([
 [2.17,.94,-1.58],[4.68,1.74,0],[4.68,1.74,-2.4],[4.68,1.74,-4.8],
 [5.72,2.06,-6.08],[4,2.06,-7.8],[4.68,1.74,-10.8],[4.68,1.74,-13.2],[4.68,1.74,-15.6]
].flatMap(([x,y,z])=>[[-x,y,z],[x,y,z]]).map(Object.freeze));
const count=PAVILION_LAMPS.length;

export function lampLevel(i,state){
 const v=state.theatreCues?.[1]??1;
 const start=.66*Math.floor(i/2)/(count/2-1)+.026*(i%2);
 return T.MathUtils.smoothstep(v,start,start+.314);
}

// A short pendulum pivots about the metal socket. Its reflected wick and
// rendered housing use the very same transform and the same lamp dimmer.
export function lampField(uniforms){
 const positions=PAVILION_LAMPS.map(p=>new T.Vector3(...p));
 // Walk up one shore, cross the far end and return along the other.
 const order=PAVILION_LAMPS.map((_,i)=>i%2?(i+1)/2:(count-i/2)%count);
 const levels=new Float32Array(count);
 const tilt=Array.from({length:count},()=>new T.Vector4(0,1,0,1));
 const trailingWind=new Float32Array(count);
 return {
  wick:{value:positions},dimmer:{value:levels},tilt:{value:tilt},trailingWind:{value:trailingWind},
  update(state,still=false){
   const t=uniforms.clock.value,ritual=uniforms.uRitual?.value;
   for(let i=0;i<count;i++){
    const [x,y,z]=PAVILION_LAMPS[i];
    const wind=still?0:pavilionBreeze(t-.18*x+.13*z);
    const pitch=still?0:-.032*wind+.022*Math.sin(1.27*t+i*1.32);
    const roll=still?0:.068*wind+.024*Math.sin(1.51*t+i*2.21);
    const sx=Math.sin(pitch),cx=Math.cos(pitch),sz=Math.sin(roll),cz=Math.cos(roll);
    tilt[i].set(sx,cx,sz,cz);
    positions[i].set(x+.267*sz*cx,y+.267*(1-cx*cz),z-.267*sx);
    trailingWind[i]=still?0:pavilionBreeze(t-.31-.18*x+.13*z);
    const level=lampLevel(i,state);
    if(!still&&ritual?.x>0){
     const age=ritual.y*(count+2)-order[i];
     const lit=T.MathUtils.smoothstep(age,-1.32,.45);
     const crest=1-T.MathUtils.smoothstep(Math.abs(age-.42),0,2.1);
     levels[i]=level*(1+ritual.x*(.67*crest-.84*(1-lit)));
    }else levels[i]=level;
   }
  }
 };
}

const lampVertex=`
 uniform float clock;
 uniform vec3 wick[${count}];
 uniform float dimmer[${count}];
 uniform vec4 tilt[${count}];
 uniform float trailingWind[${count}];
 attribute float part;
 varying vec3 objectPoint,normV,eye;
 varying vec2 panel;
 varying float kind,candle;
 vec3 swing(vec3 p,vec4 a){
  p.yz=mat2(a.y,a.x,-a.x,a.y)*p.yz;
  p.xy=mat2(a.w,a.z,-a.z,a.w)*p.xy;
  return p;
 }
 void main(){
  int id=gl_InstanceID;
  float i=float(id),phase=clock*.88+i*2.63;
  float a=.405+i*.887+.07*sin(clock*.32+i);
  mat2 orbit=mat2(cos(a),-sin(a),sin(a),cos(a));
  vec3 q=position,n=normal;
  vec4 angle=tilt[id];
  float drop=max(0.,-q.y-.249);
  objectPoint=q;panel=uv;kind=part;
  candle=dimmer[id]*(.957+.029*cos(phase*3.3)+.014*sin(phase*6.));
  q.xz=orbit*q.xz;n.xz=orbit*n.xz;
  normV=normalMatrix*swing(n,angle);
  q=swing(q,angle);
  float lag=clock*1.43-.81-3.1*drop+i*1.91;
  q.xz+=drop*drop*(vec2(.31*sin(lag),.22*cos(lag*1.23))+trailingWind[id]*vec2(.45,.20));
  vec4 mv=modelViewMatrix*vec4(wick[id]+.76*q,1.);
  eye=-mv.xyz;
  gl_Position=projectionMatrix*mv;
 }`;
const surface=`
 uniform float gain,show;
 varying vec3 objectPoint,normV,eye;
 varying vec2 panel;
 varying float kind,candle;
 float peak(float d,float s){d/=s;return exp2(-d*d);}
 void main(){
  vec3 v=normalize(eye),n=normalize(normV),p=objectPoint;
  float rim=pow(1.-clamp(dot(n,v),.0,1.),3.);
  vec3 r=reflect(-v,n);
  float stripe=peak(r.x+.33-.13*r.z,.13);
  float top=peak(r.y-.68,.19);
  vec3 c;
  #ifdef PAPER
   vec2 u=panel-.5;
   float border=min(panel.x,1.-panel.x);
   float silk=.64+.36*smoothstep(.0,.28,border);
   float crest=abs(u.y)+.037*cos(6.283*u.x);
   float fret=.38*peak(crest-.344,.012)+.32*peak(crest-.315,.006);
   float ribs=.185*peak(sin(38.*u.y),.325);
   float fiber=.04*sin(633.*u.y+2.*sin(58.*u.x))+.025*sin(187.*u.x);
   float veil=(1.-fret-ribs+fiber)*silk;
   float wax=peak(u.y+.057,.218)*(1.-.69*rim);
   c=mix(vec3(.34,.051,.009),vec3(1.38,.481,.091),wax);
   c+=vec3(.76,.57,.22)*peak(u.y+.074,.146)*(1.-rim);
   c*=veil*(1.-.51*smoothstep(.34,.5,abs(u.y)));
   c+=vec3(.11,.041,.011)*stripe;
  #else
   float warm=.45+.55*max(0.,dot(n,normalize(vec3(.46,.1,.86))));
   vec3 brass=vec3(.91,.45,.12)*(.085*warm+.31*top+.41*stripe+.16*rim);
   brass+=vec3(.057,.081,.118)*max(n.y,0.);
   if(kind<.5)c=brass;
   else if(kind<1.5)c=brass*.24+vec3(.047,.013,.004);
   else if(kind<2.5)c=vec3(.007,.014,.019)+brass*.17+vec3(.015,.031,.051)*(rim+top);
   else if(kind<4.5)c=vec3(.27,.023,.005)*warm*(.74+.26*sin(21.*p.x+18.*p.y))+brass*.09;
   else c=vec3(.009,.082,.074)*warm+vec3(.28,.49,.43)*stripe;
  #endif
  gl_FragColor=vec4(c*gain*candle,show);
  #include <colorspace_fragment>
 }`;

const hazeVertex=`
 uniform float hazeExtent;
 uniform float dimmer[${count}];
 uniform vec3 wick[${count}];
 varying vec2 coord;
 varying float power;
 void main(){
  power=dimmer[gl_InstanceID];
  coord=uv*2.-1.;
  vec4 p=modelViewMatrix*vec4(wick[gl_InstanceID],1.);
  p.xy+=position.xy*hazeExtent;
  gl_Position=projectionMatrix*p;
 }`;
const hazeFragment=`
 varying float power;
 uniform float show,gain;
 varying vec2 coord;
 void main(){
  float rr=dot(coord,coord);
  float a=(.082*exp2(-rr*6.)+.19*exp2(-rr*32.))*(1.-smoothstep(.43,1.,rr));
  gl_FragColor=vec4(vec3(1.,.36,.061)*gain,a*show*power);
  #include <colorspace_fragment>
 }`;

const petalVertex=`
 uniform float clock,breeze;
 attribute vec4 seed;
 varying vec3 nV,eye;
 varying float weight,tint,turn;
 varying vec2 vein;
 mat2 rot(float t){float c=cos(t),s=sin(t);return mat2(c,-s,s,c);}
 void main(){
  float phase=fract(seed.y+clock*(.039+seed.z*.035));
  float a=6.283185*seed.x+clock*.035;
  float sway=clock*(.53+.25*seed.z)+seed.x*24.;
  float r=2.92+seed.w*4.16+.26*cos(sway);
  vec3 center=vec3(sin(a)*r,3.94-4.29*phase,cos(a)*r);
  center.x+=(.24+.19*breeze)*sin(2.7*phase+sway);
  center.y+=.14*sin(.87*sway)+breeze*(.12+.26*seed.z);
  float clear=smoothstep(.12,.255,abs(center.x)/max(.36,4.2-center.z));
  vec3 fromMain=center-vec3(.0,1.6,4.2);
  float moon=smoothstep(.089,.139,length(normalize(fromMain)-normalize(vec3(-.105,.169,-1.))));
  float foreground=smoothstep(1.8,3.7,length(fromMain));
  float interior=smoothstep(1.72,2.69,length(center.xz));
  weight=smoothstep(.0,.18,phase)*(1.-smoothstep(.86,1.,phase))*clear*moon*interior*foreground;
  float size=(.035+.048*seed.z)*(.25+.75*weight);
  mat2 pitch=rot(.68*sin(1.7*sway)+.6),yaw=rot(sway*1.28),roll=rot(a+phase*9.2);
  vec3 q=position*size,n=normal;
  q.yz=pitch*q.yz;n.yz=pitch*n.yz;
  q.xz=yaw*q.xz;n.xz=yaw*n.xz;
  q.xy=roll*q.xy;n.xy=roll*n.xy;
  vec4 mv=modelViewMatrix*vec4(q+center,1.);
  weight*=smoothstep(1.18,2.54,length(mv.xyz));
  nV=normalMatrix*n;eye=-mv.xyz;
  tint=seed.w;turn=sin(sway*2.);vein=position.xy;
  gl_Position=projectionMatrix*mv;
 }`;
const petalFragment=`
 uniform float gain,show;
 uniform vec4 music;
 varying vec3 nV,eye;
 varying float weight,tint,turn;
 varying vec2 vein;
 void main(){
  vec3 v=normalize(eye),n=normalize(nV);
  vec3 r=reflect(-v,n);
  float flash=pow(max(dot(r,normalize(vec3(-.62,.61,.21))),0.),6.);
  vec3 gold=mix(vec3(.68,.213,.026),vec3(1.,.701,.284),tint);
  float midrib=1.-smoothstep(.006,.041,abs(vein.x+.043*vein.y));
  float fold=smoothstep(-.04,.024,vein.x);
  vec3 c=gold*(.27+.146*turn+.23*fold+.18*midrib+.23*abs(dot(n,v))+flash*(.9+.31*music.y));
  c+=vec3(.2,.118,.038)*smoothstep(.19,.47,vein.y);
  gl_FragColor=vec4(c*gain,weight*show);
  #include <colorspace_fragment>
 }`;

export function createPavilionLamps(back,uniforms,field=lampField(uniforms)){
 const root=new T.Group();
 root.name='Gilded offering lamps';root.visible=false;back.add(root);
 const shared={dimmer:field.dimmer,tilt:field.tilt,trailingWind:field.trailingWind,clock:uniforms.clock,music:uniforms.music,gain:uniforms.gain,wick:field.wick,
  show:{value:0},hazeExtent:{value:1},breeze:{value:0}};
 function batch(name,g,vertexShader,fragmentShader,order,options={}){
  g.instanceCount=count;
  const mat=new T.ShaderMaterial({vertexShader,fragmentShader,uniforms:shared,
   transparent:true,toneMapped:false,...options});
  mat.forceSinglePass=true;
  const mesh=new T.Mesh(g,mat);
  mesh.name=name;mesh.renderOrder=order;mesh.frustumCulled=false;
  root.add(mesh);return mesh;
 }
 batch('Gilt ribs and silk',lampHousing(),lampVertex,surface,18);
 batch('Silk shades',lampPanes(),lampVertex,surface,19,{defines:{PAPER:1}});
 const quad=new T.PlaneGeometry(1.32,1.39);
 const halo=new T.InstancedBufferGeometry();
 halo.index=quad.index;halo.attributes=quad.attributes;
 batch('Amber haze',halo,hazeVertex,hazeFragment,20,additive);
 const petals=batch('Gold petals',driftingGold(128),petalVertex,petalFragment,21,{side:T.DoubleSide,depthWrite:false});
 return {
  update(state,scene){
   shared.show.value=T.MathUtils.smoothstep(state.reveal,.03,.94);
   root.visible=shared.show.value>.001;
   // The lake can still see the field while the wings fade away in MR.
   field.update(state,!!scene?.intro?.reducedMotion);
   if(!root.visible)return;
   shared.hazeExtent.value=state.effects?.beams===false ? .70 : 1;
   // These petals remain in the lite tier when the denser swarm is culled.
   shared.breeze.value=state.response??0;
   const density=scene.evaluated?.effects['particle-swarm']?.density;
   petals.geometry.instanceCount=Math.round((state.quality==='lite'?48:80)*Math.min(1,density??1));
   petals.visible=petals.geometry.instanceCount>0&&(state.theatreCues?.[2]??1)>.55&&
    (!scene.evaluated||scene.evaluated.effects['particle-swarm']?.intensity>0);
  }
 };
}
