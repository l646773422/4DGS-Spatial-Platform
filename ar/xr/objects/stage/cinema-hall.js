import * as T from '../../../vendor/three/build/three.module.min.js';
import {STAGE_VIEW_DISTANCE} from './stage-root.js';
import {GRAPHICS_DEFAULTS,GRAPHICS_OPTIONS,GRAPHICS_PRESETS,formatCutoffLabel,matchGraphicsPreset} from '../../premiere/xr-graphics.js';

const SEAT_Z=STAGE_VIEW_DISTANCE;
const ARC_RADIUS=2.26;
const CARD_Y=1.50;
const UTILITY_Y=.78;
const UTILITY_Z=SEAT_Z-1.92;
const UTILITY_W=1.56;
const UTILITY_H=.156;
const UTILITY_TILT=-.20;
const UTILITY_IDS=['mute','graphics','comfort','exit'];

const SETTINGS_W=1.74;
const SETTINGS_H=1.22;
const SETTINGS_Y=1.54;
const SETTINGS_Z=SEAT_Z-1.88;
const SETTINGS_CW=2048;
const SETTINGS_CH=1440;

const SANS='"PingFang SC","HarmonyOS Sans SC","Noto Sans CJK SC","Microsoft YaHei",system-ui,-apple-system,sans-serif';
const SERIF='"Georgia","Songti SC","Noto Serif CJK SC",serif';
const MONO='"SF Mono","Consolas","Roboto Mono",ui-monospace,monospace';

const SETTINGS_ROWS=[
 {key:'renderScale',title:'渲染分辨率',hint:'双眼缩放倍率 · 直接影响 GPU 帧时',y:236,options:GRAPHICS_OPTIONS.renderScale.map(o=>({
  id:`gfx:renderScale:${o.value}`,value:o.value,label:o.label
 }))},
 {key:'fixedFoveation',title:'注视点渲染',hint:'降低外圈余光着色率 · 中心无损',y:434,options:GRAPHICS_OPTIONS.fixedFoveation.map(o=>({
  id:`gfx:fixedFoveation:${o.value}`,value:o.value,label:o.label
 }))},
 {key:'splatCutoff',title:'透明拖尾裁剪',hint:'收紧高斯半透明边缘 · 减少重绘',y:632,options:GRAPHICS_OPTIONS.splatCutoff.map(o=>({
  id:`gfx:splatCutoff:${Math.round(o.value*255)}`,value:o.value,label:o.label
 }))},
 {key:'msaa',title:'硬件抗锯齿',hint:'4× MSAA 边缘平滑 · 关闭可降负载',y:830,options:GRAPHICS_OPTIONS.msaa.map(o=>({
  id:`gfx:msaa:${o.value?1:0}`,value:o.value,label:o.value?'4× MSAA 开启':'关闭 MSAA'
 }))},
 {key:'stageOptics',title:'舞台光影融合',hint:'水面倒影与脚底融合 · 按需开关降载',y:1028,toggles:[
  {id:'gfx:toggle:waterReflection',key:'waterReflection',labelOn:'水面倒影 · 开',labelOff:'水面倒影 · 关'},
  {id:'gfx:toggle:actorFusion',key:'actorFusion',labelOn:'脚底融合 · 开',labelOff:'脚底融合 · 关'}
 ]}
];

function buildSettingsButtons(){
 const list=[];
 const presetW=226,presetGap=18,presetX0=944;
 GRAPHICS_PRESETS.forEach((p,i)=>{
  list.push({id:`gfx:preset:${p.id}`,kind:'preset',presetId:p.id,label:p.label,x:presetX0+i*(presetW+presetGap),y:82,w:presetW,h:84});
 });
 list.push({id:'gfx:close',kind:'close',label:'完成',x:1726,y:82,w:210,h:84});
 const trackX=616,trackW=1320,pad=10,pillH=92;
 for(const row of SETTINGS_ROWS){
  const items=row.options??row.toggles;
  const n=items.length,gap=10;
  const innerW=trackW-pad*2;
  const w=(innerW-gap*(n-1))/n;
  row.track={x:trackX,y:row.y+22,w:trackW,h:pillH+pad*2};
  items.forEach((opt,i)=>{
   if(row.toggles){
    list.push({id:opt.id,kind:'toggle',key:opt.key,labelOn:opt.labelOn,labelOff:opt.labelOff,x:trackX+pad+i*(w+gap),y:row.y+22+pad,w,h:pillH});
   }else{
    list.push({id:opt.id,kind:'option',key:row.key,value:opt.value,label:opt.label,x:trackX+pad+i*(w+gap),y:row.y+22+pad,w,h:pillH});
   }
  });
 }
 return list;
}
const SETTINGS_BUTTONS=buildSettingsButtons();

const PALETTES={
 'snow-sunrise-16k':['#0f1f36','#243f5e','#ecd0a3'],
 'snowfield-sunrise':['#171b30','#422e48','#f0be88'],
 'steppe-horizon':['#102327','#28443b','#e6cb97'],
 'panorama-meadow':['#1c1816','#4c3424','#f2b470'],
 'dunhuang-grotto':['#261512','#522d1e','#ecc481'],
 'basketball-arena':['#1a1714','#4a3420','#f3be72'],
 'cycles-alpine':['#0f2018','#264832','#e5d5a6'],
 'splat-stage':['#142116','#36522e','#e8d29c'],
 'cinema-dome':['#0a1d24','#174957','#cfe8f2'],
 'bistro-plaza':['#211410','#542d1b','#f2bf7c'],
 'royal-palace-3d':['#141e2e','#3b4d66','#edd2b4'],
 'mirrored-hall-3d':['#1c1814','#4d3e30','#f2dec0'],
 'sponza-courtyard':['#241610','#6b3822','#f4d498'],
 'xiata-valley':['#0e1f1c','#244b3c','#e0ecf2'],
 'celestial-pavilion':['#0d192e','#1f3657','#e6cfa0'],
 'prism-nova':['#151130','#342259','#b8d6ff'],
 'abyssal-aurora':['#071c26','#133d4a','#8ce8d5'],
 'cyber-observatory':['#0b1728','#1b3250','#8ec8ff'],
 'neon-arena':['#1c0f28','#42194c','#f5a1ce'],
 'yangshuo-karst':['#132229','#2a4742','#e6d8b4'],
 'xiata-ancient-path':['#10212b','#29483c','#e4d8ba'],
 'art-gallery':['#0a1018','#16283a','#9cd8e8'],
 'heidu-mountain':['#16151c','#373542','#d8cfc4'],
 'coastal-retreat':['#182026','#434f57','#e3d7c6'],
 'beachfront-cinema':['#121928','#363b52','#f0be88'],
 'madagascar-island':['#22191c','#59433d','#f4cca0'],
 'seychelles-beach':['#0d2a3d','#1f5f7a','#f0dfbc'],
 'minimalist-black':['#090a0d','#1c1e24','#d8d8de'],
};

function toStageLocalRay(ray,root){
 const c=Math.cos(root.yaw),s=Math.sin(root.yaw);
 const ox=ray.origin[0]-root.center[0],oy=ray.origin[1]-root.center[1],oz=ray.origin[2]-root.center[2];
 const [dx,dy,dz]=ray.direction;
 return {
  origin:[c*ox-s*oz,oy,s*ox+c*oz],
  direction:[c*dx-s*dz,dy,s*dx+c*dz]
 };
}

function toWorldPoint(root,[x,y,z]){
 const c=Math.cos(root.yaw),s=Math.sin(root.yaw);
 return [root.center[0]+c*x+s*z,root.center[1]+y,root.center[2]-s*x+c*z];
}

