import {resolveAnchor} from '../show-blueprint.js';
import {actionSource} from '../show-motion.js';
import {presentationLine} from '../show-timing.js';

export const sections={
 '@stage':['舞台与光影','STAGE'],'@music':['配乐与交互','AUDIO'],'@timeline':['时间轴','CUES'],
 '@opening':['序章与艺人','BOOK'],'@curves':['关键帧曲线','CURVES'],'@actions':['动作标记','MOTION'],
 '@widgets':['动态舞美','SET']
};
export const curves={particleDensity:'粒子密度',lightIntensity:'灯组强度'};
export const kinds={lift:'举臂',sleeve:'送袖',low:'低位',open:'展开'};
export const tracks={introTrack:'序章曲',transitionCue:'转场提示音',mainTrack:'主舞台曲'};

// Local origin, editable bounds in metres and suggested placement for each mesh.
export const scenery={
 'scoreboard':{name:'电子计分牌',size:[1.53,.72,.1],base:-.36,position:[-1.36,1.72,-.4]},
 'halo-ring':{name:'柔光环',size:[1.9,1.9,.08],base:-.95,position:[0,1.28,-.84]},
 'basketball-hoop':{name:'篮球架',size:[1.43,1.12,.62],base:-.67,position:[1.48,1.62,-.63]},
 'balloon-cluster':{name:'气球簇',size:[1.08,1.96,1],base:0,position:[1.47,0,-.26]},
 'crystal-shards':{name:'水晶碎片',size:[1.18,1.46,1.12],base:0,position:[-1.25,0,.23]},
 'top-light-rig':{name:'顶灯阵列',size:[2.16,.42,.36],base:-.21,position:[0,2.25,-.55]}
};

export function freshId(show,prefix){
 const ids=new Set([show.cast,show.props,show.tables,show.effects,show.timeline.acts,show.widgets,show.actionCues,
  show.curves?.particleDensity,show.curves?.lightIntensity].flat().map(o=>o?.id));
 let i=1;
 while(ids.has(prefix+'-'+i))i++;
 return prefix+'-'+i;
}

export function addWidget(show,type){
 const config=scenery[type];
 if(!config)throw Error('未知舞美组件');
 const items=show.widgets??=[];
 if(items.length>=24)throw Error('每场最多 24 件舞美组件');
 const position=[...config.position];
 position[2]-=.33*items.filter(item=>item.type===type).length;
 const item={id:freshId(show,type),type,position,yaw:0,scale:.84,
  color:type==='scoreboard'?[1,.56,.21]:[.34,.78,1],speed:1,intensity:1,appear:'start',dissolve:'end',by:'human'};
 if(type==='scoreboard')item.countdown=show.timeline.duration;
 items.push(item);
 return item;
}

export function setTrack(show,slot,source){
 const {audio}=show;
 if(slot==='mainTrack'){
  if(show.schemaVersion===1&&!audio.mainTrack)audio.source=source;
  else{
   audio.mainTrack=source;
   delete audio.source;
  }
  audio.offsetSec=0;
 }else if(source)audio[slot]=source;
 else delete audio[slot];
}

// Beat zero is the first downbeat, even if the original opening is replaced.
export function quantize(t,line,enabled=true){
 const {awakenAtSec:beat,bpm}=line,unit=15/bpm;
 const n=enabled?beat+Math.round((t-beat)/unit)*unit:t;
 return Math.max(0,Math.min(line.duration,Number(n.toFixed(3))));
}

export function addKey(show,name,time,value){
 const list=(show.curves??={})[name]??=[];
 if(list.length>=128)throw Error('每条曲线最多 128 个关键帧');
 if(list.some(k=>Math.abs(resolveAnchor(k.at,show.timeline)-time)<1e-6))throw Error('该时刻已有关键帧');
 const key={id:freshId(show,name),at:time,value,interpolation:'smooth',by:'human'};
 list.push(key);
 return key;
}

export function actionBinding(show,viewport,catalog){
 const actor=show.cast[0].source,scene=viewport.scene,motion=scene?.motions[0];
 const sourceId=actionSource(actor);
 const active=scene?.blueprint?.cast[0].source;
 const local=actor.kind==='local-media'?catalog.sequences:catalog.actors;
 const meta=local?.find(row=>row.id===(actor.mediaId??actor.assetId));
 const sha=active&&sourceId===actionSource(active)&&motion&&!viewport.busy?
  motion.entry.sha256??scene.media.readMotion(motion.token)?.sha256:null;
 return {sourceId,sourceSha256:sha||meta?.sha256};
}

export function actionTimes(show,cue,length){
 const line=presentationLine(show);
 const rate=length>0?length/line.clipPeriod:1;
 const slots=[];
 for(const [take,start,end] of [['first',line.awakenAtSec,line.freezeAtSec],['second',line.releaseAtSec,line.dissolveAtSec]]){
  if(cue.take!==take&&cue.take!=='both')continue;
  const t=start+cue.actorClipTime/rate;
  if(t<end&&t<start+line.clipPeriod)slots.push({take,t});
 }
 return slots;
}
