import * as T from '../../../vendor/three/build/three.module.min.js';
import {naturalVenue} from './natural-venue.js';
import {cloudGap,direction} from './natural-light.js';
import {gust} from './wind-field.js';
import {steppeSky} from './steppe-sky.js';
import {bakeSteppe} from './steppe-bake.js';
import {rootShade,steppeLight,deckSurface,grassFloorSurface,blades,stones,larch,banners,wheel} from './steppe-grass.js';
import {steppeLife} from './steppe-life.js';

const {smoothstep}=T.MathUtils;

// The baked panorama starts beyond the 22 m pasture. Ease the radius twice
// so the front spends time on the nearby hills before crossing the Altai.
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
    sunSweep:{value:new T.Vector4()},
    kiteA:{value:new T.Vector4()},kiteB:{value:new T.Vector4()},bank:{value:new T.Vector2()}};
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
   // Let the eye adapt to the overcast set while the performer keeps
   // a separately exposed cool rim. Full daylight restores the normal gain.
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
  air:steppeLife
 });
}
