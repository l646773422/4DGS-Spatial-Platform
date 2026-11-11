export const PANEL_WIDTH=.82,PANEL_HEIGHT=.82;
export const BUTTONS=[
 ['confirm','确认放置'],['position','重新选面'],['play','播放 / 暂停'],['next','切换内容'],
 ['smaller','缩小'],['bigger','放大'],['left','向左旋转'],['right','向右旋转'],
 ['alignment','竖直 / 随平面'],['grid','显示 / 隐藏网格'],['scan-room','重新扫描房间'],['menu','收起菜单'],['save-exit','保存并退出']
].map(([id,label],i)=>({id,label,x:i%2?.52:.04,y:.46+Math.floor(i/2)*.074,w:.44,h:.058}));
export function getButtons(ui){return ui.menuCollapsed?[{id:'menu',label:'展开菜单',x:.04,y:.04,w:.44,h:.1}]:BUTTONS.map(b=>b.id==='menu'&&ui.asset.error?{...b,id:'retry',label:'重试素材'}:b);}
export function buttonEnabled(id,ui){
 if(ui.session?.roomCapture?.busy)return false;
 if(id==='scan-room')return !!ui.session&&!ui.session.endedAt&&ui.session.roomCapture?.available&&!ui.session.roomCapture.requested;
 if(id==='confirm')return ui.placement.phase==='preview'&&!ui.placement.dragging&&ui.asset.ready;
 if(id==='retry')return !!ui.asset.error;
 return true;
}
export function roomCaptureMessage(session){
 const capture=session?.roomCapture;if(!capture||session.endedAt)return '进入 MR 后可请求重新扫描房间。';
 if(!capture.available)return '浏览器未提供扫描入口，请到系统设置 → 房间标定。';
 if(capture.busy)return '正在请求系统扫描，请在头显中完成或取消。';
 if(capture.status==='error')return '浏览器未能打开扫描，请到系统设置 → 房间标定。';
 if(capture.status==='returned')return '扫描请求已返回；若未弹出，请到系统设置 → 房间标定。';
 return '重新扫描将清除人物落点；返回后重新选面放置。';
}
export function roomCaptureButtonLabel(session){
 const capture=session?.roomCapture;
 return capture?.status==='error'?'扫描未能打开':capture?.busy?'正在请求扫描…':capture?.requested?'本次已请求扫描':'重新扫描房间';
}
export function paintPlayerHud(ctx,c,ui,hover){
 if(ui.menuCollapsed){ctx.clearRect(0,0,c.width,c.height);paintButtons(ctx,c,ui,hover);return;}
 ctx.fillStyle='#152328';ctx.fillRect(0,0,c.width,c.height);
 const text=(value,y,color='#e8eee7',size=30)=>{ctx.fillStyle=color;ctx.font=`${size}px "Microsoft YaHei",sans-serif`;ctx.fillText(String(value).slice(0,44),38,y);};
 text('4DGS / SPATIAL PLAYER',62,'#e6ef90',40);text(ui.content?.name||'准备内容',120,'#f2f4e9',35);
 const asset=ui.asset;
 text(asset.error?`加载失败：${asset.error}`:asset.ready?`已就绪 · ${asset.duration} 秒循环`:(asset.loadProgress?.detail||'等待素材准备…'),177,asset.error?'#ffbd96':'#afc1b5',27);
 text(`${ui.playing?'播放':'暂停'}  ${Number(asset.time||0).toFixed(2)} s  ·  高度 ${ui.placement.height.toFixed(2)} m`,233);
 text(`朝向 ${Math.round(ui.placement.yaw*180/Math.PI)}°  ·  ${ui.placement.alignment==='upright'?'保持竖直':'随平面方向'}`,286);
 text(`真实平面 ${ui.session?.locatedPlanes||0}  ·  双眼 ${ui.session?.viewCount||0}  ·  ${ui.session?.callbackHz||'—'} Hz`,339,'#afc1b5',28);
 text(ui.session?.roomCapture?.status==='error'?'浏览器未能打开扫描；请先结束 MR 会话。':ui.session?.roomCapture?.busy?'正在请求系统扫描，完成或取消后返回。':ui.placement.phase==='placed'?'位置已固定。可以自由走动绕看。':ui.placement.dragging?'按住拖动落点，松开扳机后锁定。':ui.placement.phase==='preview'?'落点已锁定；按住可拖动，松开后确认。':'指向真实网格，按扳机选择平面。',397,'#e6ef90',28);
 text(ui.session?.roomCapture?.requested?roomCaptureMessage(ui.session):asset.ready?`模型纹理 ${asset.gpuTextureMiB??'—'} MiB · 排序 ${Number(asset.sortMs||0).toFixed(1)} ms`:'加载期间仍可选面与调整落点。',440,'#afc1b5',25);
 paintButtons(ctx,c,ui,hover);
}
function paintButtons(ctx,c,ui,hover){for(const b of getButtons(ui)){const enabled=buttonEnabled(b.id,ui);ctx.fillStyle=enabled?(hover===b.id?'#d9eb91':'#30433d'):'#20302e';ctx.fillRect(b.x*c.width,b.y*c.height,b.w*c.width,b.h*c.height);ctx.fillStyle=enabled?(hover===b.id?'#152328':'#f2f4e9'):'#78867d';ctx.font='bold 31px "Microsoft YaHei",sans-serif';ctx.textAlign='center';const label=b.id==='play'?(ui.playing?'暂停播放':'继续播放'):b.id==='scan-room'?roomCaptureButtonLabel(ui.session):b.id==='position'&&ui.placement.phase!=='placed'&&ui.placement.placed?'取消移动':b.label;ctx.fillText(label,(b.x+b.w/2)*c.width,(b.y+b.h*.67)*c.height);ctx.textAlign='left';}}
