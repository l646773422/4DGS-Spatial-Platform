import {CameraHand,MAX_HAND_AGE} from './camera-hand.js';
import {fitHand,calibrationSample,handInWorld,project,sub,norm,dot} from './hand-space.js';
import {ObjectPhysics,HandActions,poseMatrix} from './physics.js';
import {ObjectRenderer,MAX_INSTANCES} from './renderer.js';
import {loadCatalog,loadObject,demoObject} from './assets.js';
import {pickSurface} from '../surface-detection.js';
import {surfaceKinds} from '../surfaces.js';
import {worldRay} from '../ground.js';
import {point,multiply} from '../spatial/math.js';
import {screenHand,attachedHand} from './screen-grab.js';
import {placementPlane,physicalPlane} from './placement-planes.js';
import {handBones} from './hand-skeleton.js';

const $=id=>document.getElementById(id);
const xyz=p=>[p.x,p.y,p.z];
const median=values=>values.slice().sort((a,b)=>a-b)[Math.floor(values.length/2)];
const outcomes={grabbed:'抓住',miss:'抓空',released:'已松手',flick:'弹击命中','flick-miss':'弹击落空'};
const FRESH_PLACEMENT_MS=250;
const SIZE_MIN=.5,SIZE_MAX=15;
const wireByItem=new WeakMap();

function collisionWire(item){
  const cached=wireByItem.get(item);
  if(cached?.size===item.sizeScale)return cached.segments;
  const segments=[],r=(item.asset.primitive?.radius??0)*item.sizeScale;
  if(r){
    for(let axis=0;axis<3;axis++)for(let i=0;i<32;i++){
      segments.push([i,i+1].map(k=>{
        const angle=k*Math.PI/16,p=[0,0,0];
        p[(axis+1)%3]=r*Math.cos(angle);p[(axis+2)%3]=r*Math.sin(angle);return p;
      }));
    }
  }else for(const collider of item.colliders){
    const vertices=collider.vertices(),ids=collider.indices(),edges=new Set();
    if(!ids)continue;
    for(let i=0;i<ids.length;i+=3)for(let j=0;j<3;j++){
      const a=ids[i+j],b=ids[i+(j+1)%3],key=Math.min(a,b)*vertices.length+Math.max(a,b);
      if(edges.has(key))continue;
      edges.add(key);segments.push([vertices.subarray(a*3,a*3+3),vertices.subarray(b*3,b*3+3)]);
    }
  }
  wireByItem.set(item,{size:item.sizeScale,segments});return segments;
}
let rapier;
function initializePhysics(){
  rapier??=import('../vendor/objects/rapier.js').then(async({default:R})=>{await R.init();return R;})
    .catch(error=>{rapier=null;throw error;});
  return rapier;
}

export class ObjectSession {
  constructor(gl,probe,demo,initialGrabMode){
    this.controller=new AbortController();this.assets=new Map();this.probe=probe;
    this.grabMode=initialGrabMode;this.initialDemo=probe?'ball':demo;this.defaultSizeScale=probe?1:10;
    this.sizeOpen=false;this.sizePreview=null;
    this.visible={};this.attempts=[];this.samples=[];this.totals={calibrations:0};
    this.startedAt=new Date().toISOString();this.case='air';this.status='';this.detectorStatus='正在加载手部识别';
    this.debug=$('objectOverlay');this.context=this.debug.getContext('2d');
    this.renderer=new ObjectRenderer(gl);
    this.gl=gl;this.restartHand();
    this.start();
  }

  setGrabMode(mode){
    if(!['screen','spatial','attach'].includes(mode)||mode===this.grabMode)return;
    this.grabMode=mode;this.calibrating=false;this.marker=null;this.status='';
    if(mode==='attach'){this.selection=null;this.surfaceMiss=false;}
    this.invalidateHand();
  }

  restartHand(){
    if(this.detector){this.invalidateHand();this.detector.dispose();}
    this.detectorStatus='正在加载手部识别';
    this.detector=new CameraHand(this.gl,frame=>this.onHand(frame),status=>{this.detectorStatus=status;});
  }