function intersectQuad(ray,center,normal,right,up,halfW,halfH){
 const denom=normal[0]*ray.direction[0]+normal[1]*ray.direction[1]+normal[2]*ray.direction[2];
 if(denom>-.08)return null;
 const dx=center[0]-ray.origin[0],dy=center[1]-ray.origin[1],dz=center[2]-ray.origin[2];
 const t=(normal[0]*dx+normal[1]*dy+normal[2]*dz)/denom;
 if(t<=.05||t>9)return null;
 const hx=ray.origin[0]+ray.direction[0]*t,hy=ray.origin[1]+ray.direction[1]*t,hz=ray.origin[2]+ray.direction[2]*t;
 const lx=hx-center[0],ly=hy-center[1],lz=hz-center[2];
 const u=lx*right[0]+ly*right[1]+lz*right[2];
 const v=lx*up[0]+ly*up[1]+lz*up[2];
 if(Math.abs(u)>halfW||Math.abs(v)>halfH)return null;
 return {t,u,v,local:[hx,hy,hz]};
}

export function hitCinema(ray,root,layout){
 if(!ray||!root||!layout)return null;
 const localRay=toStageLocalRay(ray,root);
 let best=null;
 if(layout.settingsOpen&&layout.settings){
  const s=layout.settings;
  const hit=intersectQuad(localRay,s.center,s.normal,s.right,s.up,s.halfW,s.halfH);
  if(hit){
   const px=(hit.u+s.halfW)/(2*s.halfW)*SETTINGS_CW;
   const py=(s.halfH-hit.v)/(2*s.halfH)*SETTINGS_CH;
   let btnId='gfx:backdrop';
   for(const btn of SETTINGS_BUTTONS){
    if(px>=btn.x&&px<=btn.x+btn.w&&py>=btn.y&&py<=btn.y+btn.h){btnId=btn.id;break;}
   }
   best={id:btnId,distance:hit.t,at:toWorldPoint(root,hit.local)};
  }
 }else{
  for(const card of layout.cards){
   const hit=intersectQuad(localRay,card.hitCenter,card.normal,card.right,card.up,card.halfW,card.halfH);
   if(hit&&(!best||hit.t<best.distance)){
    best={id:'show:'+card.showId,showId:card.showId,distance:hit.t,at:toWorldPoint(root,hit.local)};
   }
  }
 }
 const util=layout.utility;
 if(util){
  const hit=intersectQuad(localRay,util.center,util.normal,util.right,util.up,util.halfW,util.halfH);
  if(hit&&(!best||hit.t<best.distance)){
   const normX=(hit.u+util.halfW)/(2*util.halfW);
   const idx=Math.min(UTILITY_IDS.length-1,Math.max(0,Math.floor(normX*UTILITY_IDS.length)));
   best={id:UTILITY_IDS[idx],distance:hit.t,at:toWorldPoint(root,hit.local)};
  }
 }
 return best;
}

function drawTrackedText(c,text,x,y,spacing,maxW){
 if('letterSpacing' in c){
  c.save();
  c.letterSpacing=spacing+'px';
  if(maxW)c.fillText(text,x,y,maxW);
  else c.fillText(text,x,y);
  c.restore();
  return;
 }
 if(maxW)c.fillText(text,x,y,maxW);
 else c.fillText(text,x,y);
}

// Crisp geometric vector icons for the VisionOS-style floating glass utility bar.
function drawUtilityIcon(c,id,cx,cy,r,color,active){
 c.save();
 c.strokeStyle=color;
 c.fillStyle=color;
 c.lineWidth=4.6;
 c.lineCap='round';
 c.lineJoin='round';
 if(id==='mute'){
  // Speaker cone
  c.beginPath();
  c.moveTo(cx-r*.72,cy-r*.30);
  c.lineTo(cx-r*.34,cy-r*.30);
  c.lineTo(cx+r*.10,cy-r*.66);
  c.lineTo(cx+r*.10,cy+r*.66);
  c.lineTo(cx-r*.34,cy+r*.30);
  c.lineTo(cx-r*.72,cy+r*.30);
  c.closePath();
  c.stroke();
  if(active){
   // Muted cross
   c.beginPath();
   c.moveTo(cx+r*.34,cy-r*.32);c.lineTo(cx+r*.82,cy+r*.32);
   c.moveTo(cx+r*.82,cy-r*.32);c.lineTo(cx+r*.34,cy+r*.32);
   c.stroke();
  }else{
   // Two clean acoustic arcs
   c.beginPath();c.arc(cx+r*.18,cy,r*.38,-Math.PI*.36,Math.PI*.36);c.stroke();
   c.beginPath();c.arc(cx+r*.18,cy,r*.66,-Math.PI*.38,Math.PI*.38);c.stroke();
  }
 }else if(id==='graphics'){
  // Three precision horizontal sliders
  const ys=[cy-r*.50,cy,cy+r*.50];
  const knobs=[cx-r*.20,cx+r*.32,cx-r*.08];
  for(let i=0;i<3;i++){
   c.beginPath();c.moveTo(cx-r*.78,ys[i]);c.lineTo(cx+r*.78,ys[i]);c.stroke();
   c.beginPath();c.arc(knobs[i],ys[i],r*.17,0,Math.PI*2);c.fill();
  }
 }else if(id==='comfort'){
  // Four-point star / smooth motion glyph
  c.beginPath();
  c.moveTo(cx,cy-r*.78);
  c.quadraticCurveTo(cx+r*.12,cy-r*.12,cx+r*.78,cy);
  c.quadraticCurveTo(cx+r*.12,cy+r*.12,cx,cy+r*.78);
  c.quadraticCurveTo(cx-r*.12,cy+r*.12,cx-r*.78,cy);
  c.quadraticCurveTo(cx-r*.12,cy-r*.12,cx,cy-r*.78);
  c.closePath();
  if(active)c.fill();else c.stroke();
 }else if(id==='exit'){
  // Minimal portal doorway + outward arrow
  c.beginPath();
  c.moveTo(cx+r*.12,cy-r*.70);
  c.lineTo(cx-r*.62,cy-r*.70);
  c.lineTo(cx-r*.62,cy+r*.70);
  c.lineTo(cx+r*.12,cy+r*.70);
  c.stroke();
  c.beginPath();
  c.moveTo(cx-r*.14,cy);c.lineTo(cx+r*.76,cy);
  c.moveTo(cx+r*.42,cy-r*.34);c.lineTo(cx+r*.76,cy);c.lineTo(cx+r*.42,cy+r*.34);
  c.stroke();
 }
 c.restore();
}

