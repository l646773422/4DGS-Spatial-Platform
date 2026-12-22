import * as T from '../../../vendor/three/build/three.module.min.js';
import {naturalVenue} from './natural-venue.js';
import {cloudGap,direction} from './natural-light.js';
import {gust} from './wind-field.js';
import {steppeSky} from './steppe-sky.js';
import {bakeSteppe} from './steppe-bake.js';
import {rootShade,steppeLight,deckSurface,grassFloorSurface,blades,stones,larch,banners,wheel} from './steppe-grass.js';
import {steppeLife} from './steppe-life.js';

function kite(out,t,phase){
 const a=t%30*Math.PI/15+phase;
 const flap=.09*Math.sin(11*a)*T.MathUtils.smoothstep(Math.sin(5*a),.4,.89);
 out.set(24*Math.cos(a)+13*Math.sin(phase),19+5.4*Math.sin(a)+3*phase,-95+15*Math.sin(a),flap);
 return .48*Math.sin(a+.45);
}

export function buildSteppe(layers,assets,signal){
 const sun=direction(-35,28);
 return naturalVenue(layers,assets,signal,{
  id:'steppe-horizon',left:[1,.76,.39],right:[.49,.72,1.],edge:0xffdaa2,strength:1.13,
  bounce:1.,fill:.45,skyLUT:true,fixedAltitude:28,horizonRange:.56,sky:steppeSky,common:steppeLight,
  skyDefines:layers.experiments.steppeDefer?{STEPPE_DEFER:1}:{},
  bakeSky:(layers,signal)=>bakeSteppe(layers,signal,sun),
  surfaces:{Deck:deckSurface,Earth:grassFloorSurface,Grass:blades,Stone:stones,
   Timber:larch,Cotton:banners,BellMetal:wheel,Horse:wheel},
  textures({Deck,Earth,Grass,BellMetal,Horse}){
   const roots=layers.ownTexture(rootShade(assets.scene.getObjectByName('Feather_grass'),sun));
   return {roots:{value:roots},clay:{value:Deck.map},clayN:{value:Deck.normalMap},prairie:{value:Earth.map},
    prairieN:{value:Earth.normalMap},aerial:{value:Grass.map},altai:{value:BellMetal.map},
    cumulus:{value:Horse.roughnessMap},passage:{value:new T.Vector4()},drift:{value:new T.Vector4()},
    kiteA:{value:new T.Vector4()},kiteB:{value:new T.Vector4()},bank:{value:new T.Vector2()}};
  },
  light(u){
   u.sun.value.set(sun);
   const t=u.clock.value,age=u.solarAge.value;
   const opening=T.MathUtils.smoothstep(age,-1.16,0),spread=Math.max(0,Math.min(42,age*6.2));
   u.passage.value.set(opening,spread,(t*5.1+gust(t)*2)*u.airMotion.value,t*1.03*u.airMotion.value);
   const {z,w}=u.passage.value;
   u.drift.value.set(Math.sin(.024*w),Math.cos(.024*w),z/11938%1,T.MathUtils.smoothstep(age,-.91,3.1));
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
  air:steppeLife
 });
}
