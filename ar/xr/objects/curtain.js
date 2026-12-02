// The audience sees this panel while the room and the cast are taking their places.
export const hasCurtain=ui=>ui.show&&(ui.roomWait||ui.menu==='preset-load'||ui.menu==='preset-error'||ui.menu==='show'&&ui.displayPhase==='hidden');

export function curtainButtons(ui){
 if(ui.roomWait)return [];
 const buttons=[{id:'exit',label:'退出',x:.833,y:.079,w:.13,h:.085,enabled:true}];
 if(ui.menu==='preset-error')buttons.push({id:'retry-preset',label:'重新加载',x:.38,y:.432,w:.24,h:.085,enabled:true});
 return buttons;
}

export const GUIDE_DELAY=6000;
export function snapDemonstration(elapsed,quick=false){
 if(elapsed<GUIDE_DELAY)return null;
 const t=(elapsed-GUIDE_DELAY)%4650;
 const closing=Math.min(1,t/850);
 const chargeEnd=quick?1000:1650,releaseAt=quick?1050:2250;
 const release=Math.max(0,Math.min(1,(t-releaseAt)/170));
 const relax=Math.max(0,Math.min(1,(t-3350)/800));
 const phase=t<850?'close':t<chargeEnd?'charge':t<releaseAt?'gold':t<3350?'release':'repeat';
 return {phase,closing,release,relax,charge:Math.max(0,Math.min(1,(t-850)/(chargeEnd-850))),
  goldTime:Math.max(0,t-chargeEnd),flash:Math.max(0,Math.min(1,(t-releaseAt)/300))};
}

const instructions={close:'右手拇指与中指合拢',charge:'保持贴合，蓄力片刻',gold:'金光亮起',release:'松指打响',repeat:'轮到你了'};

export function paintCurtain(ctx,canvas,ui,hover){
 ctx.save();ctx.scale(canvas.width/1024,canvas.height/800);
 const error=ui.menu==='preset-error'&&!ui.roomWait,loading=!!ui.roomWait||ui.menu==='preset-load';
 const title=error?'帷幕暂歇':loading?'正在准备演出':'等待好戏开幕';
 const instruction=error?'请重试，或退出后再进入':ui.roomWait?'请环视四周，让舞台回到原位':loading?'人物和道具正在就位':
  ui.snapPhase==='ready'?'金光已亮，松开手指':ui.snapPhase==='charging'?'保持贴合，等金光亮起':
  instructions[ui.guide?.phase]??(ui.snapMode==='quick'?'右手打个响指，即可开幕':'右手拇指与中指贴合，金光亮起后打响');
 const base=ctx.createLinearGradient(0,35,0,440);base.addColorStop(0,'#261823');base.addColorStop(1,'#150f19');
 ctx.beginPath();ctx.roundRect(12,40,1000,410,18);ctx.clip();ctx.fillStyle=base;ctx.fillRect(12,40,1000,410);
 // Sweeping, overlapping silk folds frame the title but leave the room visible below.
 for(const mirrored of [false,true]){
  ctx.save();if(mirrored){ctx.translate(1024,0);ctx.scale(-1,1);}
  for(let i=6;i>=0;i--){
   const edge=83+i*43;
   const silk=ctx.createLinearGradient(edge*.1,30,edge*.82,200);
   silk.addColorStop(0,'#281422');silk.addColorStop(.53,'#603143');silk.addColorStop(.78,'#442235');silk.addColorStop(1,'#261421');
   ctx.fillStyle=silk;ctx.beginPath();ctx.moveTo(0,12);ctx.lineTo(edge,12);ctx.bezierCurveTo(edge*.86,90,edge*.47,156,0,208+i*17);ctx.closePath();ctx.fill();
   ctx.strokeStyle='rgba(211,155,113,.24)';ctx.lineWidth=1.4;ctx.stroke();
  }
  ctx.restore();
 }
 ctx.textAlign='center';ctx.fillStyle='#e3ba79';
 ctx.beginPath();ctx.moveTo(512,92);ctx.quadraticCurveTo(514,110,528,113);ctx.quadraticCurveTo(514,116,512,133);
 ctx.quadraticCurveTo(510,117,496,113);ctx.quadraticCurveTo(509,109,512,92);ctx.fill();
 ctx.strokeStyle='#a17c55';ctx.lineWidth=1.5;
 for(const [a,b] of [[387,475],[549,637]]){ctx.beginPath();ctx.moveTo(a,113);ctx.lineTo(b,113);ctx.stroke();}
 ctx.fillStyle='#fff1d8';ctx.font='600 73px "Noto Serif CJK SC", "Songti SC", SimSun, serif';ctx.fillText(title,512,234);
 ctx.font='34px "Microsoft YaHei", sans-serif';ctx.fillStyle='#e0c9b6';ctx.fillText(instruction,512,308,920);
 if(!error){
  ctx.fillStyle='#6b4c43';ctx.fillRect(396,381,232,2);
  const x=loading?512+103*Math.sin(performance.now()/850):512;
  ctx.fillStyle='#ebc88b';ctx.beginPath();ctx.moveTo(x,377);ctx.lineTo(x+5,382);ctx.lineTo(x,387);ctx.lineTo(x-5,382);ctx.closePath();ctx.fill();
 }
 for(const b of curtainButtons(ui)){
  const x=b.x*1024,y=b.y*800,w=b.w*1024,h=b.h*800;
  ctx.fillStyle=hover===b.id?'#885943':'rgba(31,19,29,.85)';ctx.strokeStyle='#a0785a';
  ctx.beginPath();ctx.roundRect(x,y,w,h,12);ctx.fill();ctx.stroke();
  ctx.font='30px "Microsoft YaHei", sans-serif';ctx.fillStyle='#ffead0';ctx.fillText(b.label,x+w/2,y+h*.66);
 }
 ctx.restore();
}
