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
 const text=(value,y,color='#e8eee7')=>{ctx.fillStyle=color;ctx.font='29px "Microsoft YaHei",sans-serif';ctx.fillText(value,40,y);};
 text(`${state.mode==='full'?'完整 MR':'基础 MR'}  ·  ${state.referenceSpace||'等待参考空间'}`,114,'#afc1b5');
 text(`真实平面 ${state.locatedPlanes} / ${state.planeCount}  ·  曾收到 ${state.planeCountMax}`,169);
 text(`视图 ${state.viewCount}  ·  ${state.eyes.join(' / ')||'—'}  ·  眼距 ${state.ipdMm??'—'} mm`,219);
 text(`输入 ${state.inputs.length}  ·  扳机 ${state.selects}  ·  放置 ${state.placements}`,269);
 text(`透视 ${state.manual.passthrough?'已人工确认':'待确认'}  ·  双眼 ${state.manual.stereo?'已人工确认':'待确认'}`,319);
 text(state.planeApi?(state.locatedPlanes?'指向绿色网格，扳机放置或换面。':'已进入 MR；环顾房间，等待真实平面。'):'平面接口尚未观测到；没有生成替代平面。',375,'#afc1b5');
 text('近 / 中 / 远图形用于检查立体感。',420,'#afc1b5');
 for(const b of HUD_BUTTONS){ctx.fillStyle=hover===b.id?'#d9eb91':'#30433d';ctx.fillRect(b.x*c.width,b.y*c.height,b.w*c.width,b.h*c.height);ctx.fillStyle=hover===b.id?'#152328':'#f2f4e9';ctx.font='bold 32px "Microsoft YaHei",sans-serif';ctx.textAlign='center';ctx.fillText(b.label,(b.x+b.w/2)*c.width,(b.y+b.h*.66)*c.height);ctx.textAlign='left';}
}
export class ProbeRenderer extends SpatialOverlayRenderer{
 constructor(gl){super(gl,{paintHud,testGeometry:true});}
}
