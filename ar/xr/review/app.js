import {stageCover} from '../show-blueprint.js';
import {headsetLink} from './links.js';
import {loadContentCatalog} from '../../content.js';

const $=id=>document.getElementById(id);
const choose=(el,id)=>{if([...el.options].some(o=>o.value===id))el.value=id;};
const params=new URLSearchParams(location.search);
const localId='local-3dgs-sequence';
const collection={
 'prism-nova':['星穹棱镜','冷光沿环形看台流动，棱镜星门在舞台中央开启。'],
 'celestial-pavilion':['天宫镜水','月光映入镜水，风灯和金色花瓣掠过浮台。'],
 'abyssal-aurora':['深渊极光','巨石随极光起伏，一束逆光从深渊升起。'],
 'cyber-observatory':['赛博星轨','站上星图圆盘，观看三重金属巨环交错运行。'],
 'neon-arena':['心动竞技场','紫红弧幕与镜面阶梯随节拍交替发光。'],
 'snowfield-sunrise':["雪原日出","在蓝冰湖面迎接日出，回头能看见雪峰上方的落月。"],
 'snow-sunrise-16k':['雪原实景 · 16K','穿过时空隧道，置身日出时分的雪原与林海。'],
 'steppe-horizon':["辽阔草原","云影掠过草海，敖包旁的经幡迎风舒展。"],
 'dunhuang-grotto':["盛唐敦煌","循着一束明窗天光，抬头看三兔共耳的藻井，回身看窟外风沙。"]
};
const intros={'wormhole-full':'星穹三幕','wormhole-express':'极速跃迁','holo-totem':'星耀圣物','stage-materialize':'原地建台',instant:'直入'};
const modes={auto:'自动',hybrid:'混合',interactive:'交互'};
const platforms={desktop:'桌面',pico:'PICO 头显'};
const status={pending:'待验收',passed:'通过',issue:'需修正'};
const modeHelp={auto:'连续播放，开场结束后舞者自动入场。',hybrid:'连续播放，可用响指推进，点击信息卡翻页。',interactive:'到交互节点时等待手势，超时后自动继续。'};
let sets,stage,mode,room,device='desktop',timer,entries={},durations;
let defaults,custom='',introLink;
async function readConfig(hash){
 if(!hash)return null;
 introLink??=await import('../objects/stage/intro-link.js');
 return introLink.readIntroLink(hash);
}
function updateConfig(config){
 custom=config?introLink.introFragment(config):'';
 $('custom').hidden=!config;
 $('customTitle').textContent=config?'自定义片头 · '+config.title:'';
 durations=(config||defaults).presets;
 const current=$('intro').value;
 $('intro').replaceChildren();
 for(const [key,label] of Object.entries(intros))$('intro').add(new Option(label+'  ·  '+durations[key].duration+' 秒',key));
 choose($('intro'),current);
}
const storeKey='lumina.stage.review.v1';
const stamp=()=>[device,stage.id,$('intro').value,mode].join('/');
const total=()=>sets.length*Object.keys(intros).length*Object.keys(modes).length;
const pad=i=>String(i).padStart(2,'0');
function notify(message){
 $('toast').textContent=message;$('toast').hidden=false;
 clearTimeout(timer);timer=setTimeout(()=>$('toast').hidden=true,3200);
}
function button(label,fn){
 const b=document.createElement('button');b.type='button';
 b.textContent=label;b.onclick=fn;return b;
}
function tabs(id,values,initial,fn){
 const parent=$(id);
 const select=key=>{
  for(const b of parent.children)b.setAttribute('aria-pressed',String(key===b.dataset.value));
 };
 for(const [key,name] of Object.entries(values)){
  const b=button(name,()=>{select(key);fn(key);});
  b.dataset.value=key;parent.append(b);
 }
 select(initial);
 return select;
}
let selectMode,selectDevice,selectPlatform,selectRoom;
const options=()=>({stage:stage.id,content:$('actor').value,intro:$('intro').value,mode,room,
 tier:$('tier').value,path:$('path').value,motion:$('motion').checked?'reduced':'normal',
 adaptive:$('adaptive').checked?'on':'off'});
