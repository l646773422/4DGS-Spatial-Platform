// A low-frequency footprint on the opaque stage floor. Inputs and output are
// linear RGB. Coordinates are StageRoot-local metres, independent of either eye.
// Body = (x,z,1/displayHeight,coverage), foot = (x,z,confidence), pool = RGB.
export const groundingGLSL=`
uniform vec4 uContactBody;
uniform vec3 uContactLeft,uContactRight,uPoolL,uPoolR;
float contactFoot(vec2 p,vec3 foot){
 if(foot.z<=0.)return 0.;
 vec2 d=(p-foot.xy)*uContactBody.z;
 // Measured support patches stay softer than fully labelled contacts.
 vec2 q=d*mix(vec2(10.,8.),vec2(21.,13.),foot.z);
 return foot.z*exp2(-dot(q,q));
}
vec3 groundDancer(vec3 c,vec2 p){
 if(uContactBody.w<=0.)return c;
 vec2 q=(p-uContactBody.xy)*uContactBody.z;
 if(dot(q,q)>1.)return c;
 vec2 d=q*vec2(4.8,6.8);
 float body=exp2(-dot(d,d));
 float foot=max(contactFoot(p,uContactLeft),contactFoot(p,uContactRight));
 // Both tints are uniform, so the low tier bypasses both exponentials
 // coherently across the whole deck and keeps all three contact terms.
 if(all(equal(uPoolL+uPoolR,vec3(0.))))return mix(c,c*(1.-.48*body)*(1.-.66*foot),uContactBody.w);
 // Obsidian spreads the reflected light into two soft, elongated lobes.
 vec2 r=(q-vec2(0.,.056))*vec2(4.7,3.6);
 vec2 a=r+vec2(.82,0.),b=r-vec2(.82,0.);
 vec3 pool=uPoolL*exp2(-dot(a,a))+uPoolR*exp2(-dot(b,b));
 vec3 grounded=(c+pool*(1.-body))*(1.-.48*body)*(1.-.66*foot);
 return mix(c,grounded,uContactBody.w);
}`;

const cool=[.14,.74,1],violet=[.71,.37,1];
const clamp=x=>Math.max(0,Math.min(1,x));
const vector=n=>({value:new Float32Array(n)});

// Use only centroids here. Sparse temporal FTC samples include fabric and
// raised legs and cannot identify feet or furnish reliable per-foot confidence.
// Compute in source axes so a changing layout never lags behind the performer.
function lowerBody(samples,time,config,state){
 const {pivot,referenceHeight:h,sourceRight:r,sourceUp:u,sourceFront:f}=config;
 let xSum=0,zSum=0,total=0,torsoX=0,torsoZ=0,chest=0;
 for(let i=0;i+9<samples.length;i+=10){
  const dt=time-samples[i+7],sigma=samples[i+8],gate=clamp(samples[i+9]);
  let opacity=samples[i+6];
  if(gate<1){
   const phase=sigma>0?dt/sigma:dt===0?0:Infinity;
   opacity*=gate+(1-gate)*(Math.abs(phase)>4?0:Math.exp(-.5*phase*phase));
  }
  if(!(opacity>=.10))continue;
  const a=samples[i]+dt*samples[i+3]-pivot[0];
  const b=samples[i+1]+dt*samples[i+4]-pivot[1];
  const c=samples[i+2]+dt*samples[i+5]-pivot[2];
  const y=(u[0]*a+u[1]*b+u[2]*c)/h;
  if(!(y>=-.035&&y<.78))continue;
  const x=r[0]*a+r[1]*b+r[2]*c,z=f[0]*a+f[1]*b+f[2]*c;
  if(!(x*x+z*z<.81*h*h))continue;
  if(y>=.35){
   const w=(1-Math.abs(y-.548)*3.)*Math.min(1,opacity*4);
   torsoX+=x*w;torsoZ+=z*w;chest+=w;
   continue;
  }
  const w=(1-y*2.55)*Math.min(1,opacity*4);
  xSum+=w*x;zSum+=w*z;total+=w;
 }
 const scale=total>=5?1/total:0;
 state.x=xSum*scale;state.z=zSum*scale;
 // The capture pivot stays fixed even for a dancer travelling a full metre.
 // Estimate the silhouette axis separately so the rim never washes a whole pose.
 state.cx=chest>=8?torsoX/chest:state.x;
 state.cz=chest>=8?torsoZ/chest:state.z;
}

