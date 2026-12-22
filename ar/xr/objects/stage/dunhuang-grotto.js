import * as T from '../../../vendor/three/build/three.module.min.js';
import {naturalVenue} from './natural-venue.js';
import {direction,windowLight} from './natural-light.js';
import {grottoLight} from './grotto-light.js';
import {grottoSurfaces} from './grotto-surfaces.js';
import {desertSky,grottoAir} from './grotto-air.js';

const smooth=T.MathUtils.smoothstep;

// Start with the mate of the lone offering. Then the five pairs run
// from the entrance towards the rear shrine, in original GLB wick order.
const ignition=[0,0,.51,.51,1.06,1.06,1.61,1.61,2.16,2.16,2.71,2.71];

function firelight(u){
 const {x,y}=u.theatreCues.value;
 const t=u.clock.value,values=u.wick.value,open=u.gesture.value.y;
 const answer=open<0?0:Math.sin(Math.PI*open)**2,ritual=u.uRitual.value;
 let total=0;
 for(let i=0;i<12;i++){
  const progress=.073*Math.floor(i/2)*2+.034*(i%2);
  let burn=i===0?1:smooth(y,progress,progress+.193);
  if(i&&ritual.x>0){
   const start=ignition[i];
   burn=Math.max(burn,ritual.x*smooth(ritual.y,start,start+.43));
  }
  const phase=i*5.0387;
  const flicker=.112*Math.sin((20.34+i*.917)*t+phase)+.087*Math.sin((43.5-i*.67)*t+phase*2.1);
  values[i*4+3]=burn*(1+flicker*u.airMotion.value+.622*answer+.02*x*u.beat.value);
  total+=values[i*4+3];
 }
 u.uLampMean.value=total/12;
}

export async function buildDunhuang(layers,assets,signal){
 const sun=direction(171.2,32);
 const wicks=assets.scene.userData.lamps;
 if(wicks?.length!==12)throw Error('Expected twelve offering lamps');
 let configureMaterial,bakeSky;
 if(layers.experiments.grottoOpt){
  const {prepareGrotto}=await import('./grotto-detail.js');
  const {bakeGrotto}=await import('./grotto-bake.js');
  bakeSky=(layers,signal)=>bakeGrotto(layers,signal,sun);
  configureMaterial=await prepareGrotto(layers,wicks,signal);
 }
 return naturalVenue(layers,assets,signal,{
  id:'dunhuang-grotto',left:[1.,.51,.18],right:[1.,.819,.631],edge:0xe7b468,
  strength:1.06,bounce:.81,fill:.29,sky:desertSky,bakeSky,skyDefines:bakeSky?{GROTTO_OPT:1}:{},common:grottoLight,
  surfaces:grottoSurfaces,air:grottoAir,configureMaterial,
  animationTime(clock,state){
   return state.solarAge===undefined?(clock.stageTime??clock.time):Math.max(0,state.solarAge-2.6);
  },
  textures(){
   return {gilding:{value:0},uLampMean:{value:0},
    wick:{value:Float32Array.from(wicks.flatMap(p=>[...p,0]))}};
  },
  light(u){
   u.sun.value.set(sun);
   u.gilding.value=smooth(u.solarAge.value,2.6,3.8);
   firelight(u);
   return 32;
  },
  incident(u){
   const anchor=u.base.value;
   return .26+.74*windowLight([anchor.x,.85,anchor.y],sun);
  }
 });
}
