import {add,cross,norm,scale,sub,unit} from '../../objects/hand-space.js';
import {identity,scaled} from '../../spatial/math.js';

function beamTexture(){
 const canvas=document.createElement('canvas');
 canvas.width=48;canvas.height=128;
 const ctx=canvas.getContext('2d');
 for(let y=0;y<canvas.height;y++){
  const t=1-y/(canvas.height-1);
  const halfWidth=canvas.width*(.19+.30*t);
  const center=canvas.width/2;
  const gradient=ctx.createLinearGradient(center-halfWidth,0,center+halfWidth,0);
  gradient.addColorStop(0,'rgba(65,183,219,0)');
  gradient.addColorStop(.30,'rgba(65,183,219,.25)');
  gradient.addColorStop(.43,'rgba(119,224,246,.72)');
  gradient.addColorStop(.50,'#e0faff');
  gradient.addColorStop(.57,'rgba(119,224,246,.72)');
  gradient.addColorStop(.70,'rgba(65,183,219,.25)');
  gradient.addColorStop(1,'rgba(65,183,219,0)');
  ctx.globalAlpha=Math.min(1,t*1.8);
  ctx.fillStyle=gradient;
  ctx.fillRect(0,y,canvas.width,1);
 }
 return canvas;
}

function cursorTexture(){
 const canvas=document.createElement('canvas');
 canvas.width=canvas.height=64;
 const ctx=canvas.getContext('2d'),center=canvas.width/2;
 const gradient=ctx.createRadialGradient(center,center,0,center,center,center);
 gradient.addColorStop(0,'#f0fdff');
 gradient.addColorStop(.19,'#e3faff');
 gradient.addColorStop(.29,'#7bd9ef');
 gradient.addColorStop(.36,'rgba(15,55,67,.92)');
 gradient.addColorStop(.53,'rgba(61,173,205,.38)');
 gradient.addColorStop(1,'rgba(61,173,205,0)');
 ctx.fillStyle=gradient;
 ctx.fillRect(0,0,canvas.width,canvas.height);
 return canvas;
}

export class XRHandGuide {
 constructor(overlay){
  this.overlay=overlay;
  this.beam=overlay.texture(beamTexture());
  this.cursor=overlay.texture(cursorTexture());
 }

 draw(vp,viewerMatrix,{origin,end,panelHit,assetHit,editing}){
  const segment=sub(end,origin),length=norm(segment);
  if(length<.001)return;
  const midpoint=add(origin,scale(segment,.5)),along=scale(segment,1/length);
  // Use the same world-space ribbon for both eyes.
  const toViewer=unit(sub(viewerMatrix.slice(12,15),midpoint));
  let across=cross(along,toViewer);
  if(norm(across)<.01)across=cross(along,viewerMatrix.slice(0,3));
  if(norm(across)<.01)across=cross(along,viewerMatrix.slice(4,7));
  const beam=identity();
  const width=editing?(panelHit||assetHit ? .031 : .026):(panelHit ? .024 : .019);
  beam.set(scale(unit(across),width),0);
  beam.set(segment,4);
  beam.set(midpoint,12);
  this.overlay.drawTexture(this.beam,vp,beam,panelHit||assetHit ? .94 : editing ? .76 : .64);

  const cursor=new Float32Array(viewerMatrix);
  cursor.set(end,12);
  const size=panelHit==='button'||assetHit ? .034 : panelHit||editing ? .026 : .019;
  this.overlay.drawTexture(this.cursor,vp,scaled(cursor,size,size,1),panelHit||assetHit ? 1 : .72);
 }
}
