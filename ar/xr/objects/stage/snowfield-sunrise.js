import {naturalVenue} from './natural-venue.js';
import {direction,sunriseAltitude,sunVisibleAt} from './natural-light.js';
import {bakeSnow} from './snow-bake.js';
import {snowSky,skyEye} from './snow-sky.js';
import {snowLight,deck,drifts,columns,glacier,bronze,crystal} from './snow-ice.js';
import {snowAir} from './snow-air.js';
import {gust} from './wind-field.js';

export function buildSnowfield(layers,assets,signal){
 return naturalVenue(layers,assets,signal,{
  id:'snowfield-sunrise',left:[.28,.55,.96],right:[1,.56,.22],edge:0xffce90,strength:1.04,
  bounce:1.08,fill:.32,skyLUT:true,horizonRange:.1,sky:snowSky,bakeSky:bakeSnow,skyEye,common:snowLight,
  surfaces:{Deck:deck,Snow:drifts,Basalt:columns,Glacier:glacier,Chime:bronze,Crystal:crystal},
  textures({Snow,Glacier,Deck,Basalt}){
   return {blowingSnow:{value:0},cragStone:{value:Basalt.map},powder:{value:Snow.roughnessMap},grainMap:{value:Snow.normalMap},
    relief:{value:Glacier.map},fissureMap:{value:Deck.roughnessMap},iceNormal:{value:Deck.normalMap}};
  },
  light(u,state,scene){
   const alt=sunriseAltitude(u.solarAge.value,scene.line?.awakenAtSec);
   u.blowingSnow.value=gust(u.clock.value)*u.airLight.value;
   u.sun.value.set(direction(-10,alt));
   return alt;
  },
  incident(u,profile){
   return .24+.76*sunVisibleAt(profile,[u.base.value.x,.83,u.base.value.y],u.sun.value);
  },
  air:snowAir
 });
}
