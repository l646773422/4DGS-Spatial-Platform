// A prologue replaces the short opening. All authored anchors remain on the main score.
export const isNaturalReveal=mode=>mode==='theatre-lights'||mode==='first-light';
export const PROLOGUE=20;
export const VARIANT_PROLOGUE=24;
export const ANTIGRAVITY_PROLOGUE=18;
export const MAIN_CUES=['awaken','petal','freeze','release','dissolve'];
export function prologueDuration(opening){
 if(!opening?.enabled)return 0;
 if(opening.variant==='antigravity')return ANTIGRAVITY_PROLOGUE;
 return opening.variant&&opening.variant!=='default'?VARIANT_PROLOGUE:PROLOGUE;
}
export function presentationLine(show){
 const {timeline,opening,entryMode='statue-awaken'}=show;
 const introDuration=prologueDuration(opening);
 const mainOffsetSec=introDuration?introDuration-timeline.awakenAtSec:0;
 const line={...timeline,introDuration,mainOffsetSec,entryMode,
  introVariant:opening?.enabled?(opening.variant||'default'):null,
  duration:timeline.duration+mainOffsetSec,openingDuration:Math.max(.1,timeline.openingDuration+mainOffsetSec)};
 for(const key of MAIN_CUES)line[key+'AtSec']+=mainOffsetSec;
 // A quiet black-out chime breath precedes the downbeat in long prologue & drop modes.
 line.transitionSec=Math.max(0,line.awakenAtSec-(entryMode==='blackout-drop'?1.85:introDuration?1.25:.97));
 return line;
}

export function presentationTime(show,scoreTime){
 const intro=prologueDuration(show.opening);
 return scoreTime+(intro?intro-show.timeline.awakenAtSec:0);
}

export function mainTime(show,t){
 return Math.max(0,t-presentationTime(show,0));
}

// A normal short show plays the original score until a cue is explicitly configured.
export function usesTransition(line,audio){
 return !!(line?.continuous||line?.introDuration||line?.entryMode==='blackout-drop'||audio?.transitionCue);
}

export function mainTrack(audio){return audio.mainTrack??audio.source;}

export function trackSlots(audio){
 return [['introTrack',audio.introTrack],['transitionCue',audio.transitionCue],
  [audio.mainTrack?'mainTrack':'source',mainTrack(audio)]].filter(([,slot])=>slot);
}
