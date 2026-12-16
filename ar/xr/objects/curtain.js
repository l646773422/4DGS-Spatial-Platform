import {SNAP_CHARGE_MS} from './hand-interaction.js';
import {translated} from '../../spatial/math.js';

export const OPENING_SIZE=[1.96,1.96*800/1024];
export const OPENING_SCALE=[.5,2];
export const openingSize=scale=>OPENING_SIZE.map(size=>size*scale);

export function plaquePose(x,y,z,yaw){
 const pose=translated(x,y,z),sin=Math.sin(yaw),cos=Math.cos(yaw);
 pose[0]=cos;pose[2]=-sin;pose[8]=sin;pose[10]=cos;
 return pose;
}

export function openingPose(actor,table,prop,viewer){
 const [vx,vy,vz]=viewer.slice(12,15);
 const {x,y,z}=actor?.anchor??(table?{x:table[12],y:table[13],z:table[14]}:prop)??
  {x:vx-2.4*viewer[8],y:vy-1.52,z:vz-2.4*viewer[10]};
 const yaw=actor?.yaw??(table?Math.atan2(table[8],table[10]):Math.atan2(vx-x,vz-z));
 const sin=Math.sin(yaw),cos=Math.cos(yaw);
 const height=actor?y+actor.height+.35:Math.max(1.5,y+.76);
 const offset=actor||table ? .22 : 0;
 return plaquePose(x+offset*sin,height,z+offset*cos,yaw);
}

export function curtainButtons(ui){
 if(ui.roomWait||ui.presentation)return [];
 const buttons=[{id:'exit',label:'退出',x:.795,y:.635,w:.103,h:.058,enabled:true}];
 if(ui.menu==='preset-error')buttons.push({id:'retry-preset',label:'重新加载',x:.102,y:.635,w:.13,h:.058,enabled:true});
 return buttons;
}

export const GUIDE_DELAY=6000;
export function snapDemonstration(elapsed,quick=false){
 if(elapsed<GUIDE_DELAY)return null;
 const closeEnd=850,chargeDuration=quick?150:SNAP_CHARGE_MS;
 const chargeEnd=closeEnd+chargeDuration,releaseAt=chargeEnd+(quick?50:600);
 const relaxAt=quick?3350:releaseAt+1100;
 const t=(elapsed-GUIDE_DELAY)%(relaxAt+1300);
 const closing=Math.min(1,t/closeEnd);
 const release=Math.max(0,Math.min(1,(t-releaseAt)/170));
 const relax=Math.max(0,Math.min(1,(t-relaxAt)/800));
 const phase=t<closeEnd?'close':t<chargeEnd?'charge':t<releaseAt?'gold':t<relaxAt?'release':'repeat';
 return {phase,closing,release,relax,charge:Math.max(0,Math.min(1,(t-closeEnd)/chargeDuration)),
  goldTime:Math.max(0,t-chargeEnd),flash:Math.max(0,Math.min(1,(t-releaseAt)/300))};
}

const instructions={close:'左手拇指与中指合拢',charge:'保持贴合，蓄力片刻',gold:'金光亮起',release:'松指打响',repeat:'轮到你了'};

function diamond(ctx,x,y,r){
 ctx.beginPath();ctx.moveTo(x,y-r);ctx.quadraticCurveTo(x+r*.18,y-r*.18,x+r,y);
 ctx.quadraticCurveTo(x+r*.18,y+r*.18,x,y+r);ctx.quadraticCurveTo(x-r*.18,y+r*.18,x-r,y);
 ctx.quadraticCurveTo(x-r*.18,y-r*.18,x,y-r);ctx.closePath();ctx.fill();
}

function plaquePath(ctx,inset){
 const l=64+inset,r=960-inset,t=226+inset,b=574-inset,cut=46-inset*.3;
 ctx.beginPath();ctx.moveTo(l+cut,t);ctx.lineTo(r-cut,t);ctx.lineTo(r,t+cut);ctx.lineTo(r,b-cut);
 ctx.lineTo(r-cut,b);ctx.lineTo(l+cut,b);ctx.lineTo(l,b-cut);ctx.lineTo(l,t+cut);ctx.closePath();
}

export function openingStatus(ui){
 if(ui.roomWait||ui.menu==='preset-load')return '等等演员就位';
 if(ui.menu==='preset-error')return ui.presetStatus||'演出加载失败';
 if(ui.show&&ui.menu==='show'&&ui.environmentReady===false)return '正在加载高画质背景';
 if(ui.show&&ui.menu==='show'&&ui.motionsViewReady===false)return '等等演员就位';
 return null;
}