  async start(){
    const select=$('objectPreset'),{signal}=this.controller;
    select.replaceChildren(new Option('正在读取素材…',''));$('objectSelect').disabled=true;
    try{
      const R=await initializePhysics();signal.throwIfAborted();this.R=R;this.newWorld('');
    }catch(error){if(!signal.aborted)this.status=`物理引擎加载失败 · ${error.message}`;return;}
    this.refreshCatalog();
  }

  async refreshCatalog(){
    const {signal}=this.controller,select=$('objectPreset');
    try{
      const items=await loadCatalog(signal);signal.throwIfAborted();this.items=items;
      select.replaceChildren(...items.map(item=>new Option(`${item.name} · ${Math.round(item.size*100)} cm`,item.id)));
      $('objectSelect').disabled=false;
    }catch(error){if(!signal.aborted){select.replaceChildren(new Option('重新读取预置素材',''));$('objectSelect').disabled=false;this.status=error.message;}}
  }

  demo(kind){
    if(!this.assets.has(kind))this.assets.set(kind,demoObject(kind));
    const asset=this.assets.get(kind);this.renderer.add(asset);return asset;
  }

  chooseDemo(kind){
    this.cancelPending();this.status='';
    try{this.pending=this.demo(kind);}catch(error){this.status=`加载失败 · ${error.message}`;}
  }

  async choose(id){
    if(!this.items){await this.refreshCatalog();return;}
    const item=this.items.find(entry=>entry.id===id);
    if(!item)return;
    this.cancelPending();this.status='';
    const scale=item.size>=.5?1:this.defaultSizeScale;
    this.pendingScale=scale;
    if(this.assets.has(id)){this.pending=this.assets.get(id);return;}
    const request=new AbortController();this.request=request;
    const timeout=setTimeout(()=>request.abort(new Error('素材下载超时')),45000);
    try{
      const asset=await loadObject(item,request.signal);
      if(this.request!==request)return;
      this.renderer.add(asset);this.assets.set(id,asset);this.pending=asset;this.pendingScale=scale;
    }catch(error){if(this.request===request)this.status=`加载失败 · ${error.message}`;}
    finally{clearTimeout(timeout);if(this.request===request)this.request=null;}
  }

  cancelPending(){
    this.request?.abort();this.request=null;this.pending=null;
    this.pendingScale=this.defaultSizeScale;this.sizePreview=null;
  }

  get currentItem(){
    const items=this.physics?.instances;
    return items?.includes(this.selectedItem)?this.selectedItem:items?.at(-1);
  }

  get sizeTarget(){
    const item=this.currentItem;
    if(this.pending)return {asset:this.pending,factor:this.pendingScale};
    return item?{item,asset:item.asset,factor:item.sizeScale}:null;
  }

  toggleSize(){this.sizeOpen=!this.sizeOpen;this.sizePreview=null;}

  previewSize(factor){this.sizePreview=factor;}

  changeSize(factor){
    this.sizePreview=null;
    const target=this.sizeTarget;
    if(!target||!Number.isFinite(factor)||factor<SIZE_MIN||factor>SIZE_MAX||factor===target.factor)return;
    this.status='';
    if(!target.item){this.pendingScale=factor;return;}
    this.invalidateHand();
    try{
      this.physics.resize(target.item,factor);
      if(target.item===this.probeItem){
        const {position,normal}=this.probePose,delta=(factor-target.factor)*target.asset.primitive.radius;
        this.probePose.position=Object.fromEntries(['x','y','z'].map((k,i)=>[k,position[k]+normal[i]*delta]));
      }
    }catch(error){this.status=`尺寸调整失败 · ${error.message}`;}
  }

  get placing(){return !!(this.selection||this.pending||this.request);}

  cancel(){
    if(this.calibrating){this.calibrating=false;this.marker=null;this.samples=[];}
    else{this.cancelPending();this.selection=null;}
    this.status='';this.surfaceMiss=false;this.actions?.cancel();this.hud=null;
  }

