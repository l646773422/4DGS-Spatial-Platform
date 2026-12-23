import {shortForm} from '../../premiere/cue-sheet.js';

// Private to the short, unedited library programmes. The natural venues
// keep their continuous main score, but share the same 28 s cue sheet.
const firstLight=new Set(['snowfield-sunrise','steppe-horizon','dunhuang-grotto']);
const statue=new Set(['celestial-pavilion','prism-nova','abyssal-aurora','cyber-observatory','neon-arena']);
const anchors=['duration','bpm','clipPeriod','openingDuration','awakenAtSec','petalAtSec',
 'freezeAtSec','releaseAtSec','dissolveAtSec'];

export function ritualStage(show,line){
 const id=show.id,natural=firstLight.has(id);
 if(!natural&&!statue.has(id))return null;
 if(show.stage.id!==id||show.meta?.baseStageId!==id||show.stage.reducedMotion||
  show.opening?.enabled||line.long||line.introDuration!==0||line.mainOffsetSec!==0||
  line.entryMode!==(natural?'first-light':'statue-awaken')||!!line.continuous!==natural)return null;
 for(const key of anchors)if(line[key]!==shortForm[key])return null;
 return id;
}

function ease(a,b,t){
 const x=Math.max(0,Math.min(1,(t-a)/(b-a)));
 return x*x*(3-2*x);
}
function pulse(t,a,b,c,d){return ease(a,b,t)*(1-ease(c,d,t));}

// The vector is owned by one live set and written once before either eye.
// Keep a moving coordinate parked until its contribution has faded out,
// then return even the unused lanes to zero. Never integrate a frame delta.
export function writeRitual(out,id,t,state){
 if(!id||id!==state.id||!(t>0&&t<9))return out.set(0,0,0,0);
 const end=1-ease(8.62,8.98,t);
 switch(id){
  case 'snowfield-sunrise':{
   const wake=pulse(t,2,2.42,4.21,4.8);
   return out.set(wake,2.67*ease(2,4.8,t)*(1-ease(4.8,5.38,t)),0,0);
  }
  case 'steppe-horizon':{
   // A second aperture moves across the field. The principal passage,
   // its first-beat spotlight and the subsequent widening stay separate.
   const gap=.55*pulse(t,1.5,2.35,4.42,5.2),rest=1-ease(5.2,5.6,t);
   const center=2.16*ease(1.5,5.2,t)*rest;
   return out.set(gap,center,2.28*gap,state.effects?.beams===false?0:gap);
  }
  case 'dunhuang-grotto':{
   // The old last wick has finished by 8.1. Only then release the override.
   const burn=pulse(t,2,2.43,8.1,8.61);
   return out.set(burn,Math.min(4,Math.max(0,t-2))*end,.47*pulse(t,4.85,6.04,6.53,8.6),0);
  }
  case 'celestial-pavilion':
   return out.set(pulse(t,1.21,2.18,6.37,8.32),ease(1.85,6.18,t)*end,0,0);
  case 'prism-nova':{
   const sweep=pulse(t,2.02,3.22,6.39,8.47)*(1-(state.hold??0));
   const phase=ease(2,6.84,t)*end;
   const beam=state.effects?.beams===false?0:sweep;
   return out.set(sweep,phase,.86*beam*Math.sin(Math.PI*phase),beam);
  }
  case 'abyssal-aurora':
   // Ordered as the four index ranges in the existing single curtain mesh.
   return out.set(pulse(t,1.34,2.53,3.18,5.23),pulse(t,2.21,3.41,4.03,6.15),
    pulse(t,3.11,4.38,5.01,7.24),pulse(t,4.04,5.71,6.19,8.83));
  case 'cyber-observatory':
   // A reversible local phase lead in seconds. Leave the lift on score time.
   return out.set(1.73*pulse(t,1.22,5.17,5.43,8.92),0,0,0);
  case 'neon-arena':
   return out.set(pulse(t,1.31,2.53,6.11,7.37),ease(1.68,5.87,t)*end,
    pulse(t,5.52,6,6.05,6.93),0);
  default:return out.set(0,0,0,0);
 }
}
