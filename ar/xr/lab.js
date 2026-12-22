import {openLibrary} from './show-library.js';
import {STAGES} from './show-blueprint.js';
import {stageFeatures} from './objects/stage/experiments.js';

const STORAGE_SHOW='lumina-lab-show';
const STORAGE_DONE='lumina-lab-done';
const STORAGE_CUSTOM='lumina-lab-custom';

const STRESS_PRESETS=[
 {
  id:'stress-empty-sh0',num:'S1',title:'空场景 · SH0 高斯上限扫频',
  desc:'纯黑空舞台（0 舞台三角面/显存），测试纯 SH0 高斯渲染上限（0 → 50k → 500k → 0）。',
  show:'steppe-horizon',
  params:{emptyStage:'1',seq:'stress-sh0',stressSweep:'1',adaptive:'off',autoplay:'1',allowRemoteSequence:'1',xrMsaa:'1',foveation:'0.5'},
  tags:['空场景','SH0','0→500k→0','adaptive=off']
 },
 {
  id:'stress-empty-sh3',num:'S2',title:'空场景 · SH3 高斯上限扫频',
  desc:'纯黑空舞台，与 S1 几何完全一致，仅开启 3 阶球谐（15 系数），量化 SH3 额外开销。',
  show:'steppe-horizon',
  params:{emptyStage:'1',seq:'stress-sh3',stressSweep:'1',adaptive:'off',autoplay:'1',allowRemoteSequence:'1',xrMsaa:'1',foveation:'0.5'},
  tags:['空场景','SH3','0→500k→0','adaptive=off']
 },
 {
  id:'stress-steppe-sh0',num:'S3',title:'长风舞台 · SH0 高斯上限扫频',
  desc:'加载完整长风（steppe-horizon）舞台，测试真实演出环境下的 SH0 高斯上限。',
  show:'steppe-horizon',
  params:{seq:'stress-sh0',stressSweep:'1',adaptive:'off',autoplay:'1',allowRemoteSequence:'1',xrMsaa:'1',foveation:'0.5'},
  tags:['长风舞台','SH0','0→500k→0','adaptive=off']
 },
 {
  id:'stress-steppe-sh3',num:'S4',title:'长风舞台 · SH3 高斯上限扫频',
  desc:'完整长风舞台 + SH3 高斯阶梯，直接测出带完整球谐与舞台时的实际帧率拐点。',
  show:'steppe-horizon',
  params:{seq:'stress-sh3',stressSweep:'1',adaptive:'off',autoplay:'1',allowRemoteSequence:'1',xrMsaa:'1',foveation:'0.5'},
  tags:['长风舞台','SH3','0→500k→0','adaptive=off']
 }
];

