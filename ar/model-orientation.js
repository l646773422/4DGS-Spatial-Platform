import {multiply} from './gl-renderer.js';
export const wrapDegrees=value=>((value+180)%360+360)%360-180;
export function orientationMatrix({pitch=0,roll=0}={}){
 const p=pitch*Math.PI/180,r=roll*Math.PI/180,cp=Math.cos(p),sp=Math.sin(p),cr=Math.cos(r),sr=Math.sin(r);
 return multiply(new Float32Array([cr,sr,0,0,-sr,cr,0,0,0,0,1,0,0,0,0,1]),
  new Float32Array([1,0,0,0,0,cp,sp,0,0,-sp,cp,0,0,0,0,1]));
}
