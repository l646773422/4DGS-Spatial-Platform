import {mainTrack,presentationLine} from '../show-timing.js';
import {mirrorHeights} from '../objects/stage/optics-v2.js';
import {desktop} from '../premiere/runtime.js';
import {PremiereAudio} from '../premiere/audio.js';
import {classifyChange,showBudget,LIMITS,STAGES} from '../show-blueprint.js';
import {Gizmo} from './gizmo.js';

const $=id=>document.getElementById(id);
const text=(id,value)=>{if($(id).textContent!==value)$(id).textContent=value;};
function setActive(group,field,value){
 for(const button of $(group).querySelectorAll('[data-'+field+']')){
  const active=button.dataset[field]===value;
  button.classList.toggle('active',active);
  button.setAttribute('aria-pressed',String(active));
 }
}
function meter(id,n,limit){
 const el=$('bar'+id);
 el.style.width=Math.min(100,100*n/limit)+'%';
 el.className='meter-fill'+(n>limit?' block':n>limit*.75&&n<limit?' warn':'');
}

export class Viewport{
 constructor(editor){
  this.editor=editor;
  this.audio=new PremiereAudio();
  this.pico=false;this.ready=false;
  this.lastSample=0;this.sorts=[];
 }
 get scene(){return this.session?.scene;}
 get director(){return this.scene?.director;}
 get clipLength(){return this.director?.clock.clipLength;}
 get busy(){return !this.ready||!!this.task||!!this.timer||!!this.pending;}
 loading(message,error=false){
  $('loading').hidden=!message;
  $('loading').classList.toggle('error',error);
  text('loading',message);
 }
 fail(error){
  this.fault=error;
  this.loading(error.message||String(error),true);
  this.editor.buttons();
 }
 async mount(){
  const {editor}=this;
  const show=editor.show,line=presentationLine(show);
  this.session=await desktop($('output'),{blueprint:show,editor:true,audio:this.audio,
   startAt:Math.min(line.petalAtSec+1.2,line.freezeAtSec-.2),
   notify:m=>this.loading(m),error:e=>this.fail(e),update:s=>this.tick(s)});
  const {rig}=this.session;
  this.gizmo=new Gizmo(editor,this.session);
  rig.notify=mode=>setActive('camGroup','cam',mode==='orbit'?'free':'cinema');
  this.resetCamera();
  $('camGroup').onclick=e=>{
   const mode=e.target.closest('button')?.dataset.cam;
   if(mode==='cinema')rig.cut(0);
   else if(mode==='free')rig.free();
   else this.resetCamera();
  };
  $('qualitySwitch').onclick=e=>{
   const tier=e.target.closest('button')?.dataset.tier;
   if(!tier||this.pico===(tier==='pico'))return;
   this.pico=tier==='pico';
   $('picoBanner').classList.toggle('show',this.pico);
   setActive('qualitySwitch','tier',tier);
   this.request(editor.show);
  };
  $('tryGrab').onclick=()=>{
   this.scene.editorPicking=!this.scene.editorPicking;
   const active=!this.scene.editorPicking;
   $('tryGrab').classList.toggle('active',active);
   $('tryGrab').setAttribute('aria-pressed',String(active));
   if(active)editor.notice('拖动可抓取物体并松手抛出，再点「试抓」复位');
   else{this.scene.dropHeld();this.scene.stageProps.replay();}
  };
  $('gizmoGroup').onclick=e=>{
   const tool=e.target.closest('button')?.dataset.gizmo;
   if(tool)this.tool(tool);
   else if(e.target.id==='btnGround')editor.ground();
  };
  await this.scene.boot;
  if(this.fault)return;
  this.ready=true;
  this.mirror=false;
  $('previewMirror').onclick=()=>{
   this.mirror=!this.mirror;
   this.director.adaptive.opticalOptions.reflection=this.mirror;
   $('previewMirror').setAttribute('aria-pressed',String(this.mirror));
  };
  if(editor.show!==show||this.pico)this.request(editor.show);
  editor.timeline.render();
  editor.buttons();
 }
 resetCamera(){
  const {rig}=this.session;
  rig.free();rig.camera.position.set(.08,1.84,4.8);rig.focus.set(0,.86,0);rig.camera.fov=37;
 }
 tool(mode){
  if(!this.gizmo)return;
  this.gizmo.mode=mode;setActive('gizmoGroup','gizmo',mode);
 }
 play(){
  if(!this.ready)return;
  void this.audio.unlock();
  this.scene.command({action:'play'});
 }
 seek(t,cinema=false){
  if(!this.ready)return;
  if(cinema)this.session.rig.cut(0);
  this.director.playing=false;
  this.director.seek(t);
 }
 preview(t){this.director?.clock.preview(t);}
 commitPreview(){this.director?.clock.commitPreview();}
 rewind(){
  if(!this.ready)return;
  this.preview(0);this.commitPreview();
  this.scene.dropHeld();this.scene.stageProps.replay();
 }
 request(show,defer=false){
  if(!this.ready)return;
  clearTimeout(this.timer);this.timer=null;
  this.pending=show;
  if(defer){
   this.timer=setTimeout(()=>{this.timer=null;this.flush();},145);
  }else this.flush();
 }
 flush(){
  if(this.task||!this.pending||this.timer)return;
  const next=this.pending;this.pending=null;
  const {scene,session,editor}=this;
  const qualityChange=this.pico!==!!scene.picoPreview;
  const kind=classifyChange(scene.blueprint,next);
  this.fault=null;
  if(kind==='stage'||kind==='actor'||qualityChange)this.loading(kind==='stage'?'切换舞台…':'准备主演员…');
  if(qualityChange){
   scene.picoPreview=session.renderer.picoPreview=this.pico;
   session.renderer.modelQuality=this.pico?'medium':'high';
   scene.director.desktop=!this.pico;
   scene.director.accumulation=this.pico?'direct':'float';
   scene.director.adaptive.opticalOptions.reflection=!this.pico||this.mirror;
   scene.director.adaptive.pause('profile');
   this.sorts.length=0;
  }
  this.task=scene.applyBlueprint(next,{reloadActor:qualityChange}).then(()=>{
   this.loading('');
   if(kind==='stage'||kind==='actor'||qualityChange)editor.timeline.render();
  }).catch(error=>this.fail(error)).finally(()=>{
   this.task=null;
   this.flush();
   editor.buttons();
  });
 }
 updateBudget(){
  const {show,api}=this.editor;
  const budget=this.budget=showBudget(show,api.catalog);
  const {picoVerdict:v,propSplats,overlayDraws,reasons}=budget;
  text('vpTitle',show.title);
  text('vpSub',STAGES[show.stage.id].subtitle.toUpperCase()+' · STAGE ROOT (0, 0, 0)');
  text('hudSplats',propSplats.toLocaleString('en-US')+' / 60k');
  text('hudDraws',overlayDraws+' / '+LIMITS.overlay);
  $('widgetFoot').hidden=!budget.widgetDraws;
  text('hudWidgets',budget.widgetDraws+' / 8 绘制 · '+budget.widgetTriangles.toLocaleString('en-US')+' 面');
  meter('Splats',propSplats,LIMITS.props);meter('Draws',overlayDraws,LIMITS.overlay);
  $('verdictDot').className='verdict-dot '+v;
  text('verdictLabel',v==='block'?'PICO 超标':v==='warn'?'PICO 临界':'PICO 预算内');
  $('budgetDetail').hidden=!reasons.length;
  $('budgetDetail').className=v;
  text('budgetDetail',reasons.join(' · '));
  $('btnPushPico').title=v==='block'?reasons.join(' · '):'将保存的版本置顶到剧场大厅';
 }
 tick(state){
  if(!this.ready||!state.clock)return;
  this.editor.timeline.tick(state);
  this.gizmo.draw(state);
  const now=performance.now();
  const {renderer,intervals}=this.session;
  this.sorts.push(renderer.propLayer?.sortMs??0);
  if(this.sorts.length>90)this.sorts.shift();
  if(now-this.lastSample<300)return;
  this.lastSample=now;
  if(this.pico){
   const {opticsV2,id}=state.stageState;
   const mirror=Number.isFinite(mirrorHeights[id]);
   $('previewMirror').disabled=!mirror;
   text('previewMirror',!mirror?'无镜面':opticsV2?.reflection?'倒影 256 px':this.mirror?'倒影保护中':'倒影关');
   text('picoPath','解析光晕 · '+(state.opening?'序章':state.evaluated?.act?.name??'主场'));
   $('picoBanner').title='模拟 PICO · 中画质 · 无全屏 Bloom · 核心深度关闭 · 静止装饰 · 真机帧率另测';
  }
  const metrics=renderer.diagnosticsSnapshot(),pcm=this.audio.ledger.main;
  const ms=intervals.slice(-30),fps=Math.round(1000*ms.length/ms.reduce((a,b)=>a+b,0));
  const p95=[...this.sorts].sort((a,b)=>a-b)[Math.ceil(this.sorts.length*.95)-1]??0;
  const original=mainTrack(this.scene.blueprint.audio).kind==='stage';
  text('hudPcm',(original?'原声 ':'PCM ')+(pcm/1048576).toFixed(1)+' MiB');
  $('hudPcm').title=original?'内置舞台原声 · 整曲解码':'自定义配乐 · 只保留两个 8 秒窗口';
  text('hudFps','PC '+(fps||'–')+' fps · '+p95.toFixed(1)+' ms');
  $('hudFps').title='本机帧率与道具排序耗时 p95，头显帧率需真机测量';
  $('hudFps').classList.toggle('danger',p95>1.5);
  $('hudSplats').title='当前图集 '+metrics.objectAtlasSplats+' 点 · 实例 '+metrics.objectSplats+' 点';
  $('hudDraws').title='本帧实际绘制 '+metrics.overlayDrawCalls+' 次 / 眼，上方数值是剧目预算';
 }
 dispose(){
  clearTimeout(this.timer);this.pending=null;
  this.session?.dispose();this.audio.dispose();
 }
}
