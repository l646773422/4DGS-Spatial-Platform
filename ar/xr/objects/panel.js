import {MAX_FLOOR_OFFSET_CM} from './room.js';
import {EFFECTS,effectFor} from './effects.js';

export const WIDTH=.88,HEIGHT=.69,PAGE_SIZE=9;
const TASK_PANEL_HEIGHT=.413;
const placing=ui=>ui.menu==='home'&&(ui.pending||ui.loading);

export function panelCovers(ui,v){return !ui.presentation&&!ui.collapsed&&(!placing(ui)||v<=TASK_PANEL_HEIGHT);}

const row=(y,items)=>items.map(([id,label,enabled=true,active=false],i)=>({id,label,enabled,active,
 x:.04+i*.92/items.length,y,w:.92/items.length-.012,h:.104}));

function listButtons(ui,prefix,start){
 const cards=ui.options.map(({id,name})=>[`${prefix}:${id}`,name,true,ui.selectedId===id&&prefix==='focus']);
 const navigation=ui.pages<=1?[['back','返回']]:[
  ['prev-page','上一页',ui.page>0],['back','返回'],['next-page','下一页',ui.page<ui.pages-1]
 ];
 return [...[0,3,6].flatMap((i,r)=>row(start+r*.128,cards.slice(i,i+3))),...row(.85,navigation)];
}

const previews=ui=>[['preview-entrance','预览入场',ui.revealable],['preview-exit','预览退场',ui.revealable]];

export function buttons(ui){
 if(ui.presentation)return [];
 if(ui.collapsed)return [{id:'menu',label:'展开场景菜单',x:.05,y:.05,w:.45,h:.11,enabled:true}];
 if(ui.menu==='library')return [
  ...row(.235,[['objects','可互动的物品',true,ui.tab==='object'],['animations','播放动画',true,ui.tab==='motion']]),
  ...listButtons(ui,'asset',.375)
 ];
 if(ui.menu==='scene')return listButtons(ui,'focus',.25);
 if(ui.menu==='effects'){
  const chosen=ui.effects[ui.effectTab];
  const cards=EFFECTS[ui.effectTab].map(effect=>[`effect:${effect.id}`,effect.label,true,chosen===effect.id]);
  return [
   ...row(.235,[['effects:entrance','入场效果',true,ui.effectTab==='entrance'],['effects:exit','退场效果',true,ui.effectTab==='exit']]),
   ...[0,3,6].flatMap((i,r)=>row(.375+r*.128,cards.slice(i,i+3))),
   ...row(.85,[...previews(ui),['back','返回']])
  ];
 }
 if(ui.menu==='gestures')return [
  ...row(.39,[['touch','伸手抓',true,ui.mode==='touch'],['ray','射线抓',true,ui.mode==='ray'],['attach','指尖吸附',true,ui.mode==='attach']]),
  ...row(.56,[['virtual-hand',ui.virtualHand?'隐藏虚拟手':'显示虚拟手',true,ui.virtualHand],['bones',ui.bones?'隐藏右手骨架':'显示右手骨架']]),
  ...row(.85,[['back','返回']])
 ];
 if(ui.menu==='floor')return [
  ...row(.39,[['lower-floor','降低 1 cm',ui.floorOffsetCm> -MAX_FLOOR_OFFSET_CM],['raise-floor','抬高 1 cm',ui.floorOffsetCm<MAX_FLOOR_OFFSET_CM,true]]),
  ...row(.56,[['reset-floor','恢复默认',ui.floorOffsetCm!==0],['back','返回']])
 ];
 if(ui.menu==='remove')return row(.5,[['back','保留'],['confirm-remove','移除',!!ui.removeName]]);
 if(placing(ui))return row(.294,[['cancel',ui.loading?'取消加载':'取消放置']]);
 const bottom=row(.835,[['gestures',ui.objectCount?'手势':'手部调试'],...(ui.virtual?[]:[['floor','地面高度']]),['menu','收起菜单'],['exit','结束会话']]);
 const main=row(.35,[['add','放置数字资产',true,true],...(ui.count?[['scene',`场景资产 · ${ui.count}`]]:[])]);
 const current=ui.failed?[['retry','重试加载']]:ui.kind==='motion'?
  [['move','重新摆放'],['remove','移除']]:ui.kind==='object'?
  [['smaller','缩小'],['bigger','放大'],['remove','移除']]:ui.kind==='table'?[['remove','移除整套']]:[];
 return [...main,...row(.51,current),...row(.675,[...previews(ui),['effects','特效设置'],['presentation','演出模式']]),...bottom];
}

