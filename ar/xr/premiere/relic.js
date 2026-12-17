import {add,scale,sub,norm,unit} from '../../objects/hand-space.js';
import {Quaternion} from '../../vendor/three/build/three.module.min.js';
import {localToWorld} from '../objects/stage/stage-root.js';
import {defaults} from '../show-blueprint-data.js';

const vec=([x,y,z])=>({x,y,z});
const xyz=({x,y,z})=>[x,y,z];
const LIMIT=.75;
const lampHome=defaults.effects.find(f=>f.type==='lotus-relic').position;
export const LOTUS_BASE=lampHome[1];
const upright=new Quaternion();
export const RELIC_GROUPS=Object.freeze({relic:0x02000c00,shield:0x04000200,deck:0x08000200});
const clamp=(x,a,b)=>Math.max(a,Math.min(b,x));

export class GrabbableBody{
 constructor(audio){
  this.audio=audio;
  this.state='ready';
  this.stats={grabs:0,throws:0,drops:0,impacts:0,shield:0};
 }
 command({action,position,input,ray}){
  const b=this.body,t=this.now;
  if(action==='grab'){
   this.stats.grabs++;this.state='held';this.owner=input;this.target=position;
   this.history=[];b.setGravityScale(0,true);
   this.audio.pulse?.(input,.19,19);
  }else if(this.state==='held'&&action==='hold'){
   this.target=position;
   this.history.push({position,t});
   while(this.history.length>1&&t-this.history[0].t>110)this.history.shift();
  }else if(this.state==='held'&&(action==='throw'||action==='drop')){
   const throwing=action==='throw',first=this.history[0],last=this.history.at(-1);
   let v=[0,0,0];
   if(throwing){
    this.stats.throws++;
    if(last?.t>first?.t){
     const raw=scale(sub(last.position,first.position),1000/(last.t-first.t));
     v=scale(raw,Math.min(.72,3.8/Math.max(.001,norm(raw))));
    }
    // A single-trigger ray can pitch the lamp across the apron even without a grip pose.
    if(ray&&input?.kind!=='hand')v=add(v,add(scale(ray.direction,4.21),[0,2.24,0]));
   }else this.stats.drops++;
   this.state='free';this.released=t;
   b.setGravityScale(1,true);b.setLinvel(vec(v),true);
   b.setAngvel({x:v[2]*.3,y:throwing?2.6:0,z:-v[0]*.45},true);
  }
 }
 follow(home,speed=32){
  const b=this.body;
  // Hands can reach in directly. Keep the illuminated object out of the eye box.
  const d=sub(this.target,this.eye),r=norm(d);
  const point=r<.05?home:r<LIMIT?add(this.eye,scale(unit(d),LIMIT)):this.target;
  const dv=sub(point,xyz(b.translation()));
  b.setLinvel(vec(scale(dv,Math.min(32,speed/Math.max(.001,norm(dv))))),true);
  b.setAngvel(vec([0,.29,0]),true);
 }
}

