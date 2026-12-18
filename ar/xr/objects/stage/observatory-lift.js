import * as T from '../../../vendor/three/build/three.module.min.js';
import {additive,pointCaps} from './lens.js';
import {reconstruction} from './reconstruction.js';

const TAU=Math.PI*2;
const X=10.16,Z=-20,SPAN=27.6,RAIL=.575;
const UPPER=6.52,LOWER=-6.41;
const INK=0,SHELL=1,ORANGE=2,GLASS=3,ICE=4,AMBER=5,GUIDE=6,VENT=7,CELLS=8;

// All faces share one opaque draw. The carriage is a second rigid part of
// this batch, with its own coordinate frame carried by the 'moving' attribute.
function structure(){
 const position=[],normal=[],uv=[],finish=[],moving=[],index=[],lights=[];
 let slide=0;
 const p=(x,y,z)=>new T.Vector3(x,y,z);
 const delta=new T.Vector3(),edge=new T.Vector3();
 function face(a,b,c,d,kind){
  const start=position.length/3;
  const n=delta.subVectors(b,a).cross(edge.subVectors(d,a)).normalize();
  for(const q of [a,b,c,d]){
   position.push(q.x,q.y,q.z);normal.push(n.x,n.y,n.z);
   finish.push(kind);moving.push(slide);
  }
  uv.push(0,0,1,0,1,1,0,1);
  index.push(start,start+1,start+2,start,start+2,start+3);
 }
 function solid(center,u,v,w,kind){
  const corners=[];
  for(let i=0;i<8;i++){
   corners.push(center.clone().addScaledVector(u,i&1?.5:-.5)
    .addScaledVector(v,i&2?.5:-.5).addScaledVector(w,i&4?.5:-.5));
  }
  for(const [a,b,c,d] of [[4,5,7,6],[1,0,2,3],[5,1,3,7],[0,4,6,2],[6,7,3,2],[0,1,5,4]]){
   face(corners[a],corners[b],corners[c],corners[d],kind);
  }
 }
 function box(x,y,z,width,height,depth,kind,angle=0){
  const s=Math.sin(angle),c=Math.cos(angle);
  solid(p(x,y,z),p(width*c,0,-width*s),p(0,height,0),p(depth*s,0,depth*c),kind);
 }
 function tie(a,b,width,kind){
  const v=b.clone().sub(a);
  const u=v.clone().cross(Math.abs(v.z)>v.length()*.92?p(0,1,0):p(0,0,1)).setLength(width);
  const w=u.clone().cross(v).setLength(width);
  solid(a.clone().lerp(b,.5),u,v,w,kind);
 }
 function drum(y,facets,profile,z=0,aspect=1){
  function point([r,h],j){
   const a=(j-.5)*TAU/facets;
   return p(r*Math.sin(a),y+h,z+r*Math.cos(a)*aspect);
  }
  for(let j=0;j<facets;j++){
   for(let i=0;i<profile.length;i++){
    const a=profile[i],b=profile[(i+1)%profile.length];
    face(point(a,j),point(a,j+1),point(b,j+1),point(b,j),a[2]);
   }
  }
 }
 function beacon(x,y,z,size,amber){
  lights.push({x,y,z,size,amber,slide});
 }

 // Front loading gauge. The rear lattice supplies torsional bracing while
 // leaving a clear channel for the carriage and two independent return lines.
 for(const side of [-1,1]){
  box(side*RAIL,0,.08,.118,SPAN*2,.237,GUIDE);
  box(side*.664,0,-.147,.067,SPAN*2,.094,INK);
  box(side*.723,0,-.214,.029,SPAN*2,.051,ORANGE);
  box(side*.453,0,.014,.024,SPAN*2,.022,ICE);
 }
 for(let i=-9;i<=9;i++){
  const y=i*2.86;
  box(0,y,-.253,1.47,.104,.108,INK);
  box(i%2?.63:-.63,y,-.082,.138,.116,.29,ORANGE);
 }
 function port(y,main){
  const scale=main?1:.794;
  const profile=[
   [1.18,-.77,INK],[1.79,-.59,ORANGE],[1.91,-.51,INK],
   [2.038,-.456,SHELL],[2.11,-.255,INK],[2.047,-.186,GLASS],
   [2.047,.142,ICE],[2.087,.174,INK],[2.17,.22,SHELL],
   [2.17,.362,SHELL],[2.034,.473,INK],[1.291,.473,ORANGE],
   [1.201,.396,INK],[1.201,-.707,SHELL]
  ].map(([r,h,k])=>[1.17+(r-1.17)*scale,h*scale,k]);
  drum(y,main?16:12,profile);
  const r=1.17+.981*scale;
  for(let j=0;j<8;j++){
   const a=(j+.5)*TAU/8,s=Math.sin(a),c=Math.cos(a);
   box(r*s,y-.034,r*c,.148,.776*scale,.157,j%2?SHELL:ORANGE,a);
   box((r+.091)*s,y-.034,(r+.091)*c,.065,.21*scale,.023,INK,a);
   tie(p(1.22*s,y-.96*scale,1.22*c),p(r*s,y-.291*scale,r*c),.091,INK);
  }
  // Rigid docking collars stop short of the vehicle's swept volume.
  for(const side of [-1,1]){
   box(side*.972,y,-.143,.71,.247,.21,INK);
   box(side*1.12,y+.183,-.14,.31,.123,.214,ORANGE);
   tie(p(side*.67,y+1.23*scale,-.11),p(side*1.73,y+.366*scale,-.19),.077,SHELL);
   tie(p(side*.67,y-1.31*scale,-.11),p(side*1.44,y-.49*scale,-.141),.069,ORANGE);
   box(side*.673,y+.494,-.132,.124,1.553,.144,VENT);
   // Counterweighted research decks and photovoltaic fins.
   const arm=main?1.23:.683;
   box(side*(r+arm*.44),y-.217,0,arm+.29,.219,.353,INK);
   box(side*(r+arm*.47),y-.204,.182,arm,.063,.024,ORANGE);
   const tip=r+arm*.886;
   box(side*tip,y+.026,0,.42,.75,.68,side>0?ORANGE:SHELL);
   box(side*tip,y+.036,.348,.26,.426,.023,VENT);
   box(side*tip,y+.464,0,.321,.114,.491,INK);
   if(main){
    tie(p(side*1.687,y-.436,0),p(side*tip,y-.29,0),.063,SHELL);
    box(side*(tip+.571),y+.074,-.055,.75,.572,.091,CELLS);
    for(const e of [-1,1])box(side*(tip+.571),y+.074+e*.307,-.039,.82,.036,.126,INK);
    const mast=side<0?1.18:.68;
    box(side*tip,y+.468+mast*.5,0,.046,mast,.047,SHELL);
    box(side*tip,y+.47+mast,0,.083,.112,.083,AMBER);
    beacon(side*tip,y+.47+mast,0,.83,1);
   }
   box(side*tip,y+.343,.35,.24,.059,.039,ICE);
   beacon(side*tip,y+.343,.372,.55,0);
  }
  if(main){
   for(const s of [-1,1]){
    const a=s*.682;
    box(1.64*Math.sin(a),y+.596,1.64*Math.cos(a),.68,.278,.413,SHELL,a);
    box(1.84*Math.sin(a),y+.614,1.84*Math.cos(a),.48,.111,.054,VENT,a);
   }
  }
  beacon(0,y+.139,r+.07,.82,0);
 }
 port(UPPER,true);port(LOWER,false);

 // A pressurised octagonal cabin with titanium shoulder plates, panoramic
 // glass, four bearing clamps and a graphite buffer on either end.
 slide=1;
 drum(0,8,[
  [.06,-1.24,INK],[.27,-1.17,ORANGE],[.405,-.931,INK],
  [.476,-.881,SHELL],[.476,-.243,INK],[.461,-.144,GLASS],
  [.462,.489,ICE],[.473,.53,ORANGE],[.473,.842,SHELL],
  [.401,1.03,INK],[.265,1.212,SHELL],[.07,1.263,INK]
 ],.61,.87);
 for(const side of [-1,1]){
  box(side*.418,.009,.614,.117,1.71,.185,INK);
  box(side*.446,.013,.716,.088,1.34,.037,ORANGE);
  for(const end of [-1,1]){
   const y=end*.726;
   box(side*RAIL,y,.087,.205,.34,.304,INK);
   box(side*RAIL,y,.261,.221,.27,.083,SHELL);
   box(side*.513,y,.439,.228,.178,.397,ORANGE);
   box(side*.512,y,.681,.17,.082,.096,ICE);
   beacon(side*.515,y,.762,.33,0);
  }
 }
 box(0,-.541,1.006,.22,.365,.035,VENT);
 box(0,.168,1.027,.033,.587,.024,INK);
 box(0,-1.218,.603,.216,.109,.221,AMBER);
 beacon(0,-1.277,.75,.691,1);
 const geometry=new T.BufferGeometry();
 geometry.setIndex(index);
 for(const [key,data,stride] of [
  ['position',position,3],['normal',normal,3],['uv',uv,2],['finish',finish,1],['moving',moving,1]
 ])geometry.setAttribute(key,new T.Float32BufferAttribute(data,stride));
 return {geometry,lights};
}

