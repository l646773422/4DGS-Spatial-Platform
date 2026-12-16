import * as T from '../../vendor/three/build/three.module.min.js';
import {lensGLSL,additive} from '../objects/stage/lens.js';
import {driftingGold} from '../objects/stage/pavilion-lamps-geometry.js';
import {createSign} from './sign.js';
import {smooth} from './score.js';

const night=`
 varying vec3 bearing;
 void main(){
  bearing=position;
  gl_Position=(projectionMatrix*vec4(mat3(modelViewMatrix)*position,1.)).xyww;
 }`;
const twilight=`
 varying vec3 bearing;
 uniform float score,alpha,intensity;
 uniform vec3 hue;
 float randomCell(vec3 cell){return fract(sin(dot(cell,vec3(149.55,26.88,81.7)))*4771.433);}
 void main(){
  vec3 d=normalize(bearing);
  vec3 ink=vec3(.00065,.00155,.0046);
  float t=score*.041;
  float band=d.y+.13*sin(3.*d.x+t)+.19;
  ink+=vec3(.003,.015,.036)*exp(-abs(band)*11.);
  vec3 cell=d*63.;
  float seed=randomCell(floor(cell));
  vec3 shift=vec3(seed,randomCell(floor(cell)+137.),randomCell(floor(cell)-13.));
  float sparkle=1.-smoothstep(.0,.152,length(fract(cell)-(.16+.68*shift)));
  float power=sparkle*step(.37,seed)*(.65+.35*sin(2.*score+19.*seed));
  ink+=mix(vec3(.33,.65,.98),hue,seed)*power;
  float filaments=0.;
  for(int i=0;i<5;i++){
   float q=float(i);
   float a=.09*q+t;
   float stratum=band+.064*sin((d.x+.34)*5.+a)+.06*q-.14;
   float x=abs(stratum);
   filaments+=exp(-x*237.)*.014+exp(-x*1390.)*.074;
  }
  ink+=hue*filaments*(.2+.8*abs(d.x));
  gl_FragColor=vec4(ink*intensity,alpha);
  #include <colorspace_fragment>
 }`;
const vertex=`
 varying vec2 st;
 varying vec3 n,eye;
 void main(){
  vec4 p=modelViewMatrix*vec4(position,1.);
  n=normalMatrix*normal;eye=-p.xyz;st=uv*2.-1.;
  gl_Position=projectionMatrix*p;
 }`;
const head=`
 varying vec2 st;
 varying vec3 n,eye;
 uniform float score,alpha;
 uniform vec3 hue;
`;
const finish=`
 #include <colorspace_fragment>
 }`;
const halo=head+lensGLSL+`
 void main(){
  if(insideLens())discard;
  float rr=dot(st,st);
  float a=exp(-rr*5.)*.26+exp(-rr*96.)*.27;
  a+=.49*exp(-abs(st.x)*294.-abs(st.y)*6.)+.53*exp(-abs(st.y)*251.-abs(st.x)*3.6);
  gl_FragColor=vec4(hue,a*alpha*(1.-smoothstep(.76,1.,rr)));
`+finish;
const amber=head+lensGLSL+`
 void main(){
  if(insideLens())discard;
  float side=abs(dot(normalize(n),normalize(eye)));
  vec3 light=mix(hue*.055,vec3(1.,.93,.64),pow(1.-side,3.));
  float sparkle=max(0.,dot(normalize(n),normalize(vec3(-.61,.44,.88))));
  gl_FragColor=vec4(light+hue*(.21+.34*side+pow(sparkle,5.)),alpha);
`+finish;
const leaf=head+lensGLSL+`
 void main(){
  if(insideLens())discard;
  float u=st.x+.12*st.y;
  float veins=exp(-abs(sin(26.*(st.y-.29*abs(u))))*7.);
  float line=exp(-abs(u)*46.);
  vec3 base=mix(vec3(1.,.69,.27),hue*vec3(.62,.22,.04),.48+.43*u);
  base*=.61+.28*abs(dot(normalize(n),normalize(eye)));
  base+=hue*(.065*veins+.56*line+.75*pow(abs(u),5.))+.018;
  base+=vec3(.31,.32,.11)*smoothstep(.5,.95,st.y);
  gl_FragColor=vec4(base,alpha);
`+finish;

