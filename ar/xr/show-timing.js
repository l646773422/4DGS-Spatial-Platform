// A prologue replaces the short opening. All authored anchors remain on the main score.
export const PROLOGUE=14;
export const MAIN_CUES=['awaken','petal','freeze','release','dissolve'];
export function presentationLine(show){
 const {timeline,opening,entryMode='statue-awaken'}=show;
 const introDuration=opening?.enabled?PROLOGUE:0;
 const mainOffsetSec=introDuration?introDuration-timeline.awakenAtSec:0;
 const line={...timeline,introDuration,mainOffsetSec,entryMode,
  duration:timeline.duration+mainOffsetSec,openingDuration:Math.max(.1,timeline.openingDuration+mainOffsetSec)};
 for(const key of MAIN_CUES)line[key+'AtSec']+=mainOffsetSec;
 // Exactly one short, non-interactive breath precedes the downbeat in drop mode.
 line.transitionSec=Math.max(0,line.awakenAtSec-(entryMode==='blackout-drop'?1.85:.97));
 return line;
}

export function presentationTime(show,scoreTime){
 return scoreTime+(show.opening?.enabled?PROLOGUE-show.timeline.awakenAtSec:0);
}

export function mainTime(show,t){
 return Math.max(0,t-presentationTime(show,0));
}

// A normal short show plays the original score until a cue is explicitly configured.
export function usesTransition(line,audio){
 return !!(line?.introDuration||line?.entryMode==='blackout-drop'||audio?.transitionCue);
}

export function mainTrack(audio){return audio.mainTrack??audio.source;}

export function trackSlots(audio){
 return [['introTrack',audio.introTrack],['transitionCue',audio.transitionCue],
  [audio.mainTrack?'mainTrack':'source',mainTrack(audio)]].filter(([,slot])=>slot);
}
