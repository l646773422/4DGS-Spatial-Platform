import {worldRay,estimateGroundHit} from './ground.js';

export const surfaceKinds={floor:{name:'地面',tilt:0},table:{name:'桌面',tilt:0},slope:{name:'斜面',tilt:25},wall:{name:'墙面',tilt:90}};
const dot=(a,b)=>a.reduce((sum,value,index)=>sum+value*b[index],0);
const vector=p=>[p.x,p.y,p.z];
const point=a=>({x:a[0],y:a[1],z:a[2]});

export function surfaceFrame(tilt=0,heading=0){
 const t=tilt*Math.PI/180,h=heading*Math.PI/180;
 return {right:[Math.cos(h),0,-Math.sin(h)],normal:[Math.sin(h)*Math.sin(t),Math.cos(t),Math.cos(h)*Math.sin(t)],
  front:[Math.sin(h)*Math.cos(t),-Math.sin(t),Math.cos(h)*Math.cos(t)]};
}

export function surfaceMatrix(position,scale=1,yaw=0,surface=null,alignment='surface'){
 const {right,normal,front}=surface&&alignment==='surface'?surface:surfaceFrame();
 const c=Math.cos(yaw),s=Math.sin(yaw),m=new Float32Array(16);
 for(let k=0;k<3;k++){
  m[k]=(right[k]*c-front[k]*s)*scale;m[4+k]=normal[k]*scale;m[8+k]=(right[k]*s+front[k]*c)*scale;
 }
 m[12]=position.x;m[13]=position.y;m[14]=position.z;m[15]=1;return m;
}

export function intersectSurface(reality,surface,{x=.5,y=.6,minDistance=.1,maxDistance=6}={}){
 if(!reality?.position||!surface)return {hit:null,reason:'no-surface'};
 const ray=worldRay(reality,x,y);
 if(!ray)return {hit:null,reason:'invalid-camera'};
 const d=vector(ray),eye=vector(reality.position),origin=vector(surface.origin),denominator=dot(d,surface.normal);
 if(Math.abs(denominator)<.03)return {hit:null,reason:'parallel'};
 const distance=dot(origin.map((v,k)=>v-eye[k]),surface.normal)/denominator;
 if(distance<minDistance)return {hit:null,reason:'behind-surface'};
 if(distance>maxDistance)return {hit:null,reason:'too-far'};
 return {reason:null,hit:{position:point(eye.map((v,k)=>v+d[k]*distance)),distance,type:surface.source,source:surface.source}};
}

