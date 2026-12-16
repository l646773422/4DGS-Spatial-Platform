import {multiply,scaled} from '../../spatial/math.js';
import {surfaceMatrix} from '../../surfaces.js';

const TAU = Math.PI * 2;
const FLOOR_CLEARANCE = .005;
const STAGE_EFFECTS = new Set(['portal','water','bow']);
const GLYPHS = [
 [[-4,5],[0,-5],[4,5],[0,2],[-4,5]],
 [[-4,-5],[4,-5],[0,1],[0,5]],
 [[-4,4],[-4,-4],[4,4],[4,-4]],
 [[0,-5],[4,0],[0,5],[-4,0],[0,-5]],
];

function smoothstep(start,end,value){
 const t=Math.max(0,Math.min(1,(value-start)/(end-start)));
 return t*t*(3-2*t);
}

function radialGlow(ctx,radius,stops){
 const glow=ctx.createRadialGradient(0,0,0,0,0,radius);
 for(const [offset,color] of stops)glow.addColorStop(offset,color);
 ctx.fillStyle=glow;
 ctx.fillRect(-radius,-radius,2*radius,2*radius);
}

function arc(ctx,radius,start=0,end=TAU){
 ctx.beginPath();
 ctx.arc(0,0,radius,start,end);
 ctx.stroke();
}

function paintSigil(ctx){
 ctx.translate(128,128);
 radialGlow(ctx,128,[[0,'rgba(131,99,255,.24)'],[.63,'rgba(94,63,255,.24)'],
  [.83,'rgba(119,77,255,.38)'],[1,'rgba(105,80,255,0)']]);
 ctx.shadowColor='#7959ff';
 ctx.shadowBlur=9;
 ctx.lineJoin='round';
 ctx.lineCap='round';
 ctx.strokeStyle='#d6d0ff';
 ctx.lineWidth=2.6;
 arc(ctx,109);
 ctx.strokeStyle='#a68cff';
 ctx.lineWidth=1.4;
 arc(ctx,83);
 arc(ctx,68);
 for(let i=0;i<12;i++){
  ctx.save();
  ctx.rotate(i*TAU/12);
  ctx.strokeStyle=i%3===0?'#f2eaff':'#c9bcff';
  ctx.lineWidth=2;
  arc(ctx,116,.045,TAU/12-.085);
  ctx.translate(0,-96);
  ctx.beginPath();
  GLYPHS[i%GLYPHS.length].forEach(([x,y],k)=>k===0?ctx.moveTo(x,y):ctx.lineTo(x,y));
  ctx.stroke();
  ctx.restore();
 }
}

function paintBeam(ctx){
 const across=ctx.createLinearGradient(0,0,96,0);
 across.addColorStop(0,'rgba(114,79,255,0)');
 across.addColorStop(.24,'rgba(124,86,255,.32)');
 across.addColorStop(.5,'rgba(176,153,255,.66)');
 across.addColorStop(.76,'rgba(124,86,255,.32)');
 across.addColorStop(1,'rgba(114,79,255,0)');
 ctx.fillStyle=across;
 ctx.fillRect(0,0,96,192);
 ctx.fillStyle='rgba(232,217,255,.39)';
 for(const [x,y,width] of [[22,59,1],[31,82,2],[42,27,1],[54,63,2],[66,94,1],[74,47,1]]){
  ctx.fillRect(x,y,width,192-y);
 }
 const up=ctx.createLinearGradient(0,0,0,192);
 up.addColorStop(0,'rgba(0,0,0,0)');
 up.addColorStop(.3,'rgba(0,0,0,.14)');
 up.addColorStop(.78,'rgba(0,0,0,.72)');
 up.addColorStop(1,'rgba(0,0,0,1)');
 ctx.globalCompositeOperation='destination-in';
 ctx.fillStyle=up;
 ctx.fillRect(0,0,96,192);
}

function paintRipple(ctx){
 ctx.translate(64,64);
 radialGlow(ctx,64,[[0,'rgba(18,198,241,0)'],[.55,'rgba(18,198,241,.08)'],
  [.72,'rgba(38,220,255,.14)'],[.82,'rgba(63,227,255,.52)'],[.87,'rgba(196,253,255,.95)'],
  [.91,'rgba(79,232,255,.35)'],[1,'rgba(18,198,241,0)']]);
 ctx.strokeStyle='rgba(214,253,255,.58)';
 ctx.lineWidth=1.7;
 ctx.lineCap='round';
 for(const start of [.25,1.8,3.1,4.75])arc(ctx,52,start,start+.44);
}

function paintSpotlight(ctx){
 ctx.translate(64,64);
 radialGlow(ctx,64,[[0,'rgba(255,231,165,.54)'],[.62,'rgba(255,218,134,.39)'],
  [.85,'rgba(255,208,126,.11)'],[1,'rgba(255,202,113,0)']]);
}

