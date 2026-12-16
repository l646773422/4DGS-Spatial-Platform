import {WIDGET_TRIANGLES,resolveAnchor} from '../show-blueprint.js';
import {curveValue,matchesSource} from '../show-motion.js';
import {presentationLine,presentationTime} from '../show-timing.js';
import {curves,kinds,freshId,actionBinding,actionTimes,addWidget,scenery} from './authoring.js';
import {div,span,button,row,card,note,rawTime} from './controls.js';
import {curvePoints} from './score-lanes.js';

const round=n=>+n.toFixed(3);
const seconds=n=>round(n)+' s';
const now=panel=>panel.editor.viewport.director?.clock.time??0;
const choose=(panel,field,id)=>{
 panel[field]=id;
 panel.render();panel.editor.timeline.render();
};

function itemActions(panel,item,find,remove){
 const lock=button(item.locked?'解锁':'锁定',()=>panel.editor.edit(s=>{
  find(s).locked=!item.locked;
 }),'lockMarker');
 lock.setAttribute('aria-pressed',String(!!item.locked));
 const del=button('删除',()=>panel.editor.edit(remove),'removeMarker','btn ghost');
 del.disabled=!!item.locked;
 return div('insp-actions marker-actions',span('tag',item.by==='ai'?'AI':'人工'),lock,del);
}

export function curvePanel(panel){
 const {show,editor}=panel;
 const name=panel.curve??='particleDensity';
 const keys=curvePoints(show)[name];
 const key=keys.find(item=>item.id===panel.curveId)??keys[0];
 panel.curveId=key?.id;
 const group=div('seg-control');
 for(const [id,label] of Object.entries(curves)){
  const buttonEl=button(label,()=>editor.timeline.chooseKey(id,null),'',id===name?'active':'');
  buttonEl.dataset.curveTab=id;group.append(buttonEl);
 }
 const add=button('在播放头加帧',()=>{
  const t=now(panel);
  editor.timeline.insertKey(name,t,round(curveValue(keys,t)));
 },'addKeyframe');
 const list=div('key-grid',keys.map(k=>{
  const el=button(seconds(k.time),()=>{
   choose(panel,'curveId',k.id);
   editor.viewport.seek(k.time);
  },'','key-chip'+(k===key?' current':''));
  el.dataset.keyId=k.id;
  el.append(span('',(k.locked?'锁 · ':'')+'× '+k.value));
  return el;
 }));
 const result=[card('包络曲线',group,add,note('双击轨道加帧，拖动关键帧调整时间和倍率。按住 Alt 可临时关闭吸附。'))];
 if(!key)return result;
 const find=s=>s.curves[name].find(k=>k.id===key.id);
 const inputs=card(curves[name]+' · '+seconds(key.time),
  row('时间锚点',panel.input('时间锚点','keyTime',key.at,(s,v)=>{find(s).at=v;},{parse:rawTime})),
  row('倍率',panel.input('倍率','keyValue',key.value,(s,v)=>{find(s).value=v;},{type:'number',min:0,max:2})),
  panel.select('向后插值','keyInterpolation',key.interpolation,[['linear','线性'],['smooth','平滑'],['step','阶跃']],
   (s,v)=>{find(s).interpolation=v;}),
  note('时间可填主场秒数或 release+0.5 等锚点。倍率 1 保持原值。'));
 inputs.disabled=!!key.locked;
 return [...result,inputs,itemActions(panel,key,find,s=>{s.curves[name]=s.curves[name].filter(k=>k.id!==key.id);}),
  card('按演出时间定位',list)];
}

