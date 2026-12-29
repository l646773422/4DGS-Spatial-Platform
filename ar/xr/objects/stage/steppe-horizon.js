import * as T from '../../../vendor/three/build/three.module.min.js';
import {upload} from './assets.js';
import {naturalVenue} from './natural-venue.js';
import {cloudGap,direction} from './natural-light.js';
import {gust} from './wind-field.js';
import {steppeSky} from './steppe-sky.js';
import {steppeLight,deckSurface,grassFloorSurface,blades,stones,larch,banners,wheel} from './steppe-grass.js';
import {createHybridGrass} from './steppe-hybrid-grass.js';
import {steppeLife} from './steppe-life.js';

const {smoothstep}=T.MathUtils;

// Explicit literal URLs keep offline PICO bundling deterministic.
const ALPS_FACE_URLS=[
 new URL('../../../content/environments/alps-peak/px.jpg',import.meta.url),
 new URL('../../../content/environments/alps-peak/nx.jpg',import.meta.url),
 new URL('../../../content/environments/alps-peak/py.jpg',import.meta.url),
 new URL('../../../content/environments/alps-peak/ny.jpg',import.meta.url),
 new URL('../../../content/environments/alps-peak/pz.jpg',import.meta.url),
 new URL('../../../content/environments/alps-peak/nz.jpg',import.meta.url)
];

// Frame the snow-capped alpine valley peak behind the dancer (-Z) while keeping
// the distant village and runway out of the forward viewing arc and aligning
// the photographic sun (~-36 deg) with our 3D directional sunlight.
const SKY_YAW=1.22;

const OMITTED_NAMES=new Set([
 'Ovoo','Larch','Wind prayers','Wind_prayers','PrayerWheel',
 'WindHorse','Bearing','ShowSpindle','Feather grass','Feather_grass'
]);

function isClutterMesh(mesh){
 const name=mesh.name||'';
 if(OMITTED_NAMES.has(name)||OMITTED_NAMES.has(name.replace(/_/g,' ')))return true;
 const finish=mesh.userData?.finish;
 return finish!=='Deck'&&finish!=='Earth';
}

async function decodeAlpsCube(renderer,size,signal){
 const faces=[],cube=new T.CubeTexture(faces);
 cube.name='Alps Peak Sky';
 cube.userData.faceSize=size;
 cube.colorSpace=T.SRGBColorSpace;
 cube.anisotropy=Math.min(4,renderer.capabilities.getMaxAnisotropy()||1);
 try{
  for(const url of ALPS_FACE_URLS){
   const response=await fetch(url,{signal,mode:'same-origin',redirect:'error'});
   if(!response.ok)throw new Error('Alps sky HTTP '+response.status+': '+url.pathname);
   const bytes=await response.arrayBuffer();
   signal.throwIfAborted();
   const opts={resizeWidth:size,resizeHeight:size,resizeQuality:'high'};
   faces.push(await createImageBitmap(new Blob([bytes],{type:'image/jpeg'}),opts));
   signal.throwIfAborted();
  }
  cube.needsUpdate=true;
  await upload(renderer,signal,()=>renderer.initTexture(cube));
  signal.throwIfAborted();
  return cube;
 }catch(error){
  cube.dispose();
  throw error;
 }finally{
  for(const face of faces)face.close();
 }
}

async function loadAlpsSky(layers,signal){
 const maxCube=layers.renderer.capabilities.maxCubemapSize||2048;
 const primary=Math.min(2048,maxCube);
 let cube;
 try{
  cube=await decodeAlpsCube(layers.renderer,primary,signal);
 }catch(error){
  if(signal.aborted||primary<=1024)throw error;
  cube=await decodeAlpsCube(layers.renderer,1024,signal);
 }
 layers.ownTexture(cube);
 const alpsCube={value:cube};
 layers.uniforms.alpsCube=alpsCube;
 return {alpsCube};
}