  newWorld(status=''){
    if(!this.R)return;
    this.invalidateHand();this.physics?.dispose();
    this.physics=new ObjectPhysics(this.R);this.actions=new HandActions(this.physics);
    this.cancelPending();this.marker=null;this.metricScale=null;this.probeItem=null;
    this.calibrating=false;this.selection=null;this.selectedItem=null;this.placementFrame=null;this.surfaceMiss=false;this.sizeOpen=false;
    this.tracking=null;this.pauseAt=null;this.status=status;
    if(this.initialDemo)this.chooseDemo(this.initialDemo);
  }

  invalidateHand(){
    this.detector.invalidate();this.actions?.cancel();this.samples=[];this.hand=null;this.rawHand=null;this.hud=null;
    this.screen=null;this.heldDepth=null;this.attachmentDepth=null;
  }

  pause(now){
    this.placementFrame=null;
    if(this.pauseAt!==null)return;
    this.pauseAt=now;this.physics?.pause();this.invalidateHand();
  }

  track(reality,now){
    if(!this.physics)return;
    const previous=this.tracking;
    const current={position:xyz(reality.position),rotation:reality.rotation,time:now,points:reality.worldPoints||[]};
    if(previous){
      const distance=norm(sub(current.position,previous.position));
      const rotation=Math.abs(dot(['x','y','z','w'].map(k=>current.rotation[k]),['x','y','z','w'].map(k=>previous.rotation[k])));
      const gap=now-previous.time;
      if(this.pauseAt!==null||gap>200||distance>.45||rotation<.83){
        const points=new Map(previous.points.filter(p=>p.id!=null&&p.position).map(p=>[p.id,xyz(p.position)]));
        const displacement=current.points.filter(p=>p.position&&points.has(p.id)).map(p=>norm(sub(xyz(p.position),points.get(p.id))));
        const sameMap=displacement.length>=4&&median(displacement)<.04;
        if(!sameMap&&(gap>2600||distance>.38||rotation<.84)){
          this.newWorld('定位已更新，请重新选点摆放');this.referenceReset=true;
        }
      }
    }
    this.tracking=current;this.pauseAt=null;
  }

  calibrationTarget(reality,planes){
    for(const [x,y] of [[.5,.58],[.36,.58],[.64,.58],[.5,.46],[.5,.68]]){
      const found=pickSurface(reality,planes,{x,y});
      if(found&&found.hit.distance<1.25&&!this.physics.contact(xyz(found.hit.position),.045)){
        this.marker={p:xyz(found.hit.position),plane:found.plane};return;
      }
    }
  }

  beginCalibration(){
    if(this.grabMode!=='spatial'||!this.placementFrame||this.placing)return;
    this.calibrating=true;this.marker=null;this.status='';this.calibrationFeedback='';
    this.actions.cancel();this.hud=null;this.hand=null;this.samples=[];
  }

  tap(screen,now){
    const frame=this.placementFrame;
    if(!frame||now-frame.time>FRESH_PLACEMENT_MS){
      if(this.physics)this.status='定位暂未稳定，等网格出现再点';
      return;
    }
    this.status='';this.surfaceMiss=false;
    if(this.calibrating){
      const hit=pickSurface(frame.reality,frame.planes,screen);
      if(!hit){this.status='点桌面网格可以移动标定圆环';return;}
      this.marker={p:xyz(hit.hit.position),plane:hit.plane};this.samples=[];return;
    }
    if(!this.pending&&!this.request){
      const ray=worldRay(frame.reality,screen.x,screen.y);
      const picked=ray&&this.physics.aim(xyz(frame.reality.position),xyz(ray));
      if(picked){this.selectedItem=picked.item;this.sizePreview=null;this.selection=null;return;}
    }
    const selection=pickSurface(frame.reality,frame.planes,screen);
    if(!selection){this.surfaceMiss=true;this.status='这一点没有网格，请点网格内侧';return;}
    this.selection=selection;this.actions.cancel();this.hud=null;
  }

