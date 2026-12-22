import {RADAR_LABELS} from '../objects/stage/intro-art.js';
import {imageURL} from '../premiere/artwork.js';
import {isNaturalReveal,presentationLine,prologueDuration,usesTransition} from '../show-timing.js';
import {node,div,span,button,row,card,note,setA11y} from './controls.js';
import {IMAGE_TYPES,prepareImage} from './image-prep.js';
import {setTrack,tracks} from './authoring.js';

const opening=s=>s.opening??={enabled:false};
const artist=s=>opening(s).artist??={};
const page=(s,index)=>{
 const pages=opening(s).pages??=[];
 while(pages.length<=index)pages.push({});
 return pages[index];
};

function assign(target,key,value){
 if(value)target[key]=value;
 else delete target[key];
}

function imageField(panel,label,key,selected,save){
 const {editor}=panel;
 const select=setA11y(node('select','insp-select'),label);
 select.id=key;
 select.add(new Option('未指定',''));
 for(const pic of panel.catalog.images)select.add(new Option(pic.originalName,pic.id));
 select.value=selected??'';
 select.onchange=()=>editor.edit(show=>save(show,select.value));
 const thumb=node('span','image-thumb');
 if(selected){
  const image=node('img','');image.alt=label;image.src=imageURL(selected);
  thumb.append(image);
 }else thumb.textContent='＋';
 const file=node('input','');
 Object.assign(file,{type:'file',id:key+'File',accept:IMAGE_TYPES,hidden:true});
 const upload=button('上传',()=>file.click(),key+'Upload');
 upload.disabled=!editor.api.writable;
 upload.title=upload.disabled?'请用本机含令牌的编排台链接上传':'PNG、JPEG 或 WebP，保留透明通道';
 file.onchange=async()=>{
  if(!file.files[0]||!editor.api.writable)return;
  const current=editor.history;
  upload.disabled=true;upload.textContent='处理中';
  try{
   const {data}=await editor.api.uploadImage(await prepareImage(file.files[0]));
   await editor.api.media();
   if(editor.history!==current)return;
   if(editor.edit(show=>save(show,data.id)))editor.notice(label+'已保存 · '+data.width+' × '+data.height+' px');
  }catch(error){editor.notice(error.message,true);}
  finally{file.value='';upload.disabled=!editor.api.writable;upload.textContent='上传';}
 };
 return div('image-picker',thumb,span('image-kind',label),select,upload,file);
}

function radar(panel,values){
 const cells=RADAR_LABELS.map((label,i)=>{
  const input=setA11y(node('input','insp-input'),label);
  Object.assign(input,{type:'number',min:0,max:100,step:'any',id:'radar'+i,placeholder:'–',value:values?.[i]??''});
  return node('label','radar-axis',label,input);
 });
 const inputs=cells.map(c=>c.lastChild);
 const apply=button('应用五维值',()=>{
  if(inputs.some(i=>!i.value||!i.validity.valid))return panel.editor.notice('请填齐 5 个 0 到 100 之间的数值',true);
  panel.editor.edit(s=>{artist(s).radar=inputs.map(i=>Number(i.value));});
 },'setRadar');
 const clear=button('移除雷达图',()=>panel.editor.edit(s=>{delete artist(s).radar;}),'clearRadar','btn ghost');
 clear.disabled=!values;
 return card('五维雷达图',div('radar-editor',cells),div('insp-actions',apply,clear),
  note('仅使用已授权的数值。五项均在 0 到 100 之间，留空不显示。'));
}

