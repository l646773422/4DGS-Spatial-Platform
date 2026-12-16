import {translated} from '../../spatial/math.js';
import {supportDistance} from '../../objects/physics.js';
import {localToWorld} from '../objects/stage/stage-root.js';
import {GrabbableBody} from './relic.js';

const propGroups=0x10003000,surfaceGroups=0x20001000;
const zero={x:0,y:0,z:0};
const vec=([x,y,z])=>({x,y,z});
const rotation=yaw=>({x:0,y:Math.sin(yaw/2),z:0,w:Math.cos(yaw/2)});
const xyz=({x,y,z})=>[x,y,z];
const equal=(p,q)=>p&&p.every((n,i)=>n===q[i]);

function pose([x,y,z],yaw){
 const out=translated(x,y,z);
 out[0]=out[10]=Math.cos(yaw);
 out[8]=Math.sin(yaw);out[2]=-out[8];
 return out;
}

export class StageFloor{
 constructor(physics){
  this.physics=physics;this.tops=new Map();
  this.floor=this.create(6,6);
 }
 create(w,d){
  const {world,R}=this.physics;
  return world.createCollider(R.ColliderDesc.cuboid(w,.02,d).setFriction(.68)
   .setRestitution(.16).setCollisionGroups(surfaceGroups));
 }
 update(root,tables){
  if(root!==this.root){
   this.root=root;
   this.move(this.floor,root.center,root.yaw);
  }
  const live=new Set();
  for(const table of tables){
   live.add(table.id);
   let top=this.tops.get(table.id);
   if(!top){top=this.create(.29,.23);this.tops.set(table.id,top);}
   this.move(top,table.position,table.yaw);
  }
  for(const [id,top] of this.tops)if(!live.has(id)){
   this.physics.world.removeCollider(top,true);this.tops.delete(id);
  }
 }
 move(collider,[x,y,z],yaw){
  collider.setTranslation({x,y:y-.02,z});
  collider.setRotation(rotation(yaw));
 }
 dispose(){
  for(const collider of [this.floor,...this.tops.values()])this.physics.world.removeCollider(collider,false);
  this.tops.clear();
 }
}

class PropBody extends GrabbableBody{
 constructor(physics,audio,asset,size){
  super(audio);
  this.physics=physics;
  this.item=physics.createBody(asset,[0,0,0],[0,0,0,1],size);
  this.body=this.item.body;
  this.resize(size);
 }
 resize(size){
  this.physics.resize(this.item,size);
  for(const hull of this.item.colliders)hull.setCollisionGroups(propGroups);
 }
 reset(){
  const b=this.body;
  b.setTranslation(vec(this.home),false);b.setRotation(rotation(this.yaw),false);
  b.setGravityScale(1,false);
  b.setLinvel(zero,false);b.setAngvel(zero,false);b.sleep();
  this.state='ready';this.owner=null;this.history=[];
 }
 update(frame,position,yaw,size,visible){
  const b=this.body;
  this.now=frame.time;this.eye=Array.from(frame.viewerMatrix.slice(12,15));
  const changed=!equal(this.home,position)||this.yaw!==yaw||this.item.sizeScale!==size;
  if(this.item.sizeScale!==size)this.resize(size);
  this.home=position;this.yaw=yaw;
  if(this.visible!==visible){this.visible=visible;b.setEnabled(visible);this.reset();}
  else if(changed||b.translation().y<position[1]-5)this.reset();
  if(visible&&this.state==='held')this.follow(position);
 }
 dispose(){this.physics.world.removeRigidBody(this.body);}
}

export class StageProps{
 constructor(physics,audio,media,{load,loadTableAsset,tableEntry,objects=[]}){
  this.physics=physics;this.audio=audio;this.media=media;
  this.floor=new StageFloor(physics);
  this.load=load;this.loadTable=loadTableAsset;this.table=tableEntry;
  this.objects=new Map(objects.map(item=>[item.id,item]));
  this.decodedAssets=new Map();this.bodies=new Map();this.targets=[];
 }
 async install(show,signal){
  const keys=new Set(show.props.map(p=>p.assetId));
  if(show.tables.length)keys.add(this.table.id);
  const assets=await Promise.all([...keys].map(async id=>{
   if(this.decodedAssets.has(id))return this.decodedAssets.get(id);
   if(id===this.table.id)return {...this.table,...await this.loadTable(signal)};
   const item=this.objects.get(id);
   if(!item)throw Error('未知道具 '+id);
   const asset=await this.load(item,signal);
   return {...asset,support:supportDistance(asset)};
  }));
  signal.throwIfAborted();
  for(const asset of assets)this.decodedAssets.set(asset.id,asset);
  const values=[...show.tables.map(()=>this.decodedAssets.get(this.table.id)),
   ...show.props.map(p=>this.decodedAssets.get(p.assetId))];
  this.media.installShowAssets?.(values);
  for(const item of this.bodies.values())item.dispose();
  this.bodies.clear();this.targets=[];
  this.specs=new Map(show.props.map(item=>[item.id,item]));
  for(const spec of show.props)if(spec.behavior==='grabbable'){
   const asset=this.decodedAssets.get(spec.assetId);
   this.bodies.set(spec.id,new PropBody(this.physics,this.audio,asset,spec.scale));
  }
 }
 update(frame,root,evaluated,enabled){
  const tables=[],instances=[],targets=[];
  for(const table of evaluated.tables){
   if(!table.opacity)continue;
   const asset=this.decodedAssets.get(this.table?.id);
   if(!asset)continue;
   const position=localToWorld(root,table.position),yaw=root.yaw+table.yaw;
   position[1]+=.75;
   tables.push({id:table.id,position,yaw,asset,fixedPose:pose(position,yaw),reveal:false,opacity:table.opacity});
  }
  this.floor.update(root,tables);
  for(const prop of evaluated.props){
   const {id,scale,opacity}=prop,spec=this.specs?.get(id);
   if(!spec)continue;
   const asset=this.decodedAssets.get(spec.assetId),position=localToWorld(root,prop.position);
   const yaw=root.yaw+prop.yaw;
   position[1]+=asset.support*scale+.002;
   const body=this.bodies.get(id);
   if(body){
    body.update(frame,position,yaw,scale,opacity>0);
    if(!opacity)continue;
    instances.push({...body.item,id,reveal:false,opacity});
    if(enabled)targets.push({id,position:xyz(body.body.translation()),radius:Math.max(.065,asset.size*scale*.66)});
   }else if(opacity){
    instances.push({id,asset,sizeScale:scale,fixedPose:pose(position,yaw),reveal:false,opacity});
   }
  }
  this.targets=targets;
  return {tables,instances};
 }
 replay(){
  for(const item of this.bodies.values())if(item.home)item.reset();
  this.physics.world.propagateModifiedBodyPositionsToColliders();
 }
 dispose(){
  for(const item of this.bodies.values())item.dispose();
  this.bodies.clear();this.decodedAssets.clear();this.floor.dispose();
 }
}