const PRESETS=[
 {
  id:'default-now',num:'01',title:'新版默认配置（MSAA 开 + 注视点 0.5）',
  desc:'最新默认配置（Direct · 0.85 · 硬件 MSAA 开 · foveation=0.5 · PMREM 1024），日常体验基线。',
  params:{},
  tags:['默认','MSAA 开','foveation=0.5','PMREM 1024']
 },
 {
  id:'no-aa-no-fov',num:'02',title:'旧基线对照（关 MSAA · 关注视点）',
  desc:'显式关闭硬件 MSAA 与注视点，用来与新版默认对比锯齿消除与帧率差异。',
  params:{xrMsaa:'0',foveation:'0'},
  tags:['xrMsaa=0','foveation=0','旧基线']
 },
 {
  id:'msaa-only',num:'03',title:'仅开 MSAA（关注视点）',
  desc:'单独测试硬件 MSAA、关闭注视点，用于排查边缘清晰度与注视点舒适度。',
  params:{xrMsaa:'1',foveation:'0'},
  tags:['xrMsaa=1','foveation=0']
 },
 {
  id:'msaa-fov-075',num:'04',title:'MSAA + 注视点 0.75（强减负）',
  desc:'在默认 MSAA 基础上拉高注视点档位到 0.75，看重场景下边缘减负收益与观感。',
  params:{xrMsaa:'1',foveation:'0.75'},
  tags:['xrMsaa=1','foveation=0.75']
 },
 {
  id:'pmrem-2048',num:'05',title:'PMREM 原尺寸 2048 对照',
  desc:'与 01 默认 1024 (6 MiB) 对比冰晶、青铜、水面与门环的反射清晰度差异。',
  params:{pmremWidth:'2048'},
  tags:['pmremWidth=2048','24 MiB']
 },
 {
  id:'clear-msaa',num:'06',title:'清晰 100% + MSAA 极限画质',
  desc:'全分辨 1.0 + 硬件抗锯齿，用来观察头显光学清晰度天花板与负载压力。',
  params:{xrQuality:'clear',xrMsaa:'1'},
  tags:['xrQuality=clear','xrMsaa=1']
 },
 {
  id:'no-adaptive',num:'07',title:'关闭自适应（固定 L0 满血）',
  desc:'禁止自动降档，对照纯舞台 A2/A3 改善与正常模式 L1 细节裁剪的观感差异。',
  params:{adaptive:'off'},
  tags:['adaptive=off','锁定 L0']
 },
 {
  id:'float-msaa-guard',num:'08',title:'Float + MSAA 安全回退检查',
  desc:'核验 Float 累积路径下自动禁用图层 MSAA、无 WebGL 报错与正常渲染。',
  params:{path:'float',xrMsaa:'1'},
  tags:['path=float','xrMsaa=1','安全保护']
 },
 {
  id:'remote-allow',num:'09',title:'强开远程流式对照（仅诊断）',
  desc:'绕过带宽拦截，与默认「本地化提示 + 下载到 Download」行为做对照。',
  params:{allowRemoteSequence:'1'},
  tags:['allowRemoteSequence=1','对照用']
 }
];

const B1={
 stageOpt:'本台性能组合',ridgeLut:'雪原 · 山脊高度表',noiseLut:'自然台 · 低对比噪声表',
 steppeDefer:'草原 · 延迟云层',grottoOpt:'敦煌 · 筛灯与藻井',classicOpt:'经典台 · 局部着色与剔除',
 ritual:'专属启幕 · 仅原版短场'
};
const NATURAL={
 'snowfield-sunrise':'ridgeLut','steppe-horizon':'steppeDefer','dunhuang-grotto':'grottoOpt'
};
const CONTROLS=[
 {key:'xrMsaa',label:'硬件 MSAA（仅 Direct 图层）',options:[
  {value:'',label:'默认开'},
  {value:'1',label:'强制开 (xrMsaa=1)'},
  {value:'0',label:'关闭 (xrMsaa=0)'}
 ]},
 {key:'foveation',label:'固定注视点渲染 (fixedFoveation)',options:[
  {value:'',label:'默认 0.50'},
  {value:'0',label:'关闭 (0)'},
  {value:'0.25',label:'0.25'},
  {value:'0.5',label:'0.50'},
  {value:'0.75',label:'0.75'},
  {value:'1',label:'1.00'}
 ]},
 {key:'xrQuality',label:'图层分辨率档位',options:[
  {value:'',label:'默认 0.85'},
  {value:'clear',label:'清晰 1.00'},
  {value:'light',label:'轻量 0.60'}
 ]},
 {key:'pmremWidth',label:'环境反射 PMREM 宽度',options:[
  {value:'',label:'VR 默认 1024'},
  {value:'2048',label:'原尺寸 2048'},
  {value:'512',label:'极简 512'}
 ]},
 {key:'adaptiveMode',label:'自适应画质策略',options:[
  {value:'',label:'默认开启'},
  {value:'off',label:'关闭 (off)'},
  {value:'max1',label:'最高 L1'},
  {value:'max2',label:'最高 L2'}
 ]},
 {key:'path',label:'演员渲染路径',options:[
  {value:'',label:'默认 Direct'},
  {value:'float',label:'Float 累积'}
 ]},
 {key:'optics',label:'阴影与倒影覆写',options:[
  {value:'',label:'默认'},
  {value:'noShadow',label:'关太阳阴影'},
  {value:'autoRefl',label:'自动倒影'},
  {value:'forceRefl',label:'强开倒影'}
 ]},
 {key:'extra',label:'附加开关',options:[
  {value:'',label:'无'},
  {value:'autoplay',label:'自动开播'},
  {value:'remote',label:'允许远程流式'},
  {value:'all',label:'显示全部剧目'}
 ]},
 ...['stageOpt',...stageFeatures,'ritual'].map(key=>({key,label:B1[key]+' ('+key+')',options:[
  {value:'',label:stageFeatures.includes(key)?'跟随组合':'默认关'},
  {value:'1',label:'开'},{value:'0',label:'关'}
 ]}))
];