  confirmPlacement(now){
    const {selection,pending,placementFrame}=this;
    if(!selection||!pending)return;
    if(!placementFrame||now-placementFrame.time>FRESH_PLACEMENT_MS){this.status='等定位恢复后再确认放置';return;}
    if(this.physics.instances.length>=MAX_INSTANCES){this.status='本次物品已满，请重新扫描';return;}
    try{
      const old=this.probeItem;
      this.physics.observe([selection.plane],now);
      const placed=this.physics.place(pending,selection.hit.position,selection.plane,this.pendingScale);
      this.selectedItem=placed;
      if(this.probe&&placed.asset.id==='ball'){
        this.probeItem=placed;
        this.probePose={position:placed.body.translation(),rotation:placed.body.rotation(),normal:selection.plane.normal};
        if(old){this.actions.cancel();this.physics.world.removeRigidBody(old.body);this.physics.instances.splice(this.physics.instances.indexOf(old),1);}
      }
      this.cancelPending();this.selection=null;this.status='';this.actions.cancel();this.hud=null;
    }catch(error){this.status=error.message;}
  }

  resetProbe(){
    const placed=this.probeItem;
    if(!placed||!this.physics.instances.includes(placed)){this.chooseDemo('ball');this.probeItem=null;return;}
    this.invalidateHand();
    placed.body.setTranslation(this.probePose.position,true);placed.body.setRotation(this.probePose.rotation,true);
    placed.body.setLinvel({x:0,y:0,z:0},true);placed.body.setAngvel({x:0,y:0,z:0},true);
    this.physics.world.propagateModifiedBodyPositionsToColliders();
    this.status='';
  }

  onHand(frame){
    if(this.inputBlocked||!this.physics)return;
    const {projection,view,aspect,time,image}=frame;
    const valid=image?.length===21&&image.every(p=>Number.isFinite(p.x)&&Number.isFinite(p.y));
    this.rawHand=valid?{uv:image.map(p=>[p.x,p.y]),time}:null;
    const fit=valid&&this.grabMode==='spatial'?fitHand(image,frame.world,projection,aspect):null;
    this.timing={inferenceMs:Math.round(frame.inferenceMs),ageMs:Math.round(performance.now()-time),
      reprojection:fit?.reprojection,input:[frame.width,frame.height]};
    if(this.grabMode!=='spatial'){
      if(this.grabMode==='attach')this.updateAttachment(frame);
      else this.updateScreenGrab(frame);
      return;
    }
    if(!fit){this.actions.cancel();this.samples=[];this.hand=null;this.hud=null;return;}
    if(this.calibrating){
      if(!this.marker)return;
      const extended=norm(sub(fit.uv[8],fit.uv[5]))>norm(sub(fit.uv[6],fit.uv[5]))*1.5;
      const measurement=extended?calibrationSample(fit,projection,view,this.marker.p,aspect):null;
      this.calibrationFeedback=extended?'食指对准圆环中心，轻触桌面':'伸直食指，让手掌也入镜';
      if(measurement==null){this.samples=[];return;}
      this.samples=this.samples.filter(s=>time-s.time<680&&Math.abs(s.measurement-measurement)<.10&&norm(sub(s.tip,fit.uv[8]))<.025);
      this.samples.push({time,measurement,tip:fit.uv[8]});
      const first=this.samples[0];
      this.calibrationFeedback=`稳住食指 · ${Math.min(99,Math.floor((time-first.time)/2.4))}%`;
      if(time-first.time>=240&&this.samples.length>=4){
        this.metricScale=median(this.samples.map(s=>s.measurement));this.totals.calibrations++;
        this.samples=[];this.marker=null;this.status='';this.calibrating=false;
      }
      return;
    }
    if(this.metricScale==null)return;
    const raw=handInWorld(fit,projection,view,this.metricScale,time);
    const previous=this.hand;
    if(previous&&time-previous.time<150&&norm(sub(raw.pinch,previous.pinch))>.22){this.actions.cancel();this.hand=null;this.hud=null;return;}
    this.hand=raw;
    if(this.placing)return;
    const oldPhase=this.actions.phase;
    this.hud=this.actions.update(raw);
    if(this.probe&&this.probeItem&&oldPhase==='open'&&['held','armed'].includes(this.hud.phase)){
      const center=point(view,xyz(this.probeItem.body.translation())),target=project(projection,center);
      const uv=fit.uv[8];
      this.attempts.push({expected:this.case,outcome:this.hud.outcome,object:this.actions.contact?.item.asset.id,
        gapMeters:this.hud.distance,screenDistance:target?Math.hypot((uv[0]-target[0])*aspect,uv[1]-target[1]):null,
        forwardDepthGapMeters:point(view,raw.pinch)[2]-center[2],...this.timing});
      if(this.attempts.length>300)this.attempts.shift();
    }
  }