export function paintHud(ctx,canvas,ui,hover){
 const {width,height}=canvas;
 ctx.clearRect(0,0,width,height);
 if(ui.presentation)return;
 if(!ui.collapsed){
  ctx.fillStyle='#15252f';ctx.fillRect(0,0,width,height*(placing(ui)?TASK_PANEL_HEIGHT:1));
  const text=(value,y,color,size)=>{
   ctx.font=`${size}px "Microsoft YaHei", sans-serif`;ctx.fillStyle=color;ctx.fillText(value,width*.04,height*y,width*.92);
  };
  const titles={home:'数字资产场景',library:'选择数字资产',scene:'场景里的资产',effects:'入场与退场',gestures:'物品手势',floor:'地面高度',remove:'移除资产'};
  text(placing(ui)?ui.loading?'准备资产':'摆放资产':titles[ui.menu],.091,'#eff6f7',52);
  if(ui.menu==='library'){
   text('右手打响指，显示或隐藏已放置的资产',.173,'#9ae4e8',36);
   if(!ui.options.length)text('这一类暂无可用资产',.49,'#becfd3',36);
  }else if(ui.menu==='scene'){
   text('选一件，返回主面板操作',.17,'#9ae4e8',36);
  }else if(ui.menu==='effects'){
   text(`${effectFor('entrance',ui.effects.entrance).label} 入场 · ${effectFor('exit',ui.effects.exit).label} 退场`,.17,'#9ae4e8',35);
  }else if(ui.menu==='gestures'){
   text('用右手捏合，就能操作菜单和摆放',.174,'#9ae4e8',36);
   const hints={touch:'够到物品后收拢手指抓起',ray:'指向物品，捏一下抓起',attach:'选中场景里的物品后，在空中捏合吸起'};
   text(hints[ui.mode],.275,'#becfd3',35);
   text('弯起食指，再快速伸直碰到物品，就能弹开',.332,'#becfd3',30);
   if(ui.virtualHandStatus==='loading'&&ui.virtualHand)text('正在加载虚拟手',.74,'#9ae4e8',32);
   if(ui.virtualHandStatus==='error'&&ui.virtualHand)text('虚拟手加载失败，可关闭后重试',.74,'#f3df9f',32);
  }else if(ui.menu==='floor'){
   text('物品陷进地面时，逐次抬高一点',.174,'#9ae4e8',36);
   const cm=ui.floorOffsetCm;
   text(`相对头显地面 ${cm>0?'+':''}${cm} cm`,.275,'#f3df9f',39);
  }else if(ui.menu==='remove'){
   text(ui.removeName?`从场景移除 ${ui.removeName}？`:'这件资产已离开场景',.24,'#f3df9f',39);
  }else{
   text(ui.hint,.175,'#f3df9f',39);
   text(ui.detail,.24,'#9ae4e8',35);
   if(ui.selected&&!ui.pending&&!ui.loading)text(`选中 ${ui.selected}`,.30,'#becfd3',29);
   if(!placing(ui))text('左手拇指与食指捏住约 1 秒，切换演出模式',.978,'#becfd3',27);
  }
 }
 for(const b of buttons(ui)){
  const highlighted=b.enabled&&hover===b.id;
  ctx.fillStyle=highlighted?'#c6eb8b':b.active?'#94dbe2':b.enabled?'#2b454e':'#203038';
  ctx.fillRect(b.x*width,b.y*height,b.w*width,b.h*height);
  ctx.font='bold 36px "Microsoft YaHei", sans-serif';ctx.textAlign='center';
  ctx.fillStyle=highlighted||b.active?'#11292e':b.enabled?'#f4f7fa':'#93a0a5';
  ctx.fillText(b.label,(b.x+b.w/2)*width,(b.y+b.h*.67)*height,b.w*width-20);ctx.textAlign='left';
 }
}