const common=`
 uniform float gain;
 uniform vec4 viewport,travel; // clock, carriage height, power, assembly
 vec3 titanium=vec3(.537,.654,.748);
 vec3 blaze=vec3(1.,.205,.035);
 vec3 plasma=vec3(.207,.674,1.);
 float glare(float x){return exp2(-x*x);}
 vec3 exposed(vec3 color){
  vec3 c=max(color,vec3(0.));
  float ldr=step(.3,linearToOutputTexel(vec4(.25)).r);
  vec3 mapped=clamp(c*(2.51*c+.03)/(c*(2.43*c+.59)+.14),0.,1.);
  return linearToOutputTexel(vec4(mix(c,mapped,ldr),1.)).rgb;
 }
 vec3 emit(vec3 color){return exposed(color*gain);}
 float assembled(float y){
  float sweep=travel.w*1.25;
  return 1.-smoothstep(sweep-.041,sweep,y*.0175+.492);
 }`;
const metalVertex=`
 attribute float finish,moving;
 uniform mat4 stageInverse;
 uniform vec4 travel;
 varying vec3 pos,nrm,towardsEye;
 varying vec2 panel;
 varying float part;
 void main(){
  vec3 objectPoint=position+vec3(0.,moving*travel.y,0.);
  mat4 local=stageInverse*modelMatrix;
  pos=objectPoint;nrm=mat3(local)*normal;
  towardsEye=(stageInverse*vec4(cameraPosition,1.)-local*vec4(objectPoint,1.)).xyz;
  panel=uv;part=finish;
  gl_Position=projectionMatrix*modelViewMatrix*vec4(objectPoint,1.);
 }`;
