export function programmeLine(timeline){
 const {awakenAtSec:wake,freezeAtSec:freeze}=timeline;
 return Object.freeze({...timeline,firstDownbeatSec:wake,coreUntilSec:Math.max(0,wake-2.55),
  twilightUntilSec:wake+.1,petalUntilSec:timeline.long?timeline.petalAtSec+4:freeze});
}

export const shortForm=programmeLine({duration:28,bpm:120,awakenAtSec:6,petalAtSec:12,
 freezeAtSec:16,releaseAtSec:18,dissolveAtSec:26.2,clipPeriod:10,openingDuration:10.5});

export function assertCueSheet(line,clipLength=line.clipPeriod){
 const {duration,bpm,awakenAtSec:wake,firstDownbeatSec,petalAtSec:petal,freezeAtSec:freeze,
  releaseAtSec:release,dissolveAtSec:dissolve,clipPeriod,openingDuration}=line;
 const nodes=line.long?[0,wake,freeze,release,dissolve,duration]:[0,wake,petal,freeze,release,dissolve,duration];
 if(![...nodes,bpm,clipPeriod,clipLength,openingDuration].every(Number.isFinite)||
    !(duration>=5&&duration-(line.introDuration?line.mainOffsetSec:0)<=180&&bpm>=40&&bpm<=220&&clipPeriod>0&&clipLength>0&&
      wake===firstDownbeatSec&&openingDuration>0)||
    nodes.some((t,i)=>i>0&&t-nodes[i-1]<.2-1e-9))throw Error('Invalid cue sheet');
 return line;
}
