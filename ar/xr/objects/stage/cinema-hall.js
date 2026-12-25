import * as T from '../../../vendor/three/build/three.module.min.js';
import {STAGE_VIEW_DISTANCE} from './stage-root.js';
import {GRAPHICS_DEFAULTS,GRAPHICS_OPTIONS,GRAPHICS_PRESETS,formatCutoffLabel,matchGraphicsPreset} from '../../premiere/xr-graphics.js';

const SEAT_Z=STAGE_VIEW_DISTANCE;
const ARC_RADIUS=2.34;
const CARD_Y=1.52;
const UTILITY_Y=.78;
const UTILITY_Z=SEAT_Z-2.02;
const UTILITY_W=1.78;
const UTILITY_H=.175;
const UTILITY_TILT=-.22;
const UTILITY_IDS=['mute','graphics','comfort','exit'];

const SETTINGS_W=1.76;
const SETTINGS_H=1.24;
const SETTINGS_Y=1.56;
const SETTINGS_Z=SEAT_Z-1.94;
const SETTINGS_CW=1536;
const SETTINGS_CH=1088;

const SETTINGS_ROWS=[
 {key:'renderScale',title:'渲染分辨率',hint:'缩放双眼渲染尺寸，直接影响 GPU 耗时',y:194,options:GRAPHICS_OPTIONS.renderScale.map(o=>({
  id:`gfx:renderScale:${o.value}`,value:o.value,label:o.label
 }))},
 {key:'fixedFoveation',title:'注视点渲染',hint:'降低余光外圈着色率，中心视野无损',y:380,options:GRAPHICS_OPTIONS.fixedFoveation.map(o=>({
  id:`gfx:fixedFoveation:${o.value}`,value:o.value,label:o.label
 }))},
 {key:'splatCutoff',title:'透明拖尾裁剪',hint:'收紧高斯半透明边缘，减少重叠绘制',y:566,options:GRAPHICS_OPTIONS.splatCutoff.map(o=>({
  id:`gfx:splatCutoff:${Math.round(o.value*255)}`,value:o.value,label:o.label
 }))},
 {key:'msaa',title:'硬件抗锯齿',hint:'4× MSAA 边缘更平滑，关闭可大幅降负载',y:752,options:GRAPHICS_OPTIONS.msaa.map(o=>({
  id:`gfx:msaa:${o.value?1:0}`,value:o.value,label:o.value?'4× MSAA 开启':'关闭 MSAA'
 }))}
];

function buildSettingsButtons(){
 const list=[];
 const presetW=204,presetGap=18,presetX0=614;
 GRAPHICS_PRESETS.forEach((p,i)=>{
  list.push({id:`gfx:preset:${p.id}`,kind:'preset',presetId:p.id,label:p.label,x:presetX0+i*(presetW+presetGap),y:52,w:presetW,h:68});
 });
 list.push({id:'gfx:close',kind:'close',label:'完成',x:1304,y:52,w:168,h:68});
 const pillX0=444,pillSpan=1028,pillH=92;
 for(const row of SETTINGS_ROWS){
  const n=row.options.length,gap=n>=5?16:20;
  const w=(pillSpan-gap*(n-1))/n;
  row.options.forEach((opt,i)=>{
   list.push({id:opt.id,kind:'option',key:row.key,value:opt.value,label:opt.label,x:pillX0+i*(w+gap),y:row.y+28,w,h:pillH});
  });
 }
 return list;
}
const SETTINGS_BUTTONS=buildSettingsButtons();