const metalFragment=common+`
 varying vec3 pos,nrm,towardsEye;
 varying vec2 panel;
 varying float part;
 float seam(float d,float w){return 1.-smoothstep(.0,w,d);}
 void main(){
  vec3 n=normalize(nrm)*(gl_FrontFacing?1.:-1.);
  vec3 eye=normalize(towardsEye);
  vec3 light=normalize(vec3(.69,.37,-.624));
  float diffuse=max(.0,dot(n,light));
  float fill=clamp(.37+.47*dot(n,normalize(vec3(-.73,.61,.38))),0.,1.);
  vec3 reflection=reflect(-eye,n);
  float rim=pow(1.-clamp(dot(eye,n),0.,1.),3.);
  float top=glare((reflection.y-.48)*6.);
  float environment=glare((reflection.x+.52*reflection.z)*8.);
  float lobe=pow(max(0.,dot(n,normalize(light+eye))),32.);
  vec2 q=min(panel,1.-panel);
  float interior=min(q.x,q.y);
  float piping=seam(interior,.053);
  float panelLight=.66+.22*panel.x+.15*panel.y;
  float px=max(.001,max(fwidth(panel.x),fwidth(panel.y)));
  float detail=1.-smoothstep(.06,.33,px);
  float rivet=glare(length(q-vec2(.079,.164))*22.)*detail;
  float join=glare((interior-.074)*41.)*detail;
  float hatch=glare((q.x-.117)*59.)*detail;
  float scratch=sin(27.*panel.y+17.*panel.x)+cos(13.*panel.y-47.*panel.x);
  float energy=travel.z;
  float pulse=glare((fract(pos.y*.127-travel.x*.46)-.5)*9.7);
  vec3 base=vec3(.026,.044,.068);
  vec3 lamp=vec3(0.);
  float spec=.92;
  if(part<.5){
   base*=.77+.29*panelLight;
  }else if(part<1.5){
   base=titanium*panelLight;
   base*=1.-.54*piping-.12*hatch-.45*rivet;
   spec=.32;
  }else if(part<2.5){
   base=blaze*(.86+.22*panel.x-.37*rivet);
   spec=.32;
  }else if(part<3.5){
   float cabin=step(length(pos.xz),1.4);
   float panes=abs(fract(panel.x*mix(5.,1.,cabin))-.5);
   float mullion=smoothstep(.0,.09,.5-panes);
   float lightOn=.5+.5*cos(pos.y*.97+floor(pos.x*5.)*4.8);
   float slope=glare((panel.y+.26*panel.x-.76-.47*reflection.y)*4.8);
   lamp=plasma*(.019+.084*lightOn+.029*cabin)*mullion*(.43+.97*panel.y);
   lamp+=vec3(.13,.34,.49)*slope*mullion*(.42+cabin);
   lamp+=vec3(.134,.209,.255)*glare((panel.y-.94)*17.);
   lamp+=blaze*.55*glare((panel.y-.13)*18.)*step(.17,panes)*mullion;
   spec=.54;
  }else if(part<4.5){
   lamp=plasma*energy*(.81+pulse*.54);
  }else if(part<5.5){
   lamp=blaze*(1.72+.93*energy);
  }else if(part<6.5){
   float band=abs(fract(pos.y/2.86+.5)-.5);
   base=titanium*mix(.079,.58,smoothstep(.032,.065,band));
   lamp=plasma*(.053+.24*pulse)*energy;
   lamp+=blaze*glare((band-.05)*97.)*.55;
   spec=.41;
  }else if(part<7.5){
   float slit=smoothstep(.126,.28,abs(fract(panel.y*5.)-.5));
   lamp=blaze*slit*.28;
   base*=slit;
  }else{
   vec2 lines=abs(fract(panel*vec2(5.,3.))-.5);
   lamp=vec3(.009,.03,.084)+plasma*.126*smoothstep(.31,.5,max(lines.x,lines.y));
  }
  vec3 room=vec3(.077,.106,.163)+vec3(.106,.168,.243)*fill;
  vec3 albedo=room+vec3(.98,.84,.67)*diffuse;
  vec3 c=base*albedo;
  c+=vec3(.79,.897,1.)*(.017*top+.081*environment+.112*rim+.52*lobe)*spec;
  c+=plasma*.036*max(.0,1.-length(pos.xz)*.57)*(.3+energy);
  c+=lamp;
  if(part<2.5){
   float rimline=glare((interior-.033)*51.)*detail;
   c*=1.-.18*join+.034*scratch*detail;
   c+=vec3(.26,.36,.52)*(.43*rimline+.28*rivet);
  }
  c=mix(c,vec3(.003,.007,.017),smoothstep(20.,28.,abs(pos.y))*.83);
  vec4 radiance=vec4(c*gain,1.);
  gl_FragColor=vec4(exposed(radiance.rgb),1.);
 }`;

