import {direction,inverseRigid,point} from '../../spatial/math.js';
import {surfaceMatrix} from '../../surfaces.js';

function intersectBounds(ray,matrix,min,max){
 const inverse=inverseRigid(matrix),origin=point(inverse,ray.origin),axis=direction(inverse,ray.direction);
 let near=0,far=6;
 for(let i=0;i<3;i++){
  if(Math.abs(axis[i])<1e-6){
   if(origin[i]<min[i]||origin[i]>max[i])return Infinity;
   continue;
  }
  const a=(min[i]-origin[i])/axis[i],b=(max[i]-origin[i])/axis[i];
  near=Math.max(near,Math.min(a,b));far=Math.min(far,Math.max(a,b));
  if(near>far)return Infinity;
 }
 return near;
}

export function aimSceneAsset(ray,prop,motions,tables,transformOf,consoles=[]){
 let closest=prop;
 const check=(item,matrix,min,max)=>{
  const distance=intersectBounds(ray,matrix,min,max);
  if(distance>=(closest?.rayDistance??Infinity))return;
  closest={item,rayDistance:distance,hit:ray.origin.map((v,i)=>v+ray.direction[i]*distance)};
 };
 for(const motion of motions){
  const {anchor,yaw,height,surface}=transformOf(motion);
  check(motion,surfaceMatrix(anchor,1,yaw,surface,'upright'),[-.23*height,0,-.20*height],[.23*height,1.04*height,.20*height]);
 }
 if(!prop){
  for(const table of tables){
   const size=table.sizeScale??1;
   check(table,table.fixedPose,[-.29*size,-.75*size,-.23*size],[.29*size,.06*size,.23*size]);
  }
  for(const item of consoles){
   const size=item.sizeScale??1;
   check(item,item.fixedPose,[-.22*size,0,-.22*size],[.22*size,.88*size,.22*size]);
  }
 }
 return closest;
}