const $=id=>document.getElementById(id);

function loadJson(key,fallback){
 try{const raw=sessionStorage.getItem(key);return raw?JSON.parse(raw):fallback;}
 catch{return fallback;}
}
function saveJson(key,val){
 try{sessionStorage.setItem(key,JSON.stringify(val));}catch{}
}

const state={
 shows:[],
 quality:sessionStorage.getItem('lumina-lab-b1-quality')==='clear'?'clear':'direct',
 selectedShow:sessionStorage.getItem(STORAGE_SHOW)||'snowfield-sunrise',
 done:new Set(loadJson(STORAGE_DONE,[])),
 custom:Object.assign({
  xrMsaa:'',foveation:'',xrQuality:'',pmremWidth:'',adaptiveMode:'',path:'',optics:'',extra:''
 },loadJson(STORAGE_CUSTOM,{}))
};

function buildUrl(showId,extraParams={}){
 const q=new URLSearchParams();
 q.set('profile','v2');
 if(showId)q.set('show',showId);
 for(const [k,v] of Object.entries(extraParams)){
  if(v!==''&&v!=null)q.set(k,String(v));
 }
 return './premiere.html?'+q.toString();
}

function customParams(){
 const c=state.custom,out={};
 if(c.xrMsaa)out.xrMsaa=c.xrMsaa;
 if(c.foveation)out.foveation=c.foveation;
 if(c.xrQuality)out.xrQuality=c.xrQuality;
 if(c.pmremWidth)out.pmremWidth=c.pmremWidth;
 if(c.adaptiveMode==='off')out.adaptive='off';
 else if(c.adaptiveMode==='max1')out.adaptiveMax='1';
 else if(c.adaptiveMode==='max2')out.adaptiveMax='2';
 if(c.path)out.path=c.path;
 if(c.optics==='noShadow')out.sunShadow='0';
 else if(c.optics==='autoRefl')out.reflection='auto';
 else if(c.optics==='forceRefl')out.reflection='1';
 if(c.extra==='autoplay')out.autoplay='1';
 else if(c.extra==='remote')out.allowRemoteSequence='1';
 else if(c.extra==='all')out.all='1';
 for(const key of Object.keys(B1))if(c[key])out[key]=c[key];
 return out;
}

function renderPairs(){
 const wrap=$('b1-pairs');
 wrap.textContent='';
 for(const btn of $('b1-quality').children){
  const active=btn.dataset.quality===state.quality;
  btn.classList.toggle('active',active);btn.setAttribute('aria-pressed',String(active));
  btn.onclick=()=>{
   state.quality=btn.dataset.quality;
   try{sessionStorage.setItem('lumina-lab-b1-quality',state.quality);}catch{}
   renderPairs();
  };
 }
 const row=state.shows.find(s=>s.id===state.selectedShow);
 const feature=NATURAL[row?.stageId??state.selectedShow];
 const keys=feature?[feature,'noiseLut','stageOpt']:['classicOpt','stageOpt'];
 if(row?.builtin&&!row.overridden)keys.push('ritual');
 for(const key of keys){
  const card=document.createElement('article');
  card.className='pair-card';
  const title=document.createElement('div'),detail=document.createElement('p'),links=document.createElement('div');
  title.className='preset-title';title.textContent=B1[key];
  detail.className='preset-desc';
  detail.textContent=key+'=0 / 1 · '+(key==='ritual'?'性能组合关，正常动态下观察前 9 秒':'启幕关，其他参数保持默认');
  links.className='pill-row';
  for(const [arm,value] of [['A','0'],['B','1']]){
   const a=document.createElement('a');
   const labGroup=['B1',state.quality,key,arm].join('-');
   const params={stageOpt:'0',ritual:'0',[key]:value,labGroup};
   if(state.quality==='clear')params.xrQuality='clear';
   a.href=buildUrl(state.selectedShow,params);
   a.textContent=value==='1'?'B · 开':'A · 关';
   a.className='pill-btn'+(value==='1'?' active':'');
   a.setAttribute('aria-label',B1[key]+' '+a.textContent);
   links.append(a);
  }
  card.append(title,detail,links);wrap.append(card);
 }
}

