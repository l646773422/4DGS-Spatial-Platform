import {SEAT,SEAT_RADIUS} from '../premiere/viewing-zone.js';

const $=id=>document.getElementById(id);
const validPose=t=>t?.viewer?.matrix?.length===16&&t.viewer.matrix.every(Number.isFinite);
const phases={foyer:'大厅 · 等待现场入场',loading:'正在加载剧目',error:'演出异常'};

function poseToMat4(p,off){
 const tx=p[off],ty=p[off+1],tz=p[off+2];
 let x=p[off+3],y=p[off+4],z=p[off+5],w=p[off+6];
 const len=Math.hypot(x,y,z,w)||1;
 x/=len;y/=len;z/=len;w/=len;
 const xx=x*x,yy=y*y,zz=z*z,xy=x*y,xz=x*z,yz=y*z,wx=w*x,wy=w*y,wz=w*z;
 return [
  1-2*(yy+zz),2*(xy+wz),2*(xz-wy),0,
  2*(xy-wz),1-2*(xx+zz),2*(yz+wx),0,
  2*(xz+wy),2*(yz-wx),1-2*(xx+yy),0,
  tx,ty,tz,1
 ];
}

function unpackHands(hands){
 if(!Array.isArray(hands)||!hands.length)return null;
 const out=[];
 for(const h of hands){
  if(Array.isArray(h?.poses)&&h.poses.length===25*7){
   const jointMatrices=new Array(25);
   for(let i=0;i<25;i++)jointMatrices[i]=poseToMat4(h.poses,i*7);
   out.push({kind:'hand',handedness:h.side,jointMatrices});
  }
 }
 return out.length?out:null;
}

function unpackRays(rays){
 if(!Array.isArray(rays)||!rays.length)return null;
 const out=[];
 for(const r of rays){
  if(!Array.isArray(r?.o)||!Array.isArray(r?.d))continue;
  out.push({origin:r.o,direction:r.d,end:Array.isArray(r.e)?r.e:null,hit:!!r.hit,kind:r.kind||'controller'});
 }
 return out.length?out:null;
}

