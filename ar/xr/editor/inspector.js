import {mainTrack,presentationLine,presentationTime} from '../show-timing.js';
import {STAGES,stageCover,EFFECT_TYPES,OBJECT_SPLATS,CUES,resolveAnchor,compileCueSheet} from '../show-blueprint.js';
import {findItem,assetNames,setTable} from './gizmo.js';
import {fxNames,cueNames,moveCue} from './timeline.js';
import {TapTempo} from './audio-prep.js';
import {field,setField,node,div,span,valueText,button,setA11y,badge,row,card,note,rawTime} from './controls.js';
import {sections,scenery,setTrack} from './authoring.js';
import {auxiliaryTracks,programmePanel} from './programme.js';
import {curvePanel,actionPanel,widgetLibrary,widgetPanel} from './score-inspector.js';

const $=id=>document.getElementById(id);
const limits={x:.29,z:.23};
const glyphs=['✧','✦','❀','╿','⁙','◎','⠿','♧'];
const toHex=rgb=>'#'+rgb.map(c=>Math.round(Math.min(1,c)*255).toString(16).padStart(2,'0')).join('');
const fromHex=color=>color.slice(1).match(/../g).map(s=>Number((parseInt(s,16)/255).toFixed(5)));
const swatches=['#fcdfae','#ffb49d','#c6b4fc','#8fc8fe','#7addcb','#ffffff'];
const metaOf=(catalog,id)=>catalog.find(m=>m.id===id);
const propName=p=>p.name||assetNames[p.assetId]||p.assetId||'展示桌';
const trackItems=show=>[...show.cast,...show.tables,...show.props,...(show.widgets??[]),...(show.actionCues??[]),...show.effects,...show.timeline.acts,
 ...(show.curves?.particleDensity??[]),...(show.curves?.lightIntensity??[])];
export function resizeTimeline(show,duration){
 const line=show.timeline;
 if(duration>=5&&duration<line.dissolveAtSec+.2){
  const ratio=duration/line.duration,scale=t=>Number((t*ratio).toFixed(3));
  let previous=0;
  CUES.forEach((key,index)=>{
   const prop=key+'AtSec';
   line[prop]=Number(Math.max(previous+.2,Math.min(duration-.2*(CUES.length-index),scale(line[prop]))).toFixed(3));
   previous=line[prop];
  });
  line.openingDuration=Math.max(.2,scale(line.openingDuration));
  for(const item of trackItems(show)){
   for(const key of ['start','end','appear','dissolve','at']){
    const value=item[key];
    if(typeof value==='number')item[key]=scale(value);
    if(typeof value==='string')item[key]=value.replace(/[0-9]+(?:\.[0-9]+)?$/,n=>String(scale(+n)));
   }
  }
 }
 line.duration=duration;
}

