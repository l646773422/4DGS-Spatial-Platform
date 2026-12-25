import * as T from '../../../vendor/three/build/three.module.min.js';
import {naturalVenue} from './natural-venue.js';
import {direction,sunriseAltitude,sunVisibleAt} from './natural-light.js';
import {bakeSnow} from './snow-bake.js';
import {snowSky,skyEye} from './snow-sky.js';
import {snowLight,deck,drifts,columns,bronze,crystal} from './snow-ice.js';
import {snowAir} from './snow-air.js';

// After a long prologue, the audience first sees the snowfield at age = -0.8 s.
// Keep the sun tucked just behind the valley notch during the twilight unveil,
// then rise smoothly through the notch to the exact 4.1° steady morning angle.
function prologueSunriseAltitude(age){
 if(age>=4.4)return sunriseAltitude(4);
 const smooth=T.MathUtils.smoothstep;
 return -1.6+1.4*smooth(age,-.8,.4)+2.1*smooth(age,.4,2.2)+2.2*smooth(age,2.2,4.4);
}

export function buildSnowfield(layers,assets,signal){
 return naturalVenue(layers,assets,signal,{
  id:'snowfield-sunrise',left:[.28,.55,.96],right:[1,.56,.22],edge:0xffce90,strength:1.04,
  bounce:1.08,fill:.32,skyLUT:true,horizonRange:.1,sky:snowSky,bakeSky:bakeSnow,skyEye,common:snowLight,
  omitMesh:mesh=>mesh.userData.finish==='Glacier'||mesh.userData.finish==='Chime'||mesh.userData.finish==='Crystal',
  surfaces:{Deck:deck,Snow:drifts,Basalt:columns,Chime:bronze,Crystal:crystal},
  textures({Snow,Glacier,Deck,Basalt}){
   return {cragStone:{value:Basalt.map},powder:{value:Snow.roughnessMap},grainMap:{value:Snow.normalMap},
    relief:{value:Glacier.map},fissureMap:{value:Deck.roughnessMap},iceNormal:{value:Deck.normalMap}};
  },
  light(u,state,scene){
   const alt=state.prologue
    ?prologueSunriseAltitude(u.solarAge.value)
    :sunriseAltitude(u.solarAge.value,scene.line?.awakenAtSec);
   u.sun.value.set(direction(-10,alt));
   return alt;
  },
  incident(u,profile){
   return .24+.76*sunVisibleAt(profile,[u.base.value.x,.83,u.base.value.y],u.sun.value);
  },
  air:snowAir
 });
}