// Rapier bodies share the scene's single simulation step. A sensor cannot
// impart impulses to the performer. The small field force acts only on the lamp.
export class LotusRelic extends GrabbableBody{
 constructor(physics,audio){
  super(audio);
  this.world=physics.world;this.R=physics.R;
  const {R,world}=this,groups=RELIC_GROUPS;
  this.body=world.createRigidBody(R.RigidBodyDesc.dynamic().setCcdEnabled(true)
   .setLinearDamping(.21).setAngularDamping(2.1).setGravityScale(0));
  this.hull=world.createCollider(R.ColliderDesc.cylinder(LOTUS_BASE,.101).setMass(.32).setFriction(.52)
   .setCollisionGroups(groups.relic).setRestitution(.32),this.body);
  this.shield=world.createCollider(R.ColliderDesc.capsule(.54,.435).setSensor(true).setCollisionGroups(groups.shield));
  this.deck=world.createCollider(R.ColliderDesc.cuboid(7,.035,7).setCollisionGroups(groups.deck));
  this.reset();
 }
 reset(){
  this.state='ready';this.owner=this.home=this.wave=null;
  this.contactAt=this.waveAt=-Infinity;this.inside=false;
 }
 prepare(frame,root,position,reduced){
  const {time}=frame,b=this.body;
  this.now=time;this.eye=Array.from(frame.viewerMatrix.slice(12,15));
  const [x,,z]=position??lampHome;
  if(this.root!==root||x!==this.x||z!==this.z||!this.home){
   this.root=root;this.x=x;this.z=z;
   this.home=localToWorld(root,[x,LOTUS_BASE,z]);
   this.settled=false;
  }
  const home=this.home;
  if(this.center!==root.center){
   this.center=root.center;
   this.shield.setTranslation(vec(add(this.center,[0,.95,0])));
   this.deck.setTranslation(vec(add(this.center,[0,-.035,0])));
  }
  if(this.state==='free'&&(time-this.released>4200||norm(sub(this.position,this.center))>5.5)){
   this.state='returning';this.owner=null;
   this.returnStart=time;this.from=this.position;
   this.fromRotation=new Quaternion().copy(b.rotation());
   this.rotation=new Quaternion();
   b.setGravityScale(0,false);b.sleep();
  }
  if(this.state==='returning'){
   const u=clamp((time-this.returnStart)/(reduced?300:700),0,1);
   const f=u*u*(3-2*u);
   const p=add(this.from,scale(sub(home,this.from),f));
   p[1]+=(reduced?.24:.8)*f*(1-f);
   b.setTranslation(vec(p),false);
   b.setRotation(this.rotation.slerpQuaternions(this.fromRotation,upright,f),false);
   if(u===1)this.state='ready';
  }
  if(this.state==='ready'&&!this.settled){
   b.setTranslation(vec(home),false);b.setRotation(upright,false);
   b.setGravityScale(0,false);b.sleep();
  }else if(this.state==='held')this.follow(home,5);
  this.settled=this.state==='ready';
  this.position=xyz(b.translation());
 }
 observe(){
  const {world,body:b,shield,hull,deck,now}=this;
  const p=this.position=xyz(b.translation());
  const inside=this.state==='free'&&world.intersectionPair(shield,hull);
  if(this.state==='free'){
   if(inside){
    const offset=[p[0]-this.center[0],0,p[2]-this.center[2]];
    const direction=norm(offset)>.01?unit(offset):[0,0,1];
    const v=xyz(b.linvel());
    const push=scale(direction,clamp(1-norm(offset)/.55,.12,1)*.56);
    b.setLinvel(vec(add(scale(v,.84),push)),true);
    if(!this.inside&&now-this.waveAt>230){
     this.waveAt=now;this.wave=p;this.stats.shield++;
     this.audio.stinger(4,p,.4);this.audio.pulse(this.owner,.27,31);
    }
   }
   let impulse=0;
   world.contactPair(hull,deck,contacts=>{
    for(let i=0;i<contacts.numContacts();i++)impulse+=Math.abs(contacts.contactImpulse(i));
   });
   if(impulse>.085&&now-this.contactAt>=90){
    this.contactAt=now;this.stats.impacts++;
    this.audio.foley(p,impulse);this.audio.pulse(this.owner,Math.min(.49,impulse*.4),19);
   }
  }
  this.inside=inside;
  const q=b.rotation();
  return {position:p,rotation:[q.x,q.y,q.z,q.w],state:this.state,floor:this.center[1],visible:norm(sub(this.eye,p))>.58,
   wave:this.wave,age:(now-this.waveAt)*.001,seconds:now*.001};
 }
 dispose(){
  if(!this.body)return;
  this.world.removeRigidBody(this.body);
  this.world.removeCollider(this.shield,false);this.world.removeCollider(this.deck,false);
  this.owner=this.body=null;
 }
}
