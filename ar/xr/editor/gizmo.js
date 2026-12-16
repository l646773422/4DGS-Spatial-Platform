import {Raycaster,Vector3,Plane} from '../../vendor/three/build/three.module.min.js';
import {scenery} from './authoring.js';
import {propPose} from '../show-blueprint.js';
import {localToWorld} from '../objects/stage/stage-root.js';

const clamp=(n,a,b)=>Math.min(b,Math.max(a,n));
const round=n=>Math.round(n*1000)/1000;
export const objects=show=>[...show.cast,...show.tables,...show.props,...(show.widgets??[])];
export const findItem=(show,id)=>[...objects(show),...show.effects,...show.timeline.acts].find(row=>row.id===id);
export const isMovable=item=>item&&('height' in item||'assetId' in item||'appear' in item);
export const hasY=item=>!!scenery[item.type]||item.behavior==='decor'&&!item.tableId;
export const assetNames={'display-table':'展示桌',yes_hand:'手势',shiba:'柴犬',jake:'杰克',kunkun:'小鸡',squirtle:'小龟'};

export function createObject(show,assetId,name=assetNames[assetId]??assetId){
 const table=assetId==='display-table',list=table?show.tables:show.props;
 const serial=list.length;
 let id=table?'table':'prop',n=serial+1;
 while(findItem(show,id+'-'+n))n++;
 const position=table?[serial%2?-1.1:1.1,0,.52-Math.floor(serial/2)*.72]:
  [.67+.24*(serial%4),0,.95+.21*Math.floor(serial/4)];
 const item={id:id+'-'+n,name,position,yaw:0,appear:0,dissolve:'end',by:'human',locked:false};
 if(!table)Object.assign(item,{assetId,scale:1,tableId:null,behavior:'decor',decorMotion:{floatAmp:0,spinSpeed:0}});
 list.push(item);
 return item;
}

function tableSlot(table,[x,,z],yaw){
 const dx=x-table.position[0],dz=z-table.position[2],c=Math.cos(table.yaw),s=Math.sin(table.yaw);
 return {x:round(c*dx-s*dz),z:round(s*dx+c*dz),yaw:yaw-table.yaw};
}

export function setTable(show,item,id){
 const pose=propPose(item,show.tables);
 item.tableId=id;
 if(!id){
  delete item.slot;
  item.position=pose.position;
  if(item.behavior==='grabbable')item.position[1]=0;
  item.yaw=pose.yaw;
  return;
 }
 const table=show.tables.find(row=>row.id===id);
 const slot=tableSlot(table,pose.position,pose.yaw);
 if(Math.abs(slot.x)>.29||Math.abs(slot.z)>.23)slot.x=slot.z=0;
 item.slot=slot;
 delete item.position;delete item.yaw;
}

export function moveItem(show,item,position){
 if(item.tableId){
  const table=show.tables.find(row=>row.id===item.tableId);
  const {x,z}=tableSlot(table,position,0);
  item.slot.x=clamp(x,-.29,.29);item.slot.z=clamp(z,-.23,.23);
 }else item.position=position.map(n=>round(clamp(n,-100,100)));
}

export function ground(show,item){
 if(item.assetId){
  const {position:[x,,z]}=propPose(item,show.tables);
  const distance=t=>Math.hypot(t.position[0]-x,t.position[2]-z);
  const table=show.tables.filter(t=>distance(t)<.85).sort((a,b)=>distance(a)-distance(b))[0];
  setTable(show,item,table?.id??null);
  if(table)return;
 }
 if(item.position)item.position[1]=scenery[item.type]?-scenery[item.type].base*item.scale:0;
 if(item.role)item.grounded=true;
}

export function removeItem(show,id){
 const item=findItem(show,id);
 if(!item||item.locked)throw Error('请先解锁此项');
 const list=scenery[item.type]?show.widgets:item.assetId?show.props:show.tables;
 const index=list.indexOf(item);
 if(index<0)throw Error('只能删除道具、展示桌或舞美组件');
 const attached=show.props.filter(p=>p.tableId===id);
 if(attached.some(p=>p.locked))throw Error('桌上有锁定的道具，请先解锁');
 for(const prop of attached){
  setTable(show,prop,null);
  prop.position[1]=0;
 }
 list.splice(index,1);
}

const axes={x:[1,0,0],z:[0,0,1],y:[0,1,0]};
const colors={x:'#ff847b',y:'#b9e28c',z:'#6bd5ff',xz:'#ffe6b8',rotate:'#ffe6b8',scale:'#ffe6b8'};
const blank=()=>({targets:[],handles:[]});
const pointDistance=(p,q)=>Math.hypot(p.x-q.x,p.y-q.y);