const PALETTES={
 'snow-sunrise-16k':['#10233d','#284566','#f2c98e'],
 'snowfield-sunrise':['#181c33','#47324b','#f5b878'],
 'steppe-horizon':['#11272b','#2e4b41','#e9c88a'],
 'dunhuang-grotto':['#291613','#5c3322','#f2c374'],
 'celestial-pavilion':['#0f1c33','#243c60','#e8cf9a'],
 'prism-nova':['#181336','#3b2764','#b9d7ff'],
 'abyssal-aurora':['#08202a','#154552','#8cf0dc'],
 'cyber-observatory':['#0d1a2c','#1e3757','#8ecbff'],
 'neon-arena':['#20102c','#4b1d55','#ff9fd0'],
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

function paintPosterCanvas(canvas,show,index,coverImage){
 const w=canvas.width,h=canvas.height;
 const c=canvas.getContext('2d');
 const [topCol,midCol,accent]=PALETTES[show.stageId]||['#122038','#283d5c','#f4d6a1'];

 c.clearRect(0,0,w,h);
 const bg=c.createLinearGradient(0,0,0,h);
 bg.addColorStop(0,topCol);
 bg.addColorStop(.55,midCol);
 bg.addColorStop(1,'#060a14');
 c.fillStyle=bg;
 c.fillRect(0,0,w,h);

 if(coverImage&&coverImage.naturalWidth>0&&coverImage.naturalHeight>0){
  const iw=coverImage.naturalWidth,ih=coverImage.naturalHeight;
  const scale=Math.max(w/iw,h/ih);
  const dw=iw*scale,dh=ih*scale;
  c.save();
  c.imageSmoothingEnabled=true;
  c.imageSmoothingQuality='high';
  c.drawImage(coverImage,(w-dw)*.5,(h-dh)*.40,dw,dh);
  c.restore();
 }else{
  const glow=c.createRadialGradient(w*.5,h*.36,16,w*.5,h*.36,w*.54);
  glow.addColorStop(0,accent+'55');
  glow.addColorStop(.55,midCol+'33');
  glow.addColorStop(1,'transparent');
  c.fillStyle=glow;
  c.fillRect(0,0,w,h);
 }

 // Top dark gradient veil
 const topGrad=c.createLinearGradient(0,0,0,h*.26);
 topGrad.addColorStop(0,'rgba(5,9,18,0.80)');
 topGrad.addColorStop(1,'rgba(5,9,18,0)');
 c.fillStyle=topGrad;
 c.fillRect(0,0,w,h*.26);

 // Rich deep velvet scrim at bottom for high-contrast poster typography
 const botGrad=c.createLinearGradient(0,h*.42,0,h);
 botGrad.addColorStop(0,'rgba(6,10,20,0)');
 botGrad.addColorStop(.42,'rgba(6,10,20,0.72)');
 botGrad.addColorStop(.74,'rgba(6,9,18,0.95)');
 botGrad.addColorStop(1,'rgba(5,8,16,0.99)');
 c.fillStyle=botGrad;
 c.fillRect(0,h*.42,w,h*.58);

 // Index pill (top-left) — oversized crisp typography for 768x1024
 const num=String(index+1).padStart(2,'0');
 c.fillStyle='rgba(8,14,26,0.82)';
 c.strokeStyle='rgba(244,214,161,0.72)';
 c.lineWidth=3;
 c.beginPath();c.roundRect(38,38,104,58,29);c.fill();c.stroke();
 c.fillStyle='#f6dba7';
 c.font='600 32px Georgia,serif';
 c.textAlign='center';c.textBaseline='middle';
 c.fillText(num,90,68);

 // Stage / premiere badge (top-right)
 const tag=show.isDefault?'首映推荐':(show.stageName||'星穹剧目');
 c.font='600 26px "Microsoft YaHei","Noto Sans CJK SC",sans-serif';
 const tagW=Math.min(268,Math.max(156,c.measureText(tag).width+48));
 c.fillStyle=show.isDefault?'rgba(244,214,161,0.94)':'rgba(9,16,30,0.82)';
 c.strokeStyle='rgba(244,214,161,0.65)';
 c.lineWidth=2.5;
 c.beginPath();c.roundRect(w-38-tagW,38,tagW,56,28);c.fill();c.stroke();
 c.fillStyle=show.isDefault?'#181410':'#f4e5c8';
 c.fillText(tag,w-38-tagW*.5,67,tagW-24);

 // Bottom title block
 c.textAlign='left';c.textBaseline='alphabetic';
 c.fillStyle='#f4d6a1';
 c.font='600 26px Georgia,serif';
 c.fillText((show.subtitle||'LUMINA').toUpperCase(),44,h-232,w-88);

 c.save();
 c.shadowColor='rgba(0,0,0,0.92)';c.shadowBlur=16;
 c.fillStyle='#fffaf0';
 c.font='700 72px "Microsoft YaHei","PingFang SC","Noto Sans CJK SC",sans-serif';
 c.fillText(show.title||show.id,44,h-146,w-88);
 c.restore();

 // Bottom CTA pill
 c.fillStyle='rgba(244,214,161,0.22)';
 c.strokeStyle='rgba(244,214,161,0.74)';
 c.lineWidth=3;
 c.beginPath();c.roundRect(42,h-112,w-84,72,36);c.fill();c.stroke();
 c.fillStyle='#fff2d2';
 c.font='600 32px "Microsoft YaHei","Noto Sans CJK SC",sans-serif';
 c.textAlign='center';c.textBaseline='middle';
 c.fillText('▶  进入候场 · 响指开演',w*.5,h-76);
}

function paintMarquee(canvas,{loadingTitle,progress,focusTitle,focusKind}){
 const w=canvas.width,h=canvas.height;
 const c=canvas.getContext('2d');
 c.clearRect(0,0,w,h);
 c.textAlign='center';c.textBaseline='middle';

 // Subtle frosted dark-glass pill backdrop so marquee text always pops cleanly
 const pillW=loadingTitle?w-200:w-260;
 const pillX=(w-pillW)*.5;
 const bg=c.createLinearGradient(0,18,0,h-18);
 bg.addColorStop(0,'rgba(12,19,35,0.82)');
 bg.addColorStop(1,'rgba(7,12,24,0.88)');
 c.fillStyle=bg;
 c.strokeStyle=focusKind==='exit'?'rgba(255,148,166,0.72)':'rgba(244,214,161,0.44)';
 c.lineWidth=3;
 c.beginPath();c.roundRect(pillX,18,pillW,h-36,40);c.fill();c.stroke();

 if(loadingTitle){
  c.fillStyle='#f4d6a1';
  c.font='600 32px "Microsoft YaHei","Noto Sans CJK SC",sans-serif';
  c.fillText('L U M I N A  ·  正在准备剧场',w*.5,78);
  c.fillStyle='#fffaf0';
  c.font='700 54px "Microsoft YaHei","Noto Sans CJK SC",sans-serif';
  const pct=progress?.stage==='download'&&progress.total>0
   ?'  '+Math.min(100,Math.floor(100*progress.completed/progress.total))+'%':'';
  c.fillText(`正在载入《${loadingTitle}》${pct}`,w*.5,156,pillW-96);
  return;
 }

 c.fillStyle='#f4d6a1';
 c.font='600 28px Georgia,serif';
 c.fillText('L  U  M  I  N  A    ·    X  R    C  I  N  E  M  A',w*.5,58);

 c.save();
 c.shadowColor='rgba(0,0,0,0.85)';c.shadowBlur=14;
 c.fillStyle='#fffaf0';
 c.font='700 64px "Microsoft YaHei","PingFang SC","Noto Sans CJK SC",sans-serif';
 if(focusTitle){
  c.fillStyle=focusKind==='exit'?'#ffb8c3':'#ffefc8';
  c.fillText(focusTitle,w*.5,134,pillW-96);
 }else{
  c.fillText('星 穹 影 院',w*.5,134);
 }
 c.restore();

 c.fillStyle=focusTitle?(focusKind==='exit'?'#ffd9df':'#f4d6a1'):'#c6d5eb';
 c.font='500 30px "Microsoft YaHei","Noto Sans CJK SC",sans-serif';
 const sub=focusKind==='show'
  ?'已对准剧目 · 捏合或扣动扳机进入候场'
  :focusKind==='exit'
  ?'已对准退出按钮 · 点击退出全屏 XR 影院'
  :focusKind==='util'
  ?'已对准设置按钮 · 点击切换'
  :'抬手或用控制器指向海报 · 选定剧目后打响指启幕';
 c.fillText(sub,w*.5,198,pillW-96);
}

function paintUtility(canvas,{focus,muted,reduced,settingsOpen}){
 const w=canvas.width,h=canvas.height;
 const c=canvas.getContext('2d');
 c.clearRect(0,0,w,h);
 const bg=c.createLinearGradient(0,0,0,h);
 bg.addColorStop(0,'rgba(20,31,52,0.96)');
 bg.addColorStop(1,'rgba(10,16,30,0.98)');
 c.fillStyle=bg;
 c.fillRect(0,0,w,h);

 const labels=[muted?'声音已静音':'声音开启',settingsOpen?'关闭配置':'画面配置',reduced?'低运动模式':'标准动效','退出影院'];
 const cellW=w/UTILITY_IDS.length;
 c.textAlign='center';c.textBaseline='middle';
 for(let i=0;i<UTILITY_IDS.length;i++){
  const id=UTILITY_IDS[i];
  const cx=(i+.5)*cellW;
  const focused=focus===id;
  const active=id==='graphics'&&settingsOpen;
  if(i>0){
   c.fillStyle='rgba(244,214,161,0.22)';
   c.fillRect(i*cellW-1.5,38,3,h-76);
  }
  if(focused||active){
   const padX=18,padY=20;
   c.fillStyle=focused?(id==='exit'?'#e04a60':'#f4d6a1'):'rgba(244,214,161,0.28)';
   c.strokeStyle=focused?(id==='exit'?'#ffd5dc':'#fff8e6'):'rgba(244,214,161,0.82)';
   c.lineWidth=4;
   c.beginPath();c.roundRect(i*cellW+padX,padY,cellW-padX*2,h-padY*2,(h-padY*2)*.5);c.fill();c.stroke();
  }
  c.fillStyle=focused?(id==='exit'?'#ffffff':'#181510'):(active?'#fff4d6':(id==='exit'?'#ffb8c2':'#eef3fc'));
  c.font='700 42px "Microsoft YaHei","Noto Sans CJK SC",sans-serif';
  c.fillText(labels[i],cx,h*.5+2,cellW-52);
 }
}

function paintSettingsPanel(canvas,{focus,graphics,status,deferred}){
 const w=canvas.width,h=canvas.height;
 const c=canvas.getContext('2d');
 const cfg=graphics||GRAPHICS_DEFAULTS;
 const activePreset=matchGraphicsPreset(cfg);
 c.clearRect(0,0,w,h);

 const bg=c.createLinearGradient(0,0,0,h);
 bg.addColorStop(0,'rgba(12,20,36,0.97)');
 bg.addColorStop(.55,'rgba(9,15,29,0.98)');
 bg.addColorStop(1,'rgba(7,11,22,0.99)');
 c.fillStyle=bg;
 c.fillRect(0,0,w,h);

 // Subtle top champagne highlight glow
 const topGlow=c.createRadialGradient(w*.5,0,40,w*.5,0,w*.58);
 topGlow.addColorStop(0,'rgba(244,214,161,0.14)');
 topGlow.addColorStop(1,'rgba(244,214,161,0)');
 c.fillStyle=topGlow;
 c.fillRect(0,0,w,260);

 // Header title
 c.textAlign='left';c.textBaseline='middle';
 c.fillStyle='#f4d6a1';
 c.font='600 22px Georgia,serif';
 c.fillText('L U M I N A  ·  G R A P H I C S',64,58);
 c.fillStyle='#fffaf0';
 c.font='700 48px "Microsoft YaHei","Noto Sans CJK SC",sans-serif';
 c.fillText('画面与性能配置',64,108);

 // Divider
 c.fillStyle='rgba(244,214,161,0.24)';
 c.fillRect(60,158,w-120,2);

 // Row headers + subtle alternating row cards
 for(let r=0;r<SETTINGS_ROWS.length;r++){
  const row=SETTINGS_ROWS[r];
  c.fillStyle=r%2===0?'rgba(255,255,255,0.035)':'rgba(255,255,255,0.018)';
  c.beginPath();c.roundRect(56,row.y,w-112,150,24);c.fill();
  c.textAlign='left';c.textBaseline='alphabetic';
  c.fillStyle='#f7f2e8';
  c.font='700 38px "Microsoft YaHei","Noto Sans CJK SC",sans-serif';
  c.fillText(row.title,84,row.y+68);
  c.fillStyle='#9eb1cc';
  c.font='500 23px "Microsoft YaHei","Noto Sans CJK SC",sans-serif';
  c.fillText(row.hint,84,row.y+112,340);
 }

 // Interactive buttons (presets, close, option pills)
 c.textAlign='center';c.textBaseline='middle';
 for(const btn of SETTINGS_BUTTONS){
  const focused=focus===btn.id;
  let selected=false;
  if(btn.kind==='preset')selected=activePreset===btn.presetId;
  else if(btn.kind==='option'){
   const cur=cfg[btn.key];
   selected=typeof cur==='boolean'?cur===btn.value:Math.abs(Number(cur)-Number(btn.value))<1e-4;
  }
  const r=btn.kind==='option'?22:34;
  if(btn.kind==='close'){
   c.fillStyle=focused?'#f4d6a1':'rgba(244,214,161,0.18)';
   c.strokeStyle=focused?'#fff9eb':'rgba(244,214,161,0.72)';
   c.lineWidth=focused?4:2.5;
  }else if(focused){
   c.fillStyle='#f4d6a1';
   c.strokeStyle='#fffaf0';
   c.lineWidth=4;
  }else if(selected){
   c.fillStyle='rgba(244,214,161,0.28)';
   c.strokeStyle='#f4d6a1';
   c.lineWidth=3.5;
  }else{
   c.fillStyle='rgba(22,34,58,0.88)';
   c.strokeStyle='rgba(155,178,214,0.28)';
   c.lineWidth=2;
  }
  c.beginPath();c.roundRect(btn.x,btn.y,btn.w,btn.h,r);c.fill();c.stroke();

  c.fillStyle=focused?'#181510':(selected?'#fff5da':'#dce6f7');
  const fontSize=btn.kind==='option'?(btn.w<210?30:32):30;
  c.font=`700 ${fontSize}px "Microsoft YaHei","Noto Sans CJK SC",sans-serif`;
  c.fillText(btn.label,btn.x+btn.w*.5,btn.y+btn.h*.5+1,btn.w-20);
 }

 // Footer live status strip
 c.fillStyle='rgba(16,26,46,0.92)';
 c.strokeStyle='rgba(244,214,161,0.28)';
 c.lineWidth=2;
 c.beginPath();c.roundRect(56,954,w-112,84,24);c.fill();c.stroke();
 const eyeText=status?.eyeWidth>0&&status?.eyeHeight>0?`单眼 ${status.eyeWidth}×${status.eyeHeight}`:`倍率 ${Math.round(cfg.renderScale*100)}%`;
 const msaaText=(status?.active?status.antialias:cfg.msaa)?'4× MSAA':'无 MSAA';
 const fovVal=status?.active&&Number.isFinite(status.fixedFoveation)?status.fixedFoveation:cfg.fixedFoveation;
 const modeNote=deferred?'已保存（分辨率 / MSAA 下次进入生效）':(status?.active?'实时生效 · 已自动保存':'桌面预览 · 已自动保存至头显配置');
 const footer=`${modeNote}  ·  ${eyeText}  ·  ${msaaText}  ·  Foveation ${fovVal.toFixed(2)}  ·  裁剪 ${formatCutoffLabel(cfg.splatCutoff)}`;
 c.fillStyle=deferred?'#ffd28a':'#c8d7ee';
 c.font='600 26px "Microsoft YaHei","Noto Sans CJK SC",sans-serif';
 c.fillText(footer,w*.5,997,w-156);
}

export function buildCinemaHall({back,uniforms},config={}){
 const shows=Array.isArray(config.cinemaShows)&&config.cinemaShows.length
  ?config.cinemaShows
  :[{id:'snow-sunrise-16k',title:'雪原日出',subtitle:'SNOW SUNRISE',stageId:'snow-sunrise-16k',stageName:'雪原日出',isDefault:true}];
 let cancelled=false;

 // 1. Celestial private cinema vault dome (smooth twilight aurora + soft anti-aliased stars)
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
    // Deep velvety obsidian-indigo auditorium vault (linear)
    vec3 zenith=vec3(.0009,.0018,.0052);
    vec3 mid=vec3(.0026,.0048,.0125);
    vec3 horizon=vec3(.0075,.0098,.0185);
    vec3 col=mix(horizon,mid,smoothstep(0.,.28,y));
    col=mix(col,zenith,smoothstep(.22,.82,y));
    // Soft warm champagne sanctuary glow behind the panoramic gallery (-Z)
    float screenGlow=pow(max(0.,-d.z),2.8)*exp(-pow((d.y-.08)*3.8,2.));
    col+=vec3(.052,.032,.014)*screenGlow;
    // Subtle deep aurora silk band arching high overhead
    float az=atan(d.x,-d.z);
    float veil=sin(az*1.8+d.y*2.8+clock*.05)*cos(az*1.2-d.y*2.1);
    float band=exp(-pow((d.y-.48-.08*sin(az*1.5))*4.8,2.));
    col+=mix(vec3(.005,.011,.026),vec3(.018,.010,.022),.5+.5*veil)*band;
    // Delicate pinpoint stars using smooth Gaussian (NO fwidth across fract boundaries!)
    // Masked gently behind the front marquee cone so UI text stays velvety clean.
    float uiMask=1.-.85*exp(-pow(az*2.8,2.))*exp(-pow((y-.24)*4.5,2.));
    if(y>.12){
     vec2 suv=vec2(az*92.,asin(y)*92.);
     vec2 cell=floor(suv);
     vec2 f=fract(suv)-.5;
     float r=hash21(cell);
     if(r>.945){
      vec2 off=(vec2(hash21(cell+11.3),hash21(cell+27.7))-.5)*.46;
      float dist=length(f-off);
      float star=exp(-dist*dist*260.)*smoothstep(.12,.36,y)*uiMask;
      float twinkle=.78+.22*sin(clock*(.9+r*1.8)+r*60.);
      vec3 starCol=mix(vec3(.68,.82,1.),vec3(1.,.88,.66),fract(r*31.7));
      col+=starCol*star*twinkle*.72;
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

 // 2. Architectural flanking obsidian pilasters ONLY on the left & right wings
 //    (|angle| >= 48 deg) — frames the panoramic gallery cleanly with ZERO vertical bars behind posters!
 const pillarGeo=new T.BoxGeometry(.24,5.4,.42);
 const pillarMat=new T.ShaderMaterial({
  uniforms:{gain:uniforms.gain},
  depthWrite:true,transparent:false,toneMapped:false,
  vertexShader:`
   varying vec3 vLocal;
   varying vec3 vNormalW;
   void main(){
    vLocal=position;
    vec4 wp=modelMatrix*instanceMatrix*vec4(position,1.);
    vNormalW=normalize(mat3(modelMatrix)*mat3(instanceMatrix)*normal);
    gl_Position=projectionMatrix*viewMatrix*wp;
   }`,
  fragmentShader:`
   varying vec3 vLocal;
   varying vec3 vNormalW;
   uniform float gain;
   void main(){
    float h=clamp((vLocal.y+2.7)/5.4,0.,1.);
    vec3 n=normalize(vNormalW);
    // Deep matte obsidian architectural monolith with subtle recessed warm inner sconce glow
    vec3 base=vec3(.0042,.0056,.0105);
    float innerEdge=smoothstep(.04,.12,abs(vLocal.x));
    float sconce=exp(-pow((h-.42)*2.6,2.))*innerEdge;
    float baseUplight=exp(-h*4.2);
    float rim=pow(1.-abs(n.z),2.4)*.35;
    vec3 col=base+vec3(.11,.072,.028)*(sconce*.75+baseUplight*.55)+vec3(.014,.022,.042)*rim;
    gl_FragColor=vec4(col*gain,1.);
    #include <colorspace_fragment>
   }`
 });
 const wingAngles=[-1.36,-1.06,-.84,.84,1.06,1.36];
 const pillars=new T.InstancedMesh(pillarGeo,pillarMat,wingAngles.length);
 const tmpM=new T.Matrix4();
 for(let i=0;i<wingAngles.length;i++){
  const a=wingAngles[i],r=4.95;
  tmpM.makeRotationY(-a).setPosition(r*Math.sin(a),2.7,SEAT_Z-r*Math.cos(a));
  pillars.setMatrixAt(i,tmpM);
 }
 pillars.instanceMatrix.needsUpdate=true;
 back.add(pillars);

 // 3. High architectural obsidian oculus canopy ring framing the starry sky overhead
 const oculusGeo=new T.TorusGeometry(5.05,.16,16,72);
 const oculusMat=new T.ShaderMaterial({
  uniforms:{gain:uniforms.gain},
  depthWrite:true,transparent:false,toneMapped:false,
  vertexShader:`
   varying vec3 vN;
   void main(){vN=normalize(normal);gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}`,
  fragmentShader:`
   varying vec3 vN;
   uniform float gain;
   void main(){
    float underside=smoothstep(-.1,.9,-vN.y);
    vec3 col=mix(vec3(.0045,.006,.011),vec3(.052,.034,.014),underside*.8);
    gl_FragColor=vec4(col*gain,1.);
    #include <colorspace_fragment>
   }`
 });
 const oculus=new T.Mesh(oculusGeo,oculusMat);
 oculus.rotation.x=Math.PI*.5;
 oculus.position.set(0,5.35,SEAT_Z);
 back.add(oculus);

 // 4. Polished deep-obsidian mirror-marble floor with dynamic hovered-poster reflection pool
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
    // Deep mirror-black obsidian marble base (linear)
    float vein=sin(q.x*1.5+sin(q.y*1.2)*.85)*cos(q.y*1.3-q.x*.7);
    vec3 col=vec3(.0016,.0024,.0050)+vec3(.0009,.0012,.0022)*(.5+.5*vein);
    // Plush midnight sanctuary carpet runner with soft glowing champagne edge
    float aisleMask=smoothstep(${(SEAT_Z+0.6).toFixed(2)},${(SEAT_Z-0.1).toFixed(2)},q.y)*smoothstep(1.35,2.05,q.y);
    float aisleIn=smoothstep(.92,.72,abs(q.x))*aisleMask;
    float aisleTrim=exp(-pow((abs(q.x)-.82)*26.,2.))*aisleMask;
    col=mix(col,vec3(.0050,.0065,.0135),aisleIn*.85);
    col+=vec3(.078,.052,.022)*aisleTrim;
    // Soft luminous screen-bounce reflection pool along the curved gallery arc
    float forwardMask=smoothstep(.42,-.32,fromSeat.y/max(rSeat,.001));
    float arcPool=exp(-pow((rSeat-${ARC_RADIUS.toFixed(2)})*1.10,2.))*forwardMask;
    col+=vec3(.036,.024,.012)*arcPool;
    // Soft broad curved stage edge reflection ring (wide smoothstep, zero aliasing)
    float galleryRim=exp(-pow((rSeat-${(ARC_RADIUS+0.25).toFixed(2)})*9.5,2.))*forwardMask*smoothstep(.75,.35,abs(angle));
    col+=vec3(.062,.042,.018)*galleryRim;
    // Dynamic warm reflection gliding beneath whichever poster is hovered
    float focusSpot=exp(-pow((angle-uFocusAngle)*3.2,2.))*exp(-pow((rSeat-${ARC_RADIUS.toFixed(2)})*1.20,2.))*uFocusStrength;
    col+=vec3(.14,.092,.036)*focusSpot;
    // Subtle warm bounce at wing pilasters (r = 4.95 m)
    float wingGlow=exp(-pow((rSeat-4.95)*1.5,2.))*smoothstep(.55,.85,abs(angle))*forwardMask;
    col+=vec3(.032,.020,.008)*wingGlow;
    // Seamless horizon blend
    float fade=1.-smoothstep(5.5,13.5,rSeat);
    col=mix(vec3(.0040,.0055,.0110),col,fade);
    col+=dither(gl_FragCoord.xy)/255.;
    gl_FragColor=vec4(col*gain,1.);
    #include <colorspace_fragment>
   }`
 });
 const floor=new T.Mesh(new T.CircleGeometry(14,72),floorMat);
 floor.rotation.x=-Math.PI*.5;
 floor.position.y=0;
 back.add(floor);

 // 6. Ambient floating warm golden cinema dust motes (pure stereo depth parallax)
 const moteCount=56;
 const motePos=new Float32Array(moteCount*3);
 const moteSeed=new Float32Array(moteCount);
 for(let i=0;i<moteCount;i++){
  const a=((i/moteCount)-.5)*2.8+Math.sin(i*7.3)*.2;
  const r=1.8+((i*37)%100)/100*3.6;
  motePos[3*i]=r*Math.sin(a);
  motePos[3*i+1]=.75+((i*53)%100)/100*3.1;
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
    p.y+=sin(clock*.35+aSeed)*.14;
    p.x+=cos(clock*.24+aSeed*1.3)*.08;
    vec4 mv=modelViewMatrix*vec4(p,1.);
    gl_Position=projectionMatrix*mv;
    gl_PointSize=clamp(28./max(-mv.z,1.),4.,14.);
    vAlpha=.35+.35*sin(clock*.9+aSeed*2.);
   }`,
  fragmentShader:`
   varying float vAlpha;
   uniform float gain;
   void main(){
    vec2 p=gl_PointCoord-.5;
    float d=dot(p,p);
    float glow=exp(-d*22.)*vAlpha*gain;
    gl_FragColor=vec4(vec3(.96,.78,.46)*glow,glow);
    #include <colorspace_fragment>
   }`
 });
 const motes=new T.Points(moteGeo,moteMat);
 back.add(motes);

 // 7. High-Res Mipmapped Floating Marquee Header (fwidth-antialiased rounded glass)
 const n=shows.length;
 const maxArc=n<=5?1.16:1.72;
 const step=Math.min(.375,maxArc/Math.max(1,n-1||1));
 const cardW=Math.min(.74,Math.max(.40,ARC_RADIUS*step*.84));
 const cardH=cardW*1.333;

 const marqueeCanvas=document.createElement('canvas');
 marqueeCanvas.width=1536;marqueeCanvas.height=256;
 paintMarquee(marqueeCanvas,{loadingTitle:'',progress:null,focusTitle:'',focusKind:null});
 const marqueeTex=new T.CanvasTexture(marqueeCanvas);
 marqueeTex.colorSpace=T.SRGBColorSpace;
 marqueeTex.minFilter=T.LinearMipmapLinearFilter;
 marqueeTex.magFilter=T.LinearFilter;
 marqueeTex.anisotropy=8;
 const marqueeDimUniform={value:1};
 const marqueeMat=new T.ShaderMaterial({
  uniforms:{uMap:{value:marqueeTex},uGain:uniforms.gain,uDim:marqueeDimUniform},
  transparent:true,depthWrite:false,toneMapped:false,
  vertexShader:`varying vec2 vUv;void main(){vUv=uv;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}`,
  fragmentShader:`
   varying vec2 vUv;
   uniform sampler2D uMap;
   uniform float uGain,uDim;
   void main(){
    vec4 t=texture2D(uMap,vUv);
    gl_FragColor=vec4(t.rgb*uGain,t.a*uDim);
    #include <colorspace_fragment>
   }`
 });
 const marqueeMesh=new T.Mesh(new T.PlaneGeometry(2.12,.355),marqueeMat);
 marqueeMesh.position.set(0,CARD_Y+cardH*.5+.29,SEAT_Z-ARC_RADIUS-.02);
 marqueeMesh.renderOrder=22;
 back.add(marqueeMesh);

 // 8. Curved Panoramic Poster Cards (768x1024 + Mipmaps + Anisotropy 8 + fwidth AA + 3D Halo)
 const cardGeom=new T.PlaneGeometry(cardW,cardH);
 const haloGeom=new T.PlaneGeometry(cardW*1.26,cardH*1.20);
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
  canvas.width=768;canvas.height=1024;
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

  // Soft 3D radial aura halo behind each poster (stereo parallax + unmistakable hover glow)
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
     float falloff=exp(-r*r*3.2)*(1.-smoothstep(.75,1.0,r));
     float pulse=.65+.35*sin(uClock*5.2);
     float strength=.08+uHover*.62+uLoading*.55*pulse;
     vec3 col=mix(vec3(.42,.34,.22),vec3(1.,.78,.36),max(uHover,uLoading));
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
     float d=roundBox(p,vec2(.486,.652),.044);
     // Screen-space derivative anti-aliasing: silky rounded corners at any angle
     float aa=max(fwidth(d),.0030);
     float mask=1.-smoothstep(-aa,aa,d);
     vec4 texel=texture2D(uMap,vUv);
     vec3 col=texel.rgb;
     // Brighten hovered poster + highlight its CTA pill zone warmly
     float ctaBand=smoothstep(.15,.11,vUv.y)*smoothstep(.02,.04,vUv.y)*smoothstep(.04,.07,vUv.x)*smoothstep(.96,.93,vUv.x);
     col+=vec3(.34,.24,.09)*ctaBand*uHover;
     float sheen=exp(-pow(((vUv.x*.85+vUv.y*.55)-fract(uClock*.32))*4.8,2.))*uHover*.16;
     col=col*(1.+.14*uHover)+vec3(1.,.93,.76)*sheen;
     // Luminous anti-aliased champagne-gold frame border on hover/loading
     float borderW=mix(.010,.020,max(uHover,uLoading));
     float border=smoothstep(-borderW-aa,-borderW+aa,d)*(1.-smoothstep(-aa,aa,d));
     float pulse=.58+.42*sin(uClock*5.5);
     float glowStrength=max(.26,max(uHover,uLoading*(.60+.40*pulse)));
     vec3 borderCol=mix(vec3(.65,.58,.46),vec3(1.,.86,.52),max(uHover,uLoading));
     col=mix(col,borderCol,border*glowStrength);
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

 // 9. High-Res Mipmapped Utility Control Pill Bar (fwidth AA rounded pill, zero jagged edges)
 const utilCanvas=document.createElement('canvas');
 utilCanvas.width=1792;utilCanvas.height=192;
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
    float d=roundBox(p,vec2(aspect*.494,.482),.482);
    float aa=max(fwidth(d),.006);
    float mask=1.-smoothstep(-aa,aa,d);
    vec4 texel=texture2D(uMap,vUv);
    float rim=smoothstep(-.038-aa,-.038+aa,d)*(1.-smoothstep(-aa,aa,d));
    vec3 rimCol=mix(vec3(.78,.68,.50),mix(vec3(1.,.86,.56),vec3(1.,.55,.62),uExit),uFocused);
    vec3 col=mix(texel.rgb,rimCol,rim*(.50+.45*uFocused));
    gl_FragColor=vec4(col*uGain,mask);
    #include <colorspace_fragment>
   }`
 });
 const utilMesh=new T.Mesh(new T.PlaneGeometry(UTILITY_W,UTILITY_H),utilMat);
 utilMesh.position.set(0,UTILITY_Y,UTILITY_Z);
 utilMesh.rotation.x=UTILITY_TILT;
 utilMesh.renderOrder=25;
 back.add(utilMesh);

 // 10. Game-Style Floating 3D Graphics Settings Panel (always in scene graph for zero runtime VkPipeline stalls)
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
    float d=roundBox(p,vec2(aspect*.494,.490),.055);
    float aa=max(fwidth(d),.0035);
    float mask=(1.-smoothstep(-aa,aa,d))*uOpen;
    vec4 texel=texture2D(uMap,vUv);
    float rim=smoothstep(-.014-aa,-.014+aa,d)*(1.-smoothstep(-aa,aa,d));
    vec3 col=mix(texel.rgb,vec3(.96,.84,.60),rim*.78);
    gl_FragColor=vec4(col*uGain,mask);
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
   halfH:SETTINGS_H*.5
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
    const ss=.92+.08*settingsAnim;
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
    const s=1+.075*entry.hover;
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
    entry.uniforms.uDim.value=loadingId?(isLoading?1:.34):(settingsOpen?.26:(anyCardFocus&&!focused?.72:1));
    entry.haloUniforms.uHover.value=settingsOpen?0:entry.hover;
    entry.haloUniforms.uLoading.value=isLoading?1:0;
   }

   // Glide the warm marble floor reflection toward the hovered poster
   const wantAngle=focusedEntry?focusedEntry.theta:0;
   const wantStrength=focusedEntry?1:0;
   focusAngleUniform.value+=(wantAngle-focusAngleUniform.value)*ease;
   focusStrengthUniform.value+=(wantStrength-focusStrengthUniform.value)*ease;

   let focusTitle='',focusKind=null;
   if(focusedEntry){focusTitle=`《${focusedEntry.show.title}》`;focusKind='show';}
   else if(settingsOpen){focusTitle='画面与性能配置';focusKind='util';}
   else if(focus==='exit'){focusTitle='退出星穹影院';focusKind='exit';}
   else if(focus==='mute'){focusTitle=cs.muted?'开启剧场声音':'静音剧场声音';focusKind='util';}
   else if(focus==='graphics'){focusTitle='打开画面与性能配置';focusKind='util';}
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
