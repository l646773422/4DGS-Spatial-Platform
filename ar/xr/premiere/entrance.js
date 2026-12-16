import {loadIntro,sampleIntro} from '../objects/stage/opening.js';
import {smooth} from './score.js';

export async function entranceConfig(show,line,signal,artwork){
 if(!show||!line.introDuration&&line.entryMode!=='wormhole-arrive')return null;
 const original=await loadIntro(signal);
 return {...original,...credits(show),artwork,bpm:line.bpm,premiere:true};
}

function credits(show){
 const opening=show.opening;
 return {title:opening?.title||show.title,subtitle:opening?.subtitle??show.subtitle??'',
  artist:opening?.artist,pages:opening?.pages,logo:opening?.logo};
}

export function sampleEntrance(config,scene,clock,tier){
 const {blueprint:show,compiled,artwork}=scene;
 if(!config||!show)return null;
 const {line}=compiled,t=clock.time;
 if(t>=line.awakenAtSec)return null;
 const full=!!line.introDuration,preset=full?'wormhole-full':'wormhole-express';
 const labels={...config,...credits(show),artwork};
 const at=full?t:t*config.presets[preset].duration/line.awakenAtSec;
 const turnAt=t>=scene.turnAt?scene.turnAt:-Infinity;
 const sample=sampleIntro(labels,preset,at,turnAt);
 if(full){
  // The very same cover mesh is already visible inside the last vault aperture.
  sample.bookAlpha=smooth(3.42,4.13,t)*(1-smooth(8.38,8.82,t));
  sample.titleAlpha=smooth(8.35,8.73,t)*(1-smooth(12.71,13.1,t));
  sample.matchCut=smooth(3.42,4.24,t);
  if(line.entryMode==='blackout-drop'){
   sample.titleAlpha*=1-smooth(line.transitionSec-.42,line.transitionSec+.2,t);
   sample.vaultAlpha*=1-smooth(line.transitionSec-.42,line.transitionSec+.23,t);
   sample.burst=0;
  }
 }
 return {...sample,quality:tier,mode:'hybrid',canTurn:full&&sample.card>.65&&t<7.89&&turnAt===-Infinity,
  reducedMotion:scene.intro.reducedMotion,info:{stage:show.title,chapter:sample.chapter}};
}

export function entryLighting(light,line,clock,opening){
 const t=clock.time,w=line.awakenAtSec;
 if(t>=w)return light;
 const drop=line.entryMode==='blackout-drop';
 if(!opening&&!drop&&line.entryMode!=='spotlight-reveal')return light;
 const arrival=drop?smooth(w-.12,w,t):opening?opening.stage:smooth(w-2.25,w,t);
 const built=opening?arrival:drop?light.built*(1-smooth(line.transitionSec-.48,line.transitionSec,t))+arrival:arrival;
 const gain=drop?.013+.987*Math.max(arrival,1-smooth(line.transitionSec-.48,line.transitionSec,t)):arrival;
 return {...light,built,light:light.light*gain,grade:{...light.grade,exposure:light.grade.exposure*gain}};
}

export function arrivalOpacity(line,t){
 if(t>=line.awakenAtSec)return 1;
 if(line.entryMode==='blackout-drop')return smooth(line.awakenAtSec-.14,line.awakenAtSec,t);
 if(line.entryMode==='spotlight-reveal')return smooth(line.awakenAtSec-1.65,line.awakenAtSec,t);
 return 1;
}
