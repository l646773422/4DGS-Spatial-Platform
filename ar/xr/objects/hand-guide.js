import {add,cross,norm,scale,sub,unit} from '../../objects/hand-space.js';
import {identity,scaled} from '../../spatial/math.js';

function beamTexture(pinched = false){
 const canvas=document.createElement('canvas');
 canvas.width=48;canvas.height=128;
 const ctx=canvas.getContext('2d');
 for(let y=0;y<canvas.height;y++){
  const t=1-y/(canvas.height-1);
  const halfWidth=canvas.width*(.19+.30*t);
  const center=canvas.width/2;
  const gradient=ctx.createLinearGradient(center-halfWidth,0,center+halfWidth,0);
  if(pinched){
   gradient.addColorStop(0,'rgba(198,238,118,0)');
   gradient.addColorStop(.30,'rgba(198,238,118,.34)');
   gradient.addColorStop(.44,'rgba(242,255,168,.84)');
   gradient.addColorStop(.50,'#fffff2');
   gradient.addColorStop(.56,'rgba(242,255,168,.84)');
   gradient.addColorStop(.70,'rgba(198,238,118,.34)');
   gradient.addColorStop(1,'rgba(198,238,118,0)');
  }else{
   gradient.addColorStop(0,'rgba(65,183,219,0)');
   gradient.addColorStop(.30,'rgba(65,183,219,.25)');
   gradient.addColorStop(.43,'rgba(119,224,246,.72)');
   gradient.addColorStop(.50,'#e0faff');
   gradient.addColorStop(.57,'rgba(119,224,246,.72)');
   gradient.addColorStop(.70,'rgba(65,183,219,.25)');
   gradient.addColorStop(1,'rgba(65,183,219,0)');
  }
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

function pinchCursorTexture(){
 const canvas=document.createElement('canvas');
 canvas.width=canvas.height=64;
 const ctx=canvas.getContext('2d'),center=canvas.width/2;
 const gradient=ctx.createRadialGradient(center,center,0,center,center,center);
 gradient.addColorStop(0,'#ffffff');
 gradient.addColorStop(.24,'#f6ffbe');
 gradient.addColorStop(.40,'#b8f26a');
 gradient.addColorStop(.56,'rgba(255,212,92,.62)');
 gradient.addColorStop(.78,'rgba(184,242,106,.18)');
 gradient.addColorStop(1,'rgba(184,242,106,0)');
 ctx.fillStyle=gradient;
 ctx.fillRect(0,0,canvas.width,canvas.height);
 return canvas;
}

function ringTexture(coreColor,glowColor){
 const canvas=document.createElement('canvas');
 canvas.width=canvas.height=96;
 const ctx=canvas.getContext('2d'),center=canvas.width/2;
 const gradient=ctx.createRadialGradient(center,center,0,center,center,center);
 gradient.addColorStop(0,'rgba(0,0,0,0)');
 gradient.addColorStop(.62,'rgba(0,0,0,0)');
 gradient.addColorStop(.76,glowColor);
 gradient.addColorStop(.84,coreColor);
 gradient.addColorStop(.92,glowColor);
 gradient.addColorStop(1,'rgba(0,0,0,0)');
 ctx.fillStyle=gradient;
 ctx.fillRect(0,0,canvas.width,canvas.height);
 return canvas;
}

export class XRHandGuide {
 constructor(overlay){
  this.overlay=overlay;
  this.beam=overlay.texture(beamTexture(false));
  this.beamPinched=overlay.texture(beamTexture(true));
  this.cursor=overlay.texture(cursorTexture());
  this.pinchCursor=overlay.texture(pinchCursorTexture());
  this.closeRing=overlay.texture(ringTexture('rgba(165,244,255,.92)','rgba(72,210,242,.38)'));
  this.confirmRing=overlay.texture(ringTexture('rgba(244,255,176,.98)','rgba(176,240,98,.46)'));
 }

 draw(vp,viewerMatrix,{origin,end,panelHit,assetHit,portalHit,editing,pinched=false,pinchClose=0,pinchPulse=0}){
  const segment=sub(end,origin),length=norm(segment);
  if(length<.001)return;
  const midpoint=add(origin,scale(segment,.5)),along=scale(segment,1/length);
  // Use the same world-space ribbon for both eyes.
  const toViewer=unit(sub(viewerMatrix.slice(12,15),midpoint));
  let across=cross(along,toViewer);
  if(norm(across)<.01)across=cross(along,viewerMatrix.slice(0,3));
  if(norm(across)<.01)across=cross(along,viewerMatrix.slice(4,7));
  const beam=identity();
  const targetHit=panelHit||assetHit||portalHit;
  const width=pinched ? .022 : editing?(targetHit ? .031 : .026):(panelHit ? .024 : .019);
  beam.set(scale(unit(across),width),0);
  beam.set(segment,4);
  beam.set(midpoint,12);
  this.overlay.drawTexture(pinched?this.beamPinched:this.beam,vp,beam,pinched ? .98 : targetHit ? .94 : editing ? .76 : .64);

  const cursor=new Float32Array(viewerMatrix);
  cursor.set(end,12);
  const baseSize=panelHit==='button'||assetHit||portalHit ? .034 : panelHit||editing ? .026 : .019;

  // 1. Live thumb-index closing ring: contracts smoothly onto the dot as fingers approach pinch threshold.
  if(!pinched&&pinchClose>.12){
   const shrink=2.25-1.15*pinchClose;
   const ringSize=baseSize*shrink;
   this.overlay.drawTexture(this.closeRing,vp,scaled(cursor,ringSize,ringSize,1),.32+.55*pinchClose);
  }

  // 2. Endpoint cursor dot: switches to blazing lime-gold core while pinched so the user knows immediately.
  const dotSize=pinched ? baseSize*(1.12+.22*pinchPulse) : baseSize;
  this.overlay.drawTexture(pinched?this.pinchCursor:this.cursor,vp,scaled(cursor,dotSize,dotSize,1),pinched||targetHit ? 1 : .72);

  // 3. Crisp pinch confirmation ripple ring right at the ray endpoint when pinch triggers!
  if(pinchPulse>0){
   const progress=1-pinchPulse;
   const ease=1-(1-progress)*(1-progress);
   const rippleSize=baseSize*(1.25+2.65*ease);
   this.overlay.drawTexture(this.confirmRing,vp,scaled(cursor,rippleSize,rippleSize,1),pinchPulse*.96);
  }else if(pinched){
   // Tight luminous lock ring while holding pinch.
   const holdSize=baseSize*1.45;
   this.overlay.drawTexture(this.confirmRing,vp,scaled(cursor,holdSize,holdSize,1),.65);
  }
 }
}
