import {CUES,resolveAnchor} from '../show-blueprint.js';
import {findItem,assetNames} from './gizmo.js';

export const fxNames={'twilight-sky':'星夜穹顶','star-core':'星核引导','floating-emblem':'悬空信物',
 'follow-shaft':'跟随光柱','particle-swarm':'环绕粒子群','floor-sigil':'地面阵法',
 'ambient-dust':'漂浮微尘','lotus-relic':'流金莲灯'};
export const cueNames={awaken:'苏醒',petal:'信物',freeze:'定格',release:'释放',dissolve:'消散'};
const clamp=(v,lo,hi)=>Math.min(hi,Math.max(lo,v));
const round=n=>Math.round(n*1000)/1000;
const $=id=>document.getElementById(id);
const pad=x=>String(x).padStart(2,'0');
function timecode(value){
 const n=Math.round(value*100);
 return pad(Math.floor(n/6000))+':'+pad(Math.floor(n/100)%60)+'.'+pad(n%100);
}

export function packRows(segments){
 const rows=[];
 for(const segment of [...segments].sort((a,b)=>a.start-b.start||b.end-a.end)){
  const row=rows.find(row=>row.at(-1).end<=segment.start);
  if(row)row.push(segment);
  else rows.push([segment]);
 }
 return rows;
}

export function coverage(timeline,clip=timeline.clipPeriod){
 const {awakenAtSec:w,freezeAtSec:f,releaseAtSec:r,dissolveAtSec:d,clipPeriod}=timeline;
 const rows=[];
 function take(start,end,title){
  const cut=Math.min(end,start+clipPeriod);
  const length=(cut-start)*clip/clipPeriod;
  rows.push({type:'ok',start,end:cut,title:title+'  0 → '+length.toFixed(1)+'s'});
  if(cut<end-1e-6)rows.push({type:'loop',start:cut,end,title:'超出周期 · 循环'});
 }
 take(w,f,'正向片段');
 rows.push({type:'hold',start:f,end:r,title:'定格'});
 take(r,d,'高潮重播');
 return rows;
}

export function moveCue(timeline,cue,seconds){
 const i=CUES.indexOf(cue);
 const from=i===0?0:timeline[CUES[i-1]+'AtSec'];
 const to=i===CUES.length-1?timeline.duration:timeline[CUES[i+1]+'AtSec'];
 timeline[cue+'AtSec']=round(clamp(seconds,from+.2,to-.2));
}

export function shiftAnchor(previous,time,timeline){
 if(typeof previous==='number')return round(time);
 const anchor=previous.match(/^[a-z]+/)[0];
 const offset=round(time-resolveAnchor(anchor,timeline));
 return offset?anchor+(offset>0?'+':'')+offset:anchor;
}

function place(parent,cls,text,left,width){
 const el=document.createElement('div');
 el.className=cls;el.textContent=text;
 if(left!=null)el.style.left=left+'%';
 if(width!=null)el.style.width=width+'%';
 parent.append(el);
 return el;
}