// Optional config.footContacts is sorted by clip time in seconds. Each key:
// {time, left: {position:[x,y,z], confidence}, right: {...}}. Positions are
// absolute source-space soles, like pivot. Omit a side for a missing label.
// Do not extrapolate, interpolate across tracking gaps, or infer contact from
// an elevated foot. Keep the broad shadow in the absence of reliable support.
function placeContact(out,x,y,z,weight,model,root,c,s,height){
 const dx=model[0]*x+model[4]*y+model[8]*z+model[12]-root[0];
 const dy=model[1]*x+model[5]*y+model[9]*z+model[13]-root[1];
 const dz=model[2]*x+model[6]*y+model[10]*z+model[14]-root[2];
 if(!(Math.abs(dy)<height*.046&&Number.isFinite(dx+dz)))return;
 out[0]=dx*c-dz*s;out[1]=dx*s+dz*c;
 out[2]=weight*clamp(1.5-Math.abs(dy)/height*33.);
}

function contacts(keys,time,model,root,c,s,height,left,right){
 let lo=0,hi=keys.length;
 while(lo<hi){
  const mid=(lo+hi)>>>1;
  if(keys[mid]?.time<time)lo=mid+1;else hi=mid;
 }
 const next=keys[lo],prev=next?.time===time?next:keys[lo-1];
 if(!prev||!next)return;
 const span=next.time-prev.time;
 if(!(span>=0&&span<=.10001))return;
 const t=span>0?(time-prev.time)/span:0;
 if(!(t>=0&&t<=1))return;
 function apply(side,out){
  const a=prev[side],b=next[side];
  const confidence=Math.min(a?.confidence,b?.confidence);
  if(!(confidence>.8&&confidence<=1&&a.position?.length===3&&b.position?.length===3))return;
  const mix=i=>a.position[i]*(1-t)+b.position[i]*t;
  placeContact(out,mix(0),mix(1),mix(2),clamp((confidence-.8)*5),model,root,c,s,height);
 }
 apply('left',left);apply('right',right);
}

