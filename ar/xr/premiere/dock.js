import {add,cross,dot,scale,sub} from '../../objects/hand-space.js';

// Positions, mesh and cursor use metres in the same unscaled world basis.
function layout(widths,y){
 const width=Object.values(widths).reduce((a,b)=>a+b,0),ids=Object.keys(widths);
 let left=-width/2;
 const cells=ids.map(id=>{
  const cell={id,left,width:widths[id]};
  left+=cell.width;return cell;
 });
 return {ids:ids.filter(id=>id!=='title'),cells,width,height:.098,y,step:Math.min(...Object.values(widths))};
}
export const rows=[
 layout({title:.206,play:.112,seek:.265,mute:.112,reality:.133,more:.112,exit:.112},0),
 layout({replay:.126,venue:.126,palm:.126,lens:.126,comfort:.126,sandbox:.146},.122)
];
export const standbyControls=new Set(['exit','mute','more','comfort','venue','reality']);
export function anchorDock(viewer){
 const yaw=Math.atan2(viewer[8],viewer[10]),c=Math.cos(yaw),s=Math.sin(yaw);
 const right=[c,0,-s],normal=[.8480481*s,.5299193,.8480481*c],up=cross(normal,right);
 const center=sub(Array.from(viewer.slice(12,15)),scale(normal,1.1));
 return {right,normal,up,center,matrix:[...right,0,...up,0,...normal,0,...center,1]};
}
export function keyCenter(pose,id){
 const row=rows.find(r=>r.ids.includes(id));
 const cell=row.cells.find(c=>c.id===id);
 return add(pose.center,add(scale(pose.up,row.y),scale(pose.right,cell.left+cell.width/2)));
}
export function hitDock(pose,expanded,ray){
 if(!pose||!ray)return null;
 const {center,normal,right,up}=pose;
 const denom=dot(normal,ray.direction);
 if(denom>-.15)return null;
 const t=dot(normal,sub(center,ray.origin))/denom;
 if(t<=.01||t>3)return null;
 const at=add(ray.origin,scale(ray.direction,t)),local=sub(at,center);
 const x=dot(local,right),y=dot(local,up);
 for(const row of rows){
  if(row.y&&!expanded)break;
  if(Math.abs(y-row.y)>=row.height/2||Math.abs(x)>=row.width/2)continue;
  const {id,left,width}=row.cells.find(c=>x<c.left+c.width)??row.cells.at(-1);
  const fraction=Math.min(1,Math.max(0,((x-left)/width-.055)/.89));
  return {at,id,fraction};
 }
 return null;
}
export class StagePillV2{
 constructor(){this.reset();}
 reset(){this.pose=null;this.expanded=false;this.focus=null;this.touched=-Infinity;this.opacity=1;this.last=null;}
 place(frame){
  const eye=Array.from(frame.viewerMatrix.slice(12,15));
  const moved=this.eye&&Math.hypot(...sub(eye,this.eye))>.55;
  if(!this.pose||this.space!==frame.spaceId||moved&&!this.expanded&&!this.focus){
   this.eye=eye;
   this.pose=anchorDock(frame.viewerMatrix);this.space=frame.spaceId;
   this.touched=frame.time;
  }
 }
 view(frame,state){
  if(this.focus||state.ended||!state.playing)this.touched=frame.time;
  const idle=frame.time-this.touched;
  if(idle>=3000)this.expanded=false;
  const dt=Math.max(0,frame.time-(this.last??frame.time));this.last=frame.time;
  const target=1-Math.max(0,Math.min(1,(idle-2600)/400));
  this.opacity=target>this.opacity?Math.min(target,this.opacity+dt/170):target;
  const opacity=this.opacity*this.opacity*(3-2*this.opacity);
  return {...state,expanded:this.expanded,matrix:this.pose.matrix,focus:this.focus,opacity};
 }
}
