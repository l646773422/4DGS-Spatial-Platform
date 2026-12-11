function presets(direction,entries){
 return entries.map(([id,label,mode,duration])=>({direction,id,label,mode,duration}));
}

export const EFFECTS={
 entrance:presets('entrance',[
  ['reveal','基础显现',0,2400],['gather','星尘汇聚',2,3600],['scan','全息扫描打印',1,2600],
  ['portal','地面法阵',3,3200],['water','水面升起',4,3200],['points','点阵到实体',5,2900],['fragments','碎片拼合',6,3200],['spread','稀疏点云补全',11,3800]
 ]),
 exit:presets('exit',[
  ['ash','灭霸灰烬',0,2400],['fireflies','萤火升空',7,4600],['bow','谢幕鞠躬',8,3500],['reverse','反向隐去',0,2400]
 ])
};

export function effectFor(direction,id){
 const effects=EFFECTS[direction];
 return effects.find(effect=>effect.id===id)??effects[0];
}

export function effectProgress(display){
 return display.transition?.direction==='exit'?1-display.progress:display.progress;
}
