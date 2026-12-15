import {INTRO_PRESETS} from '../scene-preset.js';
import {validateIntro} from './opening.js';

// Links carry the authored cue sheet in the fragment, never file handles,
// audio or unrecognised metadata from an imported JSON document.
const limit=8192;
function cueSheet(source){
 const {version,title,subtitle,colors,particles,bpm,sound,interaction}=validateIntro(source);
 if(!colors.every(c=>typeof c==='string'))throw Error('无效的入场色值');
 const presets={};
 for(const id of INTRO_PRESETS){
  const line=source.presets[id],copy=presets[id]={};
  for(const field of ['duration','tunnel','book','card','title','impact']){
   if(line[field]!==undefined)copy[field]=line[field];
  }
 }
 return {version,title,subtitle,colors,particles,bpm,
  sound:{enabled:sound.enabled,gain:sound.gain,tuning:sound.tuning},
  interaction:{timeout:interaction.timeout,card:interaction.card,snap:interaction.snap},presets};
}

export function introFragment(config){
 if(!config)return '';
 try{
  const hash='#'+new URLSearchParams({introConfig:JSON.stringify(cueSheet(config))});
  return hash.length<=limit?hash:'';
 }catch{return '';}
}

export function readIntroLink(hash=globalThis.location?.hash){
 if(typeof hash!=='string'||hash.length>limit||!hash.startsWith('#'))return null;
 const values=new URLSearchParams(hash.slice(1)).getAll('introConfig');
 if(values.length!==1||values[0].length>4096)return null;
 try{return cueSheet(JSON.parse(values[0]));}catch{return null;}
}
