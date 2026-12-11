import {MAX_FLOOR_OFFSET_CM} from './room.js';
import {EFFECTS,effectFor} from './effects.js';
import {OPENING_SCALE,curtainButtons,paintCurtain} from './curtain.js';
import {PLAY_SPEED,DANCER_SIZE} from './performance.js';
import {LENS_SOURCES} from './xray-lens.js';
import {LENS_MODES} from '../../gaussian-effects.js';
import {VR_TRANSITIONS} from './vr-environment.js';
import {HAND_SKINS,handSkinFor} from './virtual-hand.js';

export const WIDTH=.88,HEIGHT=.69,PAGE_SIZE=12;
const TASK_PANEL_HEIGHT=.413;
const placing=ui=>ui.menu==='home'&&(ui.pending||ui.loading);
const compact=ui=>placing(ui)||['preset-load','preset-error','show'].includes(ui.menu);
const compactHeight=ui=>ui.menu==='show'&&(ui.canPerform||ui.displayPhase==='statue') ? .96 : TASK_PANEL_HEIGHT;

export function panelCovers(ui,v){
 return !ui.presentation&&!ui.collapsed&&(ui.opening?v>=.2825&&v<=.7175:!compact(ui)||v<=compactHeight(ui));
}

const row=(y,items,h=.104)=>items.map(([id,label,enabled=true,active=false],i)=>({id,label,enabled,active,
 x:.04+i*.92/items.length,y,w:.92/items.length-.012,h}));

function listButtons(ui,prefix,start){
 const cards=ui.options.map(({id,name})=>[`${prefix}:${id}`,name,true,ui.selectedId===id&&prefix==='focus']);
 const navigation=ui.pages<=1?[['back','返回']]:[
  ['prev-page','上一页',ui.page>0],['back','返回'],['next-page','下一页',ui.page<ui.pages-1]
 ];
 return [...[0,3,6,9].flatMap((i,r)=>row(start+r*.112,cards.slice(i,i+3),.092)),...row(.85,navigation)];
}

const previews=ui=>[['preview-entrance','预览入场',ui.revealable],['preview-exit','预览退场',ui.revealable]];

function performanceButtons(ui,timeRow,sizeRow){
 const {time,size,rewinding}=ui.performance;
 return [...row(timeRow,[...Object.entries(PLAY_SPEED).map(([id,{label}])=>[
  `performance:${id}`,label,ui.canPerform,!rewinding&&time===id
 ]),['performance:rewind',rewinding?'回溯中':'回溯 3 秒',ui.canRewind&&!rewinding,rewinding]]),
 ...row(sizeRow,Object.entries(DANCER_SIZE).map(([id,label])=>[`performance:${id}`,label,ui.canPerform,size===id]))];
}

const effectTabs=ui=>row(.235,[['effects:entrance','入场效果',true,ui.effectTab==='entrance'],
 ['effects:exit','退场效果',true,ui.effectTab==='exit'],['effects:performance','演中特效',true,ui.effectTab==='performance'],
 ['effects:lens','透视镜',true,ui.effectTab==='lens']]);

const canUseLensUi=ui=>ui.count>0||(!ui.virtual&&Boolean(ui.environment?.id&&ui.environment.id!=='mr'));

function lensButtons(ui,sourceRow,styleRow){
 const lens=ui.lens??{source:'hand',style:'core'},enabled=canUseLensUi(ui);
 return [
  ...row(sourceRow,Object.entries(LENS_SOURCES).map(([id,label])=>[`lens:${id}`,label,enabled,lens.source===id])),
  ...row(styleRow,Object.values(LENS_MODES).map(({id,label})=>[`lens:style:${id}`,label,enabled,lens.style===id])),
 ];
}

