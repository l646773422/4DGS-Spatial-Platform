import * as T from '../../../vendor/three/build/three.module.min.js';
import {additive} from './lens.js';
import {lampHousing,lampPanes,driftingGold} from './pavilion-lamps-geometry.js';
import {pavilionBreeze} from './pavilion-life.js';

// Flame centres in stage metres, shared by the physical lamps and the
// specular projection on the lake. Keep the second pair low, beyond the
// stone plinth's silhouette as seen from the main camera.
export const PAVILION_LAMPS=Object.freeze([
 [-1.38,.72,-2.39],[1.43,1.23,-2.39],
 [-4.61,.43,-4.17],[4.56,.36,-4.06],
 [-5.51,1.79,-7.82],[5.43,1.61,-7.82],
 [-3.96,.82,1.56],[3.83,.71,1.14]
].map(Object.freeze));

export function pavilionLampY(i,time){
 return PAVILION_LAMPS[i][1]+.055*Math.sin(time*.59+2.39*i)+.015*Math.sin(time*.97+i*1.21);
}


// The two inner lamps frame the principal's full travelling range. The
// additional sixteen start below the lake, joining the original eight.
const festival=PAVILION_LAMPS.map(p=>[...p]);
festival[0]=[-2.13,1.04,-2.68];festival[1]=[2.16,1.21,-2.84];
for(let i=0;i<16;i++){
 const sign=i%2?1:-1,k=i>>1;
 festival.push([sign*(3.45+(k*1.67)%5.27),-.91,-3.1-(k*2.05+i*.89)%6.56]);
}
export function lampSites(v2){return v2?festival:PAVILION_LAMPS;}
export function festivalY(i,t,reduced){
 const x=Math.max(0,t-18-i%5*.19);
 const rise=Math.min(1,x/1.25);
 const lift=(.15+.039*((i*11)%9))*x+(i>=8?1.31*rise*rise*(3.-2.*rise):0);
 const base=festival[i][1];
 return base+lift*(reduced?.54:1)+(reduced?0:.051*Math.sin(t*.65+2.39*i));
}
export function lampAccent(i,state){
  const light=state.lamp?.[(i<4?0:2)+i%2]??0;
  return light*(i<2?1:i<4?.73:1);
}
export function lampHeight(i,state,time,still){
 return festivalY(i,state.festivalTime??time,still)+(still?0:.092)*lampAccent(i,state);
}

// Rotate about the top eyelet. The glass, flame, haze and reflection all use
// the translated centre, so the eyelet stays fixed while the base swings.
export function lampPose(center,i,state,scene,t,extended,tilt){
 const [x,,z]=lampSites(extended)[i],still=scene.intro?.reducedMotion;
 const y=extended?lampHeight(i,state,scene.clock.time,still):pavilionLampY(i,t);
 const wind=still?0:pavilionBreeze(t-.18*x+.13*z);
 const pitch=still?0:-.045*wind+.031*Math.sin(1.27*t+i*1.32);
 const roll=still?0:.096*wind+.032*Math.sin(1.51*t+i*2.21);
 const sx=Math.sin(pitch),cx=Math.cos(pitch),sz=Math.sin(roll),cz=Math.cos(roll);
 tilt?.set(sx,cx,sz,cz);
 center.set(x+.351*sz*cx,y+.351*(1-cx*cz),z-.351*sx);
}
const lampVertex=`
 uniform float clock;
 uniform vec3 wick[8];
 uniform vec4 tilt[24];
 uniform float trailingWind[24];
 uniform float accent[24];
 varying float reply;
 attribute float part;
 varying vec3 objectPoint,normV,rounded,eye;
 varying vec2 panel;
 varying float kind,candle;
 vec3 swing(vec3 p,vec4 a){
  p.yz=mat2(a.y,a.x,-a.x,a.y)*p.yz;
  p.xy=mat2(a.w,a.z,-a.z,a.w)*p.xy;
  return p;
 }
 void main(){
  reply=accent[gl_InstanceID];
  float i=float(gl_InstanceID),phase=clock*.88+2.63*i;
  float a=.405+i*.887+.21*sin(clock*.32+i);
  mat2 orbit=mat2(cos(a),-sin(a),sin(a),cos(a));
  vec3 q=position;
  vec4 angle=tilt[gl_InstanceID];
  float drop=max(0.,-q.y-.249);
  if(abs(part-3.)<.1){
   float tip=smoothstep(-.064,.076,q.y);
   q.x+=tip*(.011*sin(phase*3.3)+.007*cos(phase*1.45)+.005*sin(9.2*clock+i));
   q.y+=tip*(.011*cos(phase*4.15)-.004*sin(phase*6.));
  }
  candle=.93+.049*cos(phase*3.3)+.021*sin(phase*6.);
  objectPoint=q;panel=uv;kind=part;
  vec3 n=normal;
  q.xz=orbit*q.xz;
  n.xz=orbit*n.xz;
  normV=normalMatrix*swing(n,angle);
  // The blown panes have an arched shoulder, while the ribs, cap and
  // foot retain their crisp hammered planes.
  rounded=normalMatrix*swing(vec3(q.x,.29*q.y,q.z),angle);
  q=swing(q,angle);
  float lag=clock*1.43-.81-3.1*drop+i*1.91;
  q.xz+=drop*drop*(vec2(.31*sin(lag),.22*cos(lag*1.23))+trailingWind[gl_InstanceID]*vec2(.49,.22));
  vec4 mv=modelViewMatrix*vec4(wick[gl_InstanceID]+q,1.);
  eye=-mv.xyz;
  gl_Position=projectionMatrix*mv;
 }`;
