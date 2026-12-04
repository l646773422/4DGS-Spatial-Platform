import {SpatialOverlayRenderer} from '../spatial/webgl-scene.js';
export {PANEL_WIDTH,PANEL_HEIGHT,panelMatrix} from '../spatial/webgl-scene.js';
export const HUD_BUTTONS=[
 {id:'passthrough',label:'透视可见',x:.04,y:.65,w:.44,h:.12},
 {id:'stereo',label:'双眼正确',x:.52,y:.65,w:.44,h:.12},
 {id:'clear',label:'清除放置',x:.04,y:.81,w:.44,h:.12},
 {id:'save-exit',label:'保存并退出',x:.52,y:.81,w:.44,h:.12}
];
function paintHud(ctx,c,state,hover){
 ctx.fillStyle='#152328';ctx.fillRect(0,0,c.width,c.height);
 ctx.fillStyle='#e6ef90';ctx.font='bold 39px "Microsoft YaHei",sans-serif';ctx.fillText('WEBXR / 现场验证',40,62);
 const text=(value,y,color='#e8eee7',size=27)=>{ctx.fillStyle=color;ctx.font=`${size}px "Microsoft YaHei",sans-serif`;ctx.fillText(String(value).slice(0,48),40,y);};
 text(`${state.mode==='full'?'完整 MR':'基础 MR'}  ·  ${state.referenceSpace||'等待参考空间'}`,110,'#afc1b5',26);
 text(`真实平面 ${state.locatedPlanes} / ${state.planeCount}  ·  曾收到 ${state.planeCountMax}`,158);
 text(`视图 ${state.viewCount}  ·  ${state.eyes.join(' / ')||'—'}  ·  眼距 ${state.ipdMm??'—'} mm`,204);
 text(`输入 ${state.inputs.length}  ·  选择 ${state.selects}  ·  放置 ${state.placements}`,250);
 text(`透视 ${state.manual.passthrough?'已人工确认':'待确认'}  ·  双眼 ${state.manual.stereo?'已人工确认':'待确认'}`,296);
 const sp=state.spacePro;
 if(sp){
  const fb=sp.display.framebuffer,hz=sp.display.frameRate??state.callbackHz??'—';
  const anchorLabel={pending:'等待',running:'测试中',passed:'通过',failed:'失败','create-only':'仅临时','persist-only':'可持久化',unsupported:'未支持'}[sp.anchors.liveTest.status]??sp.anchors.liveTest.status;
  text(`FB ${fb.width}×${fb.height} · 原生×${sp.display.nativeScaleFactor??'—'} · ${hz} Hz`,346,'#9be8f7',24);
  const angle=sp.hands.rayFingerAngleDeg.median!=null?`偏角 ${sp.hands.rayFingerAngleDeg.median}°`:'举手测骨骼';
  text(`锚点:${anchorLabel} · 手L${sp.hands.maxJointsTracked.left}/R${sp.hands.maxJointsTracked.right} · ${angle} · 失焦${sp.hands.visibilityBlurredCount}`,388,'#9be8f7',24);
  const env=[];
  if(sp.environment.meshDetection.apiAvailable||sp.environment.meshDetection.enabled)env.push(`Mesh:${sp.environment.meshDetection.maxCount}`);
  if(sp.environment.depthSensing.usage||sp.environment.depthSensing.enabled)env.push(`Depth:${sp.environment.depthSensing.usage||'开'}`);
  if(sp.environment.hitTest.enabled)env.push('HitTest');
  text(`标签:${sp.environment.planeLabels.slice(0,3).join(',')||'无'} · ${env.join(' / ')||'无扩展感知'}`,430,'#afc1b5',23);
 }else{
  text(state.planeApi?(state.locatedPlanes?'指向绿色网格，扳机或捏合放置。':'已进入 MR；环顾房间，等待真实平面。'):'平面接口尚未观测到；没有生成替代平面。',366,'#afc1b5',26);
  text('近 / 中 / 远图形用于检查立体感。',412,'#afc1b5',26);
 }
 for(const b of HUD_BUTTONS){ctx.fillStyle=hover===b.id?'#d9eb91':'#30433d';ctx.fillRect(b.x*c.width,b.y*c.height,b.w*c.width,b.h*c.height);ctx.fillStyle=hover===b.id?'#152328':'#f2f4e9';ctx.font='bold 32px "Microsoft YaHei",sans-serif';ctx.textAlign='center';ctx.fillText(b.label,(b.x+b.w/2)*c.width,(b.y+b.h*.66)*c.height);ctx.textAlign='left';}
}
export class ProbeRenderer extends SpatialOverlayRenderer{
 constructor(gl){super(gl,{paintHud,testGeometry:true});}
}