export function buttons(ui){
 if(ui.opening)return curtainButtons(ui);
 if(ui.roomWait)return [];
 if(ui.presentation)return [];
 if(ui.menu==='preset-error')return row(.294,[['retry-preset','重试加载'],...(ui.show?[]:[['new-scene','新建空场景']]),['exit','结束会话']]);
 if(ui.menu==='preset-load')return row(.294,[['exit','结束会话']]);
 if(ui.menu==='show'){
  const lensLabel=`透视镜·${LENS_SOURCES[ui.lens?.source??'hand']}`;
  const skinLabel=`手部·${handSkinFor(ui.handSkin).label}`;
  const envLabel=ui.environment?.id&&ui.environment.id!=='mr'?`VR·${ui.environment.short}`:'VR 场景';
  const envActive=Boolean(ui.environment?.id&&ui.environment.id!=='mr');
  return ui.canPerform?
   [...performanceButtons(ui,.30,.50),
    ...row(.67,[['performance:stage-light',`舞台布光·${ui.stageLight?'开':'关'}`,true,!!ui.stageLight],
     ['lens:cycle',lensLabel,canUseLensUi(ui),(ui.lens?.source??'off')!=='off'],
     ['portal:demo',ui.portals?.linked?'重置双门':'一键双门'],
     ['env',envLabel,true,envActive]]),
    ...row(.82,[['hand-skin:cycle',skinLabel],['presentation','返回演出'],['exit','结束会话']])]:
   row(.294,[['hand-skin:cycle',skinLabel],['env',envLabel,true,envActive],['presentation','返回演出'],['exit','结束会话']]);
 }
 if(ui.collapsed)return [{id:'menu',label:'展开场景菜单',x:.05,y:.05,w:.45,h:.11,enabled:true}];
 if(ui.menu==='library')return [
  ...row(.235,[['objects','可互动的物品',true,ui.tab==='object'],['animations','播放动画',true,ui.tab==='motion']]),
  ...listButtons(ui,'asset',.365)
 ];
 if(ui.menu==='scene')return listButtons(ui,'focus',.25);
 if(ui.menu==='opening'){
  const {custom,placing,scale}=ui.openingConfig;
  return [...row(.31,[['opening:place',placing?'取消摆放':'重新摆放',true,placing],['opening:auto','恢复自动',custom]]),
   ...row(.47,[['opening:down','降低 10 cm',!placing],['opening:up','升高 10 cm',!placing],
    ['opening:left','左转 15°',!placing],['opening:right','右转 15°',!placing]]),
   ...row(.63,[['opening:smaller','缩小 10%',!placing&&scale>OPENING_SCALE[0]],['opening:bigger','放大 10%',!placing&&scale<OPENING_SCALE[1]]]),
   ...row(.835,[['back','返回'],['save-preset',ui.saving?'正在保存':'保存场景',ui.count>0&&!ui.saving&&!placing]])];
 }
 if(ui.menu==='tune'&&ui.tuning){
  const {fine,scale}=ui.tuning;
  return [...row(.275,[['fine','微调',true,fine],['coarse','大步调整',true,!fine]]),
   ...row(.445,[['size-down',`缩小 ${fine?1:10}%`,scale>.1],['size-up',`放大 ${fine?1:10}%`,scale<15]]),
   ...row(.605,[['turn-left',`转 −${fine?1:15}°`],['turn-right',`转 +${fine?1:15}°`]]),
   ...row(.835,[['scene','选择其他资产'],['back','完成调整',true,true]])];
 }
 if(ui.menu==='effects'){
  if(ui.effectTab==='performance')return [...effectTabs(ui),...performanceButtons(ui,.385,.545),
   ...row(.70,[['performance:stage-light',`动态舞台布光·${ui.stageLight?'开':'关'}`,true,!!ui.stageLight]]),
   ...row(.85,[['back','返回']])];
  if(ui.effectTab==='lens')return [...effectTabs(ui),...lensButtons(ui,.415,.62),...row(.85,[['back','返回']])];
  const chosen=ui.effects[ui.effectTab];
  const cards=EFFECTS[ui.effectTab].map(effect=>[`effect:${effect.id}`,effect.label,true,chosen===effect.id]);
  return [
   ...effectTabs(ui),
   ...[0,3,6].flatMap((i,r)=>row(.375+r*.128,cards.slice(i,i+3))),
   ...row(.85,[...previews(ui),['back','返回']])
  ];
 }
 if(ui.menu==='portals'){
  const p=ui.portals??{};
  return [
   ...row(.38,[['portal:place-a',p.placing==='a'?'取消放蓝门 A':p.a?'重放蓝门 A':'放置蓝门 A',true,p.placing==='a'||p.a],
    ['portal:place-b',p.placing==='b'?'取消放橙门 B':p.b?'重放橙门 B':'放置橙门 B',true,p.placing==='b'||p.b]]),
   ...row(.56,[['portal:demo','一键双门演示',true,!!p.linked],['portal:clear','清除传送门',!!(p.a||p.b)]]),
   ...row(.835,[['back','返回']])
  ];
 }
 if(ui.menu==='environment'){
  const envs=ui.environments??[];
  const env=ui.environment??{id:'mr',transition:'rift',preview:false,yawDeg:0,grounded:true};
  const cards=envs.slice(0,6).map(item=>[`env:select:${item.id}`,item.short||item.name,true,env.id===item.id]);
  const isVr=env.id!=='mr';
  return [
   ...[0,3].flatMap((i,r)=>row(.31+r*.125,cards.slice(i,i+3))),
   ...row(.57,[
    ...VR_TRANSITIONS.map(t=>[`env:transition:${t.id}`,t.label,true,env.transition===t.id]),
    ['env:preview',env.preview?'透视摆放':'预览 VR',isVr&&!ui.virtual&&!ui.show,isVr&&env.preview],
    ['env:yaw-left','左转 30°',isVr],
    ['env:yaw-right','右转 30°',isVr],
   ]),
   ...row(.835,[
    ['env:replay','测试 MR→VR 转场',isVr&&!ui.virtual&&!ui.show],
    ['env:grounded',env.grounded!==false?'地面视差·开':'纯净原景',isVr&&env.kind!=='procedural',env.grounded!==false],
    ['env:yaw-reset','景深归正',isVr&&env.yawDeg!==0],
    ['back','返回'],
   ]),
  ];
 }
 if(ui.menu==='gestures')return [
  ...row(.39,[['touch','伸手抓',true,ui.mode==='touch'],['ray','射线抓',true,ui.mode==='ray'],['attach','指尖吸附',true,ui.mode==='attach']]),
  ...row(.535,[['virtual-hand',ui.virtualHand?'隐藏虚拟手':'显示虚拟手',true,ui.virtualHand],['bones',ui.bones?'隐藏右手骨架':'显示右手骨架']]),
  ...row(.68,HAND_SKINS.map(s=>[`hand-skin:${s.id}`,`皮肤·${s.label}`,true,handSkinFor(ui.handSkin).id===s.id])),
  ...row(.85,[['back','返回']])
 ];
 if(ui.menu==='floor')return [
  ...row(.39,[['lower-floor','降低 1 cm',ui.floorOffsetCm> -MAX_FLOOR_OFFSET_CM],['raise-floor','抬高 1 cm',ui.floorOffsetCm<MAX_FLOOR_OFFSET_CM,true]]),
  ...row(.56,[['reset-floor','恢复默认',ui.floorOffsetCm!==0],['back','返回']])
 ];
 if(ui.menu==='room')return row(.39,[['back','返回']]);
 if(ui.menu==='remove')return row(.5,[['back','保留'],['confirm-remove','移除',!!ui.removeName]]);
 if(placing(ui))return row(.294,[['cancel',ui.loading?'取消加载':'取消放置']]);
 const envLabel=ui.environment?.id&&ui.environment.id!=='mr'?`VR·${ui.environment.short}`:'VR 场景';
 const envActive=Boolean(ui.environment?.id&&ui.environment.id!=='mr');
 const bottom=row(.835,[['env',envLabel,true,envActive],['gestures',ui.objectCount?'手势':'手部调试'],...(ui.virtual||ui.anchored?[]:[['floor','地面高度'],['room','房间平面']]),['menu','收起菜单'],['exit','结束会话']]);
 const main=row(.35,[['add','放置数字资产',true,true],...(ui.count?[['scene',`场景资产 · ${ui.count}`]]:[]),
  ...(ui.virtual||ui.anchored?[['save-preset',ui.saving?'正在保存':'保存场景',ui.count>0&&!ui.saving]]:[]),
  ...(ui.anchored&&ui.count?[['save-show','保存并演出',!ui.saving]]:[])]);
 const current=ui.failed?[['retry','重试加载']]:ui.kind==='motion'||ui.kind==='console'?
  [['tune','精调'],['move','重新摆放'],['remove','移除']]:ui.kind==='object'?
  [['tune','精调'],['smaller','缩小'],['bigger','放大'],['remove','移除']]:ui.kind==='table'?[['tune','精调'],['remove','移除整套']]:[];
 return [...main,...row(.51,current),...row(.675,[...previews(ui),['effects','特效设置'],['portals','传送门',true,!!ui.portals?.linked],...(ui.canEditOpening?[['opening','开场牌']]:[]),
  ['presentation',ui.virtual||ui.anchored?'隐藏面板':'演出模式']]),...bottom];
}