// Edge-curled petal with a raised midrib, folded sides and a pointed base.
function silk(){
 const g=new T.PlaneGeometry(1,1,16,26),p=g.attributes.position;
 for(let i=0;i<p.count;i++){
  const x=p.getX(i)*2,t=p.getY(i)+.5;
  const w=Math.pow(Math.max(.000005,Math.sin(Math.PI*t)),.67)*(.28+.14*t);
  p.setXYZ(i,x*w+.14*t*t,t-.5-.046*Math.exp(-x*x*35)*t**9,
   .126*x*x+.08*Math.abs(x)+.194*t*t-.125*t+.061*x*Math.sin(5*t));
 }
 g.computeVertexNormals();return g;
}
function emblem(motif){
 switch(motif){
  case 'prism':return new T.OctahedronGeometry(.49,0).scale(.71,1.31,.76);
  case 'tide':return new T.SphereGeometry(.39,18,12).scale(.87,1.2,.87);
  case 'orbit':return new T.TorusGeometry(.37,.038,8,48);
  default:return silk();
 }
}

function scatter(motif){
 const gold=driftingGold(490);
 if(!motif)return gold;
 const shape=motif==='prism'?new T.OctahedronGeometry(.47):motif==='tide'?
  new T.IcosahedronGeometry(.22):new T.BoxGeometry(.062,.83,.06);
 gold.setIndex(shape.index);
 gold.setAttribute('position',shape.getAttribute('position'));
 gold.deleteAttribute('normal');
 return gold;
}

const petalsVertex=`
 attribute vec4 seed;
 uniform float travel,clearPath,climax,travelWidth,returnMoon,burst;
 uniform mat4 stageInverse;
 varying float glint;
 varying vec2 cell;
 varying vec3 positionV;
 mat2 rot(float a){float c=cos(a),s=sin(a);return mat2(c,-s,s,c);}
 void main(){
  float t=travel;
  float a=6.283185*seed.x+t*(.22+.28*seed.z);
  float radius=1.04+.99*seed.w;
  float cycle=fract(seed.y+t*(.09+.062*seed.x));
  vec3 at=vec3(sin(a)*radius,cycle*(1.92+seed.z*.76),cos(a)*radius);
  #ifdef PRISM
  at.xz*=1.+.42*cycle;
  at.y*=1.+.51*climax;
  #elif defined(TIDE)
  at.xz+=vec2(sin(t*.64+seed.z*6.),cos(t*.43+seed.x*6.))*.23;
  at.y*=1.41;
  #elif defined(ORBIT)
  at.y=.28+radius*.43+.49*sin(a*2.+seed.z*.77);
  #endif
  float crossPath=1.-smoothstep(.86,1.64,abs(at.x));
  // No stamp: keep particles beyond the performer's entire travelling envelope.
  at.x+=clearPath*sign(at.x)*crossPath*travelWidth;
  if(burst>0.){
   at.xz*=1.+.27*burst;
   at.y+=burst*(.13+.53*seed.z);
  }
  // Trace one crescent from the trailing sleeve to the edge of the actual sky disc.
  if(returnMoon>0.){
   float u=smoothstep(seed.x*.34,.63+.35*seed.x,returnMoon);
   float arc=u*3.141593;
   vec3 eye=(stageInverse*vec4(cameraPosition,1.)).xyz;
   vec3 lunar=eye+vec3(-.1737117,.081458,-.9814219)*8.;
   lunar.xy+=vec2(cos(2.2+seed.z*2.07),sin(2.2+seed.z*2.07))*.63;
   vec3 sleeve=vec3(-.42,.61,-.11)+.16*vec3(seed.y,seed.z,seed.w);
   vec3 path=mix(sleeve,lunar,u)+vec3(-1.46*sin(arc),1.13*sin(arc*1.27),0.);
   at=mix(at,path,smoothstep(.0,.18,returnMoon));
  }
  vec3 p=position;
  p.xy=rot(a+seed.w*8.+1.76*t)*p.xy;
  p.xz=rot(1.97*t+3.9*seed.y)*p.xz;
  vec4 board=modelViewMatrix*vec4(at+p*(.018+.059*seed.z),1.);
  positionV=board.xyz;
  glint=smoothstep(.01,.21,cycle)*(1.-smoothstep(.73,1.,cycle))*(.66+.24*cos(a*2.4+t));
  glint=mix(glint,.83,smoothstep(0.,.23,returnMoon));
  glint*=smoothstep(.74,1.33,length(board.xyz));
  cell=position.xy;
  gl_Position=projectionMatrix*board;
 }`;