// High-resolution 1024x1365 museum-grade film poster (100% opaque canvas; SDF handles outer AA corners)
function paintPosterCanvas(canvas,show,index,coverImage){
 const w=canvas.width,h=canvas.height;
 const c=canvas.getContext('2d');
 const [topCol,midCol,accent]=PALETTES[show.stageId]||['#101d32','#243957','#ecd2a5'];

 // Opaque obsidian-tinted base prevents any transparent-black mipmap bleed
 c.fillStyle='#090d17';
 c.fillRect(0,0,w,h);

 const bg=c.createLinearGradient(0,0,0,h);
 bg.addColorStop(0,topCol);
 bg.addColorStop(.58,midCol);
 bg.addColorStop(1,'#070a12');
 c.fillStyle=bg;
 c.fillRect(0,0,w,h);

 if(coverImage&&coverImage.naturalWidth>0&&coverImage.naturalHeight>0){
  const iw=coverImage.naturalWidth,ih=coverImage.naturalHeight;
  const scale=Math.max(w/iw,h/ih);
  const dw=iw*scale,dh=ih*scale;
  c.save();
  c.imageSmoothingEnabled=true;
  c.imageSmoothingQuality='high';
  c.drawImage(coverImage,(w-dw)*.5,(h-dh)*.38,dw,dh);
  c.restore();
 }else{
  const glow=c.createRadialGradient(w*.5,h*.36,24,w*.5,h*.36,w*.56);
  glow.addColorStop(0,accent+'48');
  glow.addColorStop(.55,midCol+'28');
  glow.addColorStop(1,'transparent');
  c.fillStyle=glow;
  c.fillRect(0,0,w,h);
 }

 // Gentle upper vignette so editorial index & badge read effortlessly without boxy containers
 const topGrad=c.createLinearGradient(0,0,0,h*.22);
 topGrad.addColorStop(0,'rgba(7,11,20,0.68)');
 topGrad.addColorStop(.55,'rgba(7,11,20,0.22)');
 topGrad.addColorStop(1,'rgba(7,11,20,0)');
 c.fillStyle=topGrad;
 c.fillRect(0,0,w,h*.22);

 // Silky, wide cinematic bottom scrim — artwork stays clean and luminous through 65% of the frame
 const botGrad=c.createLinearGradient(0,h*.46,0,h);
 botGrad.addColorStop(0,'rgba(7,10,18,0)');
 botGrad.addColorStop(.36,'rgba(7,10,18,0.44)');
 botGrad.addColorStop(.68,'rgba(7,10,18,0.88)');
 botGrad.addColorStop(1,'rgba(6,9,16,0.97)');
 c.fillStyle=botGrad;
 c.fillRect(0,h*.46,w,h*.54);

 // Subtle inner matte frame line for quiet luxury
 c.strokeStyle='rgba(255,250,240,0.10)';
 c.lineWidth=2;
 c.beginPath();c.roundRect(24,24,w-48,h-48,46);c.stroke();

 // Top-left minimal editorial numeral (borderless, crisp tabular serif)
 const num=String(index+1).padStart(2,'0');
 c.textAlign='left';c.textBaseline='top';
 c.fillStyle='rgba(248,230,194,0.95)';
 c.font=`600 44px ${SERIF}`;
 drawTrackedText(c,num,62,54,4);
 // Tiny hairline under numeral
 c.fillStyle='rgba(246,225,186,0.52)';
 c.fillRect(62,110,44,3);

 // Top-right refined minimal badge (frosted glass capsule only on default premiere, whisper tag otherwise)
 if(show.isDefault){
  const tag='首映推荐';
  c.font=`600 30px ${SANS}`;
  const tw=c.measureText(tag).width+56;
  c.fillStyle='rgba(242,214,162,0.94)';
  c.beginPath();c.roundRect(w-60-tw,50,tw,58,29);c.fill();
  c.fillStyle='#16120c';
  c.textAlign='center';c.textBaseline='middle';
  drawTrackedText(c,tag,w-60-tw*.5,80,3);
 }else if(show.stageName){
  c.textAlign='right';c.textBaseline='top';
  c.fillStyle='rgba(238,242,250,0.84)';
  c.font=`500 30px ${SANS}`;
  drawTrackedText(c,show.stageName,w-62,60,2,360);
 }

 // Editorial bottom title lockup (clean hierarchy, generous breathing room, zero heavy stroke pills)
 c.textAlign='left';c.textBaseline='alphabetic';
 const sub=(show.subtitle||'LUMINA').toUpperCase();
 c.fillStyle='rgba(242,216,168,0.92)';
 c.font=`600 28px ${SERIF}`;
 drawTrackedText(c,sub,62,h-204,5.5,w-124);

 // Crisp luminous Chinese title (weight 600, gentle shadow, never heavy blob)
 c.save();
 c.shadowColor='rgba(4,7,14,0.75)';
 c.shadowBlur=14;
 c.shadowOffsetY=4;
 c.fillStyle='#faf7f0';
 c.font=`600 88px ${SANS}`;
 drawTrackedText(c,show.title||show.id,58,h-104,2,w-116);
 c.restore();

 // Subtle whisper micro-cue at very bottom (brightens cleanly in shader when hovered)
 c.fillStyle='rgba(238,224,196,0.80)';
 c.font=`400 32px ${SANS}`;
 drawTrackedText(c,'进入候场  ·  响指启幕',62,h-48,2.5,w-180);
 // Minimal forward chevron on bottom-right
 c.save();
 c.strokeStyle='rgba(244,216,164,0.86)';
 c.lineWidth=4;c.lineCap='round';c.lineJoin='round';
 c.beginPath();c.moveTo(w-86,h-70);c.lineTo(w-66,h-56);c.lineTo(w-86,h-42);c.stroke();
 c.restore();
}

// High-resolution 2048x320 truly borderless floating typography (premultiplied alpha -> zero dark rectangle & zero mipmap halo!)
function paintMarquee(canvas,{loadingTitle,progress,focusTitle,focusKind}){
 const w=canvas.width,h=canvas.height;
 const c=canvas.getContext('2d');
 c.clearRect(0,0,w,h);

 c.textAlign='center';c.textBaseline='middle';

 if(loadingTitle){
  c.fillStyle='#eccf98';
  c.font=`500 32px ${SERIF}`;
  drawTrackedText(c,'LUMINA  ·  PREPARING STAGE',w*.5,78,8);
  c.fillStyle='#faf7f0';
  c.font=`600 76px ${SANS}`;
  const pct=progress?.stage==='download'&&progress.total>0
   ?'  '+Math.min(100,Math.floor(100*progress.completed/progress.total))+'%':'';
  drawTrackedText(c,`正在载入《${loadingTitle}》${pct}`,w*.5,180,3,w-160);
  return;
 }

 // Whisper tracked brand eyebrow + delicate gold hairlines flanking it
 c.fillStyle='rgba(238,210,158,0.88)';
 c.font=`500 30px ${SERIF}`;
 drawTrackedText(c,'LUMINA  ·  XR CINEMA',w*.5,60,10);
 c.fillStyle='rgba(238,210,158,0.34)';
 c.fillRect(w*.5-410,59,115,2);
 c.fillRect(w*.5+295,59,115,2);

 // Crisp museum-grade main title floating directly in space
 c.save();
 c.shadowColor='rgba(4,8,18,0.65)';
 c.shadowBlur=18;
 c.fillStyle=focusTitle?(focusKind==='exit'?'#ffbec8':'#fff3d6'):'#faf7f0';
 c.font=`600 88px ${SANS}`;
 drawTrackedText(c,focusTitle||'星穹影院',w*.5,160,focusTitle?4:18,w-160);
 c.restore();

 // Soft whisper guide line
 c.fillStyle=focusTitle?(focusKind==='exit'?'rgba(255,216,224,0.92)':'rgba(244,220,172,0.92)'):'rgba(202,216,236,0.82)';
 c.font=`400 34px ${SANS}`;
 const sub=focusKind==='show'
  ?'捏合或扣动扳机进入候场'
  :focusKind==='exit'
  ?'点击退出全屏星穹影院'
  :focusKind==='util'
  ?'点击切换设置'
  :'指向海报选定剧目  ·  进入后打响指启幕';
 drawTrackedText(c,sub,w*.5,256,3,w-160);
}