function read(){
 try{entries=JSON.parse(localStorage.getItem(storeKey)||'{}')??{};}
 catch{entries={};}
 if(!entries||typeof entries!=='object'||Array.isArray(entries))entries={};
}
const count=()=>Object.keys(entries).filter(k=>k.startsWith(device+'/')&&['issue','passed'].includes(entries[k]?.result)).length;
function reflect(){
 $('count').textContent=count()+' / '+total();
 $('pending').disabled=count()>=total();
 const r=entries[stamp()];
 $('case').textContent=[platforms[device],stage.name,intros[$('intro').value],modes[mode],status[r?.result]||status.pending].join('  ·  ');
}
function sync(){
 const s=options(),q=new URLSearchParams(s);
 for(const b of $('strip').children)b.setAttribute('aria-pressed',String(b.dataset.stage===stage.id));
 $('cover').src=stageCover(stage.id);
 $('cover').alt=stage.name+'的实时场景截图';
 $('imageNumber').textContent=pad(sets.indexOf(stage)+1)+' / '+pad(sets.length);
 $('english').textContent=stage.id.replaceAll('-',' ').toUpperCase();
 $('name').textContent=stage.name;
 $('summary').textContent=collection[stage.id][1];
 const interactive=durations[s.intro].card!=null;
 $('modeHelp').textContent=mode!=='hybrid'||interactive?modeHelp[mode]:
  '连续播放，可用响指或回车提前推进。';
 const premiere=s.content==='id01';
 $('hint').textContent=premiere?'头显按剧目设置首映，入场预设在桌面看片台生效。':
  s.content===localId?'头显进入房间交互示例。本地序列需在设备上选取。':'头显进入房间交互示例。';
 $('desktop').href='./studio.html?'+q+custom;
 $('headset').href=headsetLink(q,custom);
 $('mark').disabled=false;
 history.replaceState(null,'','?'+q+custom);
 reflect();
}
function pick(offset){
 stage=sets[(sets.indexOf(stage)+offset+sets.length)%sets.length];
 sync();
}
function setDevice(value){
 device=value;selectDevice(device);selectPlatform(device);reflect();
 try{sessionStorage.setItem('lumina.review.device',device);}catch{}
}
async function pickCase(id,intro,choice,settings){
 if(settings)updateConfig(await readConfig(settings.introFragment));
 stage=sets.find(s=>s.id===id);
 $('intro').value=intro;
 mode=choice;selectMode(mode);
 if(settings){
  for(const key of ['actor','path','tier'])choose($(key),settings[key==='actor'?'content':key]);
  room=settings.room==='mr'?'mr':'vr';selectRoom(room);
  $('motion').checked=settings.motion==='reduced';
  $('adaptive').checked=settings.adaptive==='on';
 }
 $('journal').close();sync();
 $('mark').focus();
 notify('已选中 '+stage.name+' · '+intros[intro]+' · '+modes[mode]);
}
function nextPending(){
 const all=sets.flatMap(s=>Object.keys(intros).flatMap(id=>Object.keys(modes).map(choice=>[s.id,id,choice])));
 const index=all.findIndex(row=>[device,...row].join('/')===stamp());
 for(let step=1;step<=all.length;step++){
  const row=all[(index+step)%all.length],r=entries[[device,...row].join('/')];
  if(!r||r.result==='pending'){pickCase(...row,r?.settings);return;}
 }
}
function renderTable(){
 const parent=$('cases'),id=$('filter').value;
 parent.replaceChildren();
 $('scope').textContent=platforms[device]+' · '+count()+' / '+total();
 for(const heading of ['入场',...Object.values(modes)]){
  const b=document.createElement('b');b.textContent=heading;parent.append(b);
 }
 for(const [intro,label] of Object.entries(intros)){
  const title=document.createElement('span');title.textContent=label;parent.append(title);
  for(const choice of Object.keys(modes)){
   const record=entries[[device,id,intro,choice].join('/')];
   const result=record?.result||'pending';
   const b=button(status[result]||status.pending,()=>pickCase(id,intro,choice,record?.settings));
   b.dataset.status=result;
   b.setAttribute('aria-label',[label,modes[choice],b.textContent].join(' '));
   b.title=record?.notes||'选择这一组合';parent.append(b);
  }
 }
}
function detail(){
 const r=entries[stamp()];
 $('selection').textContent=stage.name+' · '+intros[$('intro').value]+' · '+modes[mode];
 const s=options();
 $('detail').textContent=[$('actor').selectedOptions[0].textContent,room.toUpperCase(),$('tier').selectedOptions[0].textContent,s.path,s.motion==='reduced'?'低运动':'标准运动'].join(' · ');
 $('result').value=r?.result||'pending';$('notes').value=r?.notes||'';
}
function save(){
 const key=stamp(),r={result:$('result').value,notes:$('notes').value,device,settings:{...options(),...(custom?{introFragment:custom}:{})},time:new Date().toISOString()};
 entries[key]=r;
 try{localStorage.setItem(storeKey,JSON.stringify(entries));notify('已保存到当前浏览器');}
 catch{notify('浏览器无法写入，请在离开前导出记录');}
 $('entry').close();reflect();
}
function exportResults(){
 const a=document.createElement('a');
 const blob=new Blob([JSON.stringify({version:1,exported:new Date().toISOString(),entries},null,2)],{type:'application/json'});
 a.href=URL.createObjectURL(blob);a.download='lumina-review-'+Date.now()+'.json';a.click();
 setTimeout(()=>URL.revokeObjectURL(a.href),2000);
}
async function json(url){
 const r=await fetch(url,{cache:'no-cache'});
 if(!r.ok)throw Error('HTTP '+r.status);
 return r.json();
}
async function init(){
 const [assets,data,config]=await Promise.all([loadContentCatalog(),json('../content/stages/catalog.json'),json('./objects/stage/intro.json')]);
 sets=Object.keys(collection).map(id=>data.items.find(s=>s.id===id));
 if(sets.some(s=>!s))throw Error('舞台资源不完整');
 defaults=config;
 const spec=await readConfig(location.hash);
 if(!spec&&location.hash.startsWith('#introConfig='))notify('自定义片头无效，已恢复默认片头');
 updateConfig(spec);
 $('resetIntro').onclick=()=>{updateConfig(null);sync();};
 for(const entry of assets.items.filter(v=>v.type==='4dgs'))$('actor').add(new Option(entry.name,entry.id));
 $('actor').add(new Option('本地序列 · GSSEQ / PLY / I3DV',localId));
 choose($('actor'),assets.defaultContent);
 const headset=/PICO|OculusBrowser|Android/i.test(navigator.userAgent);
 if(headset){$('tier').value='lite';$('path').value='direct';device='pico';}
 for(const input of $('setup').querySelectorAll('select'))choose(input,params.get(input.name));
 for(const [i,item] of sets.entries()){
  const b=button('',()=>{stage=item;sync();});
  b.dataset.stage=item.id;
  const image=document.createElement('img');image.src=stageCover(item.id);image.alt='';
  const thumb=document.createElement('span');thumb.className='thumb';thumb.append(image);
  const label=document.createElement('span'),n=document.createElement('small');
  n.textContent=pad(i+1);label.append(n,collection[item.id][0]);b.append(thumb,label);$('strip').append(b);
  $('filter').add(new Option(item.name,item.id));
 }
 $('motion').checked=params.get('motion')==='reduced'||!params.has('motion')&&matchMedia('(prefers-reduced-motion:reduce)').matches;
 $('adaptive').checked=params.has('adaptive')?params.get('adaptive')==='on':headset;
 stage=sets.find(s=>s.id===params.get('stage'))||sets[0];
 mode=Object.hasOwn(modes,params.get('mode'))?params.get('mode'):'auto';
 room=params.get('room')==='mr'?'mr':'vr';
 $('setup').onchange=sync;$('setup').onsubmit=e=>e.preventDefault();
 selectMode=tabs('mode',modes,mode,v=>{mode=v;sync();});
 selectRoom=tabs('room',{vr:'VR 舞台',mr:'MR 房间'},room,v=>{room=v;sync();});
 $('pending').onclick=nextPending;
 $('prev').onclick=()=>pick(-1);$('next').onclick=()=>pick(1);
 $('copy').onclick=async()=>{
  try{await navigator.clipboard.writeText(location.href);notify('配置链接已复制');}
  catch{window.prompt('复制当前配置链接',location.href);}
 };
 read();
 try{const last=sessionStorage.getItem('lumina.review.device');if(Object.hasOwn(platforms,last))device=last;}catch{}
 selectDevice=tabs('device',platforms,device,v=>{setDevice(v);renderTable();});
 selectPlatform=tabs('platform',platforms,device,v=>{setDevice(v);detail();});
 $('desktop').onclick=()=>setDevice('desktop');$('headset').onclick=()=>setDevice('pico');
 $('log').onclick=()=>{$('filter').value=stage.id;renderTable();$('journal').showModal();};
 $('filter').onchange=renderTable;
 $('mark').onclick=()=>{detail();$('entry').showModal();};
 $('save').onclick=save;$('download').onclick=exportResults;
 addEventListener('storage',e=>{if(e.key===storeKey){read();reflect();renderTable();}});
 addEventListener('pageshow',()=>{sync();});
 sync();
}
$('guide').onclick=()=>$('instructions').showModal();
for(const b of document.querySelectorAll('.close'))b.onclick=()=>b.closest('dialog').close();
init().catch(e=>{
 $('name').textContent='未能读取演出资源';
 $('hint').textContent=e.message;
 $('summary').textContent='请通过本地服务启动，并检查舞台清单。';
});

