import {add,sub,scale,dot,cross,norm,unit} from './hand-space.js';

const STEP=1/60,CONTACT=.018;
const xyz=p=>[p.x,p.y,p.z];
const vec=([x,y,z])=>({x,y,z});
const xyzw=q=>[q.x,q.y,q.z,q.w];
const quat=([x,y,z,w])=>({x,y,z,w});
const identity=[0,0,0,1];
const inverse=([x,y,z,w])=>[-x,-y,-z,w];
const qmul=(a,b)=>{
  const u=a.slice(0,3),v=b.slice(0,3);
  return [...add(add(scale(u,b[3]),scale(v,a[3])),cross(u,v)),a[3]*b[3]-dot(u,v)];
};
const rotate=(q,p)=>{
  const v=q.slice(0,3),t=scale(cross(v,p),2);
  return add(p,add(scale(t,q[3]),cross(v,t)));
};
const limit=(v,max)=>scale(v,Math.min(1,max/(norm(v)||1)));

function axesRotation([x,y,z]){
  const trace=x[0]+y[1]+z[2];
  if(trace>0)return unit([y[2]-z[1],z[0]-x[2],x[1]-y[0],1+trace]);
  if(x[0]>y[1]&&x[0]>z[2])return unit([1+x[0]-y[1]-z[2],x[1]+y[0],x[2]+z[0],y[2]-z[1]]);
  if(y[1]>z[2])return unit([x[1]+y[0],1+y[1]-x[0]-z[2],y[2]+z[1],z[0]-x[2]]);
  return unit([x[2]+z[0],y[2]+z[1],1+z[2]-x[0]-y[1],x[1]-y[0]]);
}

function angularVelocity(before,after,seconds){
  let q=qmul(after,inverse(before));
  if(q[3]<0)q=scale(q,-1);
  const v=q.slice(0,3),length=norm(v);
  return scale(v,2*Math.atan2(length,q[3])/(Math.max(length,1e-8)*seconds));
}

export function poseMatrix(body){
  const q=xyzw(body.rotation());
  return new Float32Array([...rotate(q,[1,0,0]),0,...rotate(q,[0,1,0]),0,...rotate(q,[0,0,1]),0,...xyz(body.translation()),1]);
}

function planeBounds(base,other){
  const delta=sub(xyz(other.origin),xyz(base.origin));
  return [[base.right,base.halfWidth],[base.front,base.halfDepth]].map(([axis,half])=>{
    const extent=Math.abs(dot(other.right,axis))*other.halfWidth+Math.abs(dot(other.front,axis))*other.halfDepth;
    const center=dot(delta,axis);
    return {lo:center-extent,hi:center+extent,half};
  });
}

export function supportDistance(asset,up=[0,1,0]){
  if(asset.primitive?.radius)return asset.primitive.radius;
  let support=-Infinity;
  for(const vertices of asset.collider.hulls)for(let i=0;i<vertices.length;i+=3){
    support=Math.max(support,-(vertices[i]*up[0]+vertices[i+1]*up[1]+vertices[i+2]*up[2]));
  }
  return support;
}

function massProperties(asset,sizeScale){
  const {mass,com,inertia,inertiaFrame}=asset.collider;
  return [mass*sizeScale**3,vec(scale(com,sizeScale)),vec(scale(inertia,sizeScale**5)),quat(inertiaFrame)];
}

export class ObjectPhysics {
  constructor(R,{handPadding=0}={}){
    this.R=R;this.world=new R.World({x:0,y:-9.81,z:0});this.world.timestep=STEP;
    this.handPadding=handPadding;this.aimProbe=handPadding>0?new R.Ball(handPadding):null;
    this.world.maxCcdSubsteps=3;this.instances=[];this.planes=[];this.surfacesById=new Map();
    this.serial=0;this.held=null;this.accumulator=0;this.flickCount=0;
  }

  surfaceCollider(plane,existing){
    const {normal,right,front,origin,halfWidth,halfDepth}=plane,thickness=.02;
    const position=vec(sub(xyz(origin),scale(normal,thickness)));
    const rotation=quat(axesRotation([right,normal,front]));
    if(existing){
      existing.setHalfExtents({x:halfWidth,y:thickness,z:halfDepth});
      existing.setTranslation(position);return existing;
    }
    return this.world.createCollider(this.R.ColliderDesc.cuboid(halfWidth,thickness,halfDepth)
      .setTranslation(position.x,position.y,position.z).setRotation(rotation).setFriction(.68).setRestitution(.16));
  }