function sunlight(u,state){
 const {prologue,solarAge:age}=state;
 const end=prologue?8:7.2;
 if(age==null||age>=end){
  u.sunSweep.value.set(460,0,0,0);
  return;
 }
 const progress=prologue?smoothstep(age,1.6,7.4):smoothstep(age,.4,6.8);
 const rim=smoothstep(progress,0,.18)*(1-smoothstep(age,end-1.2,end-.4));
 const corona=smoothstep(age,prologue?.25:-.35,prologue?1.6:.8)*(1-smoothstep(age,2.2,5.2));
 u.sunSweep.value.set(16+444*progress*progress,rim,1-smoothstep(age,end-.2,end),corona);
}

function kite(out,t,phase){
 const a=t%30*Math.PI/15+phase;
 const flap=.09*Math.sin(11*a)*T.MathUtils.smoothstep(Math.sin(5*a),.4,.89);
 out.set(24*Math.cos(a)+13*Math.sin(phase),19+5.4*Math.sin(a)+3*phase,-95+15*Math.sin(a),flap);
 return .48*Math.sin(a+.45);
}

export function buildSteppe(layers,assets,signal){
 const sun=direction(-36,28);
 return naturalVenue(layers,assets,signal,{
  id:'steppe-horizon',left:[1,.76,.39],right:[.49,.72,1.],edge:0xffdaa2,strength:1.13,
  bounce:1.,fill:.45,skyLUT:true,fixedAltitude:28,horizonRange:.56,sky:steppeSky,common:steppeLight,
  omitMesh:isClutterMesh,
  bakeSky:(layers,signal)=>loadAlpsSky(layers,signal),
  surfaces:{Deck:deckSurface,Earth:grassFloorSurface,Grass:blades,Stone:stones,
   Timber:larch,Cotton:banners,BellMetal:wheel,Horse:wheel},
  textures({Earth,Grass,Horse}){
   return {
    prairie:{value:Earth.map},
    prairieN:{value:Earth.normalMap},
    aerial:{value:Grass.map},
    cumulus:{value:Horse.roughnessMap},
    skyTurn:{value:new T.Vector2(Math.cos(SKY_YAW),Math.sin(SKY_YAW))},
    passage:{value:new T.Vector4()},
    drift:{value:new T.Vector4()},
    sunSweep:{value:new T.Vector4()},
    kiteA:{value:new T.Vector4()},
    kiteB:{value:new T.Vector4()},
    bank:{value:new T.Vector2()}
   };
  },
  light(u,state){
   u.sun.value.set(sun);
   const t=u.clock.value,age=u.solarAge.value;
   const opening=state.prologue?smoothstep(age,-.15,1.35):smoothstep(age,-1.16,0);
   let spread=Math.max(0,Math.min(42,age*6.2));
   if(state.prologue){
    const lift=Math.min(1,u.gesture.value.x);
    const flood=smoothstep(age,1.1,6.2);
    spread=1.2*smoothstep(age,0,1.1)+46.8*flood+lift*3.2*flood*(1-flood);
   }
   if(state.prologue&&age<2.8)u.gain.value*=.58+.42*smoothstep(age,.25,2.8);
   sunlight(u,state);
   u.passage.value.set(opening,spread,(t*5.1+gust(t)*2)*u.airMotion.value,t*1.03*u.airMotion.value);
   const {z,w}=u.passage.value;
   u.drift.value.set(Math.sin(.024*w),Math.cos(.024*w),z/11938%1,state.prologue?smoothstep(age,0,5.2):smoothstep(age,-.91,3.1));
   u.bank.value.set(kite(u.kiteA.value,t,0),kite(u.kiteB.value,t,1.472));
   return 28;
  },
  incident(u){
   const {x,y}=u.passage.value,base=u.base.value,sweep=u.uRitual.value;
   const point=[base.x,.85,base.y];
   let gap=cloudGap(point,sun,x,y);
   if(sweep.x>0)gap+=(1-gap)*sweep.x*cloudGap(point,sun,sweep.y,sweep.z);
   return .19+.81*gap;
  },
  air(layers,meshes){
   const updateLife=steppeLife(layers,meshes);
   const updateGrass=createHybridGrass(layers);
   return (state,scene)=>{
    updateLife(state,scene);
    updateGrass(state,scene);
   };
  }
 });
}