// High-resolution 2048x224 VisionOS frosted glass utility dock with crisp vector icons
function paintUtility(canvas,{focus,muted,reduced,settingsOpen}){
 const w=canvas.width,h=canvas.height;
 const c=canvas.getContext('2d');
 // Opaque obsidian glass base (outer pill clipped cleanly by shader SDF)
 const bg=c.createLinearGradient(0,0,0,h);
 bg.addColorStop(0,'#162034');
 bg.addColorStop(.5,'#101828');
 bg.addColorStop(1,'#0b111e');
 c.fillStyle=bg;
 c.fillRect(0,0,w,h);

 // Subtle VisionOS top-edge glass sheen
 const sheen=c.createLinearGradient(0,0,0,h*.45);
 sheen.addColorStop(0,'rgba(255,255,255,0.09)');
 sheen.addColorStop(1,'rgba(255,255,255,0)');
 c.fillStyle=sheen;
 c.fillRect(0,0,w,h*.45);

 const items=[
  {id:'mute',label:muted?'已静音':'声音',active:muted},
  {id:'graphics',label:settingsOpen?'完成配置':'画面配置',active:settingsOpen},
  {id:'comfort',label:reduced?'低运动':'标准动效',active:reduced},
  {id:'exit',label:'退出影院',active:false}
 ];
 const cellW=w/items.length;
 c.textAlign='left';c.textBaseline='middle';
 for(let i=0;i<items.length;i++){
  const item=items[i];
  const focused=focus===item.id;
  const active=item.active;
  const x0=i*cellW;

  if(i>0){
   c.fillStyle='rgba(255,255,255,0.10)';
   c.fillRect(x0-1,54,2,h-108);
  }

  if(focused||active){
   const padX=22,padY=24;
   const rw=cellW-padX*2,rh=h-padY*2;
   if(focused){
    c.fillStyle=item.id==='exit'?'rgba(218,74,94,0.92)':'rgba(240,214,166,0.94)';
    c.strokeStyle=item.id==='exit'?'rgba(255,208,216,0.85)':'rgba(255,248,232,0.85)';
    c.lineWidth=2.5;
   }else{
    c.fillStyle='rgba(240,214,166,0.16)';
    c.strokeStyle='rgba(240,214,166,0.48)';
    c.lineWidth=2;
   }
   c.beginPath();c.roundRect(x0+padX,padY,rw,rh,rh*.5);c.fill();c.stroke();
  }

  const fg=focused
   ?(item.id==='exit'?'#ffffff':'#15120d')
   :(active?'#f6dfb0':(item.id==='exit'?'#f7b4be':'#e8eef8'));

  c.font=`500 44px ${SANS}`;
  const textW=c.measureText(item.label).width;
  const iconR=22,gap=18;
  const totalW=iconR*2+gap+textW;
  const startX=x0+(cellW-totalW)*.5;
  drawUtilityIcon(c,item.id,startX+iconR,h*.5,iconR,fg,active);
  c.fillStyle=fg;
  drawTrackedText(c,item.label,startX+iconR*2+gap,h*.5+2,2,cellW-110);
 }
}

// High-resolution 2048x1440 VisionOS / AAA Game-Grade Floating Glass Graphics Settings Sheet
function paintSettingsPanel(canvas,{focus,graphics,status,deferred}){
 const w=canvas.width,h=canvas.height;
 const c=canvas.getContext('2d');
 const cfg=graphics||GRAPHICS_DEFAULTS;
 const activePreset=matchGraphicsPreset(cfg);

 // 100% opaque frosted obsidian glass canvas (SDF clips rounded exterior with razor-sharp fwidth AA)
 const bg=c.createLinearGradient(0,0,0,h);
 bg.addColorStop(0,'#121b2d');
 bg.addColorStop(.5,'#0d1423');
 bg.addColorStop(1,'#090e19');
 c.fillStyle=bg;
 c.fillRect(0,0,w,h);

 // Subtle top skylight specular wash
 const topGlow=c.createRadialGradient(w*.5,-60,80,w*.5,-60,w*.62);
 topGlow.addColorStop(0,'rgba(242,216,168,0.13)');
 topGlow.addColorStop(.55,'rgba(120,160,220,0.05)');
 topGlow.addColorStop(1,'rgba(12,18,32,0)');
 c.fillStyle=topGlow;
 c.fillRect(0,0,w,420);

 // Header lockup
 c.textAlign='left';c.textBaseline='middle';
 c.fillStyle='rgba(232,204,152,0.82)';
 c.font=`500 24px ${SERIF}`;
 drawTrackedText(c,'LUMINA  ·  DISPLAY & PERFORMANCE',96,76,6);
 c.fillStyle='#faf7f0';
 c.font=`600 62px ${SANS}`;
 drawTrackedText(c,'画面配置',96,142,3);

 // Hairline divider
 c.fillStyle='rgba(255,255,255,0.10)';
 c.fillRect(92,222,w-184,2);

 // Row labels + recessed VisionOS segmented control tracks
 for(let r=0;r<SETTINGS_ROWS.length;r++){
  const row=SETTINGS_ROWS[r];
  if(r>0){
   c.fillStyle='rgba(255,255,255,0.06)';
   c.fillRect(96,row.y-18,w-192,1.5);
  }
  c.textAlign='left';c.textBaseline='alphabetic';
  c.fillStyle='#f4f6fa';
  c.font=`500 42px ${SANS}`;
  drawTrackedText(c,row.title,96,row.y+72,2);
  c.fillStyle='#8c9eb8';
  c.font=`400 26px ${SANS}`;
  drawTrackedText(c,row.hint,96,row.y+118,1,490);

  // Recessed dark glass segmented track
  const tr=row.track;
  c.fillStyle='rgba(5,9,17,0.78)';
  c.strokeStyle='rgba(255,255,255,0.09)';
  c.lineWidth=2;
  c.beginPath();c.roundRect(tr.x,tr.y,tr.w,tr.h,28);c.fill();c.stroke();
 }

 // Interactive buttons (presets, close, segmented options, toggles)
 c.textAlign='center';c.textBaseline='middle';
 for(const btn of SETTINGS_BUTTONS){
  const focused=focus===btn.id;
  let selected=false;
  let label=btn.label;
  if(btn.kind==='preset')selected=activePreset===btn.presetId;
  else if(btn.kind==='toggle'){
   selected=!!cfg[btn.key];
   label=selected?btn.labelOn:btn.labelOff;
  }else if(btn.kind==='option'){
   const cur=cfg[btn.key];
   selected=typeof cur==='boolean'?cur===btn.value:Math.abs(Number(cur)-Number(btn.value))<1e-4;
  }

  if(btn.kind==='close'){
   c.fillStyle=focused?'#f2d6a0':'rgba(255,255,255,0.09)';
   c.strokeStyle=focused?'#fff9ec':'rgba(255,255,255,0.24)';
   c.lineWidth=2.5;
   c.beginPath();c.roundRect(btn.x,btn.y,btn.w,btn.h,42);c.fill();c.stroke();
   c.fillStyle=focused?'#15120d':'#f4f6fa';
   c.font=`500 36px ${SANS}`;
   drawTrackedText(c,btn.label,btn.x+btn.w*.5,btn.y+btn.h*.5+1,3);
  }else if(btn.kind==='preset'){
   c.fillStyle=focused?'#f2d6a0':(selected?'rgba(240,214,166,0.20)':'rgba(255,255,255,0.05)');
   c.strokeStyle=focused?'#fff9ec':(selected?'rgba(240,214,166,0.78)':'rgba(255,255,255,0.14)');
   c.lineWidth=focused||selected?2.5:2;
   c.beginPath();c.roundRect(btn.x,btn.y,btn.w,btn.h,42);c.fill();c.stroke();
   c.fillStyle=focused?'#15120d':(selected?'#fff3d6':'#c8d4e6');
   c.font=`500 34px ${SANS}`;
   drawTrackedText(c,btn.label,btn.x+btn.w*.5,btn.y+btn.h*.5+1,1.5,btn.w-24);
  }else{
   // Segmented option pill inside the dark glass track
   if(focused||selected){
    c.fillStyle=focused?'#f2d6a0':'rgba(240,214,166,0.22)';
    c.strokeStyle=focused?'#fff9ec':'rgba(240,214,166,0.72)';
    c.lineWidth=2.5;
    c.beginPath();c.roundRect(btn.x,btn.y,btn.w,btn.h,22);c.fill();c.stroke();
   }
   c.fillStyle=focused?'#15120d':(selected?'#fff5dc':'#b4c3d8');
   const sz=btn.w<260?34:36;
   c.font=`${focused||selected?600:400} ${sz}px ${SANS}`;
   drawTrackedText(c,label,btn.x+btn.w*.5,btn.y+btn.h*.5+1,1,btn.w-24);
  }
 }

 // Minimalist live telemetry footer bar
 c.fillStyle='rgba(255,255,255,0.04)';
 c.strokeStyle='rgba(255,255,255,0.08)';
 c.lineWidth=2;
 c.beginPath();c.roundRect(96,1254,w-192,102,28);c.fill();c.stroke();

 const eyeText=status?.eyeWidth>0&&status?.eyeHeight>0?`单眼 ${status.eyeWidth}×${status.eyeHeight}`:`倍率 ${Math.round(cfg.renderScale*100)}%`;
 const msaaText=(status?.active?status.antialias:cfg.msaa)?'4× MSAA':'无 MSAA';
 const fovVal=status?.active&&Number.isFinite(status.fixedFoveation)?status.fixedFoveation:cfg.fixedFoveation;
 const liveDotCol=deferred?'#f5be6b':(status?.active?'#6de3b8':'#88b8f5');
 const modeNote=deferred?'已保存 · 分辨率/MSAA 下次进入生效':(status?.active?'实时生效 · 已自动保存':'桌面预览 · 已自动保存');
 const footer=`${modeNote}    ·    ${eyeText}    ·    ${msaaText}    ·    Foveation ${fovVal.toFixed(2)}    ·    裁剪 ${formatCutoffLabel(cfg.splatCutoff)}`;

 c.font=`400 32px ${SANS}`;
 const fw=Math.min(w-290,c.measureText(footer).width);
 const dotX=w*.5-fw*.5-26;
 c.fillStyle=liveDotCol;
 c.beginPath();c.arc(dotX,1305,8,0,Math.PI*2);c.fill();
 c.textAlign='center';c.textBaseline='middle';
 c.fillStyle=deferred?'#ffd99b':'#c8d6ea';
 c.fillText(footer,w*.5+12,1306,w-290);
}

