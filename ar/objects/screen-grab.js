import {cameraPoint,unit} from './hand-space.js';
import {inverseRigid,point,direction} from '../spatial/math.js';

const axes=[[1,0,0],[0,1,0],[0,0,1]];

function imageGesture(uv,aspect){
  const size=(a,b)=>Math.hypot((uv[a][0]-uv[b][0])*aspect,uv[a][1]-uv[b][1]);
  const palm=Math.max(size(5,17),size(0,9));
  if(palm<.018)return null;
  const gap=size(4,8)/palm;
  return {palm,open:gap>.42,closed:gap<.28};
}

export function screenHand(uv,{projection,view,aspect,time},physics,heldDepth){
  const gesture=imageGesture(uv,aspect);
  if(!gesture)return null;
  const camera=inverseRigid(view),origin=point(camera,[0,0,0]);
  const aim=uv[8],ray=p=>unit(direction(camera,cameraPoint(projection,p,1)));
  const tolerance=.010;
  let contact=null;
  if(!physics.held)for(const [x,y] of [[0,0],[tolerance/aspect,0],[-tolerance/aspect,0],[0,tolerance],[0,-tolerance]]){
    contact=physics.aim(origin,ray([aim[0]+x,aim[1]+y]));
    if(contact)break;
  }
  const depth=physics.held?heldDepth:contact?-point(view,contact.hit)[2]:null;
  const onDepth=p=>point(camera,cameraPoint(projection,p,Math.max(.08,depth??1)));
  return {aim,depth,joints:depth==null?null:uv.map(onDepth),
    hand:{time,axes,pinch:onDepth(aim)},gesture:{...gesture,contact}};
}

export function attachedHand(uv,{projection,view,aspect,time},objectSize,previousDepth){
  const gesture=imageGesture(uv,aspect);
  if(!gesture)return null;
  const palm=[0,1].map(k=>(uv[0][k]+uv[5][k]+uv[9][k]+uv[13][k]+uv[17][k])/5);
  const aim=[0,1].map(k=>(uv[4][k]+uv[8][k])/2);
  const minimum=Math.max(.24,objectSize*.65+.15);
  const estimated=Math.max(minimum,Math.min(2,Math.abs(projection[5])*.04/gesture.palm));
  const depth=previousDepth==null?estimated:Math.max(minimum,previousDepth*.7+estimated*.3);
  const camera=inverseRigid(view),onDepth=p=>point(camera,cameraPoint(projection,p,depth));
  const viewDirection=unit(direction(camera,cameraPoint(projection,aim,1)));
  return {aim,depth,joints:uv.map(onDepth),
    hand:{time,axes,pinch:onDepth(aim),motionPoint:onDepth(palm),viewDirection},gesture};
}