export class SurfacePlacement{
 constructor(){this.alignment='surface';this.reset();}
 reset(kind=this.kind||'floor'){
  if(!surfaceKinds[kind])throw new Error('未知表面类型');
  this.kind=kind;this.phase='choose';this.plane=null;this.target=null;this.anchor=null;this.baseAnchor=null;this.capture=null;
  this.aimMode=kind==='floor'?'reticle':'point';
  this.offset=0;this.settings={distance:.8,lift:0,tilt:surfaceKinds[kind].tilt,heading:0};
 }
 seed(reality,{x=.5,y=.6,referencePoint=null}={}){
  if(this.phase!=='choose'||!reality?.position)return false;
  const ray=worldRay(reality,x,y);if(!ray)return false;
  this.capture={eye:{...reality.position},ray,heading:Math.atan2(-ray.x,-ray.z)*180/Math.PI};
  if(this.kind!=='floor'&&referencePoint){
   const values=vector(referencePoint);
   if(values.every(Number.isFinite)){
    const delta=values.map((v,k)=>v-vector(reality.position)[k]),distance=Math.hypot(...delta);
    if(distance>=.2&&distance<=4&&dot(delta.map(v=>v/distance),vector(ray))>.995){
     this.settings.distance=distance;this.capture.ray=point(delta.map(v=>v/distance));this.capture.reference='FEATURE_POINT';
    }
   }
  }
  if(this.kind==='floor'){
   const result=estimateGroundHit(reality,{x,y});
   if(!result.hit){this.plane=null;return false;}
   this.plane={origin:{...result.hit.position},...surfaceFrame(),source:'ENGINE_ESTIMATED_GROUND'};
  }else this.rebuild();
  this.target={...this.plane.origin};return true;
 }
 selectPoint(reality,screen){
  if(!this.seed(reality,screen))return false;
  this.aimMode='point';return true;
 }
 rebuild(){
  if(!this.capture)return;
  const {eye,ray,heading}=this.capture,{distance,lift,tilt,heading:turn}=this.settings;
  this.plane={origin:{x:eye.x+ray.x*distance,y:eye.y+ray.y*distance+lift,z:eye.z+ray.z*distance},
   ...surfaceFrame(tilt,heading+turn),source:'MANUAL_SURFACE',reference:this.capture.reference||'MANUAL_DISTANCE'};
  this.target={...this.plane.origin};
 }
 configure(values){
  if(this.phase!=='choose'||this.kind==='floor')return;
  const limits={distance:[.2,4],lift:[-1.5,1.5],tilt:[-180,180],heading:[-180,180]};
  for(const [name,value] of Object.entries(values)){
   if(!limits[name]||!Number.isFinite(value))throw new Error('表面对齐数值无效');
   this.settings[name]=Math.max(limits[name][0],Math.min(limits[name][1],value));
  }
  this.rebuild();
 }
 aim(reality,screen={}){
  if(this.phase==='placed')return {hit:null,reason:'placed'};
  if(this.phase==='choose'&&this.kind==='floor'&&this.aimMode==='reticle')this.seed(reality,screen);
  if(!this.plane)this.seed(reality,screen);
  if(!this.plane)return {hit:null,reason:'no-surface'};
  if(this.phase==='choose'&&this.aimMode==='point')return {reason:null,hit:{position:{...this.target},type:this.plane.source,source:this.plane.source}};
  const result=intersectSurface(reality,this.plane,screen);
  if(result.hit){
   if(this.phase==='preview'){this.setTarget(result.hit.position);result.hit.position={...this.target};}
   else this.target={...result.hit.position};
  }
  return result;
 }
 setTarget(position){
  if(this.phase!=='preview'||!position||!vector(position).every(Number.isFinite))return false;
  if(Number.isFinite(this.plane.halfWidth)&&Number.isFinite(this.plane.halfDepth)){
   const delta=vector(position).map((v,k)=>v-vector(this.plane.origin)[k]);
   const u=Math.max(-this.plane.halfWidth,Math.min(this.plane.halfWidth,dot(delta,this.plane.right)));
   const v=Math.max(-this.plane.halfDepth,Math.min(this.plane.halfDepth,dot(delta,this.plane.front)));
   this.target=point(vector(this.plane.origin).map((value,k)=>value+this.plane.right[k]*u+this.plane.front[k]*v));
  }else this.target={...position};
  return true;
 }
 lock(){if(!this.plane||!this.target)return false;this.phase='preview';return true;}
 selectPlane(plane,position){
  if(!plane||!surfaceKinds[plane.kind]||!position||!vector(position).every(Number.isFinite))return false;
  this.reset(plane.kind);this.plane=structuredClone(plane);this.aimMode='point';
  this.phase='preview';return this.setTarget(position);
 }
 confirm(){
  if(this.phase!=='preview'||!this.target)return false;
  this.baseAnchor={...this.target};this.phase='placed';this.setOffset(this.offset);return true;
 }
 move(){if(this.phase!=='placed')return;this.target={...this.baseAnchor};this.anchor=null;this.phase='preview';}
 setOffset(value){
  this.offset=value;
  if(this.baseAnchor&&this.phase==='placed')this.anchor=point(vector(this.baseAnchor).map((v,k)=>v+this.plane.normal[k]*value));
 }
 previewPosition(){
  return this.target&&this.plane?point(vector(this.target).map((v,k)=>v+this.plane.normal[k]*this.offset)):null;
 }
 snapshot(){return {kind:this.kind,phase:this.phase,source:this.plane?.source,origin:this.plane?.origin,normal:this.plane?.normal,
  alignment:this.alignment,offset:this.offset,settings:{...this.settings}};}
}
