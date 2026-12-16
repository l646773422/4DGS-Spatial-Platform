import {readStageProgramme} from '../objects/stage/assets.js';
import {programmeLine,shortForm} from './cue-sheet.js';

export const smooth=(a,b,t)=>{
 const u=Math.min(1,Math.max(0,(t-a)/(b-a)));
 return u*u*(3-2*u);
};
export async function scoreFor(id,signal,audio,symphony,blueprint,compiled){
 const programme=await readStageProgramme(id,signal);
 signal.throwIfAborted();
 if(!programme)return {line:shortForm};
 const {show,files,base}=programme;
 if(show.schemaVersion!==2||show.stage!==id||show.audio?.duration!==show.shortForm?.duration||
    !Array.isArray(show.programme?.tint)||show.programme.tint.length!==3||
    !show.programme.tint.every(n=>Number.isFinite(n)&&n>=0&&n<=2))throw Error('Invalid stage programme');
 show.line=compiled?.line??programmeLine(show.shortForm);
 if(symphony){
  const spec=show.fullSymphony;
  if(!spec||spec.acts!==5||symphony.line.clipPeriod<spec.minDuration||symphony.line.clipPeriod>spec.maxDuration)
   throw Error('Programme cannot accept long cast');
  show.line=programmeLine(symphony.line);
 }
 try{
  if(blueprint&&!symphony){
   const {audio:settings}=blueprint,timeline=show.line;
   const source=settings.mainTrack??settings.source;
   const main=source.kind==='stage'&&source.stageId===id?programme:undefined;
   await audio.loadMain(source,signal,main,settings,timeline);
   await audio.loadStingers(id,signal,programme,blueprint.schemaVersion>=2);
   audio.setMix(settings,timeline);
  }else await audio.loadVenue({...show.audio,stageId:id,files,symphony},base,signal);
 }
 catch(e){
  signal.throwIfAborted();
  if(audio.ctx&&audio.format)throw e;
  console.warn('Audio decoder unavailable, running the silent score',e);
 }
 return show;
}

export function lighting(clock,show,scene){
 const {time:t}=clock;
 const {dissolveAtSec:end,awakenAtSec:w,freezeAtSec:f,releaseAtSec:r,duration}=show.line;
 const reduced=scene.intro.reducedMotion;
 const hold=smooth(f-.38,f,t)*(1-smooth(r,r+.35,t));
 const climax=smooth(r-.04,r+.6,t)*(1-smooth(end,duration,t));
 const lead=Math.min(1,w/2);
 const dawn=smooth(.26*lead,w-.48*lead,t);
 const atmosphere=scene.blueprint?.atmosphere;
 const tint=atmosphere?.tint??show.programme?.tint??[1,1,1];
 const strength=atmosphere?.lightIntensity??1;
 const rising=scene.ignitedAt!=null&&scene.ignitedAt<=t?smooth(scene.ignitedAt,scene.ignitedAt+1.84,t):0;
 const built=Math.max(smooth(.78*lead,w-.45*lead,t),.78*rising);
 const last=scene.lastCue,age=last&&last.revision===clock.revision?t-last.at:-1;
 const response=age>=0&&age<1.8?Math.sin(Math.min(1,age*5)*Math.PI/2)*Math.exp(-age*3):0;
 const opening=smooth(0,.47,t)*(1-smooth(w,Math.max(w+.001,show.line.openingDuration),t));
 return {festivalTime:t-r+shortForm.releaseAtSec,grade:{exposure:strength*(1-.78*hold),rimBoost:1+.85*hold,tint},built,hold,climax,
  age,opening,light:strength*(.105+.59*dawn+.31*climax-.28*hold+.06*response)*(1-.36*smooth(end,duration,t)),
  response:response*(reduced?.18:1)};
}

// VR -> MR removes distant scenery first. The same coordinate runs in reverse on return.
export function stageZones(house){
 return {far:smooth(.57,1,house),wings:smooth(.26,.76,house),edge:smooth(0,.44,house)};
}

export function directStage(base,frame,clock,lastCue,reduced){
 const {actions,lightIntensity}=frame;
 const zones=stageZones(base.house);
 const active=lastCue?.revision===clock.revision&&base.age>=0&&base.age<1.8;
 const side=active?lastCue.side:null;
 const reply=side?base.response:0;
 const lamp=[0,0,0,0]; // left and right near, then left and right distant
 const reach=(side,near,far)=>{
  if(side!=='right'){lamp[0]+=near;lamp[2]+=far;}
  if(side!=='left'){lamp[1]+=near;lamp[3]+=far;}
 };
 if(reply)reach(side,reply*2.4,reply*smooth(0,.26,base.age));
 const {lift,open,sleeve,low}=actions;
 if(lift?.take==='second')reach(lift.side,lift.weight*2.9,2*smooth(.15,.46,lift.age)*lift.weight);
 if(open?.take==='second')reach(open.side,open.weight*.6,open.weight*2.6);
 const water=sleeve?.take==='second'?sleeve:null;
 const strength=reduced?.36:1;
 return Object.freeze({...base,zones,reveal:base.built*zones.edge,
  light:base.light*lightIntensity,replySide:side,actions,lamp:lamp.map(n=>n*strength),
  waterArc:water?[water.side==='left'?-1:water.side==='right'?1:0,water.progress,water.weight*strength]:
   open?.take==='second'?[0,open.progress,.68*open.weight*strength]:[0,0,0],
  floorLight:low?.weight??0});
}