  observe(planes,now){
    for(const plane of planes){
      if(plane.source==='ENGINE_ESTIMATED_GROUND'){
        if(!this.groundSince||now-this.groundLast>450)this.groundSince=now;
        this.groundLast=now;
        if(this.ground||now-this.groundSince<650)continue;
        this.ground={...plane,halfWidth:12,halfDepth:12};
        this.ground.collider=this.surfaceCollider(this.ground);continue;
      }
      let saved=this.surfacesById.get(plane.id);
      if(!saved||!this.matches(saved,plane))saved=this.planes.find(p=>this.matches(p,plane));
      if(!saved){
        saved={...plane,bodyId:`surface-${this.planes.length+1}`};
        saved.collider=this.surfaceCollider(saved);this.planes.push(saved);
      }
      this.surfacesById.set(plane.id,saved);
      if(saved.updated===plane.updated)continue;
      saved.updated=plane.updated;
      const growth=planeBounds(saved,plane).map(({lo,hi,half})=>[Math.min(-half,lo),Math.max(half,hi)]);
      const previous=saved.growth;
      saved.growth=growth;
      if(!previous||growth.some((edges,i)=>edges.some((edge,j)=>Math.abs(edge-previous[i][j])>.045)))continue;
      const [[left,right],[back,front]]=growth;
      if(right-left>2*saved.halfWidth+.035||front-back>2*saved.halfDepth+.035){
        saved.origin=vec(add(xyz(saved.origin),add(scale(saved.right,(left+right)/2),scale(saved.front,(back+front)/2))));
        saved.halfWidth=(right-left)/2;saved.halfDepth=(front-back)/2;
        this.surfaceCollider(saved,saved.collider);saved.growth=null;
      }
    }
  }

  matches(a,b){
    return Math.abs(dot(a.normal,b.normal))>.965&&Math.abs(dot(sub(xyz(a.origin),xyz(b.origin)),a.normal))<.042&&
      planeBounds(a,b).every(({lo,hi,half})=>lo<half-.025&&hi>-half+.025);
  }

  place(asset,hit,plane,sizeScale=1){
    const support=supportDistance(asset)*sizeScale;
    const base=this.surfacesById.get(plane.id)??plane;
    const delta=dot(sub(xyz(hit),xyz(base.origin)),base.normal);
    const p=add(xyz(hit),scale(base.normal,support+.002-delta));
    const q=axesRotation([base.right,base.normal,base.front]);
    return this.spawn(asset,p,q,sizeScale);
  }

  spawnAtPose(asset,matrix,sizeScale){
    const axes=[0,4,8].map(i=>matrix.slice(i,i+3));
    return this.spawn(asset,matrix.slice(12,15),axesRotation(axes),sizeScale);
  }

  spawn(asset,p,q,sizeScale){
    const item=this.createBody(asset,p,q,sizeScale);
    this.instances.push(item);
    return item;
  }

  createBody(asset,p,q,sizeScale){
    const {R}=this;
    const description=R.RigidBodyDesc.dynamic().setTranslation(...p).setRotation(quat(q))
      .setLinearDamping(.12).setAngularDamping(.28).setCcdEnabled(true)
      .setAdditionalMassProperties(...massProperties(asset,sizeScale));
    const body=this.world.createRigidBody(description);
    try{
      const colliders=this.createColliders(asset,body,sizeScale);
      body.recomputeMassPropertiesFromColliders();
      return {id:++this.serial,asset,body,colliders,sizeScale};
    }catch(error){this.world.removeRigidBody(body);throw error;}
  }

  createColliders(asset,body,sizeScale){
    const {R}=this,colliders=[];
    const shapes=asset.primitive?.radius?[R.ColliderDesc.ball(asset.primitive.radius*sizeScale)]:
      asset.collider.hulls.map(vertices=>R.ColliderDesc.convexHull(Float32Array.from(vertices,v=>v*sizeScale)));
    if(shapes.some(shape=>!shape))throw new Error(`${asset.name} 碰撞体无效`);
    try{
      for(const shape of shapes)colliders.push(this.world.createCollider(shape.setDensity(0).setFriction(.57).setRestitution(.27),body));
      return colliders;
    }catch(error){for(const collider of colliders)this.world.removeCollider(collider,true);throw error;}
  }