export function programmePanel(panel){
 const {show,editor}=panel;
 const line=presentationLine(show),config=show.opening??{},profile=config.artist??{};
 const entry=(name,id,key,max,target,view,options={})=>{
  const input=panel.input(name,id,view[key],(s,v)=>assign(target(s),key,v.trim()),options);
  input.maxLength=max;
  return row(name,input);
 };
 const preview=div('insp-actions preview-cuts');
 const isTunnelVariant=config.enabled&&config.variant&&config.variant!=='default';
 const cuts=isTunnelVariant?[[3.0,'起步加速'],[7.0,'高速穿梭'],[11.8,'驶入洞窟'],[15.5,'日光洞窟'],[20.2,'片名']]
  :config.enabled?[[2.4,'星云洞口'],[6.8,'典籍悬停'],[13.4,'艺人卡'],[17.2,'片名']]:[
  [Math.min(1.7,line.awakenAtSec/2),line.entryMode==='statue-awaken'?'主题签':'开场'],[line.awakenAtSec,'苏醒']];
 if(isNaturalReveal(line.entryMode)){
  const phases=line.entryMode==='first-light'?[[.8,'初光'],[1.8,'实景'],[3,'全场']]:
   [[.8,'追光'],[1.8,'宫灯'],[2.6,'水榭'],[3.8,'月夜']];
  for(const [age,name] of phases)cuts.push([line.awakenAtSec+age,name]);
 }
 for(const [t,label] of cuts){
  const seek=button(label,()=>editor.viewport.seek(t,true),'','btn ghost');
  seek.dataset.jump=t;preview.append(seek);
 }
 const tags=panel.input('标签','artistTags',profile.tags?.join('、'),(s,v)=>{
  const list=v.split(/[,，、]/).map(t=>t.trim()).filter(Boolean);
  if(list.length>5||list.some(t=>Array.from(t).length>16))throw Error('最多 5 个标签，每项不超过 16 个字');
  assign(artist(s),'tags',list.length?list:null);
 });
 tags.placeholder='用顿号分隔，最多五项';
 const pages=[0,1].map(i=>{
  const data=config.pages?.[i]??{};
  return card(i?'右页':'左页',
   entry('页标题','pageTitle'+i,'title',40,s=>page(s,i),data),
   entry('正文','pageBody'+i,'body',240,s=>page(s,i),data,{type:'area'}),
   imageField(panel,'剧照','still'+i,data.image,(s,id)=>assign(page(s,i),'image',id)));
 });
 const lengthLabel='完整长序 · '+prologueDuration({...config,enabled:true})+' 秒';
 const enabledToggle=setA11y(button('',()=>editor.edit(s=>{
  const op=opening(s),next=!op.enabled;
  op.enabled=next;
  if(next&&!op.startMode)op.startMode='interactive';
 }),'openingEnabled','toggle-pill'+(config.enabled?' on':'')),lengthLabel);
 enabledToggle.setAttribute('role','switch');
 enabledToggle.setAttribute('aria-checked',String(!!config.enabled));
 return [
  card('开场导演 · '+(line.continuous?'持续演出':'共 '+Number(line.duration.toFixed(2))+' 秒'),
   row(lengthLabel,enabledToggle),
   panel.select('起演方式','openingStartMode',config.startMode??'auto',[
    ['interactive','开场牌待机（打响指启幕）'],['auto','自动直接开演']
   ],(s,v)=>{opening(s).startMode=v;}),
   panel.select('开场方案','openingVariant',config.variant??'default',[
    ['default','默认星云典籍（20 秒）'],
    ['antigravity','星际洞窟 · Antigravity版（18 秒）'],
    ['codex','星际洞窟 · Codex版（24 秒）'],
    ['codebuddy','星际洞窟 · CodeBuddy版（24 秒）']
   ],(s,v)=>{opening(s).variant=v;}),
   panel.select('入场方式','entryMode',show.entryMode??'statue-awaken',[
    ['statue-awaken','玉像苏醒'],['blackout-drop','暗场骤亮'],['spotlight-reveal','追光显影'],['wormhole-arrive','虫洞抵达'],
    ['theatre-lights','剧场逐盏亮灯'],['first-light','破晓 · 天光']
   ],(s,v)=>{s.entryMode=v;}),
   panel.select('主场播放','continuous',line.continuous?'loop':'once',[
    ['once','单场 · 定格与谢幕'],['loop','持续 · 循环起舞']
   ],(s,v)=>{
    s.timeline.continuous=v==='loop';
    if(s.timeline.continuous)s.audio.fit='loop';
   }),
   preview,note(config.enabled?'序章播放 '+line.introDuration+' 秒后进入首拍。选「开场牌待机」时，打响指启幕，再打响指回到候场。桌面端可按 S 键模拟响指。':
    line.entryMode==='statue-awaken'?'短场默认由星核引导。艺人肖像与签名也用于月签。':'此入场方式跳过星核引导，直接衔接首拍。')),
  card('片名与图形',entry('片名','openingTitle','title',64,opening,config),
   entry('副题','openingSubtitle','subtitle',90,opening,config),
   imageField(panel,'标志','titleLogo',config.logo,(s,id)=>assign(opening(s),'logo',id)),
   note('上传透明底 Logo 可生成粒子轮廓。未填写片名时沿用剧名。图片最长边会缩至 1024 像素以内。')),
  card('艺人档案',entry('署名','artistName','name',48,artist,profile),
   imageField(panel,'肖像','portrait',profile.portrait,(s,id)=>assign(artist(s),'portrait',id)),
   imageField(panel,'签名','signature',profile.signature,(s,id)=>assign(artist(s),'signature',id)),
   row('标签',tags),note('请使用已获授权的照片和签名。未提供肖像时展示剪影。')),
  radar(panel,profile.radar),...pages
 ];
}

export function auxiliaryTracks(panel){
 const {show,editor}=panel;
 const line=presentationLine(show);
 const aux=(slot,fallback)=>{
  const value=show.audio[slot];
  const choice=panel.select(tracks[slot],slot,value?.mediaId??value?.kind??'auto',
   [['auto',fallback],['none','静音'],...panel.catalog.audio.map(m=>[m.id,m.originalName])],
   (s,id)=>setTrack(s,slot,id==='auto'?null:id==='none'?{kind:'none'}:{kind:'local-media',mediaId:id}));
  const upload=button('上传',()=>editor.openAudio(slot),slot+'Upload');
  upload.disabled=!editor.api.writable;
  choice.append(upload);
  return choice;
 };
 const transition=usesTransition(line,show.audio);
 const fallback=line.introDuration||line.entryMode==='blackout-drop'?'空间风铃':'随主曲';
 return card('序章与转场',aux('introTrack','星光前奏'),aux('transitionCue',fallback),
  note((line.introDuration?'序章曲从开场播放。':'短场跳过序章曲。')+
   (transition?'转场从 '+Number(line.transitionSec.toFixed(3))+' 秒开始，':'')+
   '首拍在 '+line.awakenAtSec+' 秒。'+(transition?'三段共享两个 8 秒窗口。':'选用提示音可加入转场。')),
  button('编辑开场与艺人',()=>editor.select('@opening'),'editOpening','btn ghost'));
}