function renderShows(){
 renderPairs();
 const wrap=$('show-grid');
 wrap.textContent='';
 for(const item of state.shows){
  const btn=document.createElement('button');
  btn.type='button';
  btn.className='show-btn'+(item.id===state.selectedShow?' active':'');
  const title=document.createElement('span');
  title.className='show-title';
  title.textContent=item.title||item.id;
  const meta=document.createElement('span');
  meta.className='show-meta';
  const idTag=document.createElement('span');
  idTag.textContent=item.id;
  meta.append(idTag);
  if(item.isDefault){
   const t=document.createElement('span');t.className='tag gold';t.textContent='默认首映';meta.append(t);
  }else if(item.overridden){
   const t=document.createElement('span');t.className='tag cyan';t.textContent='已覆写';meta.append(t);
  }else if(!item.builtin){
   const t=document.createElement('span');t.className='tag cyan';t.textContent='自定义草稿';meta.append(t);
  }
  btn.append(title,meta);
  btn.onclick=()=>{
   state.selectedShow=item.id;
   try{sessionStorage.setItem(STORAGE_SHOW,item.id);}catch{}
   renderShows();
   renderPresets();
   renderCustomLaunch();
  };
  wrap.append(btn);
 }
}

function renderStressPresets(){
 const wrap=$('stress-grid');
 if(!wrap)return;
 wrap.textContent='';
 const statusMap=loadJson('lumina-lab-stress-status',{});
 for(const p of STRESS_PRESETS){
  const a=document.createElement('a');
  const st=statusMap[p.id];
  const visited=state.done.has('stress::'+p.id);
  a.className='preset-card'+(st?.done?' done':'');
  a.href=buildUrl(p.show,{...p.params,labGroup:p.id});
  a.onclick=()=>{
   state.done.add('stress::'+p.id);
   saveJson(STORAGE_DONE,[...state.done]);
  };
  const top=document.createElement('div');
  top.className='preset-top';
  const num=document.createElement('span');
  num.className='preset-num';
  num.textContent='STRESS '+p.num;
  top.append(num);
  if(st?.done){
   const badge=document.createElement('span');
   badge.className='tag ok';
   badge.textContent='已完成 '+st.completedSteps+'/'+st.totalSteps;
   top.append(badge);
  }else if(st){
   const badge=document.createElement('span');
   badge.className='tag gold';
   badge.textContent='未完成 '+st.completedSteps+'/'+st.totalSteps;
   top.append(badge);
  }else if(visited){
   const badge=document.createElement('span');
   badge.className='tag';
   badge.textContent='本轮已打开';
   top.append(badge);
  }
  const h=document.createElement('div');
  h.className='preset-title';
  h.textContent=p.title;
  const desc=document.createElement('p');
  desc.className='preset-desc';
  desc.textContent=p.desc;
  const chips=document.createElement('div');
  chips.className='preset-chips';
  for(const text of p.tags){
   const chip=document.createElement('span');
   chip.className='tag';
   chip.textContent=text;
   chips.append(chip);
  }
  const head=document.createElement('div');
  head.append(top,h,desc);
  a.append(head,chips);
  wrap.append(a);
 }
}