  updateScreenGrab(frame){
    const uv=this.rawHand?.uv;
    this.screen=uv&&!this.placing?screenHand(uv,frame,this.physics,this.heldDepth):null;
    if(!this.screen){this.actions.cancel();this.hud=null;this.heldDepth=null;return;}
    const {hand,gesture,depth}=this.screen;
    this.hud=this.actions.update(hand,gesture);
    if(this.hud.phase==='held')this.heldDepth=depth;
    else this.heldDepth=null;
  }

  updateAttachment(frame){
    const uv=this.rawHand?.uv,target=this.sizeTarget;
    const pose=uv&&!this.selection&&!this.request?attachedHand(uv,frame,(target?.asset.size??0)*(target?.factor??1),this.attachmentDepth):null;
    this.screen=pose;
    if(!pose){this.actions.cancel();this.hud=null;this.attachmentDepth=null;return;}
    this.attachmentDepth=pose.depth;
    this.hud=this.actions.update(pose.hand,{...pose.gesture,attach:hand=>this.attachTarget(hand,target)});
  }

  attachTarget(hand,target){
    if(!target)return null;
    if(!target.item&&this.physics.instances.length>=MAX_INSTANCES){this.status='本次物品已满，请重新扫描';return null;}
    try{
      const item=this.physics.attach(hand,target.item,target.asset,target.factor);
      this.selectedItem=item;this.cancelPending();this.status='';return item;
    }catch(error){this.status=`吸附失败 · ${error.message}`;return null;}
  }

  frame({now,reality,projection,view,ready,blocked,renderer,planes}){
    if(!ready){this.pause(now);this.clearDebug();this.updateUI(false,[]);return;}
    this.track(reality,now);
    const reset=this.referenceReset;
    if(reset){this.referenceReset=false;planes=[];}
    this.inputBlocked=blocked||!$('objectHandEnabled').checked;
    if(this.inputBlocked){if(!this.wasBlocked)this.invalidateHand();}
    else this.detector.capture(now,projection,view);
    this.wasBlocked=this.inputBlocked;
    if(this.rawHand&&now-this.rawHand.time>MAX_HAND_AGE)this.invalidateHand();
    this.physics?.observe(planes.filter(physicalPlane),now);
    this.physics?.advance(now);
    const placeable=planes.filter(plane=>plane.source!=='ENGINE_ESTIMATED_GROUND'||this.physics?.ground);
    const camera={position:{...reality.position},rotation:{...reality.rotation},intrinsics:projection};
    const plane=this.calibrating?this.marker?.plane||placementPlane(camera,placeable.filter(p=>p.source==='FEATURE_ESTIMATED_PLANE')):
      this.selection?.plane||placementPlane(camera,placeable);
    const pickable=plane?[plane]:[];
    if(this.physics)this.placementFrame={time:now,planes:pickable,reality:camera};
    if(this.calibrating&&!this.marker)this.calibrationTarget(camera,pickable);
    const showPlanes=!this.physics?.instances.length||this.placing||this.surfaceMiss;
    const selected=this.calibrating?null:this.selection;
    const guide=this.calibrating||showPlanes?pickable:[];
    renderer.draw(projection,view,{showCube:false,planes:guide,surface:selected?.plane,surfaceGuide:!!selected});
    const showHand=$('objectVirtualHand').getAttribute('aria-pressed')==='true';
    const joints=this.calibrating?null:this.hand?.landmarks||this.screen?.joints;
    const near=this.hud?.near||this.hud?.phase==='held';
    const items=this.physics?.instances||[];
    const depthHand=showHand&&joints&&items.length?{joints,color:near?[.70,.97,.45]:[.35,.88,1]}:null;
    this.renderer.draw(projection,view,items,depthHand);
    this.drawDebug(projection,view,showHand,joints,!!depthHand);
    this.updateUI(true,pickable);
    return reset;
  }

