import {isNaturalReveal} from '../show-timing.js';
import {loadIntro,sampleIntro} from '../objects/stage/opening.js';
import {smooth} from './score.js';

export async function entranceConfig(show,line,signal,artwork){
 if(!show||!line.introDuration&&line.entryMode!=='wormhole-arrive'&&show.opening?.startMode!=='interactive')return null;
 const original=await loadIntro(signal);
 return {...original,...credits(show),artwork,bpm:line.bpm,premiere:true,
  plaqueOnly:line.entryMode==='first-light'&&!line.introDuration};
}

function credits(show){
 const opening=show.opening;
 return {title:opening?.title||show.title,subtitle:opening?.subtitle??show.subtitle??'',
  artist:opening?.artist,pages:opening?.pages,logo:opening?.logo,variant:opening?.variant||'default'};
}

export function sampleEntrance(config,scene,clock,tier){
 const {blueprint:show,compiled,artwork}=scene;
 if(!config||!show)return null;
 const {line}=compiled,t=clock.time;
 const labels={...config,...credits(show),artwork};
 const variant=labels.variant||'default';
 const standby=!!scene.standby;
 const burstElapsed=scene.plaqueIgnitedAt!=null?Math.max(0,(scene.lastFrameTime-scene.plaqueIgnitedAt)/1000):Infinity;
 const plaqueDissolve=standby?0:Math.min(1,burstElapsed/.75);
 const plaqueAlpha=standby?1:burstElapsed<.82?1:0;
 const standbyClock=scene.standbyClock??0;
 if(standby){
  return {
   preset:'standby',variant,config:labels,time:0,standbyClock,duration:line.introDuration||.82,
   returnAge:scene.returnAge==null?undefined:scene.returnAge-(scene.returnAge+line.awakenAtSec)*smooth(0,.74,standbyClock),
   stage:0,actor:0,tunnel:0,tunnelAlpha:0,vaultAlpha:0,standbyAlpha:1,
   plaqueAlpha:smooth(0,.48,standbyClock),plaqueDissolve:0,book:0,bookAlpha:0,card:0,turn:0,
   title:0,titleAlpha:0,burst:0,dark:1,standby:true,quality:tier,mode:'hybrid',
   canTurn:false,reducedMotion:scene.intro.reducedMotion,
   chapter:'候场',info:{stage:show.title,chapter:'候场'}
  };
 }
 const hasSequence=!!line.introDuration||line.entryMode==='wormhole-arrive';
 if(!hasSequence){
  if(plaqueAlpha<=0)return null;
  const open=smooth(.25,.80,burstElapsed);
  return {
   preset:'standby',variant,config:labels,time:burstElapsed,standbyClock:standbyClock+burstElapsed,duration:.82,
   stage:open,actor:open,tunnel:0,tunnelAlpha:0,vaultAlpha:0,
   standbyAlpha:1-smooth(0,.68,burstElapsed),plaqueAlpha,plaqueDissolve,
   book:0,bookAlpha:0,card:0,turn:0,title:0,titleAlpha:0,
   burst:0,dark:1-open,standby:false,quality:tier,mode:'hybrid',
   canTurn:false,reducedMotion:scene.intro.reducedMotion,
   chapter:'启幕',info:{stage:show.title,chapter:'启幕'}
  };
 }
 if(t>=line.awakenAtSec)return null;
 const full=!!line.introDuration,preset=full?'wormhole-full':'wormhole-express';
 const isCustomVariant=full&&variant!=='default';
 const at=isCustomVariant?Math.min(config.presets[preset].duration-.001,t*config.presets[preset].duration/line.introDuration)
  :full?t:t*config.presets[preset].duration/line.awakenAtSec;
 const turnAt=t>=scene.turnAt?scene.turnAt:-Infinity;
 const sample=sampleIntro(labels,preset,at,turnAt);
 let standbyAlpha=plaqueAlpha>0?1-smooth(0,.72,burstElapsed):0;
 if(isCustomVariant){
  const dur=line.introDuration;
  sample.time=t;
  sample.duration=dur;
  sample.tunnel=Math.max(0,Math.min(1,(t-1.60)/11.00));
  sample.tunnelAlpha=smooth(1.20,2.10,t)*(1-smooth(11.60,13.20,t));
  if(variant==='antigravity'){
   const fade=1-smooth(15.30,16.15,t);
   sample.vaultAlpha=smooth(10.00,11.40,t)*fade;
   sample.bookAlpha=0;
   sample.title=Math.max(0,Math.min(1,(t-12.15)/3.95));
   sample.titleAlpha=smooth(12.15,13.55,t)*fade;
   sample.chapter=t>=dur-1.25?'亮台':t>=12.15?'题名':t>=10.6?'洞窟':'穿梭';
  }else{
   // Codex and CodeBuddy keep their 24 s floating-book sequence.
   sample.vaultAlpha=smooth(10.00,13.00,t)*(1-smooth(21.60,22.30,t));
   sample.bookAlpha=smooth(11.80,13.40,t)*(1-smooth(19.00,19.80,t));
   sample.title=Math.max(0,Math.min(1,(t-19.00)/3.20));
   sample.titleAlpha=smooth(19.00,19.80,t)*(1-smooth(21.60,22.30,t));
   sample.chapter=t>=dur-1.25?'亮台':t>=19.0?'题名':t>=10.8?'洞窟':'穿梭';
  }
  sample.matchCut=smooth(10.20,13.40,t);
  sample.burst=0;
  sample.stage=smooth(dur-1.00,dur,t);
  sample.actor=smooth(dur-.80,dur,t);
  sample.dark=1-sample.stage;
  standbyAlpha=Math.max(standbyAlpha,1-smooth(1.20,2.20,t));
 }else if(full){
  // 20 s cinema pacing:
  // 0.00-0.75: plaque softly fades to pure black; 0.75-1.15: pure dark hush
  // 1.15-5.60: compact nebula portal blooms slowly -> silky cloud surge -> gentle parting
  // 4.90-6.45: folio glides calmly out of parting mist; 6.45-8.20: quiet spotlight hover
  // 8.20-12.6: graceful page turns + 3D lotus hover; 12.6-15.8: artist profile card hold
  // 15.8-18.5: fine crystal gather -> title hold -> clean fade to pure black
  // 18.5-20.0: dark hush + 18.75s spatial wind chime -> soft lights-up into main stage
  sample.tunnel=Math.max(0,Math.min(1,(t-1.15)/4.45));
  sample.tunnelAlpha=smooth(1.05,1.55,t)*(1-smooth(5.15,5.85,t));
  sample.vaultAlpha=smooth(4.85,5.75,t)*(1-smooth(18.15,18.60,t));
  sample.bookAlpha=smooth(4.90,5.65,t)*(1-smooth(15.55,16.05,t));
  sample.titleAlpha=smooth(15.65,16.05,t)*(1-smooth(18.15,18.55,t));
  sample.matchCut=smooth(4.90,6.45,t);
  // Zero violent shockwave burst; clean black hush + chime + soft lights-up unveil.
  sample.burst=0;
  sample.stage=smooth(19.20,20.00,t);
  sample.actor=smooth(19.35,20.00,t);
  sample.dark=1-sample.stage;
  standbyAlpha=Math.max(standbyAlpha,1-smooth(1.05,1.85,t));
  if(line.entryMode==='blackout-drop'){
   sample.titleAlpha*=1-smooth(line.transitionSec-.42,line.transitionSec+.2,t);
   sample.vaultAlpha*=1-smooth(line.transitionSec-.42,line.transitionSec+.23,t);
   sample.burst=0;
  }
 }
 if(isNaturalReveal(line.entryMode)){
  sample.stage=sample.actor=0;
  sample.dark=1;
 }
 const cardLimit=full?(config.presets['wormhole-full'].title-.6):7.89;
 return {...sample,variant,standbyAlpha,standbyClock:standbyClock+(plaqueAlpha>0?burstElapsed:0),
  plaqueAlpha,plaqueDissolve,standby:false,quality:tier,mode:'hybrid',
  canTurn:!isCustomVariant&&full&&sample.card>.65&&t<cardLimit&&turnAt===-Infinity,
  reducedMotion:scene.intro.reducedMotion,info:{stage:show.title,chapter:sample.chapter}};
}