export function createGrounding({id='prism-nova',left:coolTint=cool,right:warmTint=violet,
                                key=[-.58,.73,.54],strength=.90,lightRig}={}){
 const uniforms={uContactBody:vector(4),uContactLeft:vector(3),uContactRight:vector(3),
  uPoolL:vector(3),uPoolR:vector(3)};
 const body=uniforms.uContactBody.value;
 const left=uniforms.uContactLeft.value,right=uniforms.uContactRight.value;
 const history=new WeakMap();
 const wake=new Float32Array(4),stepLeft=new Float32Array(3),stepRight=new Float32Array(3);
 uniforms.uFootWake={value:wake};
 return {uniforms,
  reset(){
   body[3]=left[2]=right[2]=wake[3]=0;
  },
  apply(scene,actor,animation,motion,primary=true){
   const {stageRoot:root,stageState:state,display,clock}=scene;
   if(state?.id!==id||!root)return;
   // Suppress the legacy orbiting wash while this set owns the lighting.
   animation.stageLight=null;
   const {anchor,height}=motion.transform;
   const visible=display.phase==='statue'||display.phase==='awakening'?1:clamp(display.progress);
   const amount=visible*clamp(state.reveal)*(lightRig?(scene.entryOpacity??1):1);
   if(!(height>0&&amount>0))return;
   const c=Math.cos(root.yaw),s=Math.sin(root.yaw);
   const lift=Math.abs(anchor.y-root.center[1])/height;
   const grounded=clamp(1.1-lift*6);
   const pulse=clamp(clock?.pulse??0);
   const gain=clamp(state.light??1);
   if(gain>0){
    animation.stageLight={strength:strength*amount*gain,pulse,
     directionWorld:[key[0]*c+key[2]*s,key[1],-key[0]*s+key[2]*c],
     rimLeft:coolTint,rimRight:warmTint,bounce:grounded};
    if(lightRig)lightRig(animation.stageLight,state,scene);
   }
   const {config}=actor,{model:m,time,sampledGeometry}=animation;
   const {pivot,sourceRight:r,sourceFront:f}=config;
   let pose=history.get(actor);
   if(!pose){
    pose={x:0,z:0,cx:0,cz:0,time:-Infinity};
    history.set(actor,pose);
   }
   // Both eyes share the estimate. Sample continuous FTC at up to 30 Hz,
   // refreshing on source-frame changes, seeks, wraps and reverse playback.
   const dt=time-pose.time;
   if(dt>=1/30-1e-6||dt<0||pose.samples!==sampledGeometry){
    const {x,z,cx,cz}=pose;
    lowerBody(sampledGeometry??[],animation.local,config,pose);
    const carry=dt>0&&dt<.13?Math.exp(-dt*19):0;
    pose.x+=(x-pose.x)*carry;
    pose.z+=(z-pose.z)*carry;
    pose.cx+=(cx-pose.cx)*carry;
    pose.cz+=(cz-pose.cz)*carry;
    pose.time=time;pose.samples=sampledGeometry;
   }
   if(animation.stageLight){
    animation.stageLight.centerX=pose.cx/config.referenceHeight;
    animation.stageLight.centerZ=pose.cz/config.referenceHeight;
   }
   if(!primary||grounded<=0)return;
   const u=pivot[0]+pose.x*r[0]+pose.z*f[0];
   const v=pivot[1]+pose.x*r[1]+pose.z*f[1];
   const w=pivot[2]+pose.x*r[2]+pose.z*f[2];
   const x=m[0]*u+m[4]*v+m[8]*w+m[12]-root.center[0];
   const z=m[2]*u+m[6]*v+m[10]*w+m[14]-root.center[2];
   body[0]=x*c-z*s;body[1]=x*s+z*c;body[2]=1/height;body[3]=amount*grounded;
   if(state.effects?.pool===false){
    uniforms.uPoolL.value.fill(0);
    uniforms.uPoolR.value.fill(0);
   }else for(let i=0;i<3;i++){
    uniforms.uPoolL.value[i]=coolTint[i]*gain*(.013+.0015*pulse);
    uniforms.uPoolR.value[i]=warmTint[i]*gain*(.012+.0015*pulse);
   }
   const keys=config.footContacts;
   if(Array.isArray(keys)&&keys.length){
    const sequence=actor.plySequence;
    const actual=sequence&&actor.metrics?.currentFrame>=0?actor.metrics.currentFrame/sequence.fps:time;
    contacts(keys,actual,m,root.center,c,s,height,left,right);
    if(state.opticsV2&&id==='celestial-pavilion'&&!scene.intro?.reducedMotion){
     // Reconstruct the last strike from immutable keys, including after a seek.
     let lo=0,hi=keys.length;
     while(lo<hi){const mid=(lo+hi)>>>1;if(keys[mid].time<=actual)lo=mid+1;else hi=mid;}
     for(let i=lo-1;i>=0&&actual-keys[i].time<1.77;i--){
      const key=keys[i],prev=keys[i-1];
      const start=side=>key[side]?.confidence>.8&&(!(prev?.[side]?.confidence>.8)||key.time-prev.time>.10001);
      const isLeft=start('left');
      if(!isLeft&&!start('right'))continue;
      stepLeft[2]=stepRight[2]=0;
      contacts(keys,key.time,m,root.center,c,s,height,stepLeft,stepRight);
      const point=isLeft?stepLeft:stepRight;
      if(!point[2]||Math.hypot(point[0],point[1])>2.39)continue;
      wake[0]=point[0];wake[1]=point[1];wake[2]=actual-key.time;wake[3]=point[2];
      break;
     }
    }
   }else if(animation.contactPatches){
    for(const [i,{x,z,weight}] of animation.contactPatches.entries()){
     placeContact(i?right:left,x,pivot[1],z,weight,m,root.center,c,s,height);
    }
   }
   // A bad annotation must not cast a shadow a metre away from the performer.
   for(const foot of [left,right]){
    if(foot[2]&&Math.hypot(foot[0]-body[0],foot[1]-body[1])>height*.5)foot[2]=0;
   }
   if(lightRig&&!scene.intro?.reducedMotion){
    const foot=left[2]>right[2]?left:right;
    if(dt<0||dt>.17){pose.strike=null;pose.planted=false;}
    if(foot[2]>.14&&!pose.planted&&dt>=0&&dt<.17)pose.strike=[foot[0],foot[1],time,foot[2]];
    pose.planted=foot[2]>.14;
    if(pose.strike){
     const [px,pz,at,power]=pose.strike;
     wake[0]=px;wake[1]=pz;wake[2]=time-at;wake[3]=power;
    }
   }
  }
 };
}