export function buildCinemaHall({back,uniforms},config={}){
 const shows=Array.isArray(config.cinemaShows)&&config.cinemaShows.length
  ?config.cinemaShows
  :[{id:'snow-sunrise-16k',title:'雪原日出',subtitle:'SNOW SUNRISE',stageId:'snow-sunrise-16k',stageName:'雪原日出',isDefault:true}];
 let cancelled=false;

 // 1. Serene velvet night-sky observatory dome (no harsh primitives or visual clutter)
 const domeMat=new T.ShaderMaterial({
  uniforms:{clock:uniforms.clock,gain:uniforms.gain},
  side:T.BackSide,depthWrite:false,transparent:false,toneMapped:false,
  vertexShader:`
   varying vec3 vDir;
   void main(){
    vDir=normalize(position);
    gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);
   }`,
  fragmentShader:`
   varying vec3 vDir;
   uniform float clock,gain;
   float hash21(vec2 p){
    p=fract(p*vec2(123.34,456.21));
    p+=dot(p,p+45.32);
    return fract(p.x*p.y);
   }
   float dither(vec2 p){return fract(52.982*fract(dot(p,vec2(.06711,.00584))))-.5;}
   void main(){
    vec3 d=normalize(vDir);
    float y=clamp(d.y,0.,1.);
    vec3 zenith=vec3(.0008,.0016,.0046);
    vec3 mid=vec3(.0024,.0044,.0112);
    vec3 horizon=vec3(.0072,.0098,.0188);
    vec3 col=mix(horizon,mid,smoothstep(0.,.30,y));
    col=mix(col,zenith,smoothstep(.24,.84,y));
    // Soft warm atmospheric glow behind the curved film gallery
    float screenGlow=pow(max(0.,-d.z),2.6)*exp(-pow((d.y-.10)*3.6,2.));
    col+=vec3(.042,.028,.014)*screenGlow;
    float az=atan(d.x,-d.z);
    float veil=sin(az*1.6+d.y*2.4+clock*.04)*cos(az*1.1-d.y*1.9);
    float band=exp(-pow((d.y-.50-.07*sin(az*1.4))*5.0,2.));
    col+=mix(vec3(.004,.010,.024),vec3(.014,.009,.020),.5+.5*veil)*band;
    // Delicate pinpoint stars, softly masked behind the front UI zone so text stays pristine
    float uiMask=1.-.88*exp(-pow(az*2.6,2.))*exp(-pow((y-.24)*4.2,2.));
    if(y>.14){
     vec2 suv=vec2(az*96.,asin(y)*96.);
     vec2 cell=floor(suv);
     vec2 f=fract(suv)-.5;
     float r=hash21(cell);
     if(r>.952){
      vec2 off=(vec2(hash21(cell+11.3),hash21(cell+27.7))-.5)*.46;
      float dist=length(f-off);
      float star=exp(-dist*dist*290.)*smoothstep(.14,.38,y)*uiMask;
      float twinkle=.80+.20*sin(clock*(.8+r*1.6)+r*60.);
      vec3 starCol=mix(vec3(.72,.84,1.),vec3(1.,.90,.72),fract(r*31.7));
      col+=starCol*star*twinkle*.62;
     }
    }
    col+=dither(gl_FragCoord.xy)/255.;
    gl_FragColor=vec4(col*gain,1.);
    #include <colorspace_fragment>
   }`
 });
 const dome=new T.Mesh(new T.SphereGeometry(18,48,28),domeMat);
 dome.position.set(0,1.2,SEAT_Z);
 back.add(dome);

 // 2. Seamless obsidian mirror-stone floor with gentle gallery reflection pool (no crude stripes or blocky pillars!)
 const focusAngleUniform={value:0};
 const focusStrengthUniform={value:0};
 const floorMat=new T.ShaderMaterial({
  uniforms:{clock:uniforms.clock,gain:uniforms.gain,uFocusAngle:focusAngleUniform,uFocusStrength:focusStrengthUniform},
  depthWrite:true,transparent:false,toneMapped:false,
  vertexShader:`
   varying vec3 vPos;
   void main(){
    vPos=position;
    gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);
   }`,
  fragmentShader:`
   varying vec3 vPos;
   uniform float clock,gain,uFocusAngle,uFocusStrength;
   float dither(vec2 p){return fract(52.982*fract(dot(p,vec2(.06711,.00584))))-.5;}
   void main(){
    vec2 q=vec2(vPos.x,-vPos.y);
    vec2 fromSeat=q-vec2(0.,${SEAT_Z.toFixed(2)});
    float rSeat=length(fromSeat);
    float angle=atan(fromSeat.x,-fromSeat.y);
    // Quiet honed black basalt with delicate organic sheen
    float vein=sin(q.x*1.2+sin(q.y*1.0)*.7)*cos(q.y*1.1-q.x*.6);
    vec3 col=vec3(.0016,.0024,.0048)+vec3(.0006,.0009,.0016)*(.5+.5*vein);
    // Broad luminous reflection pool beneath the curved poster gallery
    float forwardMask=1.-smoothstep(-.35,.45,fromSeat.y/max(rSeat,.001));
    float arcPool=exp(-pow((rSeat-${ARC_RADIUS.toFixed(2)})*.95,2.))*forwardMask;
    col+=vec3(.034,.024,.014)*arcPool;
    // Whisper-soft ambient halo right beneath the viewer's feet for spatial grounding
    float seatPool=exp(-rSeat*rSeat*.28);
    col+=vec3(.006,.008,.014)*seatPool;
    // Dynamic warm reflection gliding beneath whichever poster is hovered
    float focusSpot=exp(-pow((angle-uFocusAngle)*3.0,2.))*exp(-pow((rSeat-${ARC_RADIUS.toFixed(2)})*1.10,2.))*uFocusStrength;
    col+=vec3(.13,.088,.038)*focusSpot;
    // Seamless horizon blend
    float fade=1.-smoothstep(5.5,13.5,rSeat);
    col=mix(vec3(.0042,.0058,.0112),col,fade);
    col+=dither(gl_FragCoord.xy)/255.;
    gl_FragColor=vec4(col*gain,1.);
    #include <colorspace_fragment>
   }`
 });
 const floor=new T.Mesh(new T.CircleGeometry(14,72),floorMat);
 floor.rotation.x=-Math.PI*.5;
 floor.position.y=0;
 back.add(floor);

 // 3. Subtle floating ambient golden dust motes (gentle stereo depth)
 const moteCount=44;
 const motePos=new Float32Array(moteCount*3);
 const moteSeed=new Float32Array(moteCount);
 for(let i=0;i<moteCount;i++){
  const a=((i/moteCount)-.5)*2.8+Math.sin(i*7.3)*.2;
  const r=2.0+((i*37)%100)/100*3.8;
  motePos[3*i]=r*Math.sin(a);
  motePos[3*i+1]=.85+((i*53)%100)/100*3.0;
  motePos[3*i+2]=SEAT_Z-r*Math.cos(a);
  moteSeed[i]=(i*19.7)%6.283;
 }
 const moteGeo=new T.BufferGeometry();
 moteGeo.setAttribute('position',new T.BufferAttribute(motePos,3));
 moteGeo.setAttribute('aSeed',new T.BufferAttribute(moteSeed,1));
 const moteMat=new T.ShaderMaterial({
  uniforms:{clock:uniforms.clock,gain:uniforms.gain},
  transparent:true,depthWrite:false,blending:T.AdditiveBlending,toneMapped:false,
  vertexShader:`
   attribute float aSeed;
   uniform float clock;
   varying float vAlpha;
   void main(){
    vec3 p=position;
    p.y+=sin(clock*.32+aSeed)*.12;
    p.x+=cos(clock*.22+aSeed*1.3)*.07;
    vec4 mv=modelViewMatrix*vec4(p,1.);
    gl_Position=projectionMatrix*mv;
    gl_PointSize=clamp(22./max(-mv.z,1.),3.,10.);
    vAlpha=.26+.28*sin(clock*.85+aSeed*2.);
   }`,
  fragmentShader:`
   varying float vAlpha;
   uniform float gain;
   void main(){
    vec2 p=gl_PointCoord-.5;
    float d=dot(p,p);
    float glow=exp(-d*24.)*vAlpha*gain;
    gl_FragColor=vec4(vec3(.96,.82,.54)*glow,glow);
    #include <colorspace_fragment>
   }`
 });
 const motes=new T.Points(moteGeo,moteMat);
 back.add(motes);

 // 4. Borderless High-Res Floating Masthead (2048x320 + -0.75 mipmap LOD bias for razor-sharp VR text)
 const n=shows.length;
 const maxArc=n<=5?1.18:1.72;
 const step=Math.min(.385,maxArc/Math.max(1,n-1||1));
 const cardW=Math.min(.75,Math.max(.42,ARC_RADIUS*step*.84));
 const cardH=cardW*1.333;

 const marqueeCanvas=document.createElement('canvas');
 marqueeCanvas.width=2048;marqueeCanvas.height=320;
 paintMarquee(marqueeCanvas,{loadingTitle:'',progress:null,focusTitle:'',focusKind:null});
 const marqueeTex=new T.CanvasTexture(marqueeCanvas);
 marqueeTex.colorSpace=T.SRGBColorSpace;
 marqueeTex.premultiplyAlpha=true;
 marqueeTex.minFilter=T.LinearMipmapLinearFilter;
 marqueeTex.magFilter=T.LinearFilter;
 marqueeTex.anisotropy=8;
 const marqueeDimUniform={value:1};
 const marqueeMat=new T.ShaderMaterial({
  uniforms:{uMap:{value:marqueeTex},uGain:uniforms.gain,uDim:marqueeDimUniform},
  transparent:true,premultipliedAlpha:true,depthWrite:false,toneMapped:false,
  vertexShader:`varying vec2 vUv;void main(){vUv=uv;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}`,
  fragmentShader:`
   varying vec2 vUv;
   uniform sampler2D uMap;
   uniform float uGain,uDim;
   void main(){
    vec4 t=texture2D(uMap,vUv,-0.75);
    gl_FragColor=vec4(t.rgb*uGain*uDim,t.a*uDim);
    #include <colorspace_fragment>
   }`
 });
 const marqueeMesh=new T.Mesh(new T.PlaneGeometry(2.24,.35),marqueeMat);
 marqueeMesh.position.set(0,CARD_Y+cardH*.5+.26,SEAT_Z-ARC_RADIUS-.02);
 marqueeMesh.renderOrder=22;
 back.add(marqueeMesh);

 // 5. Museum-Grade Curved Film Posters (1024x1365 + -0.75 LOD bias + Hairline Glass Specular Rim)
 const cardGeom=new T.PlaneGeometry(cardW,cardH);
 const haloGeom=new T.PlaneGeometry(cardW*1.28,cardH*1.22);
 const cardEntries=[];
 const layoutCards=[];
 for(let i=0;i<n;i++){
  const show=shows[i];
  const theta=(i-(n-1)*.5)*step;
  const sinT=Math.sin(theta),cosT=Math.cos(theta);
  const baseX=ARC_RADIUS*sinT,baseZ=SEAT_Z-ARC_RADIUS*cosT;
  const normal=[-sinT,0,cosT];
  const right=[cosT,0,sinT];
  const up=[0,1,0];

  const canvas=document.createElement('canvas');
  canvas.width=1024;canvas.height=1365;
  paintPosterCanvas(canvas,show,i,null);
  const tex=new T.CanvasTexture(canvas);
  tex.colorSpace=T.SRGBColorSpace;
  tex.minFilter=T.LinearMipmapLinearFilter;
  tex.magFilter=T.LinearFilter;
  tex.anisotropy=8;

  if(show.cover){
   const img=new Image();
   img.decoding='async';
   img.onload=()=>{
    if(cancelled)return;
    paintPosterCanvas(canvas,show,i,img);
    tex.needsUpdate=true;
   };
   img.src=show.cover;
  }

  // Soft 3D radial aura halo behind each poster
  const haloUniforms={uHover:{value:0},uLoading:{value:0},uClock:uniforms.clock,uGain:uniforms.gain};
  const haloMat=new T.ShaderMaterial({
   uniforms:haloUniforms,
   transparent:true,depthWrite:false,blending:T.AdditiveBlending,toneMapped:false,
   vertexShader:`varying vec2 vUv;void main(){vUv=uv;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}`,
   fragmentShader:`
    varying vec2 vUv;
    uniform float uHover,uLoading,uClock,uGain;
    void main(){
     vec2 p=(vUv-.5)*2.;
     float r=length(p*vec2(1.,1.06));
     float falloff=exp(-r*r*3.5)*(1.-smoothstep(.76,1.0,r));
     float pulse=.68+.32*sin(uClock*4.8);
     float strength=.05+uHover*.52+uLoading*.48*pulse;
     vec3 col=mix(vec3(.32,.36,.46),vec3(1.,.82,.48),max(uHover,uLoading));
     gl_FragColor=vec4(col*falloff*strength*uGain,falloff*strength);
     #include <colorspace_fragment>
    }`
  });
  const haloMesh=new T.Mesh(haloGeom,haloMat);
  haloMesh.position.set(baseX-normal[0]*.04,CARD_Y,baseZ-normal[2]*.04);
  haloMesh.rotation.y=-theta;
  haloMesh.renderOrder=6+i;
  back.add(haloMesh);

  const cardUniforms={
   uMap:{value:tex},
   uHover:{value:0},
   uLoading:{value:0},
   uDim:{value:1},
   uClock:uniforms.clock,
   uGain:uniforms.gain
  };
  const mat=new T.ShaderMaterial({
   uniforms:cardUniforms,
   transparent:true,depthWrite:false,toneMapped:false,
   vertexShader:`
    varying vec2 vUv;
    void main(){vUv=uv;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}`,
   fragmentShader:`
    varying vec2 vUv;
    uniform sampler2D uMap;
    uniform float uHover,uLoading,uDim,uClock,uGain;
    float roundBox(vec2 p,vec2 b,float r){
     vec2 q=abs(p)-b+r;
     return length(max(q,0.))+min(max(q.x,q.y),0.)-r;
    }
    void main(){
     vec2 p=(vUv-.5)*vec2(1.,1.333);
     float d=roundBox(p,vec2(.490,.655),.050);
     float aa=max(fwidth(d),.0024);
     float mask=1.-smoothstep(-aa,aa,d);
     // Negative mipmap bias keeps Chinese typography razor-sharp in VR
     vec4 texel=texture2D(uMap,vUv,-0.75);
     vec3 col=texel.rgb;
     // Subtle glass specular highlight along top-left edge
     float topSpec=smoothstep(.65,1.,vUv.y)*smoothstep(-.018,0.,d)*mask*.14;
     // Gentle warm lift & diagonal silk sheen on hover
     float sheen=exp(-pow(((vUv.x*.85+vUv.y*.55)-fract(uClock*.28))*5.2,2.))*uHover*.12;
     col=col*(1.+.10*uHover)+vec3(1.,.95,.84)*(sheen+topSpec);
     // Delicate hairline rim (razor-thin instead of thick cartoon outline)
     float hl=max(uHover,uLoading);
     float borderW=mix(.0045,.0095,hl);
     float border=smoothstep(-borderW-aa,-borderW+aa,d)*(1.-smoothstep(-aa,aa,d));
     float pulse=.65+.35*sin(uClock*5.0);
     float rimAlpha=mix(.24,mix(.88,.62+.38*pulse,uLoading),hl);
     vec3 rimCol=mix(vec3(.78,.82,.90),vec3(1.,.88,.60),hl);
     col=mix(col,rimCol,border*rimAlpha);
     col*=uDim*uGain;
     gl_FragColor=vec4(col,mask);
     #include <colorspace_fragment>
    }`
  });
  const mesh=new T.Mesh(cardGeom,mat);
  mesh.position.set(baseX,CARD_Y,baseZ);
  mesh.rotation.y=-theta;
  mesh.renderOrder=12+i;
  back.add(mesh);

  const hitCenter=[baseX,CARD_Y,baseZ];
  const layoutCard={showId:show.id,hitCenter,normal,right,up,halfW:cardW*.5,halfH:cardH*.5};
  layoutCards.push(layoutCard);
  cardEntries.push({
   show,theta,mesh,haloMesh,uniforms:cardUniforms,haloUniforms,
   base:[baseX,CARD_Y,baseZ],normal,hover:0,layoutCard
  });
 }

 // 6. VisionOS Frosted Glass Utility Dock (2048x224 + -0.75 LOD bias + Hairline Specular Bevel)
 const utilCanvas=document.createElement('canvas');
 utilCanvas.width=2048;utilCanvas.height=224;
 paintUtility(utilCanvas,{focus:null,muted:false,reduced:false,settingsOpen:false});
 const utilTex=new T.CanvasTexture(utilCanvas);
 utilTex.colorSpace=T.SRGBColorSpace;
 utilTex.minFilter=T.LinearMipmapLinearFilter;
 utilTex.magFilter=T.LinearFilter;
 utilTex.anisotropy=8;
 const utilFocusUniform={value:0};
 const utilExitUniform={value:0};
 const utilMat=new T.ShaderMaterial({
  uniforms:{uMap:{value:utilTex},uGain:uniforms.gain,uFocused:utilFocusUniform,uExit:utilExitUniform},
  transparent:true,depthWrite:false,toneMapped:false,
  vertexShader:`varying vec2 vUv;void main(){vUv=uv;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}`,
  fragmentShader:`
   varying vec2 vUv;
   uniform sampler2D uMap;
   uniform float uGain,uFocused,uExit;
   float roundBox(vec2 p,vec2 b,float r){
    vec2 q=abs(p)-b+r;
    return length(max(q,0.))+min(max(q.x,q.y),0.)-r;
   }
   void main(){
    float aspect=${(UTILITY_W/UTILITY_H).toFixed(4)};
    vec2 p=(vUv-.5)*vec2(aspect,1.);
    float d=roundBox(p,vec2(aspect*.496,.486),.486);
    float aa=max(fwidth(d),.0045);
    float mask=1.-smoothstep(-aa,aa,d);
    vec4 texel=texture2D(uMap,vUv,-0.75);
    // Razor-thin VisionOS glass rim with subtle top highlight
    float rim=smoothstep(-.022-aa,-.022+aa,d)*(1.-smoothstep(-aa,aa,d));
    float topRim=.55+.45*smoothstep(.35,.95,vUv.y);
    vec3 rimCol=mix(vec3(.78,.84,.94),mix(vec3(1.,.89,.64),vec3(1.,.62,.68),uExit),uFocused);
    vec3 col=mix(texel.rgb,rimCol,rim*(.34+.38*uFocused)*topRim);
    gl_FragColor=vec4(col*uGain,mask*.96);
    #include <colorspace_fragment>
   }`
 });
 const utilMesh=new T.Mesh(new T.PlaneGeometry(UTILITY_W,UTILITY_H),utilMat);
 utilMesh.position.set(0,UTILITY_Y,UTILITY_Z);
 utilMesh.rotation.x=UTILITY_TILT;
 utilMesh.renderOrder=25;
 back.add(utilMesh);

 // 7. VisionOS Frosted Glass Graphics Settings Sheet (2048x1440 + -0.75 LOD bias + Hairline Glass Rim)
 const settingsCanvas=document.createElement('canvas');
 settingsCanvas.width=SETTINGS_CW;settingsCanvas.height=SETTINGS_CH;
 paintSettingsPanel(settingsCanvas,{focus:null,graphics:GRAPHICS_DEFAULTS,status:null,deferred:false});
 const settingsTex=new T.CanvasTexture(settingsCanvas);
 settingsTex.colorSpace=T.SRGBColorSpace;
 settingsTex.minFilter=T.LinearMipmapLinearFilter;
 settingsTex.magFilter=T.LinearFilter;
 settingsTex.anisotropy=8;
 const settingsOpenUniform={value:0};
 const settingsMat=new T.ShaderMaterial({
  uniforms:{uMap:{value:settingsTex},uGain:uniforms.gain,uOpen:settingsOpenUniform},
  transparent:true,depthWrite:false,toneMapped:false,
  vertexShader:`varying vec2 vUv;void main(){vUv=uv;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}`,
  fragmentShader:`
   varying vec2 vUv;
   uniform sampler2D uMap;
   uniform float uGain,uOpen;
   float roundBox(vec2 p,vec2 b,float r){
    vec2 q=abs(p)-b+r;
    return length(max(q,0.))+min(max(q.x,q.y),0.)-r;
   }
   void main(){
    if(uOpen<.004)discard;
    float aspect=${(SETTINGS_W/SETTINGS_H).toFixed(4)};
    vec2 p=(vUv-.5)*vec2(aspect,1.);
    float d=roundBox(p,vec2(aspect*.495,.492),.052);
    float aa=max(fwidth(d),.0028);
    float mask=(1.-smoothstep(-aa,aa,d))*uOpen;
    vec4 texel=texture2D(uMap,vUv,-0.75);
    // Crisp hairline glass bevel (stronger specular along top edge)
    float rim=smoothstep(-.0065-aa,-.0065+aa,d)*(1.-smoothstep(-aa,aa,d));
    float topBoost=.42+.58*smoothstep(.3,.98,vUv.y);
    vec3 col=mix(texel.rgb,vec3(.92,.86,.74),rim*.62*topBoost);
    gl_FragColor=vec4(col*uGain,mask*.97);
    #include <colorspace_fragment>
   }`
 });
 const settingsMesh=new T.Mesh(new T.PlaneGeometry(SETTINGS_W,SETTINGS_H),settingsMat);
 settingsMesh.position.set(0,SETTINGS_Y,SETTINGS_Z);
 settingsMesh.scale.set(.0001,.0001,1);
 settingsMesh.renderOrder=30;
 back.add(settingsMesh);

 const cosTilt=Math.cos(UTILITY_TILT),sinTilt=Math.sin(UTILITY_TILT);
 const cinemaLayout={
  settingsOpen:false,
  cards:layoutCards,
  settings:{
   center:[0,SETTINGS_Y,SETTINGS_Z],
   normal:[0,0,1],
   right:[1,0,0],
   up:[0,1,0],
   halfW:SETTINGS_W*.5,
   halfH:SETTINGS_H*.5,
   canvasWidth:SETTINGS_CW,
   canvasHeight:SETTINGS_CH,
   buttons:SETTINGS_BUTTONS
  },
  utility:{
   center:[0,UTILITY_Y,UTILITY_Z],
   normal:[0,-sinTilt,cosTilt],
   right:[1,0,0],
   up:[0,cosTilt,sinTilt],
   halfW:UTILITY_W*.5,
   halfH:UTILITY_H*.5
  }
 };

 let lastMarqueeKey='',lastUtilKey='',lastSettingsKey='',lastTime=0,settingsAnim=0;
 return {
  cinemaLayout,
  update(state,scene){
   const cs=scene.cinemaState||{};
   const now=cs.time??performance.now();
   const dt=lastTime>0?Math.min(.05,Math.max(0,(now-lastTime)/1000)):.016;
   lastTime=now;
   const ease=scene.intro?.reducedMotion?1:(1-Math.exp(-dt*14));
   const loadingId=cs.loadingId||null;
   const settingsOpen=!!cs.settingsOpen&&!loadingId;
   cinemaLayout.settingsOpen=settingsOpen;
   settingsAnim+=((settingsOpen?1:0)-settingsAnim)*ease;
   settingsOpenUniform.value=settingsAnim;
   marqueeDimUniform.value=1-settingsAnim;
   if(settingsAnim>.004){
    const ss=.94+.06*settingsAnim;
    settingsMesh.scale.set(ss,ss,1);
   }else{
    settingsMesh.scale.set(.0001,.0001,1);
   }

   const focus=cs.focus||null;
   const anyCardFocus=!loadingId&&!settingsOpen&&typeof focus==='string'&&focus.startsWith('show:');

   let focusedEntry=null;
   for(const entry of cardEntries){
    const focused=!loadingId&&!settingsOpen&&focus==='show:'+entry.show.id;
    if(focused)focusedEntry=entry;
    const isLoading=loadingId===entry.show.id;
    const target=(focused||isLoading)?1:0;
    entry.hover+=(target-entry.hover)*ease;
    const lift=.24*entry.hover;
    const s=1+.072*entry.hover;
    const cx=entry.base[0]+entry.normal[0]*lift;
    const cy=entry.base[1];
    const cz=entry.base[2]+entry.normal[2]*lift;
    entry.mesh.position.set(cx,cy,cz);
    entry.mesh.scale.set(s,s,1);
    entry.haloMesh.position.set(cx-entry.normal[0]*.04,cy,cz-entry.normal[2]*.04);
    const hs=1+.10*entry.hover;
    entry.haloMesh.scale.set(hs,hs,1);
    entry.layoutCard.hitCenter[0]=cx;
    entry.layoutCard.hitCenter[1]=cy;
    entry.layoutCard.hitCenter[2]=cz;
    entry.uniforms.uHover.value=entry.hover;
    entry.uniforms.uLoading.value=isLoading?1:0;
    entry.uniforms.uDim.value=loadingId?(isLoading?1:.34):(settingsOpen?.22:(anyCardFocus&&!focused?.74:1));
    entry.haloUniforms.uHover.value=settingsOpen?0:entry.hover;
    entry.haloUniforms.uLoading.value=isLoading?1:0;
   }

   // Glide the warm basalt reflection toward the hovered poster
   const wantAngle=focusedEntry?focusedEntry.theta:0;
   const wantStrength=focusedEntry?1:0;
   focusAngleUniform.value+=(wantAngle-focusAngleUniform.value)*ease;
   focusStrengthUniform.value+=(wantStrength-focusStrengthUniform.value)*ease;

   let focusTitle='',focusKind=null;
   if(focusedEntry){focusTitle=`《${focusedEntry.show.title}》`;focusKind='show';}
   else if(settingsOpen){focusTitle='画面配置';focusKind='util';}
   else if(focus==='exit'){focusTitle='退出星穹影院';focusKind='exit';}
   else if(focus==='mute'){focusTitle=cs.muted?'开启剧场声音':'静音剧场声音';focusKind='util';}
   else if(focus==='graphics'){focusTitle='打开画面配置';focusKind='util';}
   else if(focus==='comfort'){focusTitle=cs.reduced?'切换标准动效':'切换低运动模式';focusKind='util';}

   const pct=cs.progress?.stage==='download'&&cs.progress.total>0
    ?Math.floor(100*cs.progress.completed/cs.progress.total):-1;
   const mKey=(cs.loadingTitle||'')+':'+pct+':'+focusTitle+':'+(focusKind||'');
   if(mKey!==lastMarqueeKey){
    lastMarqueeKey=mKey;
    paintMarquee(marqueeCanvas,{loadingTitle:cs.loadingTitle||'',progress:cs.progress,focusTitle,focusKind});
    marqueeTex.needsUpdate=true;
   }

   const uFocus=UTILITY_IDS.includes(focus)?focus:'';
   utilFocusUniform.value=uFocus?1:0;
   utilExitUniform.value=uFocus==='exit'?1:0;
   const uKey=uFocus+':'+(cs.muted?1:0)+':'+(cs.reduced?1:0)+':'+(settingsOpen?1:0);
   if(uKey!==lastUtilKey){
    lastUtilKey=uKey;
    paintUtility(utilCanvas,{focus:uFocus||null,muted:!!cs.muted,reduced:!!cs.reduced,settingsOpen});
    utilTex.needsUpdate=true;
   }

   if(settingsOpen||settingsAnim>.004){
    const gfx=cs.graphics||GRAPHICS_DEFAULTS;
    const st=cs.graphicsStatus;
    const sFocus=typeof focus==='string'&&focus.startsWith('gfx:')?focus:'';
    const sKey=`${sFocus}|${gfx.renderScale}|${gfx.fixedFoveation}|${gfx.splatCutoff}|${gfx.msaa}|${st?.active?1:0}|${st?.eyeWidth||0}x${st?.eyeHeight||0}|${st?.antialias?1:0}|${st?.fixedFoveation??''}|${cs.graphicsDeferred?1:0}`;
    if(sKey!==lastSettingsKey){
     lastSettingsKey=sKey;
     paintSettingsPanel(settingsCanvas,{focus:sFocus||null,graphics:gfx,status:st,deferred:!!cs.graphicsDeferred});
     settingsTex.needsUpdate=true;
    }
   }
  },
  dispose(){
   cancelled=true;
  }
 };
}