  clearDebug(){
    this.context.clearRect(0,0,this.debug.width,this.debug.height);
    this.debug.dataset.handSpace='';this.debug.dataset.landmarks='0';
  }

  drawDebug(projection,view,showHand,joints,depthHand){
    const ctx=this.context,canvas=this.debug;
    const showColliders=this.probe||$('objectDebug').checked;
    const showAim=this.grabMode==='attach'?!!this.sizeTarget:this.grabMode==='screen'&&this.physics?.instances.length&&!this.placing;
    const aim=showAim?this.screen?.aim:null;
    const show=showHand||showColliders||!!this.marker||!!this.selection||!!aim;
    if(canvas.hidden===show)canvas.hidden=!show;
    if(!show||!this.physics){this.clearDebug();return;}
    const width=canvas.clientWidth,height=canvas.clientHeight;
    if(!width||!height)return;
    if(canvas.width!==width||canvas.height!==height){canvas.width=width;canvas.height=height;}
    this.clearDebug();
    const screen=p=>{const uv=project(projection,point(view,p));return uv&&[uv[0]*width,uv[1]*height];};
    if(showColliders){
      ctx.strokeStyle='#a9eda799';ctx.lineWidth=.8;ctx.beginPath();
      for(const item of this.physics.instances){
        const modelView=multiply(view,poseMatrix(item.body));
        for(const [start,end] of collisionWire(item)){
          const a=project(projection,point(modelView,start)),b=project(projection,point(modelView,end));
          if(a&&b){ctx.moveTo(a[0]*width,a[1]*height);ctx.lineTo(b[0]*width,b[1]*height);}
        }
      }
      ctx.stroke();
    }
    const target=this.marker?.p||(this.selection&&xyz(this.selection.hit.position));
    const marker=target&&screen(target);
    if(marker){
      const [x,y]=marker;
      ctx.beginPath();ctx.arc(x,y,18,0,Math.PI*2);ctx.moveTo(x-6,y);ctx.lineTo(x+6,y);ctx.moveTo(x,y-6);ctx.lineTo(x,y+6);
      ctx.strokeStyle='#10212b';ctx.lineWidth=5;ctx.stroke();
      ctx.strokeStyle=this.marker?'#ffc96d':'#7ef0ff';ctx.lineWidth=2.5;ctx.stroke();
    }
    if(showHand&&this.rawHand){
      const nodes=joints?joints.map(screen):this.rawHand.uv.map(([x,y])=>[x*width,y*height]);
      if(!depthHand)this.drawHand(ctx,nodes,joints?'#7ef0ff':'#ffc96d');
      canvas.dataset.handSpace=joints?{screen:'target',spatial:'world',attach:'pinch'}[this.grabMode]:'camera';
      canvas.dataset.landmarks=String(nodes.filter(Boolean).length);
    }
    if(aim){
      const [x,y]=[aim[0]*width,aim[1]*height],near=this.hud?.near||this.hud?.phase==='held';
      ctx.beginPath();ctx.arc(x,y,near?12:9,0,Math.PI*2);
      ctx.moveTo(x-3,y);ctx.lineTo(x+3,y);ctx.moveTo(x,y-3);ctx.lineTo(x,y+3);
      ctx.strokeStyle='#10212b';ctx.lineWidth=5;ctx.stroke();
      ctx.strokeStyle=near?'#bdf28c':'#ffffff';ctx.lineWidth=2.5;ctx.stroke();
    }
  }

  drawHand(ctx,joints,color){
    ctx.lineCap='round';ctx.lineJoin='round';ctx.beginPath();
    for(const chain of handBones){
      let started=false;
      for(const index of chain){
        const xy=joints[index];
        if(!xy){started=false;continue;}
        if(started)ctx.lineTo(...xy);else ctx.moveTo(...xy);
        started=true;
      }
    }
    ctx.strokeStyle='#10212b';ctx.lineWidth=6;ctx.stroke();
    ctx.strokeStyle=color;ctx.lineWidth=3;ctx.stroke();
    for(let index=0;index<joints.length;index++){
      const xy=joints[index];if(!xy)continue;
      ctx.beginPath();ctx.arc(...xy,index===8?6:3,0,Math.PI*2);
      ctx.fillStyle=index===8?'#ffffff':color;ctx.fill();
      ctx.strokeStyle='#10212b';ctx.lineWidth=1.5;ctx.stroke();
    }
  }