export class Inspector{
 constructor(editor){
  this.editor=editor;this.tap=new TapTempo();
  this.tree=$('outlineTree');this.body=$('inspectorBody');
  $('jumpEffects').onclick=()=>{
   this.tree.lastElementChild?.scrollIntoView({block:'start'});
   this.tree.lastElementChild?.querySelector('.tree-item, button')?.focus({preventScroll:true});
  };
  for(const btn of $('authoring').children)btn.onclick=()=>editor.select(btn.dataset.select);
  this.shelf();
 }
 get show(){return this.editor.show;}
 get catalog(){return this.editor.api.catalog;}
 get selection(){return this.editor.selection;}
 get target(){return this.subject(this.show);}
 subject(show){return findItem(show,this.selection)??show;}
 edit(fn,key=null,source=key?'field':null){
  return this.editor.edit(s=>fn(this.subject(s),s),key,source);
 }
 bind(el,apply,{live=false,parse=x=>x}={}){
  const update=()=>{
   const commit=(item,s)=>apply(item,parse(el.value),s);
   if(live)this.edit(commit,el.id);
   else if(el.tagName==='SELECT')this.edit(commit);
   else if(!this.edit(commit,null,'entry'))this.render();
  };
  if(live){
   el.oninput=update;
   el.onchange=()=>this.editor.end();
   el.onblur=()=>this.editor.history.end();
  }else{
   el.onchange=update;
   el.onkeydown=e=>{if(e.key==='Enter'&&el.tagName==='INPUT')el.blur();};
  }
  return el;
 }
 input(label,id,value,apply,{type='text',min,max,step='any',parse,live=false}={}){
  const el=setA11y(node(type==='area'?'textarea':'input','insp-input'),label);
  el.id=id;
  if(type!=='area')el.type=type;
  if(type==='number'){
   el.step=step;if(min!=null)el.min=min;if(max!=null)el.max=max;
   parse=v=>{if(!v.trim()||!el.validity.valid)throw Error('数值超出范围');return Number(v);};
  }
  el.value=value??'';
  return this.bind(el,apply,{parse,live});
 }
 entry(label,id,path,options={}){
  return row(label,this.input(label,id,field(this.target,path),(target,v)=>setField(target,path,v),options));
 }
 number(label,id,path,min,max,step){
  return this.entry(label,id,path,{type:'number',min,max,step});
 }
 select(label,id,value,options,apply){
  const el=setA11y(node('select','insp-select'),label);el.id=id;
  for(const [key,name] of options)el.add(new Option(name,key));
  el.value=value;
  return row(label,this.bind(el,apply));
 }
 choices(label,key,value,options,apply){
  const group=div('seg-control');
  group.style.gridTemplateColumns='repeat('+options.length+', minmax(0,1fr))';
  for(const [id,name] of options){
   const el=button(name,()=>this.edit((item,s)=>apply(item,id,s)),'',id===value?'active':'');
   el.dataset[key]=id;el.setAttribute('aria-pressed',String(id===value));group.append(el);
  }
  return row(label,group);
 }
 toggle(label,id,path,value=field(this.target,path),extra={}){
  const toggle=setA11y(button('',()=>this.edit(item=>setField(item,path,!value)),id,
   'toggle-pill'+(value?' on':'')),label);
  toggle.setAttribute('role','switch');toggle.setAttribute('aria-checked',String(!!value));
  Object.assign(toggle.dataset,extra);
  return row(label,toggle);
 }
 range(label,id,path,min,max,step=.01,fallback=1,display=v=>String(+v.toFixed(2))){
  const value=field(this.target,path)??fallback;
  const el=setA11y(node('input','insp-range'),label);
  Object.assign(el,{id,type:'range',min,max,step,value});
  const readout=valueText(display(value));
  this.bind(el,(target,v)=>{setField(target,path,v);readout.textContent=display(v);},{live:true,parse:Number});
  return row(label,el,readout);
 }
 color(label,id,path,value){
  const el=setA11y(node('input',''),label);
  Object.assign(el,{id,type:'color',value:toHex(value)});
  this.bind(el,(target,v)=>setField(target,path,fromHex(v)),{live:true});
  const group=div('swatches');
  for(const color of swatches){
   const swatch=setA11y(button('',()=>this.edit(item=>setField(item,path,fromHex(color))),'',''),label+' '+color);
   swatch.style.backgroundColor=color;
   if(id==='inTint'||id==='inGold')swatch.dataset[id==='inTint'?'tint':'gold']=color;
   group.append(swatch);
  }
  return row(label,group,el);
 }
 coordinates(prefix,{y=false}={}){
  const item=this.target;
  const grid=div('vec3-grid');
  const preset=this.editor.presets[this.show.stage.id].effects.find(f=>f.type===item.type)?.position;
  const position=item.position??preset;
  for(const [i,axis] of ['x','y','z'].entries()){
   const slot=item.slot,limit=slot?limits[axis]:100;
   const value=slot?(axis==='y'?.75:slot[axis]):axis==='y'&&item.type==='lotus-relic'?preset[1]:position[i];
   const el=this.input(axis.toUpperCase(),prefix+axis,Number(value.toFixed(3)),(row,n)=>{
    if(row.slot)row.slot[axis]=n;
    else (row.position??=[...position])[i]=n;
   },{type:'number',min:-limit,max:limit});
   el.disabled=i===1&&!y;el.className='';
   if(i===1&&slot)el.title='桌面高度固定为 0.75 米';
   grid.append(node('label','vec-cell a'+axis,span('',axis.toUpperCase()),el));
  }
  return div('insp-row',grid);
 }
 yaw(prefix){
  return this.range('朝向',prefix+'Yaw',this.target.slot?'slot.yaw':'yaw',-Math.PI,Math.PI,.005,0,
   n=>Math.round(n*180/Math.PI)+'°');
 }
 time(label,id,path){
  const value=field(this.target,path);
  const input=this.input(label,id,value,(target,n)=>setField(target,path,n),{parse:rawTime});
  input.classList.add('time');input.dataset.path=path;
  return row(label,input,valueText(+presentationTime(this.show,resolveAnchor(value,this.show.timeline)).toFixed(2)+'s'));
 }
 window(prefix){
  return card('显隐时间窗',this.time('出现',prefix+'Appear','appear'),this.time('消散',prefix+'Dissolve','dissolve'),
   note('输入秒数或节点偏移，如 awaken+0.5、end-1。'));
 }
 collaboration(item){
  const lock=this.toggle('锁定此项','inLock','locked');
  const notes=this.entry('备注','itemNotes','notes',{type:'area'});
  notes.querySelector('textarea').disabled=!!item.locked;
  return card('协作 · '+(item.by==='ai'?'AI':'人工'),lock,notes);
 }
 shelf(){
  const items=[{id:'display-table'},...this.catalog.objects];
  const buttons=items.map(({id,splats,name})=>{
   const label=assetNames[id]??name;
   const n=splats??OBJECT_SPLATS[id];
   const add=button(span('',label),()=>this.editor.add(id,label),'','asset-chip');
   add.append(node('small','',n?(n/1000).toFixed(1)+'k':'待测'));
   add.dataset.addAsset=id;add.title='摆入'+label;
   return add;
  });
  $('assetShelf').replaceChildren(...buttons);
 }
 outline(reveal=false){
  const {show,tree}=this;
  const old=tree.scrollTop;
  const group=(title,count,action)=>div('group-block',div('group-title',span('',title),
   action??span('count',count)));
  const leaf=(id,icon,title,sub,tag,dimmed=false)=>{
   const main=div('tree-main',div('tree-name',title),sub?div('tree-sub',sub):null);
   const selected=this.selection===id;
   const el=div('tree-item'+(selected?' selected':'')+(dimmed?' dimmed':''),
    span('tree-icon',icon),main,tag);
   el.tabIndex=0;el.setAttribute('role','button');el.dataset.select=id;
   el.setAttribute('aria-pressed',String(selected));el.title=title;
   el.onclick=()=>this.editor.select(id);
   el.onkeydown=e=>{if(e.target===el&&(e.key==='Enter'||e.key===' ')){e.preventDefault();el.click();}};
   return el;
  };
  const tag=item=>item.locked?badge('锁定','lock'):item.by==='ai'?badge('AI','ai'):badge('人工','human');
  const actor=show.cast[0];
  const set=group('舞台与演员','01');
  set.append(leaf('@stage','◇',STAGES[show.stage.id].name,'舞台与光影',badge('VR','ai')),
   leaf(actor.id,'人',actor.name||'主演员',actor.source.assetId??actor.source.mediaId,tag(actor)));
  const music=group('声音与编排','02');
  music.append(leaf('@music','♫','配乐与头显交互',null,badge(show.timeline.bpm+' BPM','decor')),
   leaf('@timeline','◷','时间轴与分幕',null,badge(show.timeline.continuous?'∞':+presentationLine(show).duration.toFixed(2)+'s','ai')));
  const props=group('展示桌与道具',show.props.length+show.tables.length,
   button('＋ 展示桌',()=>this.editor.add('display-table','展示桌'),'addTable','mini-add'));
  for(const row of [...show.tables,...show.props]){
   const name=propName(row);
   const type=row.assetId?(row.behavior==='decor'?badge('装饰','decor'):badge('可抓取','grab')):tag(row);
   props.append(leaf(row.id,row.assetId?'✦':'▱',name,row.tableId?'桌面 · '+row.tableId:null,row.locked?tag(row):type));
  }
  if(!show.tables.length&&!show.props.length)props.append(div('tree-empty','点击下方素材摆入舞台'));
  const effects=group('特效积木',show.effects.filter(f=>f.enabled&&f.type!=='floating-emblem').length+' / 7');
  EFFECT_TYPES.forEach((type,index)=>{
   if(type==='floating-emblem')return;
   const effect=show.effects.find(f=>f.type===type);
   if(!effect){
    const add=button('＋ '+fxNames[type],()=>this.editor.addEffect(type),'','btn ghost');
    effects.append(add);
    return;
   }
   const eye=button(effect.enabled?'◉':'○',e=>{
    e.stopPropagation();
    this.editor.edit(s=>{const fx=findItem(s,effect.id);fx.enabled=!fx.enabled;});
   },'','eye-btn'+(effect.enabled?'':' off'));
   eye.dataset.toggleFx=effect.id;eye.disabled=!!effect.locked;
   eye.title=(effect.enabled?'关闭':'启用')+fxNames[type];setA11y(eye,eye.title);
   effects.append(leaf(effect.id,glyphs[index],fxNames[type],null,[effect.locked?tag(effect):null,eye].filter(Boolean),!effect.enabled));
  });
  const collection=[set,music];
  if(show.widgets?.length){
   const widgets=group('动态舞美',show.widgets.length,button('＋ 舞美',()=>this.editor.select('@widgets'),'','mini-add'));
   for(const w of show.widgets)widgets.append(leaf(w.id,'◈',scenery[w.type].name,null,tag(w)));
   collection.push(widgets);
  }
  tree.replaceChildren(...collection,props,effects);
  for(const btn of $('authoring').children)btn.setAttribute('aria-pressed',String(this.selection===btn.dataset.select||
   btn.dataset.select==='@widgets'&&!!scenery[this.target.type]));
  tree.scrollTop=old;
  if(reveal)tree.querySelector('.selected')?.scrollIntoView({block:'nearest'});
  const locked=trackItems(show).filter(row=>row.locked).length;
  $('collabText').textContent=(show.meta?.author==='ai'?'AI 初稿':'人工编排')+' · '+locked+' 项锁定';
 }
 stage(){
  const {show,editor}=this;
  const choices=div('stage-thumbs');
  for(const [id,{name}] of Object.entries(STAGES)){
   const image=node('img','');image.src=stageCover(id);image.alt='';
   const choose=button(image,()=>{
    if(this.show.stage.id===id)return;
    const preset=editor.presets[id];
    editor.edit(s=>{
     const previous=s.stage.id;
     s.stage.id=id;
     if(s.subtitle===STAGES[previous].subtitle)s.subtitle=STAGES[id].subtitle;
     if(s.description===STAGES[previous].description)s.description=STAGES[id].description;
     s.atmosphere.tint=[...preset.atmosphere.tint];s.atmosphere.gold=[...preset.atmosphere.gold];
     if(mainTrack(s.audio).stageId===previous)mainTrack(s.audio).stageId=id;
     for(const effect of s.effects){
      const next=preset.effects.find(f=>f.type===effect.type);
      if(next?.motif&&!effect.locked)effect.motif=next.motif;
     }
    });
   },'','stage-thumb'+(id===show.stage.id?' active':''));
   choose.dataset.pickStage=id;
   choose.append(span('',name));choices.append(choose);
  }
  return [
   card('剧场舞台',choices),
   card('光影与色彩',this.color('主光色','inTint','atmosphere.tint',show.atmosphere.tint),
    this.color('流金色','inGold','atmosphere.gold',show.atmosphere.gold),
    this.range('光照强度','inLight','atmosphere.lightIntensity',0,3,.01),
    this.toggle('泛光 · 仅桌面','inBloom','atmosphere.desktopOnly.bloom'),
    this.range('桌面曝光','inExposure','atmosphere.desktopOnly.exposureBias',-3,3,.05,0)),
   card('剧目信息',this.entry('剧名','showTitle','title'),this.entry('副标题','subtitle','subtitle'),
    this.entry('简介','description','description',{type:'area'}),
    this.select('切台方式','transition',show.stage.transition,[['blueprint','蓝图转场'],['instant','立即切换']],
     (s,v)=>{s.stage.transition=v;}),
    this.toggle('减少动态效果','reducedMotion','stage.reducedMotion'),
    button('编辑演出时长与分幕',()=>editor.select('@timeline'),'gotoTimeline'))
  ];
 }
 actor(item){
  const {actors,sequences}=this.catalog;
  const {assetId,mediaId}=item.source;
  const assets=actors.map(a=>['catalog/'+a.id,a.name]);
  for(const clip of sequences)assets.push(['local/'+clip.id,'v'+clip.version+' · '+clip.id]);
  const asset=metaOf(actors,assetId);
  return [
   card('主演员 · 4DGS',this.select('素材','inActorAsset',mediaId?'local/'+mediaId:'catalog/'+assetId,assets,(a,v)=>{
    const [kind,id]=v.split('/');
    a.source=kind==='catalog'?{kind,assetId:id}:{kind:'local-media',mediaId:id};
   }),this.entry('名称','actorName','name'),
    this.editor.api.library.dynamic?button('刷新本地序列',()=>this.editor.refreshMedia(),'refreshMedia'):null,
    note('每场演出使用一位主演员。'+(asset?.travelWidth?'蓝框表示 '+asset.travelWidth+' m 表演包络。':'可从本机素材库选择已索引的序列。'))),
   card('舞台坐标 · 米',this.coordinates('a'),this.yaw('a'),
    this.range('演员身高','aHeight','height',.1,6,.01,1.6,n=>n.toFixed(2)+' m'),
    button('归零居中',()=>this.edit(a=>{a.position=[0,0,0];a.yaw=0;a.grounded=true;}),'btnCenterActor'))
  ];
 }
 table(item){
  return [
   card('展示桌 · 0.75 m',this.entry('名称','tbName','name'),this.coordinates('tb'),this.yaw('tb'),
    note('移动或转动展示桌时，桌面道具会一起移动。删除后，道具会落在舞台地面。')),
   this.window('tb'),
   button('删除展示桌',()=>this.editor.remove(item.id),'tbDel','btn delete')
  ];
 }
 prop(item){
  const editor=this.editor,tableId=item.tableId;
  const tables=[['','舞台地面'],...this.show.tables.map(t=>[t.id,propName(t)+' · '+t.id])];
  return [
   card('3DGS 道具',this.entry('名称','pName','name'),
    this.select('素材','pAsset',item.assetId,this.catalog.objects.map(a=>[a.id,assetNames[a.id]??a.name]),(p,id)=>{p.assetId=id;}),
    this.choices('行为','beh',item.behavior,[['decor','舞台装饰'],['grabbable','可抓取']],(p,mode)=>{
     p.behavior=mode;
     if(mode==='grabbable'){delete p.decorMotion;if(p.position)p.position[1]=0;}
     else p.decorMotion??={floatAmp:0,spinSpeed:0};
    }),
    item.behavior==='decor'?[
     this.range('漂浮振幅','pFloat','decorMotion.floatAmp',0,1,.01,0),
     this.range('自转速度','pSpin','decorMotion.spinSpeed',-8,8,.05,0),note('装饰动效仅在桌面预览，PICO 档保持静止。')]:
     note('点视口左上角「试抓」可抓起并抛出。重播时回到初始位置。')),
   card(tableId?'桌面槽位 · 米':'舞台坐标 · 米',
    this.select('放置于','pTableSel',tableId??'',tables,(p,id,s)=>{
     setTable(s,p,id||null);
     if(!id)p.position[1]=0;
    }),this.coordinates('p',{y:!tableId&&item.behavior==='decor'}),this.yaw('p'),
    this.range('等比缩放','pScale','scale',.1,5,.01,1,n=>n.toFixed(2)+'×'),
    button('贴地或贴桌 · G',()=>editor.ground(),'pSnapBtn')),
   this.window('p'),button('删除道具',()=>editor.remove(item.id),'pDel','btn delete')
  ];
 }
 effect(item){
  const {type}=item;
  const motif=type==='particle-swarm';
  const follow=type==='star-core'?'点火':null;
  const color=item.color??this.show.atmosphere.gold;
  return [card(fxNames[type],this.toggle('启用','fxEn','enabled'),
   this.time('起始锚点','fxStart','start'),this.time('结束锚点','fxEnd','end'),
   this.range('强度','fxInt','intensity',0,3),
   this.color('颜色','fxColor','color',color),
   button('跟随舞台流金色',()=>this.edit(fx=>{fx.color=null;}),'resetFxColor','btn ghost'),
   motif?this.select('造型','fxMotif',item.motif??'default',[['default','默认 · 花瓣'],['prism','棱镜'],['tide','潮汐'],['orbit','星轨']],
    (fx,v)=>{fx.motif=v;}):null,
   type==='particle-swarm'?this.range('密度','fxDensity','density',0,2,.02):null,
   type==='floor-sigil'?this.select('样式','fxVariant',item.variant??'portal',[['portal','传送阵'],['water','涟漪'],['bow','光池']],
    (fx,v)=>{fx.variant=v;}):null,
   type==='lotus-relic'?this.coordinates('fx'):null,
   follow?note('关闭此特效后，「'+follow+'」手势也会停用。'):null,
   type==='ambient-dust'?note('每眼增加一次绘制。自适应画质达到 L2 时自动关闭。'):null),
   note('时间窗首尾各有 0.35 秒淡入淡出。用 petal、dissolve-1 等锚点让窗口跟随菱形节点。')];
 }
 music(){
  const {show,editor}=this;
  const source=mainTrack(show.audio);
  const tracks=this.catalog.audio;
  const options=[['none','无主曲'],...Object.entries(STAGES).map(([id,s])=>['stage/'+id,s.name+' · 原声']),
   ...tracks.map(t=>['local-media/'+t.id,t.originalName+' · '+t.durationSec.toFixed(1)+'s'])];
  const selected=source.kind==='none'?'none':source.kind+'/'+(source.stageId??source.mediaId);
  const upload=button('上传自定义配乐',()=>editor.openAudio(),'btnOpenAudioModal');
  upload.disabled=!editor.api.writable;
  const track=metaOf(tracks,source.mediaId);
  const tap=button('Tap Tempo 测拍',()=>{
   const bpm=this.tap.tap();
   if(!bpm){editor.notice('跟着节拍继续点击');return;}
   editor.edit(s=>{s.timeline.bpm=bpm;},'tap','field');
   $('aBpm').value=bpm;
  },'btnTapTempo');
  const switches={allowIgnite:'星核点火',allowWaveRipple:'挥手唤花',
   allowPalmMode:'掌上舞者',allowTelekinesis:'隔空操控',allowXrayLens:'双指透视镜',allowPropGrab:'抓取道具'};
  const flags=compileCueSheet(show).interactions;
  return [
   auxiliaryTracks(this),
   card('主舞台曲',this.select('音源','audioSource',selected,options,(s,v)=>{
    const [kind,id]=v.split('/');
    setTrack(s,'mainTrack',kind==='stage'?{kind,stageId:id}:kind==='local-media'?{kind,mediaId:id}:{kind});
   }),div('insp-actions',upload,editor.api.library.dynamic?button('刷新素材',()=>editor.refreshMedia()):null),
   this.range('主音量','aVol','audio.volume',0,1,.01,1,n=>Math.round(n*100)+'%'),
   show.timeline.continuous?note('持续演出时，主曲随舞者循环，序章和过渡音只播放一次。'):this.choices('时长适配','fit',show.audio.fit,[['trim','淡出'],['loop','循环'],['pad','补静音']],(s,v)=>{s.audio.fit=v;}),
   this.number('偏移 / s','aOffset','audio.offsetSec',-180,180),
   this.toggle('舞台音效与混响','aStingers','audio.stingersEnabled'),
   note('正偏移从曲中起播，负偏移留出静音。长曲末尾淡出 0.8 秒，短曲可按小节循环。')),
   card('节拍与起拍',this.number('BPM','aBpm','timeline.bpm',40,220),
    div('insp-actions',tap,track?button('对齐苏醒拍',()=>editor.alignTrack(track),'alignBeat'):null),
    track?note('检测速度 '+track.bpm+' BPM · 首拍 '+track.firstDownbeatSec.toFixed(2)+'s。可按苏醒节点对齐或手动微调。'):null),
   card('PICO 手势交互',Object.entries(switches).map(([key,label])=>[
    this.toggle(label,'gesture-'+key,'interactions.'+key,show.interactions[key]??true,{inter:key}),
    flags[key]!==(show.interactions[key]??true)?note('对应特效已关闭，该目标不会响应。',true):null]).flat())
  ];
 }
 durationHint(){
  const line=presentationLine(this.show);
  if(line.continuous)return '序章和入场只播放一次。首拍后按素材原速持续起舞，跳过定格和谢幕。时间轴显示首轮编排。';
  return line.introDuration?'下方填写原始主场秒数。长序替换开场，苏醒在 '+line.introDuration+' 秒，播放总长 '+Number(line.duration.toFixed(2))+' 秒。':
   '主场 5 至 180 秒。缩短到消散节点之前时，按比例调整节点与时间窗。';
 }
 timeline(){
  const line=this.show.timeline;
  const duration=this.input('演出时长','duration',line.duration,(s,t)=>resizeTimeline(s,t),{type:'number',min:5,max:180});
  const cues=CUES.map(cue=>row(cueNames[cue],this.input(cueNames[cue],cue+'AtSec',line[cue+'AtSec'],
   (s,v)=>moveCue(s.timeline,cue,v),{type:'number',min:0,max:line.duration})));
  this.durationNote=note(this.durationHint());
  return [card('演出参数',row('主场 / s',duration),
   this.number('BPM','tlBpm','timeline.bpm',40,220),
   this.number('素材周期','clipPeriod','timeline.clipPeriod',.001,180),
   this.number('开场时长','openingDuration','timeline.openingDuration',.001,180),
   this.durationNote),
  card('主节点 · 秒',cues,note('相邻节点至少相隔 0.2 秒。拖动时间轴上的菱形可同步调整。')),
  card('分幕',line.acts.map((act,i)=>button((i+1)+' · '+act.name,()=>this.editor.select(act.id),'','btn ghost')))];
 }
 refreshEntries(){
  if(['@curves','@actions'].includes(this.selection)){this.render();return;}
  if(this.selection==='@timeline'){
   this.durationNote.textContent=this.durationHint();
   const {timeline}=this.show;
   for(const prop of ['duration','openingDuration',...CUES.map(c=>c+'AtSec')]){
    const el=$(prop);
    el.value=timeline[prop];
    if(prop.endsWith('AtSec'))el.max=timeline.duration;
   }
  }
  for(const el of this.body.querySelectorAll('input.time')){
   const value=field(this.target,el.dataset.path);
   el.value=value;
   el.nextElementSibling.textContent=+presentationTime(this.show,resolveAnchor(value,this.show.timeline)).toFixed(2)+'s';
  }
 }
 render(){
  const id=this.selection,body=this.body,top=this.last===id?body.scrollTop:0;
  const item=findItem(this.show,id);
  const section=sections[id],widget=scenery[item?.type];
  const name=section?section[0]:widget?'舞美组件':item?.type?'特效积木':item?.assetId?'道具':item?.role?'主演员':item?.appear!=null?'展示桌':'分幕';
  $('inspHeader').replaceChildren(name+' ',span('','INSPECTOR'));
  $('inspBadge').replaceChildren(item?badge(item.locked?'已锁定':item.by==='ai'?'AI':'人工',item.locked?'lock':item.by??'human'):
   badge(section?.[1]??'STAGE','ai'));
  const renderers={'@stage':()=>this.stage(),'@music':()=>this.music(),'@timeline':()=>this.timeline(),
   '@opening':programmePanel,'@curves':curvePanel,'@actions':actionPanel,'@widgets':widgetLibrary};
  const entries=section?renderers[id](this):widget?widgetPanel(this,item):item.type?this.effect(item):item.assetId?this.prop(item):item.role?this.actor(item):item.appear!=null?this.table(item):
    [card('分幕设置',this.entry('幕名','actName','name'),this.time('开始','actStart','start'),
     this.time('结束','actEnd','end'),button('返回时间轴',()=>this.editor.select('@timeline')))];
  if(item){
   if(item.locked)for(const el of entries)el.disabled=true;
   const collab=this.collaboration(item);
   entries.splice(item.locked?0:entries.length,0,collab);
  }
  body.replaceChildren(...entries);body.scrollTop=top;
  this.last=id;
 }
}
