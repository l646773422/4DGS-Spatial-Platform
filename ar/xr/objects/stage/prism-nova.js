import {createRefraction,refractionAt} from './nova-refraction.js';
import {novaGlow} from './nova-glow.js';
import {aperture} from './nova-gate.js';
import {reconstruction,applyWaves,zoneState} from './reconstruction.js';
import {gateDetail} from './detail.js';
import {displayGLSL,filterGLSL,opaqueDisplayGLSL} from './display.js';
import * as T from '../../../vendor/three/build/three.module.min.js';
import {buildAtmosphere} from './nova-atmosphere.js';
import {createGrounding,groundingGLSL} from './grounding.js';

const vertex=`
uniform mat4 stageInverse;
varying vec3 p,paint;
varying vec2 panel;
void main(){
 vec4 w=modelMatrix*vec4(position,1.);
 gl_Position=projectionMatrix*viewMatrix*w;
 p=(stageInverse*w).xyz;
 paint=color.rgb;
 panel=uv;
}`;
const common=`
uniform mat4 stageInverse;
uniform vec4 music,uRitual;
uniform float clock,gain,beat,impact;
uniform vec3 prism;
uniform vec4 viewport;
varying vec3 p,paint;
varying vec2 panel;
const float turn=6.28318530718;
const vec3 frost=vec3(.19,.66,1.);
const vec3 iris=vec3(.29,.073,1.);
const vec3 orchid=vec3(.86,.127,.64);
const vec3 amber=vec3(1.,.52,.231);
float hash(vec2 p){
 vec3 p3=fract(vec3(p.xyx)*vec3(.1031,.103,.0973));
 p3+=dot(p3,p3.yzx+33.33);
 return fract((p3.x+p3.y)*p3.z);
}
float ink(float d,float width){
 float px=max(fwidth(d),.0002);
 return (1.-smoothstep(width,width+px,abs(d)))*min(1.,2.*width/px);
}
float peak(float d,float radius){d/=radius;return exp2(-d*d);}
float cells(float x){return abs(fract(x+.5)-.5);}
vec3 lacquer(float a,float y,float blur){
 // A continuous spectral caustic crosses cabinet seams in world space.
 float t=clock*.19;
 float w=cos(a*4.-t)*.56+sin(a*7.+t*.8)*.24;
 float h=1.94+sin(a*3.+t*.86)*.63+sin(a*9.-t*1.55)*.137+w;
 h+=music.y*.21*sin(7.*a);
 float f=y-h;
 float focus=smoothstep(.12,.61,abs(a));
 vec3 light=mix(iris,frost,smoothstep(-.31,1.,cos(5.*a-t)));
 vec3 c=vec3(.0016,.0029,.009)*(.55+.45*focus);
 c+=light*peak(f,.89+blur)*(.043+.042*music.x);
 c+=orchid*peak(f+.54,.69+blur)*.022;
 c+=frost*peak(f-.58,.33+blur)*.015;
 c+=peak(f,.036+blur)*light*(.17+.11*music.w)/(.78+blur*8.);
 return c*(.14+.86*focus);
}
`+displayGLSL;
const wall=`
 float a=atan(p.x,-p.z);
 float y=p.y;
 float focus=smoothstep(.15,.67,abs(a));
 vec3 c=lacquer(a,y,0.);
 // Fine silk filaments converge into a moving wave, with a calmer central panel.
 float t=clock*.19;
 float w=cos(a*4.-t)*.56+sin(a*7.+t*.8)*.24;
 float track=1.94+sin(a*3.+t*.86)*.63+sin(a*9.-t*1.55)*.137+w;
 float q=y-track-.21*music.y*sin(7.*a);
 vec3 accent=mix(frost,orchid,.5+.5*sin(6.*a+.4*clock));
 float pulse=peak(cells(a*.8-clock*.086),.077);
 for(int i=-3;i<=3;i++){
  float j=float(i);
  float d=q-j*(.041+.049*cos(7.*a+t+j*.2))-.0053*j*j*j;
  float vig=1./(1.+abs(j)*.65);
  c+=accent*ink(d,.0065)*vig*(.29+.36*pulse)*(.07+.93*focus);
 }
 vec2 coord=vec2(a*24.,y*2.71-clock*.067);
 vec2 key=floor(coord);
 float h=hash(key);
 vec2 delta=fract(coord)-(.2+.6*vec2(hash(key+5.),hash(key+9.)));
 float twinkle=smoothstep(.64,.95,h)*(.68+.32*cos(clock*1.3+h*124.));
 c+=twinkle*(.16+.84*focus)*mix(frost,amber,step(.93,h))*peak(length(delta),.024);
 float mark=abs(panel.x-.5);
 c+=iris*.048*ink(mark-.456,.001)*step(.6,fract(y*1.23));
 // Resolve the physical diode raster only when its spacing is visible.
 vec2 px=vec2(panel.x*230.,y*72.);
 float detail=clamp(1.2-max(fwidth(px.x),fwidth(px.y)),0.,1.);
 c*=1.-detail*.28*max(smoothstep(.33,.49,cells(px.x)),smoothstep(.33,.49,cells(px.y)));
 c+=vec3(.004,.006,.011)*pow(abs(sin(panel.x*3.14159)),2.);
 c*=.92+.15*impact;
 #ifdef PREMIERE
 // Low luminance in the travelling corridor. Leave the two wings saturated.
 float outside=smoothstep(.19,.48,abs(a));
 if(uRitual.x>0.){
  float sweep=peak(abs(a)-mix(2.85,.31,uRitual.y),.31);
  c+=mix(iris,frost,uRitual.y)*uRitual.x*sweep*(.13+.67*peak(q,.16));
 }
 c*=.22+.78*outside;
 c+=prism.z*vec3(.012,.016,.063)*peak(y-1.38,.86)*(1.-outside);
 c+=vec3(.17,.42,1.)*outside*peak(abs(a)-.83,.09)*exp2(-5.*prism.y)*step(.5,sign(a)*prism.x);
 #endif
`;
const mirror=filterGLSL+`
 #ifdef PREMIERE
 uniform sampler2D dancerMap;
 uniform float dancerGain,responseAge;
 uniform vec4 shortForm;
 #endif
 ${groundingGLSL}
 vec3 floorColor(){
  vec2 x=p.xz;
  float r=length(x),a=atan(x.x,-x.y);
  vec3 eye=(stageInverse*vec4(cameraPosition,1.)).xyz;
  vec3 ray=reflect(normalize(p-eye),vec3(0.,1.,0.));
  float fres=pow(1.-abs(ray.y),3.);
  vec2 scratches=x*vec2(340.,1900.);
  float brushed=stageDetail>=1.?(hash(floor(scratches))-.5)*cellContrast(scratches):0.;
  float dist=dot(p.xz,ray.xz);
  float sq=max(.0001,dot(ray.xz,ray.xz));
  float hit=(sqrt(max(0.,dist*dist+sq*(88.36-dot(x,x))))-dist)/sq;
  vec3 projected=p+ray*min(45.,hit);
  float angle=atan(projected.x,-projected.z);
  float h=projected.y;
  float ripple=stageDetail>0.?brushed*.08+.033*bandSin(171.*x.y+3.*x.x):0.;
  vec3 light=lacquer(angle,h+ripple,.54);
  float rib=cells((abs(angle)-.325)/.341);
  light+=vec3(.06,.082,.19)*peak(rib,.042)*smoothstep(.28,.39,abs(angle));
  light+=frost*peak(abs(angle)-1.21,.13)*.09;
  // Both metal ring highlights disperse on the brushed lacquer.
  vec3 ring=p+ray*((-9.13-p.z)/min(-.01,ray.z));
  float curve=length(ring.xy-vec2(0.,1.96))-2.28+ripple;
  if(ray.z<-.1)light+=mix(frost,iris,.48)*(.34*peak(curve,.14)+.1*peak(curve,.37));
  vec3 c=vec3(.008,.011,.022);
  c+=light*(.17+.36*fres)*(1.-smoothstep(5.1,8.,h));
  c+=vec3(.059,.057,.066)*exp2(-1.48*r*r);
  c+=vec3(.012,.015,.037)*peak(abs(x.x)-1.98,.63);
  c+=vec3(.018,.019,.034)*peak(r-3.05,.11);
  c*=1.+brushed*.055;
  // Flush seams, brushed chamfers, inlaid azimuth scale and bearing marks.
  float sector=cells(a*18./turn);
  float joints=ink(sector,.0016)*smoothstep(1.1,1.54,r);
  c*=1.-.54*joints;
  c+=vec3(.073,.083,.124)*ink(r-2.685,.003);
  c+=vec3(.047,.06,.093)*ink(r-1.43,.003);
  c+=vec3(.25,.44,.68)*ink(r-1.459,.0021)*smoothstep(.21,.24,cells(6.*a/turn));
  float minor=cells(240.*a/turn),major=cells(24.*a/turn);
  float ticks=ink(minor,.06)*step(2.848,r)*step(r,2.882)+ink(major,.011)*step(2.82,r)*step(r,2.894);
  c+=ticks*vec3(.32,.47,.58);
  float bolts=cells(a*36./turn);
  c+=vec3(.45,.34,.21)*ink(length(vec2((r-2.70),bolts*.39))-.013,.003);
  c+=vec3(.16,.148,.195)*ink(r-1.382,.003)*step(.3,sector);
  float flow=peak(cells(a*4./turn-clock*.041),.073);
  c+=mix(iris,frost,flow)*(ink(r-2.752,.011)*(.74+flow*1.45)+peak(r-2.75,.047)*.05);
  c+=amber*.53*ink(r-3.092,.004)*smoothstep(.345,.39,cells(a*12./turn));
  c+=frost*.023*impact*peak(r-2.32,.44);
  #ifdef PREMIERE
  if(dancerGain>0.){
   vec2 uv=(gl_FragCoord.xy-viewport.xy)/viewport.zw;
   // The eye-specific reflection texture carries premultiplied display RGB.
   // A narrow anisotropic lobe follows the direction of the brushed film.
   vec2 size=vec2(.00032,.00142)*(.7+.4*r);
   uv+=size*(.43*brushed);
   vec4 polished=texture2D(dancerMap,uv)*.64+
    (texture2D(dancerMap,uv+size)+texture2D(dancerMap,uv-size))*.18;
   vec3 spec=pow(clamp(polished.rgb/max(polished.a,.002),vec3(0.),vec3(1.)),vec3(2.2));
   float clear=1.-smoothstep(2.47,3.17,r);
   c=mix(c,spec*vec3(.78,.87,1.09),polished.a*clear*(.44+.51*fres));
  }
  c+=shortForm.z*vec3(.046,.036,.142)*peak(r-2.8,.67);
  if(responseAge>=0.){
   float wave=r-3.35*responseAge;
   c+=shortForm.w*(frost*peak(wave,.034)+iris*.62*peak(wave+.17,.071));
  }
  #endif
  return groundDancer(c,x);
 }
`;
const lights=`
 vec3 c=paint;
 float phase=atan(p.x,-p.z);
 float speed=clock*.24;
 float brightness=.28+.43*peak(cells(phase*4./turn-speed),.124)+.13*music.x;
 #if defined(METERS)
  float band=fract(abs(phase)*2.98);
  float amp=mix(music.x,music.y,smoothstep(.18,.77,band));
  float top=1.34+.75*sin(phase*12.+speed*5.)+.38*cos(phase*29.-speed*3.)+amp*.74;
  float mask=1.-smoothstep(top-.045,top,p.y);
  brightness=(.022+mask*(.31+.26*amp))*(.54+.46*smoothstep(.18,.23,fract(p.y*12.)));
  c=mix(iris,frost,smoothstep(.07,2.,p.y));
 #elif defined(ORBIT)
  float angle=atan(p.y-1.96,p.x);
  float track=peak(cells(angle*3./turn-speed*.23),.041);
  brightness=.78+track*3.1+.082*music.x;
  c=mix(paint,amber,track*.55);
  #ifdef PREMIERE
  brightness*=.62+.38*smoothstep(.72,1.67,abs(p.x))+prism.z*.43;
  #endif
 #elif defined(EDGE)
  brightness*=.24+.68*smoothstep(.1,.46,abs(phase));
 #elif defined(BALCONY)
  brightness*=.43;
 #elif defined(OPTICS)
  brightness=1.06+music.x*1.7;
 #endif
 c*=brightness*(1.+impact*1.2);
`;
const finish=`
 gl_FragColor=vec4(displayRGB(c*gain,displayNoise()*(1./1800.)),1.);
`;