  resize(item,sizeScale){
    if(item.sizeScale===sizeScale)return;
    const {asset,body}=item,position=body.translation();
    const localUp=rotate(inverse(xyzw(body.rotation())),[0,1,0]);
    const deltaY=supportDistance(asset,localUp)*(sizeScale-item.sizeScale);
    const colliders=this.createColliders(asset,body,sizeScale);
    for(const collider of item.colliders)this.world.removeCollider(collider,true);
    item.colliders=colliders;item.sizeScale=sizeScale;
    body.setAdditionalMassProperties(...massProperties(asset,sizeScale),true);
    body.setTranslation({...position,y:position.y+deltaY},true);
    body.recomputeMassPropertiesFromColliders();this.world.propagateModifiedBodyPositionsToColliders();
  }

  bottomHeight({asset,body,sizeScale}){
    const localUp=rotate(inverse(xyzw(body.rotation())),[0,1,0]);
    return body.translation().y-supportDistance(asset,localUp)*sizeScale;
  }

  turn(item,radians){
    const {body}=item;
    const yaw=[0,Math.sin(radians/2),0,Math.cos(radians/2)];
    body.setRotation(quat(qmul(yaw,xyzw(body.rotation()))),true);
    body.setAngvel({x:0,y:0,z:0},true);
    this.world.propagateModifiedBodyPositionsToColliders();
  }

  attach(hand,item,asset,sizeScale){
    const p=hand.pinch;
    if(item){
      item.body.setTranslation(vec(p),true);item.body.setRotation(quat(identity),true);
      item.body.setLinvel(vec([0,0,0]),true);item.body.setAngvel(vec([0,0,0]),true);
    }else item=this.spawn(asset,p,identity,sizeScale);
    this.world.propagateModifiedBodyPositionsToColliders();
    // Move along the view ray so the visible surface meets the pinch point.
    const reach=2*asset.size*sizeScale,view=hand.viewDirection;
    const ray=new this.R.Ray(vec(sub(p,scale(view,reach))),vec(view));
    let first=Infinity;
    for(const collider of item.colliders){
      const hit=collider.castRay(ray,2*reach,true);
      if(hit>=0)first=Math.min(first,hit);
    }
    if(Number.isFinite(first)){
      item.body.setTranslation(vec(add(p,scale(view,reach-first))),true);
      this.world.propagateModifiedBodyPositionsToColliders();
    }
    this.grip(hand,{item,hit:hand.pinch});this.held.attached=true;
    return item;
  }

  contact(p,maxDistance=Infinity){
    let nearest=null;
    for(const item of this.instances)for(const collider of item.colliders){
      const result=collider.projectPoint(vec(p),false);
      if(!result)continue;
      const rawHit=xyz(result.point),hit=rawHit.every(Number.isFinite)?rawHit:[...p];
      const distance=result.isInside?0:norm(sub(hit,p));
      if(distance<=maxDistance+this.handPadding&&(!nearest||distance<nearest.distance))nearest={item,hit,distance};
    }
    return nearest;
  }

  aim(origin,direction,checkOcclusion=false){
    const ray=new this.R.Ray(vec(origin),vec(direction));
    const hit=this.world.castRay(ray,6,true,checkOcclusion?undefined:this.R.QueryFilterFlags.ONLY_DYNAMIC);
    const body=hit?.collider.parent();
    const exact=this.instances.find(item=>item.body.handle===body?.handle);
    if(exact)return {item:exact,hit:add(origin,scale(direction,hit.timeOfImpact)),distance:0,rayDistance:hit.timeOfImpact};
    const reach=hit?hit.timeOfImpact-this.handPadding:6;
    if(!this.aimProbe||reach<=0)return null;
    const nearby=this.world.castShape(vec(origin),quat(identity),vec(direction),this.aimProbe,0,reach,true,this.R.QueryFilterFlags.ONLY_DYNAMIC);
    if(!nearby)return null;
    const target=nearby.collider.parent();
    const item=this.instances.find(item=>item.body.handle===target?.handle);
    return item?{item,hit:add(origin,scale(direction,nearby.time_of_impact)),distance:0,rayDistance:nearby.time_of_impact}:null;
  }