export function paintHud(ctx,canvas,ui,hover){
 const {width,height}=canvas;
 ctx.clearRect(0,0,width,height);
 if(ui.opening){paintCurtain(ctx,canvas,ui,hover);return;}
 if(ui.roomWait){
  ctx.fillStyle='#15252f';ctx.fillRect(0,0,width,height*.23);
  ctx.fillStyle='#eff6f7';ctx.font='40px "Microsoft YaHei", sans-serif';
  ctx.fillText(ui.roomWait,width*.04,height*.14,width*.92);return;
 }
 if(ui.presentation)return;
 if(!ui.collapsed){
  ctx.fillStyle='#15252f';ctx.fillRect(0,0,width,height*(compact(ui)?compactHeight(ui):1));
  const text=(value,y,color,size)=>{
   ctx.font=`${size}px "Microsoft YaHei", sans-serif`;ctx.fillStyle=color;ctx.fillText(value,width*.04,height*y,width*.92);
  };
  const titles={home:ui.anchored?'房间场景编辑':ui.virtual?'VR 练习场':'数字资产场景',library:'选择数字资产',scene:'场景里的资产',opening:'悬浮开场牌',effects:'入场与演出特效',portals:'双端空间传送门',environment:'VR 沉浸场景',gestures:'物品手势',floor:'地面高度',room:'房间平面',remove:'移除资产',
   tune:`精调 · ${ui.selected}`,'preset-load':'正在加载场景','preset-error':'场景加载失败',show:ui.displayPhase==='statue'?'雕像静默中':ui.canPerform?'演中特效':'演出中'};
  text(placing(ui)?ui.loading?'准备资产':'摆放资产':titles[ui.menu],.091,'#eff6f7',52);
  if(ui.menu==='preset-load'||ui.menu==='preset-error'){
   text(ui.presetStatus,.205,'#f3df9f',36);
  }else if(ui.menu==='show'){
   const cue=ui.snapMode==='quick'?'用左手打一个响指，开始演出':'左手拇指和中指贴合，等金光亮起后松开';
   const showText=ui.displayPhase==='hidden'?cue:ui.displayPhase==='statue'?'雕像已就位 · 打一次响指直接苏醒':'再次打响指，回到待机';
   text(showText,.205,'#9ae4e8',36);
   if(ui.canPerform){
    text('4DGS 播放',.275,'#becfd3',27);text('主角尺寸',.475,'#becfd3',27);
    if(ui.performance.size==='palm')text(ui.performance.palm?'分开双手，舞者回到舞台':'双手摊开，掌心向上并拢',.645,'#f3df9f',26);
   }
  }else if(ui.menu==='portals'){
   const p=ui.portals??{};
   const msg=p.placing?`指向平面或空中任意位置，捏合放置${p.placing==='a'?'蓝门 A':'橙门 B'}`:
    p.linked?'蓝橙双门已连通！可直接捏住传送门拖动或转腕旋转倾角':
    p.a||p.b?'已放好一扇门，再放另一扇即可连通（可捏住拖动旋转）':'放置蓝门 A 和橙门 B，支持斜放空中并随时手抓旋转';
   text(msg,.19,'#9ae4e8',34);
   if(ui.presetStatus)text(ui.presetStatus,.28,'#f3df9f',30);
  }else if(ui.menu==='environment'){
   const env=ui.environment??{id:'mr',name:'现实房间 · MR',transition:'rift',preview:false,yawDeg:0,grounded:true,status:null};
   const loadingNote=env.status?.status==='loading'&&env.status?.loadingId===env.id?' · 加载中':
    env.status?.status==='error'?(env.status?.error?` · 纹理失败(${String(env.status.error).slice(0,28)})`:' · 纹理失败(星海兜底)'):
    env.status?.activeId===env.id&&env.status?.faceSize?` · ${env.status.faceSize}×6`:'';
   text(`${env.name}${loadingNote}`,.175,'#f3df9f',36);
   const tLabel=VR_TRANSITIONS.find(t=>t.id===env.transition)?.label??'维度波前';
   const detail=env.id==='mr'?'当前保持真实透视（MR），选择上方世界即可体验超清 VR 演出':
    `${tLabel} · ${ui.virtual?'VR 常驻':ui.show?'响指进入 VR':env.preview?'预览 VR 中':'透视对齐中'} · 朝向 ${env.yawDeg}°`;
   text(detail,.238,'#9ae4e8',29);
   text('可放置「维度操作台」按按钮，或胸前双掌相对向两侧拉开切换现实/VR',.765,'#becfd3',24);
  }else if(ui.menu==='opening'){
   const {custom,placing,scale}=ui.openingConfig;
   text(placing?'指向地面，看到预览后捏合确认':`${custom?'自定义位置':'自动放在舞台上方'} · 大小 ${Math.round(scale*100)}%`,.176,'#9ae4e8',36);
   if(ui.presetStatus)text(ui.presetStatus,.245,'#f3df9f',28);
  }else if(ui.menu==='library'){
   text('左手打响指，显示或隐藏已放置的资产',.173,'#9ae4e8',36);
   if(!ui.options.length)text('这一类暂无可用资产',.49,'#becfd3',36);
  }else if(ui.menu==='tune'&&ui.tuning){
   const {scale,cm,degrees}=ui.tuning;
   text(`${Math.round(scale*100)}%   ·   ${cm} cm   ·   朝向 ${degrees}°`,.19,'#f3df9f',42);
  }else if(ui.menu==='scene'){
   text('选中资产后，点「精调」调整大小和朝向',.17,'#9ae4e8',36);
  }else if(ui.menu==='effects'){
   if(ui.effectTab==='performance'){
    text(ui.canPerform?'右手捏合按钮，预览演中特效':ui.hasMotion?'先显现人物，再预览演中特效':'放置 4DGS 动画后可预览演中特效',.17,'#9ae4e8',35);
    text('4DGS 播放',.36,'#becfd3',27);text('主角尺寸',.52,'#becfd3',27);
   }else if(ui.effectTab==='lens'){
    const hasVr=!ui.virtual&&ui.environment?.id&&ui.environment.id!=='mr';
    text(canUseLensUi(ui)
     ?(hasVr?'双手拇指食指成环，可解构资产并穿透 VR 直视现实场景':'双手拇指与食指合拢成圆环，透过指环观察 4DGS/3DGS 或穿透 VR 场景')
     :'放置资产或开启 VR 场景后，即可启用魔术透视镜',.17,'#9ae4e8',32);
    text('透视镜模式',.385,'#becfd3',28);text('解构视图样式',.59,'#becfd3',28);
   }else text(`${effectFor('entrance',ui.effects.entrance).label} 入场 · ${effectFor('exit',ui.effects.exit).label} 退场`,.17,'#9ae4e8',35);
  }else if(ui.menu==='gestures'){
   text('用右手捏合，就能操作菜单和摆放',.174,'#9ae4e8',36);
   const hints={touch:'够到物品后收拢手指抓起',ray:'近处握住，远处指向后捏合',attach:'选中场景里的物品后，在空中捏合吸起'};
   text(hints[ui.mode],.275,'#becfd3',35);
   text('弯起食指，再快速伸直碰到物品，就能弹开',.332,'#becfd3',30);
   if(ui.virtualHandStatus==='loading'&&ui.virtualHand)text('正在加载虚拟手',.828,'#9ae4e8',28);
   if(ui.virtualHandStatus==='error'&&ui.virtualHand)text('虚拟手加载失败，可关闭后重试',.828,'#f3df9f',28);
  }else if(ui.menu==='floor'){
   text('物品陷进地面时，逐次抬高一点',.174,'#9ae4e8',36);
   const cm=ui.floorOffsetCm;
   text(`相对头显地面 ${cm>0?'+':''}${cm} cm`,.275,'#f3df9f',39);
  }else if(ui.menu==='room'){
   text(`浏览器提供 ${ui.nativePlanes} 个平面 · ${ui.nativeRaised} 个抬高的可摆放面`,.174,'#9ae4e8',36);
  }else if(ui.menu==='remove'){
   text(ui.removeName?`从场景移除 ${ui.removeName}？`:'这件资产已离开场景',.24,'#f3df9f',39);
  }else{
   text(ui.hint,.175,'#f3df9f',39);
   text(ui.detail,.24,'#9ae4e8',35);
   if(ui.selected&&!ui.pending&&!ui.loading)text(`选中 ${ui.selected}`,.30,'#becfd3',29);
   if(!placing(ui))text('翻开左手心朝向自己，右手食指轻戳掌心按钮切换面板',.978,'#becfd3',26);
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