function emissive(part,uniforms){
 const filter=['Meters','Orbit','Edge','Balcony','Optics'].includes(part.name)?part.name.toUpperCase():'STRIP';
 const deck=part.name==='Mirror';
 const shader=part.name==='Ribbon'?wall:deck?'vec3 c=floorColor();':lights;
 return new T.ShaderMaterial({
  uniforms:{...uniforms},vertexColors:true,vertexShader:vertex,
  defines:{[filter]:1,...(uniforms.shortForm?{PREMIERE:1}:{})},
  fragmentShader:common+(deck?mirror:'')+'\nvoid main(){\n'+shader+finish+'\n}'
 });
}
function alloy(mat,uniforms){
 mat.envMapIntensity=.65;
 mat.aoMapIntensity=.62;
 mat.onBeforeCompile=shader=>{
  gateDetail(shader,uniforms);
  const {gain,viewport,stageInverse}=uniforms;
  Object.assign(shader.uniforms,{gain,viewport,stageInverse});
  shader.vertexShader='varying vec3 framePos;uniform mat4 stageInverse;\n'+shader.vertexShader.replace(
   '#include <project_vertex>',`framePos=(stageInverse*modelMatrix*vec4(transformed,1.)).xyz;
   #include <project_vertex>`);
  shader.fragmentShader='uniform float gain;uniform vec4 viewport;varying vec3 framePos;\n'+displayGLSL+shader.fragmentShader
   .replace('#include <aomap_fragment>',`
    #ifdef USE_AOMAP
     vec3 atlas=texture2D(aoMap,vAoMapUv,1.1).rgb;
     float shade=.69+.31*atlas.r;
     // The atlas carries occlusion and two square-root encoded irradiance bands.
     vec2 area=4.*atlas.gb*atlas.gb;
     reflectedLight.indirectDiffuse+=diffuseColor.rgb*vec3(area.y,mix(area.y,area.x,.44),area.x)*.24;
     reflectedLight.indirectDiffuse*=shade;
     reflectedLight.indirectSpecular*=shade;
    #endif`)
   .replace('#include <opaque_fragment>',`
    float dim=1.-.72*(1.-smoothstep(.11,1.7,abs(framePos.x)))*step(framePos.z,-6.4);
    float width=abs(dot(normal,normalize(vViewPosition)));
    float nearGround=1.-smoothstep(-.53,.02,framePos.y);
    outgoingLight*=dim*gain*(.37+.31*pow(1.-width,2.))*(1.-.82*nearGround);
    ${uniforms.shortForm?`
    float trim=exp2(-abs(framePos.y+.09)*4.)*(1.-smoothstep(3.56,4.,length(framePos.xz)));
    vec3 face=inverseTransformDirection(normal,viewMatrix);
    float glint=pow(clamp(dot(face,normalize(vec3(.22,.28,.93))),0.,1.),18.);
    outgoingLight+=trim*gain*(vec3(.006,.011,.029)+vec3(.04,.096,.13)*glint*metalnessFactor);
    `:''}
    outgoingLight+=vec3(.001,.0017,.004)*gain;
    ${opaqueDisplayGLSL}`)
   .replace('#include <dithering_fragment>',`
    gl_FragColor.rgb+=displayNoise()*mix(1./1800.,1./255.,stageSDR());`);
 };
 mat.customProgramCacheKey=()=>'nova-alloy';
}