  grip(hand,contact){
    const {item,hit}=contact,body=item.body,q=xyzw(body.rotation());
    const rotation=axesRotation(hand.axes),invHand=inverse(rotation);
    this.held={item,local:rotate(inverse(q),sub(hit,xyz(body.translation()))),rotation:qmul(invHand,q),
      handOffset:rotate(invHand,sub(hit,hand.pinch)),samples:[]};
    this.follow(hand);
  }

  follow(hand){
    const held=this.held,rotation=axesRotation(hand.axes),p=add(hand.pinch,rotate(rotation,held.handOffset));
    held.target={p,q:qmul(rotation,held.rotation),time:hand.time};
    held.samples=held.samples.filter(sample=>hand.time-sample.time<=180);
    held.samples.push(hand.motionPoint?{...held.target,p:hand.motionPoint}:held.target);
  }

  release(throwObject){
    if(!this.held)return;
    const {item}=this.held;
    if(throwObject){
      const {v,w}=this.releaseVelocity();
      item.body.setLinvel(vec(v),true);item.body.setAngvel(vec(w),true);
    }else{
      item.body.setLinvel(vec([0,0,0]),true);item.body.setAngvel(vec([0,0,0]),true);
    }
    this.held=null;
  }

  releaseVelocity(){
    const {item,local,samples}=this.held,body=item.body;
    if(!samples||samples.length<2){
      const current=xyz(body.linvel());
      return norm(current)>=.25?{v:limit(current,4.8),w:limit(xyz(body.angvel()),18)}:{v:[0,0,0],w:[0,0,0]};
    }
    const first=samples[0],last=samples.at(-1);
    const totalSeconds=(last.time-first.time)/1000;
    const vWindow=totalSeconds>=.02?scale(sub(last.p,first.p),1/totalSeconds):[0,0,0];

    // Peak-momentum estimator over the last ~95 ms so hand deceleration/recoil as fingers open
    // never cancels a throw into a vertical drop.
    let vPeak=[0,0,0],peakSpeed=0;
    for(let j=samples.length-1;j>=1;j--){
      if(last.time-samples[j].time>95)break;
      for(let i=j-1;i>=0;i--){
        const dtMs=samples[j].time-samples[i].time;
        if(dtMs<22)continue;
        if(dtMs>115)break;
        const cand=scale(sub(samples[j].p,samples[i].p),1000/dtMs);
        const speed=norm(cand);
        if(speed>peakSpeed&&speed<=6.5){peakSpeed=speed;vPeak=cand;}
      }
    }
    const windowSpeed=norm(vWindow);
    if(peakSpeed<.10&&windowSpeed<.10)return {v:[0,0,0],w:[0,0,0]};

    let vBase;
    if(peakSpeed>0&&peakSpeed>windowSpeed*1.12){
      const aligned=windowSpeed>.05&&dot(vPeak,vWindow)/(peakSpeed*windowSpeed)>.55;
      vBase=aligned?add(scale(vPeak,.78),scale(vWindow,.22)):vPeak;
    }else if(peakSpeed>0&&windowSpeed>0){
      vBase=add(scale(vPeak,.55),scale(vWindow,.45));
    }else{
      vBase=peakSpeed>=windowSpeed?vPeak:vWindow;
    }

    const q=xyzw(body.rotation());
    const w=totalSeconds>=.025?limit(angularVelocity(first.q,last.q,totalSeconds),18):[0,0,0];
    const arm=sub(add(xyz(body.translation()),rotate(q,local)),xyz(body.worldCom()));
    // Cap lever-arm velocity subtraction so noisy release-frame wrist twist cannot cancel forward throw.
    const rawSpinV=cross(w,arm);
    const spinV=limit(rawSpinV,norm(vBase)*.25);
    let v=sub(vBase,spinV);
    const speed=norm(v);
    if(speed>=.28)v=scale(v,1.16);
    v=limit(v,4.8);
    return {v:norm(v)<.10?[0,0,0]:v,w:norm(w)<.7?[0,0,0]:w};
  }

