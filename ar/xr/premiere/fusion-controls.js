// Wave 6A: Fusion Mode 3-tier selector, interactive Split-Screen Compare slider,
// URL parameter hydration (?fusionMode=baseline|phase1|phase2&fusionSplit=0.5),
// and global automation API window.__luminaFusion.

const MODES=[
 {id:'baseline',index:0,short:'Baseline',label:'Baseline（原版基线）'},
 {id:'phase1',index:1,short:'Phase 1',label:'Phase 1（光学+接地+阴影）'},
 {id:'phase2',index:2,short:'Phase 1+2',label:'Phase 1+2（全套融合+重打光）'}
];

export function parseFusionParams(search=globalThis.location?.search??''){
 const params=new URLSearchParams(search);
 const rawMode=(params.get('fusionMode')||'').trim().toLowerCase();
 let mode='phase2';
 if(rawMode==='baseline'||rawMode==='0'||rawMode==='off')mode='baseline';
 else if(rawMode==='phase1'||rawMode==='1')mode='phase1';
 else if(rawMode==='phase2'||rawMode==='phase1+2'||rawMode==='2')mode='phase2';

 let splitX=null;
 if(params.has('fusionSplit')){
  const rawSplit=(params.get('fusionSplit')||'').trim().toLowerCase();
  if(rawSplit&&rawSplit!=='0'&&rawSplit!=='off'&&rawSplit!=='false'){
   const num=Number(rawSplit);
   if(Number.isFinite(num))splitX=Math.max(0.05,Math.min(0.95,num));
  }
 }
 return {mode,modeIndex:MODES.find(m=>m.id===mode)?.index??2,splitX};
}

