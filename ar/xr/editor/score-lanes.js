import {compileCurves} from '../show-motion.js';
import {resolveAnchor,STAGES} from '../show-blueprint.js';
import {mainTrack,presentationLine,usesTransition} from '../show-timing.js';
import {div,node} from './controls.js';
import {tracks,curves,kinds,actionTimes} from './authoring.js';

const $=id=>document.getElementById(id);
const seconds=t=>+t.toFixed(3)+' s';
const pct=(v,d)=>100*v/d+'%';

export function drawAudio(editor,line){
 const {audio}=editor.show;
 const {introDuration,duration,awakenAtSec,transitionSec}=line;
 const sound=(slot,track,fallback,lane,tag,start,end)=>{
  const item=editor.api.catalog.audio.find(a=>a.id===track?.mediaId);
  const name=item?.originalName??(track?.kind==='stage'?STAGES[track.stageId].name+' · 原声':track?'静音':fallback);
  $(tag).textContent=end>start?seconds(end-start):'未启用';
  $(lane).replaceChildren();
  if(end<=start){
   $(lane).append(div('empty-lane',slot==='introTrack'?'开启 14 秒序章后播放':'沿用主曲，可在配乐中添加提示音'));
   return;
  }
  const bar=div('audio-clip',name);
  bar.dataset.audio=slot;
  bar.title=[tracks[slot],name,seconds(start)+' – '+seconds(end)].join(' · ');
  bar.style.left=pct(start,duration);bar.style.width=pct(end-start,duration);
  const length=item?.durationSec??(track?.kind==='stage'?28:null);
  if(length&&audio.fit!=='loop'&&slot==='mainTrack'){
   const offset=audio.offsetSec+(introDuration?editor.show.timeline.awakenAtSec:0);
   const extent=Math.max(0,Math.min(end-start,length-offset));
   bar.style.setProperty('--silence',pct(Math.max(0,Math.min(end-start,-offset)),end-start));
   bar.style.setProperty('--end',pct(extent,end-start));
  }
  $(lane).append(bar);
  if(end-start<duration*.15){
   const label=div('score-caption',name+' · '+seconds(end-start));
   label.style.left=pct(end,duration);
   if(end>duration*.65){label.style.left='auto';label.style.right=pct(duration-start,duration);}
   $(lane).append(label);
  }
 };
 sound('introTrack',audio.introTrack,'星光前奏','laneIntro','introTag',0,introDuration?transitionSec:0);
 sound('transitionCue',audio.transitionCue,'空间风铃','laneTransition','cueTag',
  usesTransition(line,audio)?transitionSec:awakenAtSec,awakenAtSec);
 sound('mainTrack',mainTrack(audio),'静音','laneMain','mainTag',introDuration,duration);
}

export function drawMarkers(editor,lane,duration){
 const items=editor.show.actionCues??[];
 for(const cue of items){
  for(const {take,t} of actionTimes(editor.show,cue,editor.viewport.clipLength)){
   const label=kinds[cue.kind]+' · '+seconds(t)+' · 素材 '+seconds(cue.actorClipTime);
   const pin=node('button','action-pin');
   pin.title=label;pin.setAttribute('aria-label',label);
   pin.style.left=pct(t,duration);pin.dataset.marker=cue.id;
   pin.dataset.time=t;pin.dataset.take=take;
   if(editor.inspector?.cueId===cue.id&&editor.selection==='@actions')pin.classList.add('chosen');
   lane.append(pin);
  }
 }
}

export function curvePoints(show){
 const line=presentationLine(show);
 return compileCurves(show,t=>resolveAnchor(t,show.timeline)+line.mainOffsetSec);
}

// Keys own the segment leaving them. Cubic controls at equal x intervals
// give the same smoothstep as the renderer with time linear along x.
export function curvePath(points,duration){
 if(!points.length)return 'M 0 50 H 1000';
 const x=p=>+(p.time/duration*1000).toFixed(4),y=p=>50*(2-p.value);
 const path=['M',0,y(points[0]),'H',x(points[0])];
 for(let i=1;i<points.length;i++){
  const a=points[i-1],b=points[i];
  const dx=(x(b)-x(a))/3;
  if(a.interpolation==='step')path.push('H',x(b),'V',y(b));
  else if(a.interpolation==='smooth')path.push('C',x(a)+dx,y(a),x(b)-dx,y(b),x(b),y(b));
  else path.push('L',x(b),y(b));
 }
 path.push('H',1000);
 return path.join(' ');
}

export function drawCurves(editor,line){
 const points=curvePoints(editor.show);
 for(const lane of document.querySelectorAll('.tl-lane[data-curve]')){
  const key=lane.dataset.curve,keys=points[key];
  $(key==='particleDensity'?'densityTag':'lightTag').textContent=keys.length+' 帧';
  const view=div('curve-plot');
  lane.replaceChildren(view);
  if(line.mainOffsetSec>0){
   const prefix=div('curve-mask','序章');
   prefix.style.width=pct(line.mainOffsetSec,line.duration);view.append(prefix);
  }
  const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');
  svg.setAttribute('viewBox','0 0 1000 100');svg.setAttribute('preserveAspectRatio','none');
  const path=document.createElementNS(svg.namespaceURI,'path');
  path.setAttribute('d',curvePath(keys,line.duration));
  path.setAttribute('vector-effect','non-scaling-stroke');
  svg.append(path);view.append(svg);
  if(!keys.length)view.append(node('span','add-hint','双击添加关键帧'));
  for(const p of keys){
   const dot=node('button','key-dot'+(editor.inspector.curveId===p.id?' chosen':''));
   dot.dataset.key=p.id;
   dot.style.left='clamp(5px, '+pct(p.time,line.duration)+', 100% - 5px)';dot.style.top=pct(2-p.value,2);
   dot.title=curves[key]+' · '+seconds(p.time)+' × '+p.value+(p.locked?' · 已锁定':'');
   dot.setAttribute('aria-label',dot.title);dot.classList.toggle('fixed',!!p.locked);view.append(dot);
  }
 }
}