  updateUI(ready,planes){
    const set=(id,value)=>{if(this.visible[id]!==value){this.visible[id]=value;$(id).textContent=value;}};
    const calibrated=this.metricScale!=null,screenMode=this.grabMode==='screen',attachMode=this.grabMode==='attach';
    const hasObjects=!!this.physics?.instances.length;
    const target=this.sizeTarget;
    const landingSurface=this.physics?.ground||this.physics?.planes.some(plane=>plane.normal[1]>=.965);
    const attachHint=target?(this.hud?.phase==='held'?(landingSurface?'已吸到双指间 · 挥手后松开':'已吸到双指间 · 扔之前先扫一下桌面或地面'):
      this.hud?.outcome==='released'?'已松手 · 张开再捏合可重新吸附':
      `伸手张开，再捏合吸附 ${target.asset.name}`):'先添加物品，再捏合吸到手上';
    const reason=!ready?'定位暂停，继续扫描周围纹理':this.status||
      (!this.physics?'正在准备物理场景':this.calibrating?(this.marker?'轻触真实桌面上的黄色圆环，停半秒':'扫描桌面，再点桌面网格设定标定点'):
        this.request?'正在加载物品…':this.selection?(this.pending?`放置 ${this.pending.name} · 可点网格换位置`:
          `${surfaceKinds[this.selection.plane.kind].name}位置已选好 · 选一个物品`):attachMode?attachHint:this.pending?`点网格选 ${this.pending.name} 的落点`:
          !hasObjects?(planes.length?'点网格选位置，或先添加物品':'向下移动手机，等桌面或地面网格出现'):
            this.hud?.phase==='held'?'已抓住 · 移动手指，松开就放下':screenMode?(this.screen?.gesture.contact?`对准 ${this.screen.gesture.contact.item.asset.name} · 捏合抓取`:'把食指准星移到物品上'):
            !calibrated?'物品已放好 · 点「标定手势」开始抓取':
              this.hud?.near?'已够到 · 现在捏合':'张开手靠近物品，再捏合');
    set('objectHint',reason);
    $('objectAdd').disabled=!ready||!this.physics;
    $('objectAdd').hidden=this.calibrating||!!this.request||!!this.pending;
    set('objectAdd',this.selection?'选物品':'添加物品');
    $('objectConfirm').hidden=!this.selection||!this.pending||this.calibrating;
    $('objectConfirm').disabled=!ready;
    $('objectCancel').hidden=!this.placing&&!this.calibrating;
    set('objectCancel',this.calibrating?'退出标定':'取消');
    $('objectCalibrate').hidden=this.grabMode!=='spatial'||this.placing||this.calibrating;
    $('objectCalibrate').disabled=!ready||!this.physics;
    set('objectCalibrate',calibrated?'重新标定':'标定手势');
    $('objectProbeControls').hidden=!this.probe||this.grabMode!=='spatial';
    $('objectResetProbe').disabled=!ready||!this.probeItem||this.placing||this.calibrating;
    const d=this.hud?.distance,t=this.timing;
    const gesture=this.hud?.phase==='blocked'?'先张开拇指和食指':this.hud?.closed?'捏合':'张开';
    const handStatus=!ready?'手势随定位暂停':!$('objectHandEnabled').checked?'手部识别已暂停':this.detectorStatus||
      (!this.rawHand?'手未入镜 · 把空着的手伸到后置相机前':attachMode?(this.screen?`手上吸附 · ${gesture}`:'已识别手 · 让手掌入镜'):
        screenMode?(this.placing?'已识别手 · 放置中':this.screen?`画面对准 · ${gesture}${this.hud?.outcome?` · ${outcomes[this.hud.outcome]}`:''}`:'已识别手 · 请让手掌入镜'):
        this.calibrating?(t?.reprojection==null?'识别到手 · 让整只手入镜':this.marker?this.calibrationFeedback||'识别到手 · 对准黄色圆环':'识别到手 · 等待标定点'):
        !calibrated?'已识别手 · 待标定':!this.hand?'已识别手 · 深度暂不稳定':this.placing?'空间手已就绪 · 放置中':
          `空间手 · ${gesture}${this.hud?.outcome?` · ${outcomes[this.hud.outcome]}`:''}${Number.isFinite(d)?` · 相距 ${(100*d).toFixed(1)} cm`:''}`);
    set('objectHandStatus',handStatus);
    const canSize=!!target&&!this.calibrating&&!this.request;
    $('objectSize').hidden=!canSize;$('objectSize').disabled=!ready;
    $('objectSizePanel').hidden=!canSize||!this.sizeOpen;
    $('objectSize').setAttribute('aria-expanded',String(canSize&&this.sizeOpen));
    if(canSize&&this.sizeOpen){
      const factor=this.sizePreview??target.factor,range=$('objectSizeRange');
      if(this.sizePreview==null&&Number(range.value)!==factor)range.value=factor;
      range.disabled=!ready;
      set('objectSizeName',`${target.asset.name} 尺寸`);
      set('objectSizeValue',`${factor}× · ${Math.round(target.asset.size*factor*100)} cm`);
    }
    set('objectMetrics',`${this.physics?.instances.length||0} 件 · ${this.physics?.planes.length||0} 个留存面${this.physics?.ground?' + 估计地面':''}`+
      (Number.isFinite(d)?` · 距碰撞体 ${(100*d).toFixed(1)} cm`:'')+(this.hud?.outcome?` · ${outcomes[this.hud.outcome]}`:'')+
      (t?` · 推理 ${t.inferenceMs} ms / 延迟 ${t.ageMs} ms`:''));
    const totals=this.attempts.reduce((counts,a)=>{const entry=counts[a.expected];entry[0]++;if((a.outcome==='grabbed')===(a.expected==='air'))entry[1]++;return counts;},{air:[0,0],reach:[0,0]});
    set('objectProbeCounts',`隔空误抓 ${totals.air[1]}/${totals.air[0]} · 够到漏抓 ${totals.reach[1]}/${totals.reach[0]}`);
    $('objectDock').dataset.status=ready?'ready':'paused';
    $('objectDock').dataset.planes=planes.length;
  }