const columnVertex=`
 uniform float shaftScale;
 uniform mat4 stageInverse;
 varying vec3 eye,boundary;
 void main(){
  mat4 local=stageInverse*modelMatrix;
  vec3 offset=(stageInverse*vec4(cameraPosition,1.)).xyz-local[3].xyz;
  eye=transpose(mat3(local))*offset;
  boundary=position;
  boundary.xz*=shaftScale;
  gl_Position=projectionMatrix*modelViewMatrix*vec4(boundary,1.);
 }`;
const columnFragment=common+`
 uniform float shaftScale;
 varying vec3 eye,boundary;
 void main(){
  vec3 delta=boundary-eye;
  float farT=max(length(delta),.0001);
  vec3 d=delta/farT;
  float entry=(clamp(eye.y,-27.6,27.6)-eye.y)/(abs(d.y)>.0001?d.y:1.);
  entry=clamp(entry,0.,farT);
  float a=max(.00001,dot(d.xz,d.xz));
  float t=clamp(-dot(eye.xz,d.xz)/a,entry,farT);
  vec3 closest=eye+d*t;
  float x=length(closest.xz)/shaftScale,y=closest.y;
  // Gaussian radial density, clipped to a finite 3D cylinder. Energy
  // packets continue along the real guide axis behind both docking drums.
  float width=glare(x*7.24),haze=glare(x*2.65);
  float travelTime=travel.x*.41-y*.183;
  float wave=glare((fract(travelTime)-.5)*8.1);
  float warm=glare((fract(travelTime*.67+.3)-.5)*21.);
  float beam=width*(.64+.71*wave)*travel.z;
  vec3 c=vec3(.353,.805,1.)*beam+plasma*(.051+.05*wave)*haze;
  c+=vec3(.81,.94,1.)*glare(x*21.)*(.58+1.52*warm);
  c*=1.-smoothstep(19.,27.6,abs(y));
  float cover=smoothstep(.0,.84,farT-entry)*smoothstep(.26,1.31,farT);
  gl_FragColor=vec4(emit(c),cover*assembled(y));
 }`;

