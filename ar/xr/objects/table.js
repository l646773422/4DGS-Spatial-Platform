import {loadGaussianPly} from '../../objects/assets.js';
import {translated} from '../../spatial/math.js';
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

export function tabletop(id,matrix){return rectangularPlane(`${TABLE_ID}-${id}`,matrix,.29,.23,'table');}