const petalsFragment=lensGLSL+`
 uniform float intensity;
 uniform vec3 hue;
 varying float glint;
 varying vec2 cell;
 void main(){
  if(insideLens())discard;
  vec3 color=hue*(.76+.52*glint+cell.y*.57)+.27*pow(abs(cell.x)*4.7,3.);
  gl_FragColor=vec4(color,intensity*glint);
`+finish;

// A vertical light fan follows the measured feet. It belongs to Pass A, so
// neither eye tints the performer as the fan crosses the dancer's silhouette.
const shaftVertex=`
 uniform vec4 uContactBody;
 varying vec2 ray;
 void main(){
  ray=uv;
  vec3 p=position;
  p.y+=2.65;
  p.x+=uContactBody.x*1.16-.24*p.y;
  p.z+=uContactBody.y-.46-.12*p.y;
  gl_Position=projectionMatrix*modelViewMatrix*vec4(p,1.);
 }`;
const shaftFragment=`
 varying vec2 ray;
 uniform vec4 shortForm;
 uniform vec3 hue;
 uniform float intensity,score;
 void main(){
  float y=ray.y,x=(ray.x-.5)/(.19-.109*y);
  float feather=exp(-x*x*.96);
  float grain=sin(x*26.+sin(x*15.)+score*.23)*.027;
  float halo=exp(-(x*x*1.44+pow(abs(y-.179)*4.7,2.)));
  float fall=smoothstep(.0,.09,y)*(1.-smoothstep(.68,1.,y));
  float amount=feather*fall*(.115+grain)+(.24+shortForm.y*.42)*halo*smoothstep(.004,.14,y);
  vec3 moon=mix(vec3(.225,.435,.68),hue,.095+.66*shortForm.y+.36*shortForm.z);
  gl_FragColor=vec4(moon,amount*intensity);
`+finish;

