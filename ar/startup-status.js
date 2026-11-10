// Observable startup stages only. Feature counts cannot diagnose SLAM internals.
export const startupSteps=[['permissions','运动权限'],['runtime','引擎脚本'],['slam','追踪模块'],['camera','相机启动'],
 ['pose','首份位姿'],['tracking','空间定位'],['stability','位姿稳定'],['surface','可用平面'],['content','内容准备']];
const row=()=>({state:'pending',started:null,finished:null,detail:'',prewarmed:false});
const seconds=ms=>Math.max(0,Math.floor(ms/1000));
export class StartupStatus{
 constructor(clock=()=>performance.now()){
  this.clock=clock;this.pausedAt=null;this.pausedTotal=0;this.running=false;this.started=null;this.attempt=0;
  this.steps=Object.fromEntries(startupSteps.map(([id])=>[id,row()]));this.observations={};this.firstReady=null;this.firstReadyStages=null;this.ended=null;this.error=null;
 }
 now(){return (this.pausedAt??this.clock())-this.pausedTotal;}
 begin({cube=false}={}){
  this.resume();const now=this.now(),previous=this.steps;
  this.steps=Object.fromEntries(startupSteps.map(([id])=>[id,row()]));
  for(const id of ['runtime','slam'])if(['done','active'].includes(previous[id].state)){
   this.steps[id]={...previous[id],prewarmed:previous[id].state==='done'};
   if(previous[id].state==='active')this.steps[id].started=now;
  }
  this.started=now;this.ended=null;this.firstReady=null;this.firstReadyStages=null;this.error=null;this.running=true;this.attempt++;
  this.observations={frames:0,invalidFrames:0,lastPose:null,tracking:'NOT_STARTED',reason:'',worldPoints:0,planes:0,stableForMs:0,renderReady:false,cameraStatus:'未回调',stabilizerStatus:'waiting'};
  this.set('permissions','active','等待运动授权结果');
  if(cube)this.set('content','done','测试立方体无需下载素材');
 }
 set(id,state='active',detail=''){
  const step=this.steps[id];if(!step)return;
  const now=this.now();
  if(state==='active'&&step.state!=='active'){step.started=now;step.finished=null;step.prewarmed=false;}
  if(state==='done'&&step.state!=='done'){step.started??=now;step.finished=now;}
  if(state==='error'&&step.state!=='error'){step.started??=now;step.finished=now;}
  if(state==='pending'){step.started=null;step.finished=null;}
  step.state=state;step.detail=detail;
 }
 camera(status){
  this.observations.cameraStatus=status;
  const detail={requesting:'正在请求相机访问，等待浏览器或系统返回',hasStream:'已取得相机流，等待视频画面',hasVideo:'已取得视频画面，等待引擎启动回调',failed:'相机启动失败'}[status]||`相机状态：${status}`;
  this.set('camera',status==='failed'?'error':'active',detail);
 }
 cameraStarted(){
  this.set('camera','done','已收到相机启动回调');this.set('pose','active','相机已启动，等待首份有效位姿数据');
 }
 observe({valid=true,tracking='LIMITED',reason='',renderReady=false,stableForMs=0,worldPoints=0,stabilizerStatus='waiting'}={}){
  if(!this.running)return;
  if(!valid){this.observations.invalidFrames++;return;}
  const now=this.now(),o=this.observations;
  Object.assign(o,{frames:o.frames+1,lastPose:now,tracking,reason,renderReady,stableForMs,worldPoints,stabilizerStatus});
  this.set('pose','done','已收到有效位姿数据');
  if(tracking!=='NORMAL'){
   this.set('tracking','active',`引擎状态 ${tracking}${reason?' / '+reason:''}`);
   this.set('stability','pending','等待空间定位正常');this.set('surface','pending','等待位姿稳定');
  }else{
   this.set('tracking','done','引擎已报告 NORMAL');
   this.set('stability',renderReady?'done':'active',renderReady?'已通过连续正常追踪与显示位姿检查':
    `连续正常 ${Math.min(500,stableForMs)} / 500 ms；显示位姿 ${stabilizerStatus}`);
   if(!renderReady)this.set('surface','pending','等待显示位姿就绪');
   if(renderReady&&this.firstReady===null){
    this.firstReady=now;
    this.firstReadyStages=startupSteps.filter(([id])=>!['surface','content'].includes(id)).map(([id,label])=>({id,label,...this.steps[id],elapsedMs:this.steps[id].started===null?0:Math.max(0,(this.steps[id].finished??now)-this.steps[id].started)}));
   }
  }
 }
 surfaces(count){
  this.observations.planes=count;
  if(this.observations.renderReady)this.set('surface',count?'done':'active',count?`当前有 ${count} 个可选平面`:'定位已就绪，暂未形成可选平面');
 }
 content(progress){
  const labels={config:'读取配置',download:'下载素材',decode:'解码素材',render:'准备画面'};
  const fraction=progress.total>0&&Number.isFinite(progress.completed)?` ${Math.round(progress.completed/progress.total*100)}%`:'';
  if(progress.retrying)this.set('content','active',progress.detail);
  else if(progress.stage==='ready')this.set('content','done',progress.detail||'内容已就绪');
  else if(progress.stage==='error')this.set('content','error',progress.detail);
  else this.set('content','active',(labels[progress.stage]||'准备内容')+fraction);
 }
 resetTracking(reason='重新定位'){
  if(!this.running)return;
  Object.assign(this.observations,{tracking:'NOT_STARTED',reason:'',renderReady:false,stableForMs:0,planes:0,worldPoints:0,lastPose:null});
  this.set('pose','active','等待新的位姿数据');this.set('tracking','pending',reason);
  this.set('stability','pending','等待空间定位正常');this.set('surface','pending','等待位姿稳定');
 }
 pause(){if(this.running&&this.pausedAt===null)this.pausedAt=this.clock();}
 resume(){if(this.pausedAt!==null){this.pausedTotal+=this.clock()-this.pausedAt;this.pausedAt=null;}}
 stop(){this.ended=this.now();this.running=false;this.resume();}
 fail(message){
  this.error=message;
  const current=startupSteps.find(([id])=>this.steps[id].state!=='done');
  if(current&&this.steps[current[0]].state==='active')this.set(current[0],'error',message);
  this.stop();
 }
 snapshot(){
  const now=this.running?this.now():(this.ended??this.now()),o=this.observations;
  const steps=startupSteps.map(([id,label])=>({id,label,...this.steps[id],elapsedMs:this.steps[id].started===null?0:
   Math.max(0,(this.steps[id].finished??now)-this.steps[id].started)}));
  let id=steps.find(s=>s.state!=='done')?.id||'ready';
  const stale=this.running&&this.steps.camera.state==='done'&&o.lastPose!=null&&now-o.lastPose>=2000;
  if(stale)id='pose';
  const step=steps.find(s=>s.id===id),elapsedMs=stale?now-o.lastPose:step?.elapsedMs||0,waitSeconds=seconds(elapsedMs);
  const slow=elapsedMs>=8000;
  const text={
   permissions:['等待运动授权','请在浏览器弹窗中选择允许；若没有弹窗，可检查站点的运动访问设置。'],
   runtime:['加载引擎脚本','正在等待引擎脚本完成加载，可检查当前网络连接。'],
   slam:['准备追踪模块','正在等待追踪模块加载或初始化完成，此时移动手机不能加快这一步。'],
   camera:['等待相机启动','请检查浏览器或系统的相机弹窗；若已允许，可检查是否被其他应用占用。'],
   pose:[stale?'等待位姿更新':'等待首份位姿','相机已启动，但暂未收到新的有效位姿回调。可保持页面在前台，检查相机画面是否仍在更新。'],
   tracking:['建立空间定位',o.reason==='INITIALIZING'?'引擎仍报告初始化中。可尝试对准文字或不规则纹理，小幅左右移动，避免快速晃动。':
    '引擎尚未报告追踪正常，可查看上方原始状态。可尝试对准有纹理的区域，小幅左右移动。'],
   stability:['等待位姿稳定',o.stabilizerStatus==='pose-jump'?'显示位姿检测到跳变，正在等待恢复。请减慢移动，回看刚才的区域。':
    '应用需要连续正常追踪至少 500 ms，并获得有效显示位姿。请保持缓慢移动。'],
   surface:['寻找可选平面','定位已就绪。可略向下对准近处地面，或继续扫描桌面、墙面的纹理。'],
   content:['等待内容准备','空间定位与素材准备分别进行；当前仍在下载、解码或准备显卡数据。'],
   ready:['定位与内容已就绪','点击网格选择平面。'],
  }[id];
  const [title,hint]=text;
  const error=this.error||(step?.state==='error'?step.detail:null);
  return {attempt:this.attempt,running:this.running,paused:this.pausedAt!==null,elapsedMs:this.started===null?0:Math.max(0,now-this.started),
   firstTrackingReadyMs:this.firstReady===null?null:this.firstReady-this.started,firstTrackingReadyStages:this.firstReadyStages,steps,observations:{...o,lastPoseAgeMs:o.lastPose==null?null:Math.max(0,now-o.lastPose)},
   blocker:id,title:this.error||(step?.state==='error'?`${step.label}失败`:title),hint,waitSeconds,slow,error,
   detail:stale?`${seconds(now-o.lastPose)} 秒未收到有效位姿更新`:step?.detail||'所有阶段已完成'};
 }
}
