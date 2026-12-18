import {CUES,resolveAnchor} from '../show-blueprint.js';
import {findItem,assetNames} from './gizmo.js';
import {isNaturalReveal,presentationLine} from '../show-timing.js';
import {addKey,quantize,scenery} from './authoring.js';
import {drawAudio,drawCurves,drawMarkers} from './score-lanes.js';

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
 if(timeline.continuous)return [{type:'loop',start:w,end:timeline.duration,title:'原速循环 · 每 '+round(clip)+'s 重播动作'}];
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
  this.view='scene';
  this.lanes=$('tlLanes');
  for(const btn of document.querySelectorAll('.track-tabs button'))btn.onclick=()=>{
   this.setView(btn.dataset.view);
   if(this.view==='curves')editor.select('@curves');
   else if(this.view==='score')editor.select('@music');
   this.render();
  };
  this.lanes.ondblclick=e=>{
   // Scrubbing captures the pointer on the container, so dblclick can
   // target it even when both presses were on the same curve.
   const hit=document.elementFromPoint(e.clientX,e.clientY);
   const lane=hit?.closest('[data-curve]');
   if(lane&&!hit.closest('[data-key]'))this.insertKey(lane.dataset.curve,this.toTime(e.clientX),this.valueAt(lane,e),this.snap&&!e.altKey);
  };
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
   $('btnSnap').setAttribute('aria-pressed',String(this.snap));
   $('btnSnap').textContent=this.snap?'吸附 ¼ 拍':'自由拖动';
  };
  $('btnRewind').onclick=()=>editor.viewport.rewind();
  $('btnPlay').onclick=()=>editor.viewport.play();
  this.lanes.onkeydown=e=>{
   if(e.target.dataset.key&&['Enter',' '].includes(e.key)){
    e.preventDefault();this.chooseKey(e.target.closest('[data-curve]').dataset.curve,e.target.dataset.key);return;
   }
   if(e.target.dataset.marker&&['Enter',' '].includes(e.key)){
    e.preventDefault();this.chooseAction(e.target);return;
   }
   const cue=e.target.dataset.cue;
   if(!cue||!['ArrowLeft','ArrowRight'].includes(e.key))return;
   e.preventDefault();
   if(cue==='awaken'&&editor.show.opening?.enabled)return;
   const dt=(e.key==='ArrowLeft'?-1:1)*(e.shiftKey?1:this.snap?15/editor.show.timeline.bpm:.01);
   editor.edit(s=>moveCue(s.timeline,cue,s.timeline[cue+'AtSec']+dt));
   this.lanes.querySelector('[data-cue="'+cue+'"]')?.focus();
  };
 }
 setView(view){
  this.view=view;
  $('trackBody').dataset.view=view;
  for(const btn of document.querySelectorAll('.track-tabs button'))btn.setAttribute('aria-pressed',String(btn.dataset.view===view));
  $('trackHelp').textContent={scene:'拖动菱形调整节点 · 拖动色条调整时间窗',
   score:'转场跟随苏醒首拍 · 点击任意轨道定位',curves:'双击加帧 · 拖动改时刻与强度'}[view];
 }
 chooseAction(el){
  const {editor}=this;
  editor.inspector.cueId=el.dataset.marker;
  editor.select('@actions');editor.inspector.render();
  editor.viewport.seek(+el.dataset.time);
  this.render();
 }
 chooseKey(name,id){
  const {editor}=this;
  this.setView('curves');
  editor.inspector.curve=name;editor.inspector.curveId=id;
  editor.select('@curves');editor.inspector.render();this.render();
 }
 insertKey(name,t,value,snap=this.snap){
  const {editor}=this;
  const line=presentationLine(editor.show);
  const at=round(clamp(quantize(t,line,snap)-line.mainOffsetSec,0,editor.show.timeline.duration));
  let key;
  if(editor.edit(show=>{key=addKey(show,name,at,value);}))this.chooseKey(name,key.id);
 }
 valueAt(lane,e){
  const {top,height}=lane.querySelector('.curve-plot').getBoundingClientRect();
  return Math.round(100*clamp(2*(1-(e.clientY-top)/height),0,2))/100;
 }
 toTime(clientX){
  const rect=this.lanes.getBoundingClientRect();
  const {duration}=this.line;
  return clamp((clientX-rect.left)/rect.width*duration,0,duration);
 }
 down(e){
  if(e.button!==0||this.drag||!this.editor.viewport.ready)return;
  const cue=e.target.closest('[data-cue]')?.dataset.cue;
  const bar=e.target.closest('[data-item]');
  const {editor}=this;
  const start=this.toTime(e.clientX);
  const line=this.line;
  if(cue==='awaken'&&line.introDuration){editor.viewport.seek(line.awakenAtSec);return;}
  const drag={pointer:e.pointerId,start,cue,line};
  const key=e.target.closest('[data-key]'),marker=e.target.closest('[data-marker]');
  if(marker){e.preventDefault();this.chooseAction(marker);return;}
  if(key){
   const lane=key.closest('[data-curve]'),name=lane.dataset.curve,id=key.dataset.key;
   const p=editor.show.curves[name].find(row=>row.id===id);
   this.chooseKey(name,id);
   if(p.locked)return;
   Object.assign(drag,{name,id,lane,at:p.at});
  }else if(bar){
   const id=bar.dataset.item,row=findItem(editor.show,id);
   editor.select(id);
   if(row.locked)return;
   const keys='start' in row?['start','end']:['appear','dissolve'];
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
  const offset=drag.line.mainOffsetSec;
  const snap=n=>quantize(n,drag.line,this.snap&&!e.altKey)-offset;
  this.editor.edit(show=>{
   const line=show.timeline;
   if(drag.cue){moveCue(line,drag.cue,snap(t));return;}
   if(drag.name){
    const key=show.curves[drag.name].find(p=>p.id===drag.id);
    key.at=shiftAnchor(drag.at,clamp(snap(t),0,line.duration),line);
    key.value=this.valueAt(drag.lane,e);
    return;
   }
   const item=findItem(show,drag.id);
   const [a,b]=drag.bounds,[from,to]=drag.keys;
   const gap=Math.min(.1,b-a);
   if(drag.edge==='l')item[from]=shiftAnchor(drag.raw[0],clamp(snap(t),0,b-gap),line);
   else if(drag.edge==='r')item[to]=shiftAnchor(drag.raw[1],clamp(snap(t),a+gap,line.duration),line);
   else{
    const delta=clamp(snap(a+offset+t-drag.start)-a,-a,line.duration-b);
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
   const beat=60/bpm,px=beat/duration*ruler.clientWidth;
   const factor=px<5?4:px>=12?.25:1;
   for(let i=Math.ceil(-awakenAtSec/(beat*factor));;i++){
    const t=awakenAtSec+i*beat*factor;
    if(t>=duration)break;
    place(ruler,'tl-beat'+(i*factor%1?' quarter':i*factor%4?'':' downbeat'),'',100*t/duration);
   }
  }
  $('bpmTag').textContent=bpm+' BPM';
  $('btnBeatGrid').textContent=bpm+' BPM 网格';
 }
 drawBars(lane,items,line){
  const segments=items.map(item=>{
   const a=item.start??item.appear,b=item.end??item.dissolve;
   const at=value=>clamp(resolveAnchor(value,this.editor.show.timeline)+line.mainOffsetSec,0,line.duration);
   return {item,a,b,start:at(a),end:at(b)};
  });
  const top=lane.scrollTop;
  lane.replaceChildren();
  const rows=packRows(segments);
  rows.forEach((row,index)=>{
   for(const {item,a,b,start,end} of row){
    if(end<=start)continue;
    const name=scenery[item.type]?.name??fxNames[item.type]??item.name??assetNames[item.assetId]??'展示桌';
    const kind=scenery[item.type]?'widget':item.type?(['ambient-dust','follow-shaft','twilight-sky','floor-sigil'].includes(item.type)?'fx alt':'fx'):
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
  const {show}=this.editor,line=presentationLine(show),{duration}=line;
  this.line=line;
  $('tcDur').textContent=line.continuous?'∞':timecode(duration);
  this.drawRuler(line);
  const acts=$('laneActs'),clip=$('laneCoverage');
  acts.replaceChildren();clip.replaceChildren();
  const scale=acts.clientWidth/duration;
  const pins=CUES.map(cue=>line[cue+'AtSec']*scale);
  line.acts.forEach((act,i)=>{
   const at=v=>clamp(resolveAnchor(v,show.timeline)+line.mainOffsetSec,0,duration);
   const a=at(act.start),b=at(act.end);
   if(b<=a) return;
   const strip=place(acts,'act-seg a'+i%3,'',100*a/duration,100*(b-a)/duration);
   let x=a*scale+8,left=x,width=0;
   for(const pin of [...pins,b*scale+28]){
    const space=Math.min(b*scale-6,pin-34)-x;
    if(space>width){left=x;width=space;}
    if(pin>b*scale)break;
    x=Math.max(x,pin+34);
   }
   if(width<34)return;
   const label=place(strip,'act-title',width<76?act.name:'第 '+(i+1)+' 幕 · '+act.name);
   label.style.left=(left-a*scale)+'px';label.style.maxWidth=width+'px';
  });
  if(line.introDuration){
   const intro=place(acts,'act-seg prologue','序章 · '+line.introDuration+' s',0,100*line.introDuration/duration);
   intro.title='虫洞 · 翻书 · 艺人卡 · 粒子标题';
  }
  let last=-Infinity;
  for(const cue of CUES){
   const time=line[cue+'AtSec'],label=cueNames[cue]+' '+round(time)+'s';
   const pin=place(acts,'cue-pin'+(this.drag?.cue===cue?' dragging':''),'',100*time/duration);
   const fixed=!!line.introDuration&&cue==='awaken';
   pin.dataset.cue=cue;pin.title=fixed?'长序首拍固定在 '+line.introDuration+' 秒':label;pin.tabIndex=0;
   if(fixed)pin.setAttribute('aria-disabled','true');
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
  drawMarkers(this.editor,clip,duration);
  if(this.view==='score'){drawAudio(this.editor,line);return;}
  if(this.view==='curves'){drawCurves(this.editor,line);return;}
  const active=show.effects.filter(f=>f.enabled&&f.type!=='floating-emblem'&&!(f.type==='star-core'&&(line.introDuration||line.entryMode!=='statue-awaken'))&&
   !(f.type==='twilight-sky'&&(line.introDuration||isNaturalReveal(line.entryMode))));
  const props=[...show.tables,...show.props,...(show.widgets??[])];
  $('fxCountTag').textContent=active.length+' / 7';
  $('propCountTag').textContent=props.length+' 件';
  this.drawBars($('laneEffects'),active,line);
  this.drawBars($('laneProps'),props,line);
 }
 tick({clock,evaluated}){
  const line=this.line??presentationLine(this.editor.show);
  $('tcNow').textContent=timecode(clock.time);
  $('playhead').style.left=100*Math.min(1,clock.time/line.duration)+'%';
  $('actBadge').textContent=clock.time<line.introDuration?'序章':line.continuous&&clock.time>=line.awakenAtSec?'循环起舞':evaluated?.act?.name??(clock.ended?'谢幕':'预演');
  const play=clock.ended?'↺ 重播':clock.playing?'Ⅱ 暂停':'▶ 播放';
  if($('btnPlay').textContent!==play)$('btnPlay').textContent=play;
 }
}