const surface=`
 uniform float clock,gain,show;
 varying float reply;
 uniform vec4 music;
 varying vec3 objectPoint,normV,rounded,eye;
 varying vec2 panel;
 varying float kind,candle;
 const vec3 fire=vec3(1.,.368,.063);
 const vec3 moon=vec3(.29,.42,.59);
 const vec3 brass=vec3(.86,.485,.178);
 const float tau=6.2831853;
 float ink(float distanceToLine,float thickness){
  float px=max(.00001,fwidth(distanceToLine));
  return (1.-smoothstep(thickness,thickness+px,abs(distanceToLine)))*min(1.,thickness*1.8/px);
 }
 float peak(float d,float s){d/=s;return exp2(-d*d);}
 void main(){
  vec3 v=normalize(eye),n=normalize(normV);
  #ifdef GLASS
   n=normalize(mix(n,normalize(rounded),.71));
  #endif
  float f=clamp(dot(n,v),.0,1.),rim=pow(1.-f,3.);
  vec3 r=reflect(-v,n),p=objectPoint;
  float a=atan(p.x,p.z+1.e-6);
  float warm=dot(n,normalize(vec3(.42,.1,.7)))*.5+.5;
  float cool=dot(n,normalize(vec3(-.82,.67,.17)))*.5+.5;
  float top=peak(r.y-.68,.14);
  float stripe=peak(r.x+.33-.13*r.z,.085);
  float leak=1.-smoothstep(.16,.24,abs(p.y));
  vec3 c;
  float alpha=1.;
  #ifdef GLASS
   // Eight thin translucent panes. At oblique angles the moonlight
   // reflection replaces the view of the physical wick inside.
   vec2 u=panel-.5;
   float border=min(panel.x,1.-panel.x);
   float hour=abs(u.y);
   float centre=exp2(-u.y*u.y*15.);
   float shadow=.71+.29*smoothstep(.0,.24,border);
   float flameCore=peak(u.y+.026,.187)*pow(f,3.67);
   float light=(.072+.37*centre+.82*flameCore)*shadow*candle;
   light*=.96+.063*music.x+.017*music.y;
   // The amber veil thins towards the silhouette, catching long, cool
   // reflections of the horizon along either side of the polished glass.
   float reflectLine=peak(f-.393-.067*u.y,.036)+.64*peak(f-.469-.067*u.y,.009);
   float roll=sin(64.*a+14.*p.y+sin(27.*p.y));
   float skyline=peak(r.y-.41+.05*roll,.06);
   c=light*vec3(1.14,.318,.043)+vec3(.092,.012,.002);
   c+=flameCore*vec3(.28,.256,.075);
   c+=moon*(.31*rim+.054*top+.063*stripe+.41*reflectLine+.074*skyline);
   c+=brass*(stripe*.061+rim*.081+.102*roll*reflectLine);
   // Gilded lattice and a lotus design cut into the corner foil.
   float d=min(border*.34,.5-hour);
   float bars=.64*ink(d-.021,.003)+.49*ink(d-.033,.00125);
   float arch=hour-(.326-.123*abs(sin(u.x*3.141593)));
   float arc=ink(arch,.004)+.65*ink(arch-.036,.0022);
   float curve=length(vec2(u.x*.345,hour-.316));
   float jewel=ink(curve-.043,.003)+ink(curve-.019,.008);
   float opening=1.-smoothstep(.123,.14,abs(u.x));
   float petal=abs(u.x)*.342-abs(.032*sin((hour-.185)*24.));
   float buds=ink(petal,.003)*smoothstep(.175,.193,hour)*(1.-smoothstep(.287,.309,hour));
   float vein=ink(u.x,.006)*(1.-smoothstep(.02,.045,abs(hour-.22)));
   float fret=clamp(bars+.91*arc+opening*(jewel+buds+vein),0.,1.);
   float rib=1.-smoothstep(.006,.02,border);
   c=mix(c,vec3(.052,.014,.004)+brass*.16*stripe,max(fret*.91,rib));
   c+=brass*ink(d-.016,.001)*.18;
   alpha=clamp(.56+.37*hour+.39*rim+.31*fret+.17*rib,.43,.96);
  #else
   float under=.4+.6*max(0.,n.y);
   float burn=.7*leak+.31*warm+.14*music.x;
   float brushed=sin(310.*p.y+7.*a)*.037;
   float radius=length(p.xz);
   float wave=peak(sin(5.*r.x+4.*r.y-2.*r.z)+.29,.26);
   float azimuth=a*8./tau;
   float seam=abs(fract(azimuth+.5)-.5);
   vec3 glint=brass*(.017+.069*warm+.37*top+.78*stripe+.26*rim+.33*wave);
   glint+=moon*(.016+.13*cool*cool*cool)*under;
   glint+=fire*(.007+.039*burn)*candle;
   if(kind<.5){
    c=glint*(1.+brushed);
    float channel=ink(abs(p.y)-.208,.00135);
    c*=1.-.51*channel;
    if(abs(p.y)<.192&&radius>.132){
     c*=.68+.81*peak(seam,.014);
     c+=fire*.4*ink(seam-.046,.005);
    }
   }
   else if(kind<1.5)c=glint*.21+vec3(.046,.014,.004)*under;
   else if(kind<2.5){
    float ribs=peak(seam,.064);
    float tiles=ink(fract(radius*52.)-.5,.044);
    float eaves=ink(radius-.173,.0018);
    float curl=ink(seam-.22-.11*sin(67.*radius),.0069);
    c=vec3(.002,.007,.011)*under+moon*(.012*cool+.095*rim+.078*stripe+.061*ribs)*under;
    c*=1.-.36*tiles;
    c+=brass*(.147*eaves+.27*ink(seam,.009)+.066*curl);
    c+=fire*.036*leak;
   }else if(kind<3.5){
    float core=peak(p.y+.041,.053)*(.35+.65*f);
    c=mix(vec3(1.47,.296,.017),vec3(3.35,1.84,.52),core)*candle*(.94+.12*music.x);
   }else if(kind<4.5){
    float silk=.63+.27*sin(21.*a+28.*p.y)+.12*cos(43.*a+11.*p.y);
    c=vec3(.18,.018,.006)*(.3+.73*warm+rim*.45)*silk+glint*.043;
   }else{
    c=vec3(.007,.062,.056)*(.17+.76*cool)+moon*(.46*stripe+.107*top+.19*rim);
    c+=vec3(.009,.14,.092)*peak(f-.67,.12);
   }
  #endif
  gl_FragColor=vec4(c*gain*(1.+reply),alpha*show);
  #include <colorspace_fragment>
 }`;