function renderPresets(){
 const wrap=$('preset-grid');
 wrap.textContent='';
 const doneKey=id=>state.selectedShow+'::'+id;
 for(const p of PRESETS){
  const a=document.createElement('a');
  const visited=state.done.has(doneKey(p.id));
  a.className='preset-card'+(visited?' done':'');
  a.href=buildUrl(state.selectedShow,{...p.params,labGroup:p.num+'-'+p.id});
  a.onclick=()=>{
   state.done.add(doneKey(p.id));
   saveJson(STORAGE_DONE,[...state.done]);
  };
  const top=document.createElement('div');
  top.className='preset-top';
  const num=document.createElement('span');
  num.className='preset-num';
  num.textContent='GROUP '+p.num;
  top.append(num);
  if(visited){
   const badge=document.createElement('span');
   badge.className='tag ok';
   badge.textContent='本轮已打开';
   top.append(badge);
  }
  const h=document.createElement('div');
  h.className='preset-title';
  h.textContent=p.title;
  const desc=document.createElement('p');
  desc.className='preset-desc';
  desc.textContent=p.desc;
  const chips=document.createElement('div');
  chips.className='preset-chips';
  for(const text of p.tags){
   const chip=document.createElement('span');
   chip.className='tag';
   chip.textContent=text;
   chips.append(chip);
  }
  const head=document.createElement('div');
  head.append(top,h,desc);
  a.append(head,chips);
  wrap.append(a);
 }
}

function renderControls(){
 const wrap=$('control-grid');
 wrap.textContent='';
 for(const ctrl of CONTROLS){
  const box=document.createElement('div');
  box.className='control-group';
  const label=document.createElement('span');
  label.className='control-label';
  label.textContent=ctrl.label;
  const row=document.createElement('div');
  row.className='pill-row';
  for(const opt of ctrl.options){
   const btn=document.createElement('button');
   btn.type='button';
   btn.className='pill-btn'+((state.custom[ctrl.key]??'')===opt.value?' active':'');
   btn.textContent=opt.label;
   btn.onclick=()=>{
    state.custom[ctrl.key]=opt.value;
    saveJson(STORAGE_CUSTOM,state.custom);
    renderControls();
    renderCustomLaunch();
   };
   row.append(btn);
  }
  box.append(label,row);
  wrap.append(box);
 }
}

function renderCustomLaunch(){
 const url=buildUrl(state.selectedShow,{...customParams(),labGroup:'custom'});
 $('url-preview').textContent=url;
 $('launch-custom').href=url;
}

$('reset-done').onclick=()=>{
 state.done.clear();
 saveJson(STORAGE_DONE,[]);
 saveJson('lumina-lab-stress-status',{});
 renderStressPresets();
 renderPresets();
};

$('reset-custom').onclick=()=>{
 for(const k of Object.keys(state.custom))state.custom[k]='';
 saveJson(STORAGE_CUSTOM,state.custom);
 renderControls();
 renderCustomLaunch();
};

async function init(){
 try{
  const lib=await openLibrary();
  const rev=lib.serverRevision?lib.serverRevision.slice(0,7):'静态站点';
  $('server-rev').textContent=rev;
  const rep=$('report-state');
  rep.textContent=lib.reportEnabled?'已开启':'未开启（请用 8443）';
  rep.style.color=lib.reportEnabled?'var(--ok)':'var(--gold)';
  state.shows=lib.items.map(row=>({...row,isDefault:row.id===lib.defaultShowId}));
 }catch{
  $('server-rev').textContent='离线回退';
  $('report-state').textContent='未开启';
  $('report-state').style.color='var(--gold)';
  state.shows=Object.entries(STAGES).map(([id,meta])=>({id,title:meta.name||id,builtin:true,overridden:false,isDefault:false}));
 }
 if(!state.shows.some(s=>s.id===state.selectedShow)){
  state.selectedShow=state.shows.find(s=>s.id==='snowfield-sunrise')?.id||state.shows[0]?.id||'';
 }
 renderStressPresets();
 renderShows();
 renderPresets();
 renderControls();
 renderCustomLaunch();
}

init();