export function actionPanel(panel){
 const {editor,show}=panel,{viewport}=editor;
 const items=show.actionCues??[];
 const cue=items.find(c=>c.id===panel.cueId)??items[0];
 panel.cueId=cue?.id;
 const binding=()=>actionBinding(editor.show,viewport,panel.catalog);
 const requireBinding=()=>{
  const result=binding();
  if(!result.sourceSha256)throw Error('等待主演素材校验完成后再标记');
  return result;
 };
 const source=binding();
 const bound=item=>matchesSource(item,source.sourceId,source.sourceSha256);
 const add=button('标记当前姿态',()=>{
  let id;
  if(editor.edit(s=>{
   const at=viewport.scene.snapshot.clock.actorClipTime;
   const item={...requireBinding(),id:freshId(s,'cue'),kind:'lift',actorClipTime:round(at),duration:.55,side:'both',take:'both',by:'human'};
   (s.actionCues??=[]).push(item);id=item.id;
  }))choose(panel,'cueId',id);
 },'addAction');
 const ordered=[...items].sort((a,b)=>a.actorClipTime-b.actorClipTime);
 const chips=ordered.map(c=>{
  const chip=button(kinds[c.kind],()=>choose(panel,'cueId',c.id),'','key-chip'+(c===cue?' current':''));
  chip.dataset.cueId=c.id;
  chip.append(span('',(!bound(c)?'待校准 · ':c.locked?'锁 · ':'')+seconds(c.actorClipTime)));
  return chip;
 });
 const result=[card('素材时间 · '+seconds(viewport.clipLength??show.timeline.clipPeriod),add,div('key-grid',chips),
  note('标记绑定主演素材和版本。更换素材后，逐项检查姿态再重新绑定。'))];
 if(!cue)return result;
 const find=s=>s.actionCues.find(c=>c.id===cue.id);
 const pick=(label,id,prop,options)=>panel.select(label,id,cue[prop],options,(s,v)=>{find(s)[prop]=v;});
 const number=(label,id,prop,min,max)=>row(label,panel.input(label,id,cue[prop],
  (s,v)=>{find(s)[prop]=v;},{type:'number',min,max}));
 const times=actionTimes(show,cue,viewport.clipLength);
 const jump=times.map(({t,take})=>button((take==='first'?'首段 ':'再现 ')+seconds(t),()=>viewport.seek(t),'','btn ghost'));
 const fields=card(kinds[cue.kind]+' · '+seconds(cue.actorClipTime),
  pick('动作','actionKind','kind',Object.entries(kinds)),
  number('素材秒数','clipTime','actorClipTime',0,180),
  number('持续秒数','actionDuration','duration',.01,20),
  pick('应答侧','actionSide','side',[['left','左侧'],['right','右侧'],['both','双侧']]),
  pick('应用段落','actionTake','take',[['first','首段'],['second','再现'],['both','两段']]),
  times.length?div('insp-actions',jump):note('超出当前动作段，演出中不会触发。',true),
  !bound(cue)?note('素材已变化，此标记已停用。',true):null,
  button('绑定到当前主演版本',()=>editor.edit(s=>Object.assign(find(s),requireBinding())),'rebindAction','btn ghost'));
 fields.disabled=!!cue.locked;
 result.push(fields,itemActions(panel,cue,find,s=>{s.actionCues=s.actionCues.filter(c=>c.id!==cue.id);}));
 return result;
}

export function widgetLibrary(panel){
 const {editor}=panel;
 const budget=editor.viewport.budget;
 const items=Object.entries(scenery).map(([type,spec])=>{
  const add=button('＋ '+spec.name,()=>{
   let id;
   if(editor.edit(s=>{id=addWidget(s,type).id;}))editor.select(id);
  },'','asset-chip');
  add.dataset.addWidget=type;
  add.append(span('',WIDGET_TRIANGLES[type]+' 面'));
  return add;
 });
 const placed=(panel.show.widgets??[]).map(w=>button(scenery[w.type].name+' · '+w.id,()=>editor.select(w.id),'','btn ghost'));
 return [card('动态舞美组件',div('widget-grid',items),
  note('点击摆入，再在舞台拖动坐标轴。W 移动，E 旋转，R 缩放，G 贴地。')),
  card('每眼预算',row('绘制次数',budget.widgetDraws+' / 8'),row('三角面',budget.widgetTriangles+' / 15,000'),
   row('高斯点','0'),note('同类实例共享一次绘制。')),
  placed.length?card('已摆入 · '+placed.length,placed):null].filter(Boolean);
}

export function widgetPanel(panel,item){
 const {editor,show}=panel;
 const from=resolveAnchor(item.appear,show.timeline);
 const end=resolveAnchor(item.dissolve,show.timeline);
 const seek=()=>editor.viewport.seek(Math.max(presentationLine(show).introDuration,
  presentationTime(show,Math.min(from+.6,(from+end)/2))));
 const timer=item.type==='scoreboard'?row('倒计时 / 秒',panel.input('倒计时 / 秒','widgetTimer',item.countdown??'',
  (w,v)=>{
   if(!v.trim())delete w.countdown;
   else if(Number(v)>0&&Number(v)<=180)w.countdown=Number(v);
   else throw Error('倒计时应大于 0 且最多 180 秒');
  })):null;
 if(timer)timer.lastChild.placeholder='跟随结束时间';
 return [card(scenery[item.type].name+' · '+WIDGET_TRIANGLES[item.type]+' 面',
  panel.coordinates('widget',{y:true}),panel.yaw('widget'),panel.range('比例','widgetScale','scale',.1,5),
  panel.color('灯色','widgetColor','color',item.color),
  panel.range('强度','widgetIntensity','intensity',0,2),
  panel.range('动效速度','widgetSpeed','speed',0,3),timer,
  div('insp-actions',button('定位出场',seek,'locateWidget','btn ghost'),
   button('删除组件',()=>editor.remove(item.id),'removeWidget','btn ghost'))),
  panel.window('widget'),button('返回舞美组件库',()=>editor.select('@widgets'),'backWidgets','btn ghost')];
}