// Positions in the artist's local axes, preserved through Meshopt's position
// dequantization node transforms. Do not rotate about a mesh's quantization origin.
function bearing(back,objects,center){
 const pivot=new T.Group();
 pivot.position.copy(center);
 back.add(pivot);
 for(const mesh of objects){
  mesh.removeFromParent();mesh.position.sub(center);
  pivot.add(mesh);
 }
 return pivot;
}

export function buildNova(layers,assets){
 const {A,back,uniforms}=layers;
 const grounding=createGrounding();
 Object.assign(uniforms,grounding.uniforms,{prism:{value:new T.Vector3()},music:{value:new T.Vector4()},impact:{value:0},stageInverse:{value:new T.Matrix4()}});
 const atmosphere=buildAtmosphere(layers);
 const split=layers.premiere?createRefraction(back,uniforms):null;
 const glow=layers.premiere?novaGlow(back,uniforms):null;
 const meshes=[];
 assets.scene.traverse(o=>{if(o.isMesh)meshes.push(o);});
 const parts=new Map(meshes.map(o=>[o.name,o]));
 const waves=[];
 // The grid and moving heads can tie at XR depth precision. Keep the
 // existing opaque batches together and let the lamp win, independently
 // of which embedded texture finishes first and gets the lower material id.
 const alloyOrder={Crystal:-4,Obsidian:-3,Nickel:-2,Carbon:-1};
 // Six overlapping propagation windows. Each draw is fully hidden, fully
 // resident, or uses the dedicated reconstruction program for this interval.
 const windows=[
  [0,.32,[.306,0,0],0],[.13,.32,[.094,0,0],-.31],
  [.23,.38,[0,.249,0],.15],[.36,.41,[0,.155,0],.07],
  [.48,.35,[0,.18,0],.018],[.61,.39,[.021,.073,0],-.126]
 ];
 for(const mesh of meshes){
  const {zone,finish:surface}=mesh.userData;
  if(['Deck','Glow','Video'].includes(surface)){
   mesh.material=emissive(mesh,uniforms);
  }else alloy(mesh.material,uniforms);
  const [start,length,axis,bias]=windows[zone];
  const closedIris=layers.experiments?.classicOpt&&mesh===parts.get('Iris')&&surface==='Crystal';
  const assemble=reconstruction(mesh,uniforms.stageInverse,axis,bias,zone===4?0xffcb90:0x6bddff,closedIris);
  const order=layers.premiere?alloyOrder[surface]:null;
  const steady=mesh.material,original=mesh.renderOrder;
  // Rebuild materials already have deterministic creation order. Keep
  // their scan fronts interleaved with the emissive edges (Edge / Bridge).
  waves.push({zone,start,length,apply:order==null?assemble:progress=>{
   assemble(progress);
   mesh.renderOrder=mesh.material===steady?order:original;
  }});
 }
 const center=new T.Vector3(0,1.96,-9.13);
 const well=aperture(center,uniforms);
 back.add(well);
 waves.push({zone:5,start:.5,length:.39,apply:reconstruction(well,uniforms.stageInverse,[0,.224,0],.09,0x8dc6ff)});
 const outer=bearing(back,[parts.get('Orrery'),parts.get('Orbit')],center);
 const inner=bearing(back,[parts.get('Iris')],center);
 const key=new T.DirectionalLight(0xbcdeff,.95);
 key.position.set(-4,5.8,1.75);
 const rim=new T.DirectionalLight(0xa965ff,.73);
 rim.position.set(2.4,3.6,-4.61);
 back.add(key,rim,key.target,rim.target);
 A.environmentIntensity=.76;
 return {grounding,update(state,scene,blend){
  const {clock,stageRoot}=scene;
  grounding.reset();
  const inv=uniforms.stageInverse.value;
  inv.fromArray(stageRoot.matrix).invert();
  uniforms.music.value.set(clock.bass,clock.mid,clock.high,clock.onset);
  uniforms.impact.value=state.pulse;
  const t=scene.intro?.reducedMotion?0:clock.time;
  uniforms.clock.value=t;
  outer.rotation.z=.078*t;
  inner.rotation.set(.087*Math.sin(t*.22),.135*Math.cos(t*.31),-.133*t);
  key.intensity=1.06+.24*clock.mid;
  rim.intensity=1.24+.31*clock.bass+.52*state.pulse;
  back.visible=state.reveal>.001;
  applyWaves(waves,state);
  atmosphere.update(zoneState(state,'far'),scene,blend);
  if(split){
   const prism=uniforms.prism.value;
   if(scene.line)prism.fromArray(refractionAt(scene.line,clock.time,state.age,uniforms.replySide.value));
   else prism.set(0,0,0);
   split.visible=!!prism.x&&state.reveal>.93&&(state.zones?.wings??1)>.88&&!scene.intro.reducedMotion&&!clock.hold;
   if(scene.intro.reducedMotion)prism.set(0,0,0);
  }
  if(glow)glow.visible=state.reveal>.9&&(state.zones?.far??1)>.9&&!state.effects.bloom;
 }};
}

