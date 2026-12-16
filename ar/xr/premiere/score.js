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
   const {audio:settings,timeline}=blueprint;
   const source=settings.source;
   const main=source.kind==='stage'&&source.stageId===id?programme:undefined;
   await audio.loadMain(source,signal,main,settings,timeline);
   await audio.loadStingers(id,signal,programme);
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
 const last=scene.lastCue,age=last?t-last.at:-1;
 const response=age>=0&&age<1.8?Math.sin(Math.min(1,age*5)*Math.PI/2)*Math.exp(-age*3):0;
 const opening=smooth(0,.47,t)*(1-smooth(w,Math.max(w+.001,show.line.openingDuration),t));
 return {festivalTime:t-r+shortForm.releaseAtSec,grade:{exposure:strength*(1-.78*hold),rimBoost:1+.85*hold,tint},built,hold,climax,
  age,opening,light:strength*(.105+.59*dawn+.31*climax-.28*hold+.06*response)*(1-.36*smooth(end,duration,t)),
  response:response*(reduced?.18:1)};
}