export class Monitor{
 constructor(library){
  this.library=library;
  this.mode='pico';
  this.version=0;
  this.canvas=$('screen');
  this.radar=$('radar');
  this.ctx=this.radar.getContext('2d');
  this.observer=new ResizeObserver(()=>this.drawRadar());
  this.observer.observe(this.radar);
 }
 setMode(mode){
  this.mode=mode;this.lastFrame=null;
  $('stage').dataset.view=mode;
  this.update(this.device);
 }
 update(device){
  this.device=device;
  const t=device?.online?device.telemetry:null;
  if(t!==this.t){this.received=performance.now();this.t=t;}
  const isCinema=t?.phase==='cinema'||t?.stageId==='cinema-lobby';
  const active=(isCinema||(t?.clock&&t.showId))&&!['foyer','error','loading'].includes(t?.phase);
  const src=t?.actorSource;
  const key=active&&this.mode!=='radar'
   ?(isCinema?'cinema-lobby':[t.showId,t.stageId,t.castValue,t.actorId,src?.kind,src?.mediaId||src?.assetId,src?.sha256].join('/'))
   :null;
  if(this.key!==key){
   this.dispose();
   this.key=key;this.error=null;this.actorMismatch=null;this.ready=false;
   this.lastSnapSeq=t?.snapEvent?.seq??0;
   const version=this.version;
   if(key)this.open(t,version,isCinema).catch(e=>{if(this.version===version)this.fail(e);});
  }
  this.status();
  this.drawRadar();
 }
 status(){
  const t=this.t;
  const isCinema=t?.phase==='cinema'||t?.stageId==='cinema-lobby';
  const message=!this.device?'等待头显接入':!this.device.online?'设备离线':!t?'等待画面':
   phases[t.phase]||this.error||(this.mode!=='radar'&&!this.ready?'正在同步舞台':'');
  const el=$('shade');
  if(message!==el.textContent)el.textContent=message;
  el.hidden=!message;
  $('stage').classList.toggle('idle',!this.device||!this.device.online||(!t?.clock&&!isCinema));
  $('signal').textContent=this.mode==='radar'?'2D  /  WebGL 已释放':
   this.ready?'Direct SDR  /  '+(this.session.target.samples||0)+'× MSAA':'数字孪生';
 }
 dispose(){
  ++this.version;
  this.session?.dispose();
  this.audio?.dispose();
  this.session=this.audio=this.key=this.lastFrame=null;
  this.sample=NaN;
  this.lastSnapSeq=0;
  $('cone').hidden=true;
 }
 fail(error){
  const key=this.key;
  this.dispose();this.key=key;this.ready=false;
  this.error='监看不可用 · '+error.message+' · 可切至 2D 雷达';
  this.status();
 }
 async loadPcMedia(){
  if(!this.library?.dynamic)return [];
  try{
   const r=await fetch('/api/local-media',{cache:'no-store',signal:AbortSignal.timeout(4000)});
   if(!r.ok)return [];
   const data=await r.json();
   return Array.isArray(data?.sequences)?data.sequences:[];
  }catch{return [];}
 }
 resolveLocalActor(t,sequences){
  const bySha=sha=>sha&&sequences.find(s=>s.sha256&&(s.sha256===sha||s.sha256.startsWith(sha)||sha.startsWith(s.sha256)));
  const byId=id=>id&&sequences.find(s=>s.id===id);
  const cast=t.castValue||'';
  if(cast.startsWith('seq:')){
   const id=cast.slice(4),hit=byId(id);
   return hit?{localActor:{kind:'local-media',mediaId:hit.id},mismatch:null}:{localActor:null,mismatch:id};
  }
  if(cast.startsWith('cat:'))return {localActor:{kind:'catalog',assetId:cast.slice(4)},mismatch:null};
  const src=t.actorSource;
  if(src?.kind==='catalog'&&src.assetId)return {localActor:{kind:'catalog',assetId:src.assetId},mismatch:null};
  if(src?.kind==='local-media'||src?.kind==='file'){
   const hit=bySha(src.sha256)??byId(src.mediaId);
   return hit?{localActor:{kind:'local-media',mediaId:hit.id},mismatch:null}:
    {localActor:null,mismatch:src.name||src.mediaId||t.actorName||'未知舞者'};
  }
  if(typeof t.actorId==='string'&&t.actorId.startsWith('local-')){
   const id=t.actorId.slice(6),hit=byId(id);
   return hit?{localActor:{kind:'local-media',mediaId:hit.id},mismatch:null}:
    {localActor:null,mismatch:t.actorName||id};
  }
  return {localActor:null,mismatch:null};
 }
 async open(t,version,isCinema=false){
  const [runtime,{PremiereAudio},{Matrix4,Vector3,Quaternion},sequences]=await Promise.all([
   import('../premiere/runtime.js'),import('../premiere/audio.js'),
   import('../../vendor/three/build/three.module.min.js'),isCinema?Promise.resolve([]):this.loadPcMedia()]);
  await runtime.prepare();
  if(version!==this.version)return;
  const {localActor,mismatch}=isCinema?{localActor:null,mismatch:null}:this.resolveLocalActor(t,sequences);
  this.actorMismatch=mismatch;
  const audio=this.audio=new PremiereAudio();
  audio.muted=true;
  const matrix=new Matrix4(),pos=new Vector3(),quat=new Quaternion(),scale=new Vector3();
  const spectatorView=(rig,scene,width,height,time)=>{
   const c=rig.camera,current=this.t;
   const dt=this.lastFrame==null?Infinity:Math.max(0,time-this.lastFrame);
   this.lastFrame=time;
   const blend=1-Math.exp(-dt/50);
   if(this.mode==='overhead'){
    c.position.set(0,10,1.6);c.up.set(0,0,-1);c.lookAt(0,0,1.6);c.fov=55;
   }else{
    if(validPose(current))matrix.fromArray(current.viewer.matrix).decompose(pos,quat,scale);
    else{pos.fromArray(SEAT);quat.identity();}
    c.position.lerp(pos,blend);c.quaternion.slerp(quat,blend);
    c.fov=this.mode==='pico'?92:49;
   }
   c.aspect=width/height;c.updateProjectionMatrix();c.updateMatrixWorld(true);
   scene.spectatorHands=unpackHands(current?.hands);
   scene.spectatorRays=unpackRays(current?.rays);
   scene.spectatorCinema=current?.cinema??null;
   if(!isCinema&&current?.flags&&current?.clock){
    const {flags,clock}=current;
    const d=scene.director;
    scene.standby=flags.standby;scene.palmMode=flags.palmMode;
    scene.spectatorPalm=current.palmAnchor;
    scene.intro.reducedMotion=flags.reducedMotion;
    scene.sandbox=flags.sandbox;
    if(!!d.viewerLens!==flags.lens)d.toggleLens();
    d.target=flags.isInVr?1:0;
    // Sample the remote timeline without running a second audio clock. Interpolate
    // only between packets, never run on indefinitely after a network interruption.
    const lead=clock.playing?Math.min(.12,Math.max(0,(time-this.received)/1000)):0;
    const target=clock.time+lead;
    this.sample=!clock.playing||!Number.isFinite(this.sample)||Math.abs(target-this.sample)>.2?
     target:this.sample+(target-this.sample)*blend;
    d.playing=false;
    if(!flags.standby)d.clock.preview(this.sample);
    else if(d.clock.time||d.clock.previewSeekTime!==null)d.seek(0);
    scene.ignitedAt=current.ignitedAt;
    scene.lastCue=current.cue?{...current.cue,revision:d.clock.revision}:null;
    const sf=current.snapFeedback;
    scene.spectatorSnapFeedback=sf?.pos?{phase:sf.phase,progress:sf.progress??0,position:sf.pos}:null;
    const se=current.snapEvent;
    if(se&&se.seq>this.lastSnapSeq){
     this.lastSnapSeq=se.seq;
     scene.triggerSpectatorSnapImpact(se);
    }
    scene.spectatorActorOffset=current.actorOffset?{dx:current.actorOffset.dx||0,dz:current.actorOffset.dz||0,dyaw:current.actorOffset.dyaw||0}:{dx:0,dz:0,dyaw:0};
    const tk=current.telekinesis;
    scene.spectatorTelekinesis=tk?{
     phase:tk.phase,strength:tk.strength??0,
     anchor:tk.anchor?{x:tk.anchor[0],y:tk.anchor[1],z:tk.anchor[2]}:null,
     palm:tk.palm??null,yaw:tk.yaw??0,height:tk.height??1.6
    }:null;
    const ln=current.lens;
    scene.spectatorLens=ln?.center?{center:ln.center,normal:ln.normal??[0,0,1],radius:ln.radius??.14}:null;
   }else{
    scene.spectatorSnapFeedback=null;
    scene.spectatorTelekinesis=null;
    scene.spectatorLens=null;
   }
   const cone=$('cone');
   cone.hidden=this.mode!=='overhead'||!validPose(current);
   if(!cone.hidden){
    const m=current.viewer.matrix;
    pos.set(m[12],0,m[14]).project(c);
    cone.style.left=(pos.x+1)*50+'%';cone.style.top=(1-pos.y)*50+'%';
    cone.style.transform='translate(-50%,-85%) rotate('+Math.atan2(-m[8],m[10])+'rad)';
   }
   return {eye:'none',matrix:c.matrixWorld.elements,viewMatrix:c.matrixWorldInverse.elements,
    projection:c.projectionMatrix.elements,viewport:{x:0,y:0,width,height}};
  };
  let cinemaCatalog=null;
  if(isCinema){
   const avail=this.device?.availableShows;
   if(Array.isArray(avail)&&avail.length){
    cinemaCatalog=avail.map(row=>this.library.items.find(item=>item.id===row.id)||row);
   }else cinemaCatalog=this.library.items;
  }
  const session=await runtime.desktop(this.canvas,{library:this.library,showId:t.showId,stage:isCinema?'cinema-lobby':t.stageId,
   cinemaMode:isCinema,cinemaCatalog,graphics:t.cinema?.graphics,
   picoExact:true,audio,localActor,spectatorView,kioskLock:true,notify(){},exit(){},
   error:e=>{if(this.version===version)this.fail(e);},
   update:()=>{
    if(!this.ready&&this.session?.scene.canPerform&&this.session.renderer.stage?.warmed){
     this.ready=true;this.status();
    }
   }});
  if(version!==this.version){session.dispose();return;}
  this.session=session;
 }
 drawRadar(){
  const el=this.radar,c=this.ctx,t=this.t;
  const size=Math.round(el.clientWidth*Math.min(2,devicePixelRatio));
  if(!size)return;
  if(el.width!==size)el.width=el.height=size;
  c.setTransform(size/320,0,0,size/320,0,0);
  c.clearRect(0,0,320,320);
  const dot=(x,y,r,color,fill=false)=>{
   c.beginPath();c.arc(x,y,r,0,Math.PI*2);
   if(fill){c.fillStyle=color;c.fill();}else{c.strokeStyle=color;c.stroke();}
  };
  dot(160,160,157,'#08151cee',true);
  c.save();c.beginPath();c.arc(160,160,156,0,Math.PI*2);c.clip();
  c.lineWidth=1.7;
  for(let i=1;i<=4;i++)dot(160,160,i*39,'#34515b');
  for(let i=0;i<60;i++){
   c.save();c.translate(160,160);c.rotate(i*Math.PI/30);
   c.fillStyle='#73949e';c.fillRect(-1,142,1.8,i%5?4:10);c.restore();
  }
  c.setLineDash([4,6]);
  c.strokeStyle='#537080';c.beginPath();c.moveTo(0,160);c.lineTo(320,160);c.moveTo(160,0);c.lineTo(160,320);c.stroke();
  c.translate(160,101);const unit=28;
  dot(0,SEAT[2]*unit,SEAT_RADIUS*unit,'#8cead4');
  c.setLineDash([]);
  dot(0,0,unit*1.75,'#a68251');dot(0,0,unit*1.6,'#745634');
  const baseA=t?.actorPosition??[0,0,0];
  const off=t?.actorOffset;
  const a=t?.palmAnchor??(off?[baseA[0]+(off.dx||0),baseA[1],baseA[2]+(off.dz||0)]:baseA);
  dot(a[0]*unit,a[2]*unit,8,'#f7c97b',true);
  if(validPose(t)){
   const m=t.viewer.matrix,color=t.viewer.inZone?'#6cecd3':'#ff805c';
   c.translate(m[12]*unit,m[14]*unit);c.rotate(Math.atan2(-m[8],m[10]));
   const g=c.createLinearGradient(0,0,0,-156);g.addColorStop(0,color+'b0');g.addColorStop(1,color+'00');
   c.fillStyle=g;c.beginPath();c.moveTo(0,0);c.arc(0,0,170,-Math.PI*.755,-Math.PI*.245);c.fill();
   dot(0,0,11,color,true);dot(0,0,5,'#101820',true);
  }
  c.restore();
 }
}