export class Timeline{
 constructor(editor){
  this.editor=editor;this.grid=true;this.snap=true;
  this.lanes=$('tlLanes');
  this.lanes.addEventListener('pointerdown',e=>this.down(e));
  this.lanes.addEventListener('pointermove',e=>this.move(e));
  for(const name of ['pointerup','lostpointercapture','pointercancel'])
   this.lanes.addEventListener(name,e=>this.up(e));
  $('btnBeatGrid').onclick=()=>{
   this.grid=!this.grid;
   $('btnBeatGrid').classList.toggle('active',this.grid);
   this.render();
  };
  $('btnSnap').onclick=()=>{
   this.snap=!this.snap;
   $('btnSnap').classList.toggle('active',this.snap);
  };
  $('btnRewind').onclick=()=>editor.viewport.rewind();
  $('btnPlay').onclick=()=>editor.viewport.play();
  this.lanes.onkeydown=e=>{
   const cue=e.target.dataset.cue;
   if(!cue||!['ArrowLeft','ArrowRight'].includes(e.key))return;
   e.preventDefault();
   const dt=(e.key==='ArrowLeft'?-1:1)*(e.shiftKey?1:.1);
   editor.edit(s=>moveCue(s.timeline,cue,s.timeline[cue+'AtSec']+dt));
   this.lanes.querySelector('[data-cue="'+cue+'"]')?.focus();
  };
 }
 toTime(clientX){
  const rect=this.lanes.getBoundingClientRect();
  const {duration}=this.editor.show.timeline;
  return clamp((clientX-rect.left)/rect.width*duration,0,duration);
 }
 down(e){
  if(e.button!==0||this.drag||!this.editor.viewport.ready)return;
  const cue=e.target.closest('[data-cue]')?.dataset.cue;
  const bar=e.target.closest('[data-item]');
  const {editor}=this;
  const start=this.toTime(e.clientX);
  const drag={pointer:e.pointerId,start,cue};
  if(bar){
   const id=bar.dataset.item,row=findItem(editor.show,id);
   editor.select(id);
   if(row.locked)return;
   const keys=row.type?['start','end']:['appear','dissolve'];
   const raw=keys.map(k=>row[k]);
   Object.assign(drag,{id,keys,raw,bounds:raw.map(t=>resolveAnchor(t,editor.show.timeline)),edge:e.target.dataset.edge});
  }else if(!cue){
   drag.seek=true;
   editor.viewport.preview(start);
  }
  this.drag=drag;
  e.preventDefault();this.lanes.setPointerCapture(e.pointerId);
 }
 move(e){
  const drag=this.drag;
  if(!drag||e.pointerId!==drag.pointer)return;
  const t=this.toTime(e.clientX);
  if(drag.seek){this.editor.viewport.preview(t);return;}
  const snap=n=>this.snap?Math.round(n*10)/10:round(n);
  this.editor.edit(show=>{
   const line=show.timeline;
   if(drag.cue){moveCue(line,drag.cue,snap(t));return;}
   const item=findItem(show,drag.id);
   const [a,b]=drag.bounds,[from,to]=drag.keys;
   const gap=Math.min(.1,b-a);
   if(drag.edge==='l')item[from]=shiftAnchor(drag.raw[0],clamp(snap(t),0,b-gap),line);
   else if(drag.edge==='r')item[to]=shiftAnchor(drag.raw[1],clamp(snap(t),a+gap,line.duration),line);
   else{
    const delta=clamp(snap(t-drag.start),-a,line.duration-b);
    item[from]=shiftAnchor(drag.raw[0],a+delta,line);
    item[to]=shiftAnchor(drag.raw[1],b+delta,line);
   }
  },'timeline','timeline');
 }
 up(e){
  const drag=this.drag;
  if(!drag||e.pointerId!==drag.pointer)return;
  this.drag=null;
  if(drag.seek)this.editor.viewport.commitPreview();
  else this.editor.end();
 }
 drawRuler(line){
  const {duration,bpm,awakenAtSec}=line;
  const ruler=$('tlRuler');
  const secondsPerTick=duration/Math.max(1,ruler.clientWidth)*46;
  const step=[.5,1,2,5,10,15,30,60].find(k=>k>=secondsPerTick)??60;
  ruler.replaceChildren();
  for(let i=0;i<duration;i+=step)place(ruler,'tl-tick',i+'s',100*i/duration);
  if(this.grid){
   const beat=60/bpm,factor=beat/duration*ruler.clientWidth<5?4:1;
   for(let i=Math.ceil(-awakenAtSec/(beat*factor));;i++){
    const t=awakenAtSec+i*beat*factor;
    if(t>=duration)break;
    place(ruler,'tl-beat'+(i*factor%4?'':' downbeat'),'',100*t/duration);
   }
  }
  $('bpmTag').textContent=bpm+' BPM';
  $('btnBeatGrid').textContent=bpm+' BPM 网格';
 }
 drawBars(lane,items,line){
  const segments=items.map(item=>{
   const a=item.start??item.appear,b=item.end??item.dissolve;
   return {item,a,b,start:resolveAnchor(a,line),end:resolveAnchor(b,line)};
  });
  const top=lane.scrollTop;
  lane.replaceChildren();
  const rows=packRows(segments);
  rows.forEach((row,index)=>{
   for(const {item,a,b,start,end} of row){
    const name=fxNames[item.type]??item.name??assetNames[item.assetId]??'展示桌';
    const kind=item.type?(['ambient-dust','follow-shaft','twilight-sky','floor-sigil'].includes(item.type)?'fx alt':'fx'):
     item.assetId?'prop':'table';
    const el=place(lane,'clip-bar '+kind+(item.id===this.editor.selection?' selected':''),'',
     100*start/line.duration,100*(end-start)/line.duration);
    el.dataset.item=item.id;el.dataset.start=start;el.dataset.end=end;
    el.style.top=(2+index*18)+'px';el.title=name+' · '+a+' → '+b;
    place(el,'clip-title',name);
    place(el,'anchor-chip',String(a)+' → '+b);
    if(!item.locked)for(const edge of ['l','r'])place(el,'clip-handle '+edge,'').dataset.edge=edge;
    else el.classList.add('locked');
   }
  });
  lane.scrollTop=top;
  if(!rows.length)place(lane,'empty-lane',lane.id==='laneProps'?'在左侧素材架添加展示桌或道具':'从大纲启用特效');
 }
 render(){
  const {show}=this.editor,line=show.timeline,{duration}=line;
  $('tcDur').textContent=timecode(duration);
  this.drawRuler(line);
  const acts=$('laneActs'),clip=$('laneCoverage');
  acts.replaceChildren();clip.replaceChildren();
  const scale=acts.clientWidth/duration;
  const pins=CUES.map(cue=>line[cue+'AtSec']*scale);
  line.acts.forEach((act,i)=>{
   const a=resolveAnchor(act.start,line),b=resolveAnchor(act.end,line);
   const strip=place(acts,'act-seg a'+i%3,'',100*a/duration,100*(b-a)/duration);
   let x=a*scale+8,left=x,width=0;
   for(const pin of [...pins,b*scale+28]){
    const space=Math.min(b*scale-6,pin-34)-x;
    if(space>width){left=x;width=space;}
    if(pin>b*scale)break;
    x=Math.max(x,pin+34);
   }
   const label=place(strip,'act-title','第 '+(i+1)+' 幕 · '+act.name);
   label.style.left=(left-a*scale)+'px';label.style.maxWidth=width+'px';
  });
  let last=-Infinity;
  for(const cue of CUES){
   const time=line[cue+'AtSec'],label=cueNames[cue]+' '+round(time)+'s';
   const pin=place(acts,'cue-pin'+(this.drag?.cue===cue?' dragging':''),'',100*time/duration);
   pin.dataset.cue=cue;pin.title=label;pin.tabIndex=0;
   pin.setAttribute('role','slider');pin.setAttribute('aria-label',cueNames[cue]);
   pin.setAttribute('aria-valuenow',time);pin.setAttribute('aria-valuemax',duration);
   place(pin,'cue-diamond','');
   if((time-last)*scale>68){
    const tag=place(pin,'cue-tag',label);
    tag.style.left=(clamp(time*scale,34,acts.clientWidth-34)-time*scale)+'px';last=time;
   }
  }
  const clipLength=this.editor.viewport.clipLength??line.clipPeriod;
  $('clipTag').textContent=round(clipLength)+'s';
  for(const {type,start,end,title} of coverage(line,clipLength)){
   const segment=place(clip,'cov-seg '+type,title,100*start/duration,100*(end-start)/duration);
   segment.title=title;
  }
  const active=show.effects.filter(f=>f.enabled),props=[...show.tables,...show.props];
  $('fxCountTag').textContent=active.length+' / 8';
  $('propCountTag').textContent=props.length+' 件';
  this.drawBars($('laneEffects'),active,line);
  this.drawBars($('laneProps'),props,line);
 }
 tick({clock,evaluated}){
  const line=this.editor.show.timeline;
  $('tcNow').textContent=timecode(clock.time);
  $('playhead').style.left=100*clock.time/line.duration+'%';
  $('actBadge').textContent=evaluated?.act?.name??(clock.ended?'谢幕':'预演');
  const play=clock.ended?'↺ 重播':clock.playing?'Ⅱ 暂停':'▶ 播放';
  if($('btnPlay').textContent!==play)$('btnPlay').textContent=play;
 }
}