  flick(from,to,speed){
    const delta=sub(to,from),{Ray,Ball,QueryFilterFlags}=this.R;
    const cast=this.world.castShape(vec(from),quat(identity),vec(delta),new Ball(.008),0,1,false,QueryFilterFlags.ONLY_DYNAMIC);
    if(!cast)return false;
    const body=cast.collider.parent();
    if(!body?.isDynamic())return false;
    const center=vec(add(from,scale(delta,cast.time_of_impact)));
    const contact=cast.collider.projectPoint(center,false)?.point??center;
    // The sweep radius may graze the supporting plane. Test the actual path to the contact for occlusion.
    const path=new Ray(vec(from),vec(sub(xyz(contact),from)));
    if(this.world.castRay(path,1,true,QueryFilterFlags.EXCLUDE_DYNAMIC))return false;
    body.applyImpulseAtPoint(vec(scale(unit(delta),body.mass()*Math.min(2.2,speed*.85))),contact,true);
    this.flickCount++;return true;
  }

  advance(now){
    const dt=(now-this.last)/1000;
    this.last=now;
    if(dt>0&&dt<.12)this.accumulator=Math.min(this.accumulator+dt,STEP*4);
    else this.accumulator=0;
    while(this.accumulator>=STEP){
      this.driveHeld();this.world.step();this.accumulator-=STEP;
    }
    for(const item of this.instances.filter(item=>item.body.translation().y< -8))this.remove(item);
  }

  remove(item){
    const index=this.instances.indexOf(item);
    if(index<0)return;
    if(this.held?.item===item)this.release(false);
    this.world.removeRigidBody(item.body);this.instances.splice(index,1);
  }

  driveHeld(){
    if(!this.held)return;
    const {item,local,target,attached}=this.held,body=item.body,q=xyzw(body.rotation());
    const contact=add(xyz(body.translation()),rotate(q,local));
    const w=limit(angularVelocity(q,target.q,.085),19);
    const v=limit(sub(scale(sub(target.p,contact),attached?28:19),cross(w,sub(contact,xyz(body.worldCom())))),3.5);
    const current=xyz(body.linvel()),spin=xyz(body.angvel());
    body.setLinvel(vec(add(current,limit(sub(v,current),attached?.86:.55))),true);
    body.setAngvel(vec(add(spin,limit(sub(w,spin),3.5))),true);
  }

  pause(){this.last=undefined;this.accumulator=0;this.release(false);}
  dispose(){try{this.world?.free();}catch{}this.world=null;this.instances=[];this.planes=[];this.held=null;}
}

export class HandActions {
  constructor(physics){this.physics=physics;this.cancel();}

  cancel(){this.physics.release(false);this.phase='blocked';this.prior=null;this.contact=null;this.outcome=null;}

  update(hand,screenGesture){
    const {landmarks,time}=hand,p=this.physics;
    if(this.prior&&time-this.prior.time>175)this.cancel();
    const gap=screenGesture?0:norm(sub(landmarks[4],landmarks[8]));
    const open=screenGesture?.open??(gap>.039),closed=screenGesture?.closed??(gap<.026);
    this.contact=screenGesture?screenGesture.contact:p.contact(hand.pinch);
    const closeEnough=this.contact?.distance<=CONTACT;
    if(this.phase==='held'){
      if(!p.held)this.phase='spent';
      else if(open){
        if(p.held.attached)p.follow(hand);
        p.release(true);this.phase='spent';this.outcome='released';
      }
      else p.follow(hand);
    }else if(this.phase==='open'&&closed){
      const attached=screenGesture?.attach?.(hand);
      if(attached||closeEnough){
        if(!attached)p.grip(hand,this.contact);
        this.phase='held';this.outcome='grabbed';
      }
      else {this.phase='armed';this.armedAt=time;this.outcome='miss';}
    }else if(this.phase==='armed'&&open){
      if(!screenGesture){
        const dt=(time-this.prior.time)/1000;
        const tipSpeed=norm(sub(hand.tip,this.prior.tip))/dt;
        const relativeSpeed=(norm(sub(hand.tip,landmarks[5]))-norm(sub(this.prior.tip,this.prior.landmarks[5])))/dt;
        if(dt>0&&time-this.armedAt<1400&&relativeSpeed>.24&&tipSpeed>.42&&tipSpeed<5){
          this.outcome=p.flick(this.prior.tip,hand.tip,tipSpeed)?'flick':'flick-miss';
        }
      }
      this.phase='open';
    }else if(open)this.phase='open';
    this.prior=hand;
    return {phase:this.phase,closed,distance:this.contact?.distance,near:closeEnough,outcome:this.outcome};
  }
}