const hazeVertex=`
 uniform float hazeExtent,accent[24];
 varying float reply;
 uniform vec3 wick[8];
 varying vec2 coord;
 void main(){
  reply=accent[gl_InstanceID];
  coord=uv*2.-1.;
  vec4 p=modelViewMatrix*vec4(wick[gl_InstanceID],1.);
  p.xy+=position.xy*hazeExtent*(1.+reply*.32);
  gl_Position=projectionMatrix*p;
 }`;
const hazeFragment=`
 varying float reply;
 uniform float show,gain;
 uniform vec4 music;
 varying vec2 coord;
 void main(){
  float rr=dot(coord,coord);
  float a=(.24*exp2(-rr*5.7)+.24*exp2(-rr*14.))*(1.-smoothstep(.34,1.,rr));
  a*=.087+.913*smoothstep(.026,.113,rr);
  gl_FragColor=vec4(vec3(.74,.254,.046)*gain,a*show*(.91+.09*music.x+reply*.64));
  #include <colorspace_fragment>
 }`;

const petalVertex=`
 uniform float clock;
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
  center.x+=.24*sin(2.7*phase+sway);
  center.y+=.14*sin(.87*sway);
  float clear=smoothstep(.12,.255,abs(center.x)/max(.36,4.2-center.z));
  vec3 fromMain=center-vec3(.0,1.6,4.2);
  float moon=smoothstep(.089,.139,length(normalize(fromMain)-normalize(vec3(-.177,.083,-1.))));
  float foreground=smoothstep(1.8,3.7,length(fromMain));
  float interior=smoothstep(1.72,2.69,length(center.xz));
  weight=smoothstep(.0,.18,phase)*(1.-smoothstep(.86,1.,phase))*clear*moon*interior*foreground;
  float size=(.043+.073*seed.z)*(.25+.75*weight);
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

export function createPavilionLamps(back,uniforms){
 const root=new T.Group();
 root.name='Gilded offering lamps';root.visible=false;back.add(root);
 const extended=!!uniforms.shortForm;
 const wick=lampSites(extended).map(p=>new T.Vector3(...p));
 const tilt=Array.from({length:24},()=>new T.Vector4());
 const trailingWind=new Float32Array(24);
 const accent=new Float32Array(24);
 const shared={accent:{value:accent},clock:uniforms.clock,music:uniforms.music,gain:uniforms.gain,
  wick:{value:wick},tilt:{value:tilt},trailingWind:{value:trailingWind},show:{value:0},hazeExtent:{value:1}};
 const count=wick.length;
 function batch(name,g,vertexShader,fragmentShader,order,options={}){
  g.instanceCount=count;
  if(extended)vertexShader=vertexShader.replace('wick[8]','wick[24]');
  const mat=new T.ShaderMaterial({vertexShader,fragmentShader,uniforms:shared,
   transparent:true,toneMapped:false,...options});
  mat.forceSinglePass=true;
  const mesh=new T.Mesh(g,mat);
  mesh.name=name;mesh.renderOrder=order;mesh.frustumCulled=false;
  root.add(mesh);return mesh;
 }
 batch('Gilt ribs and silk',lampHousing(),lampVertex,surface,18);
 batch('Honey glass',lampPanes(),lampVertex,surface,19,{defines:{GLASS:1},depthWrite:false});
 const quad=new T.PlaneGeometry(1.18,1.23);
 const halo=new T.InstancedBufferGeometry();
 halo.index=quad.index;halo.attributes=quad.attributes;
 batch('Amber haze',halo,hazeVertex,hazeFragment,20,additive);
 const petals=batch('Gold petals',driftingGold(128),petalVertex,petalFragment,21,{side:T.DoubleSide,depthWrite:false});
 return {
  update(state,scene,blend){
   const t=uniforms.clock.value;
   shared.show.value=T.MathUtils.smoothstep(state.reveal,.03,.94);
   root.visible=shared.show.value>.001;
   if(!root.visible)return;
   for(let i=0;i<count;i++){
    lampPose(wick[i],i,state,scene,t,extended,tilt[i]);
    trailingWind[i]=scene.intro?.reducedMotion?0:pavilionBreeze(t-.31-.18*wick[i].x+.13*wick[i].z);
    accent[i]=lampAccent(i,state);
   }
   if(extended)for(const obj of root.children)if(obj!==petals)obj.geometry.instanceCount=(state.festivalTime??scene.clock.time)<18?8:count;
   shared.hazeExtent.value=state.effects?.beams===false ? .70 : 1;
   const density=scene.evaluated?.effects['particle-swarm']?.density;
   petals.geometry.instanceCount=Math.round((state.quality==='lite'?80:128)*Math.min(1,density??1));
   petals.visible=petals.geometry.instanceCount>0&&(!scene.evaluated||scene.evaluated.effects['particle-swarm']?.intensity>0);
  }
 };
}
