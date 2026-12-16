import {createScore} from './intro-score.js';
import {INTRO_PRESETS,INTRO_MODES} from '../scene-preset.js';

const clamp=v=>Math.max(0,Math.min(1,v));
const ramp=(t,a,b)=>clamp((t-a)/(b-a));
function smooth(t,a,b){
 const p=ramp(t,a,b);
 return p*p*(3-2*p);
}
const marks=['tunnel','book','card','title','impact'];
export function validateIntro(c){
 const num=(n,a,b)=>Number.isFinite(n)&&n>=a&&n<=b;
 const text=s=>typeof s==='string'&&s.trim().length&&[...s].length<=64;
 if(c?.version!==1||!text(c.title)||!text(c.subtitle)||
    !Array.isArray(c.colors)||c.colors.length!==3||!c.colors.every(v=>typeof v==='string'&&/^#[a-f0-9]{6}$/i.test(v))||
    !num(c.particles,0,1)||!num(c.bpm,45,200)||!num(c.sound?.gain,0,1)||
    !num(c.sound?.tuning,392,493)||typeof c.sound.enabled!=='boolean'||
    !num(c.interaction?.timeout,1,120)||typeof c.interaction.snap!=='boolean'||typeof c.interaction.card!=='boolean')
  throw Error('请检查片名、颜色、节拍、粒子、声音和互动设置');
 for(const id of INTRO_PRESETS){
  const l=c.presets?.[id],full=id==='wormhole-full'||id==='holo-totem';
  const sequence=marks.filter(k=>k==='impact'||(k==='tunnel'?id.startsWith('wormhole'):full));
  const ordered=l&&sequence.every((k,i)=>num(l[k],i?l[sequence[i-1]]+.25:0,l.duration-.08));
  if(!ordered||!num(l.duration,.2,45)||marks.some(k=>!sequence.includes(k)&&l[k]!==undefined)||
    (full&&(l.impact-l.title<1.4||l.title-l.card<.75))||
    (sequence.length>1&&l[sequence[0]]!==0))throw Error('请检查入场的时间顺序 · '+id);
 }
 return c;
}
export async function loadIntro(signal){
 const res=await fetch(new URL('./intro.json',import.meta.url),{signal,cache:'no-cache'});
 if(!res.ok)throw Error('入场配置读取失败 '+res.status);
 return validateIntro(await res.json());
}
export function sampleIntro(config,preset,t,turnAt=-Infinity){
 const line=config.presets[preset],{impact,duration,book:b,card:c,title:h}=line;
 const full=h!==undefined,hasTunnel=line.tunnel!==undefined;
 const material=preset==='stage-materialize',instant=preset==='instant';
 const tunnelEnd=b??impact;
 const title=full?ramp(t,h,impact):0;
 const stage=smooth(t,impact,duration);
 const actor=material?smooth(t,duration*.6,duration):instant?1:smooth(t,impact+.12*(duration-impact),duration);
 return {
  preset,config,time:t,duration,stage,actor,
  tunnel:hasTunnel?ramp(t,0,tunnelEnd):0,
  tunnelAlpha:hasTunnel?1-smooth(t,tunnelEnd-.28,tunnelEnd+.15):0,
  vaultAlpha:full?(b?smooth(t,b-.58,b+.12):1)*(1-smooth(t,impact-.05,impact+.24)):0,
  book:full?(t<c?.58*ramp(t,b,c):.58+.42*ramp(t,c,h)):0,
  bookAlpha:full?smooth(t,b,b+.36)*(1-smooth(t,h-.32,h+.32)):0,
  card:full?smooth(t,c-.18,c+.36)*(1-smooth(t,h-.32,h)):0,
  turn:turnAt===-Infinity?0:smooth(t,turnAt,turnAt+.64),
  title,titleAlpha:full?smooth(t,h,h+.42)*(1-smooth(t,impact-.28,impact+.07)):0,
  burst:instant||t<impact?0:Math.exp(-(t-impact)*5.7),
  dark:instant?1-stage:material?0:1-smooth(t,impact,impact+.28),
  chapter:t>=impact?'亮台':title>0?'题名':full&&t>=b?'序章':hasTunnel?'星轨':'序章'
 };
}

// This transport only chooses time positions. ShowClock remains the source of
// elapsed show time. The wait timeout counts visible, unpaused wall time.
export class Opening{
 constructor(clock){this.clock=clock;this.reset();}
 reset(){
  this.active=false;this.waiting=false;this.state=null;this.events=[];this.held=false;
  this.turnAt=-Infinity;this.elapsed=0;this.score=null;this.line=null;this.finished=false;
 }
 start(config,options){
  if(!INTRO_PRESETS.includes(options.preset)||!INTRO_MODES.includes(options.mode))throw Error('未知入场预设或模式');
  this.reset();
  const line=config.presets[options.preset];
  const gate=line.card!=null?line.card+.42:options.preset==='instant'?line.duration*.52:line.impact*.72;
  const score=this.prepared?.line===line?this.prepared.score:createScore(config,line);
  this.prepared={line,score};
  Object.assign(this,{active:true,config,line,score,gate,options:{...options},passed:options.mode!=='interactive'});
  this.clock.seek(0);
 }
 seek(t){
  this.clock.seek(Math.min(this.line.duration,Math.max(0,t)));
  this.waiting=false;this.elapsed=0;this.turnAt=-Infinity;
  this.passed=this.options.mode!=='interactive'||t>this.gate;
  this.events=[];
 }
 finish(reason){
  if(!this.active)return;
  this.events.push({kind:reason,time:this.clock.time});
  this.active=false;this.waiting=false;this.state=null;this.finished=true;
  this.clock.seek(0);
 }
 advance(kind='next'){
  if(!this.active)return false;
  if(kind==='skip'){this.finish(kind);return true;}
  const {mode}=this.options,{interaction}=this.config;
  if(mode==='auto'||kind==='snap'&&!interaction.snap)return false;
  const card=this.state?.card>.6;
  if(kind==='card'&&(!card||!interaction.card||this.turnAt!==-Infinity))return false;
  this.events.push({kind,time:this.clock.time});
  if(card&&this.turnAt===-Infinity)this.turnAt=this.clock.time;
  if(this.waiting||!this.passed){
   this.passed=true;this.waiting=false;
   if(this.clock.time<this.gate)this.clock.seek(this.gate);
  }else if(kind!=='card'){
   const jump=this.line.title!=null&&this.clock.time<this.line.title-.35?this.line.title-.25:this.line.impact-.12;
   if(this.clock.time<jump)this.clock.seek(jump);
  }
  return true;
 }
 tick(frame,playing,timeScale,dt,info,quality){
  if(this.waiting&&playing&&timeScale>0){
   this.elapsed+=Math.min(dt,.1);
   if(this.elapsed>=this.config.interaction.timeout)this.advance('timeout');
  }
  const step=()=>this.clock.tick(frame,{playing:playing&&!this.waiting,timeScale,
    bpm:this.config.bpm,score:this.score});
  let clock=step();
  if(!this.passed&&!this.waiting&&clock.time>=this.gate){
   this.clock.seek(this.gate);this.waiting=true;clock=step();
   this.events.push({kind:'hold',time:clock.time});
  }
  if(clock.time>=this.line.duration){
   this.finish('complete');
   return this.clock.tick(frame,{playing,timeScale,bpm:120});
  }
  const state=sampleIntro(this.config,this.options.preset,clock.time,this.turnAt);
  this.state={...state,mode:this.options.mode,waiting:this.waiting,canTurn:this.config.interaction.card&&this.turnAt===-Infinity,
   remaining:this.config.interaction.timeout-this.elapsed,reducedMotion:this.options.reducedMotion,
   info:{...info,chapter:state.chapter},quality};
  return clock;
 }
 dispose(){this.reset();this.prepared=null;this.config=null;}
}