export function entryLighting(light,line,clock,opening,programme={}){
 if(line.entryMode==='first-light'){
  const w=line.awakenAtSec;
  const standby=opening?.standby,prologue=line.introDuration>0;
  const age=standby?(opening.returnAge??-w):clock.time-w;
  // A prologue spends its final beat in black. Save the sunbreak for the first lift.
  const sky=prologue?smooth(-.8,2.4,age):smooth(-w,.6,age);
  const spot=prologue?smooth(.25,1.9,age):smooth(-.35,0,age);
  const set=prologue?smooth(1.1,3.8,age):smooth(.6,2.1,age);
  const full=prologue?smooth(1.6,6.2,age):smooth(1.6,3,age);
  const level=programme.predawn??0;
  const power=level+(1-level)*(.23*sky+.47*spot+.16*set+.14*full);
  const visible=prologue?smooth(-.8,0,age):1;
  const silhouette=programme.silhouette??.1;
  const exposure=prologue?Math.max(.5,silhouette):silhouette;
  const rim=prologue?.65+.35*spot:spot;
  return {...light,prologue,theatreCues:[spot,set,full,sky],built:visible>0?1:0,opening:0,
   light:power*visible*light.grade.exposure,daylight:power,solarAge:age,
   grade:{...light.grade,exposure:light.grade.exposure*(exposure+(1-exposure)*spot)*visible,
    rimBoost:1+((programme.rimBoost??1.5)-1)*rim*(1-.57*full)}};
 }
 if(opening?.standby)return {...light,built:0,light:0,grade:{...light.grade,exposure:0}};
 const t=clock.time,w=line.awakenAtSec;
 if(line.entryMode==='theatre-lights'){
  // Place the entire set in the dark. Only illumination changes after the downbeat.
  const age=t-w;
  const theatreCues=[smooth(.101,1.1,age),smooth(.9,2.1,age),smooth(1.8,3,age),smooth(2.6,3.8,age)];
  const spot=theatreCues[0],power=light.grade.exposure*spot;
  return {...light,theatreCues,built:age>=0?1:0,light:power,opening:0,
   grade:{...light.grade,exposure:.92*power,rimBoost:1.62*spot,frontFill:.54*spot}};
 }
 if(t>=w&&!opening)return light;
 const drop=line.entryMode==='blackout-drop';
 if(!opening&&!drop&&line.entryMode!=='spotlight-reveal')return light;
 const arrival=opening?.preset==='standby'?opening.stage:drop?smooth(w-.12,w,t):opening?opening.stage:smooth(w-2.25,w,t);
 const built=opening?arrival:drop?light.built*(1-smooth(line.transitionSec-.48,line.transitionSec,t))+arrival:arrival;
 const gain=drop&&!opening?.standby?.013+.987*Math.max(arrival,1-smooth(line.transitionSec-.48,line.transitionSec,t)):arrival;
 return {...light,built,light:light.light*gain,grade:{...light.grade,exposure:light.grade.exposure*gain}};
}

export function arrivalOpacity(line,t,opening=null){
 if(opening?.standby)return 0;
 if(line.entryMode==='first-light')return line.introDuration?smooth(line.awakenAtSec-.7,line.awakenAtSec,t):1;
 if(line.entryMode==='theatre-lights')return t>=line.awakenAtSec?1:0;
 if(opening?.preset==='standby')return opening.actor;
 if(t>=line.awakenAtSec)return 1;
 if(line.introDuration)return smooth(line.awakenAtSec-.7,line.awakenAtSec,t);
 if(line.entryMode==='blackout-drop')return smooth(line.awakenAtSec-.14,line.awakenAtSec,t);
 if(line.entryMode==='spotlight-reveal')return smooth(line.awakenAtSec-1.65,line.awakenAtSec,t);
 return 1;
}
