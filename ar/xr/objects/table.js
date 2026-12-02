import {loadGaussianPly} from '../../objects/assets.js';
import {translated,point,inverseRigid} from '../../spatial/math.js';
import {rectangularPlane} from './room.js';

export const TABLE_ID='display-table';
export const TABLE_ENTRY={id:TABLE_ID,kind:'table',name:'展示桌 + 5 件物品'};
export const TABLE_SLOTS={
 jake:[-.18,0,-.10],kunkun:[0,0,-.10],shiba:[.18,0,-.10],
 yes_hand:[-.095,0,.10],squirtle:[.10,0,.10]
};

export async function loadDisplayTable(signal){
 const gaussians=await loadGaussianPly({path:'display-table.ply',sha256:'ce5c6c38aa5efd00b97e0fdf7d70997e7e0a388cb842bd7370cea7dd135029b3'},signal);
 // The pivot is the center of the tabletop, .75 m above its original ground.
 return {gaussians,scale:.294,pivot:[1.60495903,-.54980926,1.86433374],
  sourceRight:[-.76303862,.11264221,.63646193],sourceUp:[-.61204230,.19064118,-.76750255],
  sourceFront:[-.20778904,-.97517571,-.07652479]};
}

export function displayTablePose([x,y,z],viewer){
 const yaw=Math.atan2(viewer[0]-x,viewer[2]-z),sin=Math.sin(yaw),cos=Math.cos(yaw);
 const matrix=translated(x,y+.75,z);
 matrix[0]=cos;matrix[2]=-sin;matrix[8]=sin;matrix[10]=cos;
 return matrix;
}

export function tabletop(id,matrix,size=1){
 const plane=rectangularPlane(`${TABLE_ID}-${id}`,matrix,.29*size,.23*size,'table');
 plane.revision=size;
 return plane;
}

// Keep assets resting on the tabletop at their own sizes as its footprint changes.
export function adjustTable(scene,table,size,turn){
 const previous=table.fixedPose,oldSize=table.sizeScale??1;
 const yaw=Math.atan2(previous[8],previous[10])+turn;
 const next=translated(previous[12],previous[13]+.75*(size-oldSize),previous[14]);
 next[0]=next[10]=Math.cos(yaw);next[8]=Math.sin(yaw);next[2]=-next[8];
 const inverse=inverseRigid(previous);
 function move(position,bottom){
  const local=point(inverse,[position.x,position.y,position.z]);
  if(Math.abs(bottom-previous[13])>.018||Math.abs(local[0])>.29*oldSize||Math.abs(local[2])>.23*oldSize)return null;
  const [x,y,z]=point(next,[local[0]*size/oldSize,local[1],local[2]*size/oldSize]);
  return {x,y,z};
 }
 table.fixedPose=next;table.sizeScale=size;
 scene.room.update([tabletop(table.id,next,size)]);
 for(const prop of scene.physics.instances){
  const position=move(prop.body.translation(),scene.physics.bottomHeight(prop));
  if(position){prop.body.setTranslation(position,true);scene.physics.turn(prop,turn);prop.body.sleep();}
 }
 for(const motion of scene.motions){
  const t=motion.transform,position=move(t.anchor,t.anchor.y);
  if(position){t.anchor=position;t.surface={...t.surface,origin:{...position}};t.yaw+=turn;}
 }
}