export function createSpectacle({A,C,front,back,uniforms},programme){
 const score={value:0},meshes=new Set();
 const shared={...uniforms,score};
 const tint=(mesh,rgb)=>mesh.material.uniforms.hue.value.fromArray(rgb);
 function create(parent,geometry,fragmentShader,order,options={}){
  const mat=new T.ShaderMaterial({uniforms:{...shared,hue:{value:new T.Vector3(...programme.gold)},alpha:{value:1},intensity:{value:1}},
   vertexShader:vertex,fragmentShader,transparent:true,side:T.DoubleSide,depthWrite:false,
   toneMapped:false,...options});
  mat.forceSinglePass=true;
  const mesh=new T.Mesh(geometry,mat);
  mesh.frustumCulled=false;mesh.renderOrder=order;parent.add(mesh);meshes.add(mesh);
  return mesh;
 }
 const heavens=create(A,new T.BoxGeometry(2,2,2),twilight,-1000,{side:T.BackSide,vertexShader:night});
 const sign=createSign({C,uniforms});
 const star=new T.Group(),flower=new T.Group();
 C.add(star,flower);
 const bead=create(star,new T.IcosahedronGeometry(.033,0),amber,75);
 const loops=Array.from({length:3},(_,i)=>{
  const g=new T.TorusGeometry(.058+i*.009,.00085,6,96);
  return create(star,g,amber,74);
 });
 const glow=create(star,new T.PlaneGeometry(.49,.49),halo,77,additive);
 let invitation,satellite,glint,swarm,field,flowerMotif,swarmMotif;
 function remove(mesh){
  if(!mesh||!meshes.delete(mesh))return;
  mesh.removeFromParent();mesh.geometry.dispose();mesh.material.dispose();
 }
 function rebuildFlower(motif){
  remove(invitation);remove(satellite);remove(glint);
  flowerMotif=motif;
  invitation=create(flower,emblem(motif),motif?amber:leaf,78);
  satellite=motif==='orbit'?create(flower,new T.SphereGeometry(.014,12,8),amber,77):null;
  glint=create(flower,new T.PlaneGeometry(.39,.37),halo,79,additive);
 }
 function rebuildSwarm(motif){
  remove(swarm);
  swarmMotif=motif;
  swarm=create(front,scatter(motif),petalsFragment,61,{vertexShader:petalsVertex,
   defines:motif?{[motif.toUpperCase()]:1}:{}});
  field=swarm.material.uniforms;
  Object.assign(field,{returnMoon:{value:0},burst:{value:0},travelWidth:{value:0},travel:{value:0},clearPath:{value:0},climax:{value:0}});
 }
 function rebuild(effects){
  const nextFlower=effects?.['floating-emblem']?.motif;
  const nextSwarm=effects?.['particle-swarm']?.motif;
  if(flowerMotif!==nextFlower)rebuildFlower(nextFlower);
  if(swarmMotif!==nextSwarm)rebuildSwarm(nextSwarm);
 }
 rebuildFlower(programme.motif);
 const shaft=create(back,new T.PlaneGeometry(4.45,5.3),shaftFragment,29,{...additive,vertexShader:shaftVertex});
 rebuildSwarm(programme.motif);
 const path=create(C,new T.PlaneGeometry(.18,.18),halo,80,additive);
 const eye=new T.Vector3(),q=new T.Quaternion(),camera=new T.Matrix4(),to=new T.Vector3();
 const set=(obj,opacity)=>{obj.visible=opacity>.001;obj.material.uniforms.alpha.value=opacity;};
 let safe=1,last=null;
 return {rebuild,owns:obj=>meshes.has(obj),
  get bytes(){
   let n=0;
   for(const {geometry:g} of meshes){
    for(const attr of [...Object.values(g.attributes),g.index])n+=attr?.array?.byteLength??0;
   }
   return n;
  },
  dispose(){
   for(const mesh of meshes)remove(mesh);
   sign.dispose();star.removeFromParent();flower.removeFromParent();
  },
  update(state,blend){
  const {clock,line,stageState:s,interaction:i,stageRoot}=state;
  const fx=state.evaluated?.effects;
  const intensity=type=>fx?(fx[type]?.intensity??0):1;
  if(fx){
   rebuild(fx);
   const color=type=>fx[type]?.color??state.blueprint.atmosphere.gold;
   tint(heavens,color('twilight-sky'));tint(shaft,color('follow-shaft'));
   for(const mesh of star.children)tint(mesh,color('star-core'));
   for(const mesh of flower.children)tint(mesh,color('floating-emblem'));
   tint(swarm,color('particle-swarm'));tint(path,state.blueprint.atmosphere.gold);
  }
  const t=clock.time,reduced=state.intro.reducedMotion,turn=t*(reduced?.13:1);
  score.value=turn;
  const room=s.zones?.far??s.house??1,light=blend==='additive'?.36:1;
  const auto=i.ignitedAt??line.coreUntilSec;
  const flight=smooth(auto,auto+1.2,t);
  const k=state.evaluated?.flight?.progress??0;
  const comfort=reduced&&fx?1-smooth(0,.42,k)+smooth(.58,1,k):1;
  const opacity=(fx?intensity('star-core')*comfort:smooth(0,.52,t)*(1-smooth(auto+.42,auto+1.2,t)))*light;
  star.visible=!!i.origin&&opacity>.001;
  const sky=fx?intensity('twilight-sky'):1-smooth(line.awakenAtSec-2.05,line.awakenAtSec,t);
  heavens.visible=room>.001&&t<line.twilightUntilSec&&blend!=='additive'&&(!fx||sky>.001);
  heavens.material.uniforms.alpha.value=room*sky;
  heavens.material.uniforms.intensity.value=line.entryMode==='blackout-drop'?
   1-.988*smooth(line.transitionSec-.48,line.transitionSec,t):1;
  camera.fromArray(i.viewer);q.setFromRotationMatrix(camera);eye.setFromMatrixPosition(camera);
  sign.update(state,q,eye,star,light);
  if(star.visible){
   star.quaternion.copy(q);
   if(!fx){
    star.position.fromArray(i.origin);
    to.fromArray(stageRoot.center);to.y+=.09;
    star.position.lerp(to,flight);
    star.position.x+=.51*Math.sin(flight*Math.PI)*(reduced?.12:1);
    star.position.y+=.21*Math.sin(flight*Math.PI*2)*(reduced?.08:1);
   }
   if(eye.distanceTo(star.position)<.72)star.visible=false;
   const spin=turn*1.16;
   bead.rotation.set(spin*.65,spin,.45);
   const pulse=1+.09*Math.sin(3.14*turn);
   bead.scale.setScalar(pulse);
   for(const [k,ring] of loops.entries()){
    ring.rotation.set(.1+spin*(k%2?-.29:.47),1.15*k+spin*.21,k*1.1+spin*.38);
    set(ring,.94*opacity);
   }
   glow.scale.setScalar(pulse);
   set(bead,opacity);set(glow,.76*opacity);
  }
  flower.visible=!!i.petal&&(fx?intensity('floating-emblem')>.001:t>=line.petalAtSec);
  if(flower.visible){
   flower.position.fromArray(i.petal);flower.quaternion.copy(q);
   invitation.scale.setScalar(.081);
   invitation.rotation.set(.32*Math.sin(turn*2),-.27+.49*Math.sin(turn),-.56+.28*Math.cos(2*turn));
   const show=fx?intensity('floating-emblem'):smooth(line.petalAtSec,line.petalAtSec+.39,t)*(1-smooth(line.petalUntilSec-.5,line.petalUntilSec,t));
   if(satellite)set(satellite,show);
   set(invitation,show);set(glint,show*(.39+.09*Math.sin(4*turn)));
  }
  const cue=i.lastCue;
  path.visible=false;
  if(cue?.position&&t>=cue.from&&t<cue.at&&cue.at>cue.from){
   const u=(t-cue.from)/(cue.at-cue.from);
   path.position.fromArray(cue.position);path.quaternion.copy(q);
   const distance=eye.distanceTo(path.position);
   path.scale.setScalar(Math.min(1,Math.max(.21,distance*.98))*(1+.38*u));
   set(path,distance>.09?.82*(1-u*u):0);
  }
  const dt=Math.abs(t-(last??t));last=t;
  const stamp=!!s.opticsV2.coreDepth&&!i.palm;
  safe=stamp&&!fx?Math.max(0,safe-Math.min(1,dt*2.4)):1;
  const moon=s.id==='celestial-pavilion'&&!!state.blueprint?.curves;
  field.returnMoon.value=moon&&!reduced?Math.min(1,Math.max(0,(t-line.dissolveAtSec)/(line.duration-line.dissolveAtSec))):0;
  field.burst.value=moon&&!reduced&&t>=line.releaseAtSec?Math.sin(Math.PI*Math.min(1,(t-line.releaseAtSec)/.74)):0;
  field.travelWidth.value=state.motions[0]?.entry.travelWidth??1;
  const tide=state.evaluated?.tide;
  field.travel.value=tide?tide.flowTime*(reduced?.13:1):turn;field.clearPath.value=safe;
  field.climax.value=s.climax;
  field.intensity.value=intensity('particle-swarm')*(.51*s.opening+.25+.86*s.climax+.42*s.response)*s.reveal*light*(reduced?.48:1);
  if(moon){
   field.intensity.value*=1-.97*s.hold;
   field.intensity.value+=intensity('particle-swarm')*(field.burst.value*.48+field.returnMoon.value*1.23)*s.reveal*light;
  }
  if(tide)field.intensity.value*=smooth(0,.42,line.releaseAtSec-t)+smooth(.42,.96,tide.bubbleAge);
  const density=fx?.['particle-swarm']?.density??1;
  swarm.geometry.instanceCount=Math.min(384,Math.round(density*(s.quality==='lite'?38:84)*(1+3.57*s.climax)));
  swarm.visible=field.intensity.value>.02&&s.effects.particles&&swarm.geometry.instanceCount>0;
  const hold=s.hold??0;
  const reveal=line.entryMode==='spotlight-reveal'?
   smooth(line.awakenAtSec-2.25,line.awakenAtSec-1.42,t)*(1-smooth(line.awakenAtSec,line.awakenAtSec+.44,t)):0;
  const beam=Math.max(intensity('follow-shaft'),reveal*2.1);
  shaft.visible=s.reveal>.015&&s.effects.beams&&!i.palm&&beam>.001;
  const prism=s.id==='prism-nova'&&!!state.blueprint?.curves;
  const fan=moon ? .36+.82*hold : prism ? .32+.42*hold : .72+.43*hold;
  shaft.material.uniforms.intensity.value=beam*light*room*s.reveal*fan;
  return swarm.visible&&stamp;
 }};
}