export function paintOpening(ctx,ui,hover){
 const gold=ctx.createLinearGradient(65,226,955,574);
 gold.addColorStop(0,'#9f6938');gold.addColorStop(.26,'#ffe4a6');gold.addColorStop(.54,'#94603a');
 gold.addColorStop(.79,'#f6c979');gold.addColorStop(1,'#9b623a');
 ctx.save();ctx.translate(512,400);ctx.scale(1,.62);
 const halo=ctx.createRadialGradient(0,0,170,0,0,512);
 halo.addColorStop(0,'#f9a45124');halo.addColorStop(.7,'#e9872811');halo.addColorStop(1,'#e9872800');
 ctx.fillStyle=halo;ctx.beginPath();ctx.arc(0,0,512,0,2*Math.PI);ctx.fill();ctx.restore();
 for(const [rx,ry,angle,alpha] of [[476,226,0,.47],[484,184,-.19,.33],[484,184,.19,.24]]){
  ctx.beginPath();ctx.ellipse(512,400,rx,ry,angle,0,2*Math.PI);
  ctx.globalAlpha=alpha;ctx.strokeStyle=gold;ctx.lineWidth=1.6;ctx.stroke();
 }
 ctx.globalAlpha=1;
 ctx.fillStyle='#ffd894';
 for(const [x,y,r] of [[512,174,13],[512,626,8],[36,400,6],[988,400,6],[111,254,3],[913,546,3]])diamond(ctx,x,y,r);

 ctx.save();plaquePath(ctx,0);ctx.clip();
 const velvet=ctx.createRadialGradient(512,211,20,512,375,500);
 velvet.addColorStop(0,'#662c35');velvet.addColorStop(.48,'#311a27');velvet.addColorStop(1,'#120e18');
 ctx.fillStyle=velvet;ctx.fillRect(52,216,920,370);
 for(const mirrored of [false,true]){
  ctx.save();if(mirrored){ctx.translate(1024,0);ctx.scale(-1,1);}
  for(let i=0;i<14;i++){
   ctx.beginPath();ctx.moveTo(56+i*8,217);ctx.bezierCurveTo(124+i*7,292,66+i*12,418,192+i*9,579);
   ctx.strokeStyle=i%4===0?'#eda56638':'#eda56620';ctx.lineWidth=i%4===0?1.8:1;ctx.stroke();
  }
  ctx.restore();
 }
 ctx.restore();
 for(const [inset,width,alpha] of [[0,3,1],[10,1,.53]]){
  plaquePath(ctx,inset);ctx.strokeStyle=gold;ctx.lineWidth=width;ctx.globalAlpha=alpha;ctx.stroke();
 }
 ctx.globalAlpha=1;

 ctx.textAlign='center';ctx.fillStyle='#ffe9be';
 ctx.font='600 98px "STZhongsong", "Noto Serif CJK SC", "Songti SC", SimSun, serif';
 ctx.fillText('等待好戏开幕',512,398,820);
 ctx.fillStyle=gold;ctx.fillRect(446,432,132,1.5);diamond(ctx,512,433,5);
 const status=openingStatus(ui);
 const instruction=status??(ui.presentation?'':ui.snapPhase==='ready'?'金光已亮，松开手指':
  ui.snapPhase==='charging'?'保持贴合，等金光亮起':instructions[ui.guide?.phase]??
  (ui.snapMode==='quick'?'用左手打个响指':'左手拇指与中指贴合，金光亮起后松开'));
 ctx.fillStyle='#f3d7b2';ctx.font='30px "Microsoft YaHei", sans-serif';ctx.fillText(instruction,512,489,740);
 if(!status&&(ui.snapPhase==='charging'||ui.snapPhase==='ready')){
  ctx.fillStyle='#e9ae6c40';ctx.fillRect(405,515,214,2);
  ctx.fillStyle='#ffda88';ctx.fillRect(405,515,214*ui.snapProgress,2);
 }
 if(!status&&!ui.presentation){
  ctx.fillStyle='#d7b99a';ctx.font='20px "Microsoft YaHei", sans-serif';
  ctx.fillText('再次响指，回到开场',512,551);
 }
 for(const {id,label,x,y,w,h} of curtainButtons(ui)){
  ctx.fillStyle=hover===id?'#744447':'#281722';ctx.strokeStyle=hover===id?'#f9cf8a':'#946745';
  ctx.beginPath();ctx.roundRect(x*1024,y*800,w*1024,h*800,5);ctx.fill();ctx.stroke();
  ctx.fillStyle='#f4d7b3';ctx.font='24px "Microsoft YaHei", sans-serif';ctx.fillText(label,(x+w/2)*1024,(y+h*.68)*800);
 }
}

export function paintCurtain(ctx,canvas,ui,hover){
 ctx.save();ctx.scale(canvas.width/1024,canvas.height/800);
 paintOpening(ctx,ui,hover);
 ctx.restore();
}