const TEXTURE_PAINT = {
 sigil:[256,256,paintSigil],
 beam:[96,192,paintBeam],
 ripple:[128,128,paintRipple],
 spotlight:[128,128,paintSpotlight],
};

function floorQuad({anchor,surface},diameter,rotation=0){
 const matrix=surfaceMatrix(anchor,1,rotation,surface);
 // The overlay quad is in local XY, while a placement surface lies in local XZ.
 for(let axis=0;axis<3;axis++){
  const normal=matrix[4+axis];
  matrix[axis]*=diameter;
  matrix[4+axis]=-diameter*matrix[8+axis];
  matrix[8+axis]=normal;
  matrix[12+axis]+=normal*FLOOR_CLEARANCE;
 }
 return matrix;
}

function beamQuad({anchor,yaw},view,width,height){
 const length=Math.hypot(view[0],view[8]);
 const x=length>.01?view[0]/length:Math.cos(yaw);
 const z=length>.01?view[8]/length:-Math.sin(yaw);
 return new Float32Array([
  x*width,0,z*width,0, 0,height,0,0, -z,0,x,0,
  anchor.x,anchor.y+FLOOR_CLEARANCE+height/2,anchor.z,1,
 ]);
}

export class XRStageEffects {
 constructor(overlay){
  this.overlay=overlay;
  this.textures={};
 }

 texture(name){
  if(!this.textures[name]){
   const [width,height,paint]=TEXTURE_PAINT[name];
   const canvas=document.createElement('canvas');
   canvas.width=width;
   canvas.height=height;
   paint(canvas.getContext('2d'));
   this.textures[name]=this.overlay.texture(canvas);
  }
  return this.textures[name];
 }

 timedDecal(vp,transform,effect){
  if(!effect||!transform||!(effect.intensity>0&&effect.progress>0&&effect.progress<1))return 0;
  const {variant,progress,intensity}=effect;
  const image=variant==='water'?'ripple':variant==='bow'?'spotlight':'sigil';
  const diameter=transform.height*(variant==='water'?.35+progress:.96);
  this.overlay.gl.depthMask(false);
  this.overlay.drawTexture(this.texture(image),vp,floorQuad(transform,diameter,transform.yaw+progress*.6),intensity,effect.color);
  return 1;
 }

 draw(view,motions,effect,progress){
  if(!STAGE_EFFECTS.has(effect?.id)||!motions.length||!(progress>0&&progress<1))return;
  const {gl}=this.overlay;
  const vp=multiply(view.projection,view.viewMatrix);
  // Transparent parts of one decal must not prevent the next from drawing.
  gl.depthMask(false);
  try{
   for(const {transform} of motions){
    if(effect.id==='portal')this.drawPortal(vp,view.viewMatrix,transform,progress);
    if(effect.id==='water')this.drawWater(vp,transform,progress);
    if(effect.id==='bow')this.drawSpotlight(vp,transform,progress);
   }
  }finally{
   gl.depthMask(false);
  }
 }

 drawPortal(vp,view,transform,progress){
  const {height,yaw}=transform;
  const opening=smoothstep(0,.27,progress);
  const diameter=height*(.55+.45*opening);
  const sigilAlpha=opening*(1-smoothstep(.70,1,progress));
  this.overlay.drawTexture(this.texture('sigil'),vp,floorQuad(transform,diameter,yaw+progress*.6),sigilAlpha);
  const beamAlpha=smoothstep(.06,.24,progress)*(1-smoothstep(.63,.98,progress));
  if(beamAlpha<=0)return;
  const rise=smoothstep(.04,.62,progress);
  const shaft=beamQuad(transform,view,diameter*.8,height*(.2+.94*rise));
  this.overlay.drawTexture(this.texture('beam'),vp,shaft,beamAlpha);
 }

 drawWater(vp,transform,progress){
  const floor=floorQuad(transform,1);
  for(const delay of [.06,.22,.38]){
   const wave=(progress-delay)/.56;
   if(wave<=0||wave>=1)continue;
   const radius=1-(1-wave)*(1-wave);
   const diameter=transform.height*(.22+1.2*radius);
   const opacity=smoothstep(0,.14,wave)*(1-smoothstep(.34,1,wave));
   this.overlay.drawTexture(this.texture('ripple'),vp,scaled(floor,diameter,diameter,1),opacity);
  }
 }

 drawSpotlight(vp,transform,progress){
  const opacity=smoothstep(0,.16,progress)*(1-smoothstep(.53,1,progress));
  this.overlay.drawTexture(this.texture('spotlight'),vp,floorQuad(transform,transform.height*.9),opacity);
 }
}