export class Gizmo{
 constructor(editor,session){
  this.editor=editor;
  this.session=session;
  this.overlay=document.getElementById('gizmoOverlay');
  this.context=this.overlay.getContext('2d');
  this.canvas=document.getElementById('output');
  this.caster=new Raycaster();
  this.mode='move';
  this.controls=blank();
  const on=(name,fn)=>this.canvas.addEventListener(name,e=>fn.call(this,e),true);
  on('pointerdown',this.down);on('pointermove',this.move);
  for(const name of ['pointerup','pointercancel','lostpointercapture'])on(name,this.up);
  on('dblclick',function(e){if(this.hit(this.mouse(e)))e.stopImmediatePropagation();});
 }
 get camera(){return this.session.rig.camera;}
 mouse(e){
  const rect=this.canvas.getBoundingClientRect();
  return {x:e.clientX-rect.left,y:e.clientY-rect.top};
 }
 project(point){
  const v=new Vector3(...point).project(this.camera);
  return {x:(v.x+1)*this.width/2,y:(1-v.y)*this.height/2,z:v.z};
 }
 planePoint(p,y){
  this.caster.setFromCamera({x:2*p.x/this.width-1,y:1-2*p.y/this.height},this.camera);
  const pt=this.caster.ray.intersectPlane(new Plane(new Vector3(0,1,0),-y),new Vector3());
  return pt?.toArray();
 }
 hit(p){
  for(const handle of this.controls.handles){
   if(pointDistance(p,handle)<handle.radius)return handle;
  }
  return this.controls.targets.filter(t=>Math.hypot((t.x-p.x)/t.rx,(t.y-p.y)/t.ry)<=1)
   .sort((a,b)=>a.z-b.z)[0];
 }
 down(e){
  if(e.button!==0||e.shiftKey||this.drag||!this.session.scene.editorPicking)return;
  const start=this.mouse(e),target=this.hit(start);
  if(!target)return;
  e.stopImmediatePropagation();e.preventDefault();
  const {editor}=this;
  if(editor.selection!==target.id)editor.select(target.id);
  const item=findItem(editor.show,target.id);
  if(!item||item.locked)return;
  this.canvas.setPointerCapture(e.pointerId);
  const axis=target.axis??(this.mode==='move'?'xz':this.mode);
  if(axis==='scale'&&item.scale==null&&!item.role)return;
  const {position,yaw}=propPose(item,editor.show.tables);
  const ref=target.center??position;
  this.drag={start,id:item.id,axis,pointer:e.pointerId,position,ref,
   yaw:item.slot?.yaw??yaw,scale:item.scale??item.height,ground:this.planePoint(start,ref[1])};
  this.canvas.classList.add('dragging');
 }
 move(e){
  if(!this.session.scene.editorPicking)return;
  const p=this.mouse(e),drag=this.drag;
  if(!drag){
   this.canvas.classList.toggle('pointer',!!this.hit(p));
   return;
  }
  if(e.pointerId!==drag.pointer)return;
  e.stopImmediatePropagation();
  const dx=p.x-drag.start.x,dy=p.y-drag.start.y;
  if(!drag.moved&&Math.hypot(dx,dy)<2)return;
  drag.moved=true;
  const {position,axis,ref}=drag;
  this.editor.edit(show=>{
   const item=findItem(show,drag.id);
   if(!item)return;
   if(axis==='rotate'){
    (item.slot??item).yaw=round(drag.yaw+dx*.016);
   }else if(axis==='scale'){
    item[item.role?'height':'scale']=round(clamp(drag.scale*Math.exp((dx-dy)/150),.1,item.role?6:5));
   }else{
    const target=[...position];
    if(axis==='xz'){
     const hit=this.planePoint(p,ref[1]);
     if(!hit||!drag.ground)return;
     for(const i of [0,2])target[i]+=hit[i]-drag.ground[i];
    }else{
     const dir=axes[axis],a=this.project(ref),b=this.project(ref.map((n,i)=>n+.1*dir[i]));
     const u=b.x-a.x,v=b.y-a.y;
     const delta=.1*(dx*u+dy*v)/Math.max(1,u*u+v*v);
     for(let i=0;i<3;i++)target[i]+=delta*dir[i];
    }
    moveItem(show,item,target);
   }
  },'gizmo','gizmo');
 }
 up(e){
  if(!this.drag||e.pointerId!==this.drag.pointer)return;
  e.stopImmediatePropagation();
  this.canvas.classList.remove('dragging');
  this.drag=null;
  this.editor.end();
 }
 line(points,color,width=1,dash=[]){
  const ctx=this.context;
  ctx.beginPath();
  for(const {x,y} of points)ctx.lineTo(x,y);
  ctx.strokeStyle=color;ctx.lineWidth=width;ctx.setLineDash(dash);ctx.stroke();ctx.setLineDash([]);
 }
 dot(point,r,color,fill='#101927'){
  const ctx=this.context;
  ctx.beginPath();ctx.arc(point.x,point.y,r,0,Math.PI*2);
  ctx.fillStyle=fill;ctx.fill();ctx.lineWidth=1.6;ctx.strokeStyle=color;ctx.stroke();
 }
 label(text,p,color){
  const ctx=this.context;
  ctx.font='11px Consolas, monospace';
  const w=ctx.measureText(text).width+14;
  const x=Math.max(2,Math.min(this.width-w-2,p.x-w/2)),y=Math.max(3,Math.min(this.height-22,p.y));
  ctx.fillStyle='rgba(5,11,19,.86)';ctx.fillRect(x,y,w,19);
  ctx.fillStyle=color;ctx.fillText(text,x+7,y+13);
 }
 draw(state){
  const {overlay,context:ctx,editor}=this;
  const {width,height}=this.canvas.getBoundingClientRect(),ratio=Math.min(devicePixelRatio,2);
  this.width=width;this.height=height;
  if(overlay.width!==Math.round(width*ratio)||overlay.height!==Math.round(height*ratio)){
   overlay.width=Math.round(width*ratio);overlay.height=Math.round(height*ratio);
  }
  ctx.setTransform(ratio,0,0,ratio,0,0);ctx.clearRect(0,0,width,height);
  const {targets,handles}=this.controls=blank();
  if(!this.session.scene.editorPicking||!state.stageRoot||!width||!height)return;
  const show=editor.show;
  const item=findItem(show,editor.selection);
  const selected=isMovable(item);
  for(const row of objects(show)){
   const shape=scenery[row.type],actor=!!row.role,table=!actor&&!row.assetId&&!shape;
   const current=state.evaluated?.[shape?'widgets':table?'tables':'props']?.find(p=>p.id===row.id);
   if(!actor&&!current?.opacity&&row!==item)continue;
   const pose=row.behavior==='decor'&&current?.opacity?current:propPose(row,show.tables);
   const size=shape?shape.size[1]*row.scale:actor?row.height:table?.75:(this.session.scene.stageProps.decodedAssets.get(row.assetId)?.size??.15)*row.scale;
   const foot=shape?shape.base*row.scale:0;
   const center=[...pose.position];center[1]+=foot+size/2;
   const p=this.project(center),top=this.project([center[0],center[1]+size/2,center[2]]);
   if(p.z<-1||p.z>1)continue;
   const ry=Math.max(12,pointDistance(top,p));
   const rx=shape?Math.max(14,ry*shape.size[0]/shape.size[1]):actor?ry*.48:table?ry*.86:ry;
   targets.push({...p,rx,ry,id:row.id,center});
   if(!selected||item.id!==row.id)continue;
   const travel=actor?state.motions[0]?.entry.travelWidth:0;
   const w=shape?shape.size[0]*row.scale/2:actor?(travel??.7)/2:table?.29:size*.56;
   const d=shape?shape.size[2]*row.scale/2:table?.23:actor?.24:w;
   const project=pos=>this.project(localToWorld({center:pose.position,yaw:pose.yaw},pos));
   const corners=[[-w,-d],[w,-d],[w,d],[-w,d],[-w,-d]];
   const ring=y=>corners.map(([x,z])=>project([x,y,z]));
   const base=ring(foot),cap=ring(foot+size);
   const border=actor?'#6bd5ffbf':'#f1d39acc';
   this.line(base,border,1.3);this.line(cap,border,1,[4,4]);
   for(let i=0;i<4;i++)this.line([base[i],cap[i]],border,1,[4,4]);
   if(travel)this.label(travel.toFixed(2)+' m  /  表演包络',{x:top.x,y:top.y-32},'#91e0ff');
   const caption=pose.position.map(n=>n.toFixed(2)).join('  ');
   this.label((row.locked?'已锁定   ':'')+caption+' m',{x:p.x,y:p.y+ry+20},colors.xz);
   if(row.locked)continue;
   const handle=(axis,h,radius=12)=>{
    handles.push({...h,id:row.id,axis,center,radius});
    this.dot(h,5,colors[axis]);
   };
   if(this.mode==='move'){
    for(const [axis,dir] of Object.entries(axes)){
     if(axis==='y'&&!hasY(row))continue;
     const b=this.project(center.map((n,i)=>n+dir[i]*.1));
     const k=56/Math.max(.01,pointDistance(p,b));
     const end={x:p.x+(b.x-p.x)*k,y:p.y+(b.y-p.y)*k};
     this.line([p,end],colors[axis],2.4);handle(axis,end);
     ctx.fillStyle=colors[axis];ctx.fillText(axis.toUpperCase(),end.x+8,end.y-6);
    }
    handle('xz',p);
   }else if(this.mode==='rotate'){
    const ring=[];
    for(let i=0;i<=48;i++)ring.push({x:p.x+Math.cos(i*Math.PI/24)*54,y:p.y+Math.sin(i*Math.PI/24)*21});
    this.line(ring,colors.rotate,2);handle('rotate',ring[0]);handle('rotate',p);
   }else if(!table){
    const end={x:p.x+42,y:p.y-42};
    this.line([p,end],colors.scale,2);handle('scale',end);handle('scale',p);
   }
  }
 }
}