export function mountFusionControls({getSession,getRenderer,getActorFusion,rootEl,toolsEl}){
 const initial=parseFusionParams();
 let desiredMode=initial.mode;
 let desiredSplit=initial.splitX;
 const resolveRenderer=()=>getRenderer?.()??getSession?.()?.renderer??null;

 // 1. Mode selector & split toggle inside #renderTools
 const bar=document.createElement('div');
 bar.id='fusionBar';
 bar.className='fusion-bar';
 bar.setAttribute('role','group');
 bar.setAttribute('aria-label','人物场景融合档位');

 const buttons=new Map();
 for(const m of MODES){
  const btn=document.createElement('button');
  btn.type='button';
  btn.className='fusion-mode-btn';
  btn.dataset.fusionMode=m.id;
  btn.textContent=m.short;
  btn.title=m.label;
  btn.onclick=()=>api.setMode(m.id);
  bar.append(btn);
  buttons.set(m.id,btn);
 }

 const splitBtn=document.createElement('button');
 splitBtn.type='button';
 splitBtn.id='fusionSplitToggle';
 splitBtn.className='fusion-split-btn';
 splitBtn.textContent='分屏对比';
 splitBtn.title='开启/关闭左右分屏对比（左：原版基线 / 右：当前档位）';
 splitBtn.onclick=()=>{
  if(splitBtn.disabled)return;
  if(desiredSplit!=null)api.setSplit(null);
  else{
   if(desiredMode==='baseline')api.setMode('phase2');
   api.setSplit(0.5);
  }
 };
 bar.append(splitBtn);
 if(toolsEl)toolsEl.prepend(bar);

 // 2. Full-height split divider overlay + non-overlapping comparison badges inside #theatre
 const overlay=document.createElement('div');
 overlay.id='fusionSplitOverlay';
 overlay.className='fusion-split-overlay';
 overlay.hidden=true;
 overlay.innerHTML=
  '<div class="fusion-badge fusion-badge-left">Baseline · 原版基线</div>'+
  '<div class="fusion-badge fusion-badge-right">Phase 1+2 · 全套融合</div>'+
  '<div class="fusion-divider" role="slider" aria-label="分屏对比滑杆" aria-valuemin="5" aria-valuemax="95" aria-valuenow="50" tabindex="0">'+
  '<span class="fusion-handle" aria-hidden="true">⇆</span></div>';
 if(rootEl)rootEl.append(overlay);

 const divider=overlay.querySelector('.fusion-divider');
 const rightBadge=overlay.querySelector('.fusion-badge-right');

 let dragging=false;
 const updateSplitFromClientX=clientX=>{
  const rect=(rootEl||document.body).getBoundingClientRect();
  if(!(rect.width>0))return;
  const ratio=(clientX-rect.left)/rect.width;
  api.setSplit(Math.max(0.05,Math.min(0.95,ratio)));
 };
 divider.addEventListener('pointerdown',e=>{
  dragging=true;
  divider.setPointerCapture?.(e.pointerId);
  e.stopPropagation();
  updateSplitFromClientX(e.clientX);
 });
 divider.addEventListener('pointermove',e=>{
  if(!dragging)return;
  e.stopPropagation();
  updateSplitFromClientX(e.clientX);
 });
 const endDrag=e=>{
  if(!dragging)return;
  dragging=false;
  divider.releasePointerCapture?.(e.pointerId);
 };
 divider.addEventListener('pointerup',endDrag);
 divider.addEventListener('pointercancel',endDrag);
 divider.addEventListener('keydown',e=>{
  if(desiredSplit==null)return;
  if(e.key==='ArrowLeft'){e.preventDefault();api.setSplit(Math.max(0.05,desiredSplit-0.05));}
  else if(e.key==='ArrowRight'){e.preventDefault();api.setSplit(Math.min(0.95,desiredSplit+0.05));}
 });

 let lastRenderer=null,lastSyncedMode=null,lastSyncedSplit=undefined,lastUiSig='';

 function syncRenderer(){
  const renderer=resolveRenderer();
  if(!renderer){lastRenderer=null;lastSyncedMode=null;lastSyncedSplit=undefined;return;}
  const isXr=!renderer.desktopTarget;
  const effectiveMode=(isXr&&getActorFusion&&!getActorFusion())?'baseline':desiredMode;
  const effectiveSplit=(isXr||effectiveMode==='baseline')?null:desiredSplit;
  if(renderer===lastRenderer&&effectiveMode===lastSyncedMode&&effectiveSplit===lastSyncedSplit)return;
  renderer.setFusionMode?.(effectiveMode);
  renderer.setFusionSplit?.(effectiveSplit);
  lastRenderer=renderer;
  lastSyncedMode=effectiveMode;
  lastSyncedSplit=effectiveSplit;
 }

 function splitDisabledReason(state,inLobby){
  if(!state)return '分屏对比仅在桌面 HDR 剧场中可用';
  if(state.isXR)return 'WebXR 头显双目模式不支持分屏对比';
  if(state.stageId==='empty')return '空场景（纯高斯基线）不支持分屏对比';
  if(!state.hdr)return 'PICO 1:1 SDR 预览模式不支持分屏对比，请切回桌面 HDR';
  if(inLobby)return '星穹影院大厅暂不支持分屏对比';
  return '舞台预热中，分屏对比暂不可用';
 }

 function syncUI(){
  const session=getSession?.()??null;
  const renderer=resolveRenderer();
  const state=renderer?.getFusionState?.()??null;
  const inLobby=!!session?.scene?.inCinemaLobby;
  const splitSupported=Boolean(state?.splitSupported)&&!inLobby;
  const activeSplit=splitSupported&&desiredSplit!=null&&desiredMode!=='baseline';
  const splitTitle=splitSupported
   ?'开启/关闭左右分屏对比（左：原版基线 / 右：当前档位）'
   :splitDisabledReason(state,inLobby);
  const pct=activeSplit?(desiredSplit*100).toFixed(2)+'%':'';
  const badgeText=activeSplit
   ?(desiredMode==='phase1'?'Phase 1 · 光学+接地+阴影':'Phase 1+2 · 全套融合+重打光')
   :'';
  const uiSig=`${desiredMode}|${splitSupported?1:0}|${activeSplit?1:0}|${pct}|${badgeText}|${splitTitle}`;
  if(uiSig===lastUiSig)return;
  lastUiSig=uiSig;

  for(const [id,btn] of buttons){
   const pressed=String(id===desiredMode);
   if(btn.getAttribute('aria-pressed')!==pressed)btn.setAttribute('aria-pressed',pressed);
  }
  splitBtn.disabled=!splitSupported;
  if(splitSupported)splitBtn.removeAttribute('aria-disabled');
  else splitBtn.setAttribute('aria-disabled','true');
  const splitPressed=String(activeSplit);
  if(splitBtn.getAttribute('aria-pressed')!==splitPressed)splitBtn.setAttribute('aria-pressed',splitPressed);
  if(splitBtn.title!==splitTitle)splitBtn.title=splitTitle;

  overlay.hidden=!activeSplit;
  if(activeSplit){
   divider.style.left=pct;
   divider.setAttribute('aria-valuenow',String(Math.round(desiredSplit*100)));
   if(rightBadge.textContent!==badgeText)rightBadge.textContent=badgeText;
  }
 }

 const api={
  setMode(mode){
   const norm=typeof mode==='string'
    ?({baseline:'baseline',off:'baseline','0':'baseline',phase1:'phase1','1':'phase1',phase2:'phase2','phase1+2':'phase2','2':'phase2'}[mode.trim().toLowerCase()]??'phase2')
    :(MODES[Math.max(0,Math.min(2,Number(mode)|0))]?.id??'phase2');
   desiredMode=norm;
   syncRenderer();
   syncUI();
   return api.getState();
  },
  setSplit(x){
   if(x==null||x===false||x==='off'||x===''){
    desiredSplit=null;
   }else{
    const v=Number(x);
    if(Number.isFinite(v))desiredSplit=Math.max(0.05,Math.min(0.95,v));
   }
   syncRenderer();
   syncUI();
   return api.getState();
  },
  sync(){
   syncRenderer();
   syncUI();
  },
  getState(){
   const renderer=resolveRenderer();
   if(renderer?.getFusionState)return renderer.getFusionState();
   const m=MODES.find(item=>item.id===desiredMode)??MODES[2];
   return {
    mode:m.id,
    modeIndex:m.index,
    splitEnabled:false,
    splitSupported:false,
    splitX:null,
    stageId:null,
    hdr:false,
    isXR:false,
    active:false
   };
  },
  getMetrics(){
   const renderer=resolveRenderer();
   if(renderer?.getFusionMetrics)return renderer.getFusionMetrics();
   return {
    mode:desiredMode,
    splitX:desiredSplit,
    gpuFrameMs:null,
    gpuSamples:0,
    shadowPassMs:0,
    compositeMs:0,
    vramBytes:0,
    glError:0,
    drawCalls:0
   };
  }
 };

 syncUI();
 globalThis.__luminaFusion=api;
 return api;
}