function sparks(lights){
 const random=(()=>{let s=0xaf1b92;return ()=>((s=(Math.imul(1664525,s)+1013904223)>>>0)/4294967296);})();
 const pos=[],seed=[];
 for(const lamp of lights){
  pos.push(lamp.x,lamp.y,lamp.z);
  seed.push(lamp.size,lamp.amber,lamp.slide,1);
 }
 for(let i=0;i<512;i++){
  const angle=random()*TAU,r=.182+.351*random();
  pos.push(r*Math.sin(angle),(random()-.5)*54,r*Math.cos(angle));
  seed.push(.031+.101*random()**4,i%11?0:1,.67+random()*1.4,0);
 }
 const geometry=new T.BufferGeometry();
 geometry.setAttribute('position',new T.Float32BufferAttribute(pos,3));
 geometry.setAttribute('seed',new T.Float32BufferAttribute(seed,4));
 return geometry;
}
const pointVertex=`
 uniform vec4 travel,viewport;
 uniform vec2 pointCaps;
 attribute vec4 seed;
 varying vec3 ray;
 void main(){
  vec3 p=position;
  if(seed.w>.5)p.y+=seed.z*travel.y;
  else p.y=mod(p.y+travel.x*seed.z*(seed.y>.5?-1.86:2.57)+27.,54.)-27.;
  vec4 view=modelViewMatrix*vec4(p,1.);
  float size=.5*viewport.w*projectionMatrix[1][1]*seed.x/max(.36,-view.z);
  gl_Position=projectionMatrix*view;
  gl_PointSize=min(pointCaps.y,max(size,1.36));
  float power=(1.-smoothstep(21.,27.,abs(p.y)))*smoothstep(.72,2.,-view.z);
  ray=vec3(seed.y,seed.w,power*(1.-smoothstep(travel.w*1.25-.041,travel.w*1.25,p.y*.0175+.492)));
 }`;
const pointFragment=common+`
 varying vec3 ray;
 void main(){
  vec2 q=abs(gl_PointCoord*2.-1.);
  float r2=dot(q,q);
  float spike=exp2(-24.*min(q.x,q.y))*.21*ray.y;
  float power=exp2(-r2*5.)*mix(1.,.17,ray.y)+ray.y*exp2(-r2*170.)+spike;
  vec3 c=mix(plasma,blaze,ray.x)*travel.z*(.8+ray.y*.23);
  gl_FragColor=vec4(emit(c),travel.w*power*ray.z*max(.0,1.-r2));
 }`;

export function createObservatoryLift(back,u){
 const group=new T.Group();
 group.name='Orbital transfer';group.visible=false;
 group.position.set(X,0,Z);group.rotation.y=Math.atan2(-X,-Z);
 back.add(group);
 const travel=new T.Vector4();
 const uniforms={stageInverse:u.stageInverse,gain:u.gain,viewport:u.viewport,pointCaps:u.pointCaps??pointCaps(),
  travel:{value:travel},shaftScale:{value:1}};
 function add(name,geometry,vertexShader,fragmentShader,order,style={},points=false){
  const material=new T.ShaderMaterial({uniforms,vertexShader,fragmentShader,...style});
  const item=points?new T.Points(geometry,material):new T.Mesh(geometry,material);
  item.name=name;item.frustumCulled=false;item.renderOrder=order;
  group.add(item);
  return item;
 }
 const {geometry,lights}=structure();
 const station=add('Transfer stations and car',geometry,metalVertex,metalFragment,3,{side:T.DoubleSide});
 const revealStation=reconstruction(station,u.stageInverse,[0,.0175,0],.492,0x84deff);
 const guide=new T.CylinderGeometry(.931,.931,SPAN*2,20);
 add('Transit column',guide,columnVertex,columnFragment,-972,{...additive,side:T.BackSide});
 const current=add('Lift energy and signals',sparks(lights),pointVertex,pointFragment,-968,additive,true);
 return {
  update(state,scene){
   const reveal=T.MathUtils.clamp(state.reveal,0,1);
   const fade=T.MathUtils.smoothstep(reveal,.31,.968);
   group.visible=fade>.001;
   if(!group.visible)return;
   const still=scene.intro?.reducedMotion;
   const t=still?0:u.clock.value;
   const wave=Math.sin(.476*t+.31);
   const progress=T.MathUtils.smoothstep(wave,-.934,.934);
   const height=T.MathUtils.lerp(LOWER+1.38,UPPER-1.38,progress);
   const power=still?1:.92+.143*u.music.value.x+.094*u.music.value.z+.34*(state.pulse??0);
   uniforms.shaftScale.value=state.effects?.beams===false ? .68 : 1;
   travel.set(t,height,power,fade);
   revealStation(fade);
   current.geometry.setDrawRange(0,lights.length+(state.quality==='lite'?186:512));
  }
 };
}