  report(){
    return {startedAt:this.startedAt,mode:this.probe?'depth-probe':'objects',userAgent:navigator.userAgent,
      grabMode:this.grabMode,aim:this.screen&&{screen:this.screen.aim,target:this.hud?.phase==='held'?this.physics?.held?.item.asset.id:this.screen.gesture.contact?.item.asset.id},
      gesture:this.hud&&{phase:this.hud.phase,outcome:this.hud.outcome},
      metricScale:this.metricScale,calibrations:this.totals.calibrations,timing:this.timing,fps:window.arPrototype?.state.fps,
      marker:this.marker?.p,handDetector:this.detector.ready?'ready':this.detectorStatus,handThread:this.detector.thread,
      placement:this.selection&&{kind:this.selection.plane.kind,position:this.selection.hit.position},
      handOverlay:{space:this.debug.dataset.handSpace,landmarks:Number(this.debug.dataset.landmarks)||0},
      pendingSize:this.pending&&{scale:this.pendingScale,meters:this.pending.size*this.pendingScale},
      attempts:this.attempts,instances:this.physics?.instances.map(item=>({id:item.id,name:item.asset.name,position:item.body.translation(),
        sizeScale:item.sizeScale,sizeMeters:item.asset.size*item.sizeScale,speed:norm(xyz(item.body.linvel()))}))||[],
      surfaces:this.physics?.planes.length||0,placementGrids:Number($('objectDock').dataset.planes)||0,
      flicks:this.physics?.flickCount||0,renderedFrames:this.renderer.drawnFrames};
  }

  dispose(){
    this.controller.abort();this.cancelPending();this.detector.dispose();this.physics?.dispose();this.renderer.dispose();this.clearDebug();
  }
}
