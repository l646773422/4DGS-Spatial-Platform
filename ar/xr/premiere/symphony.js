import {RangeSource} from './remote-sequence.js';

import {WindowTrack} from './window-track.js';

const HZ=48000,LEAD=6;
const finite=Number.isFinite;
export function symphony(meta,files,index,url){
 const duration=index.frames.length/index.fps;
 const {musicSHA256,musicOffsetSec,bpm,breathsSec,climaxSec,footContacts}=meta;
 const pcm=files.get('score.pcm'),song=files.get('music.ogg')??files.get('music.m4a');
 if(duration<45||duration>90||meta.schemaVersion!==1||
    !/^[0-9a-f]{64}$/.test(musicSHA256)||song?.sha256!==musicSHA256||
    !finite(musicOffsetSec)||musicOffsetSec<=-duration||musicOffsetSec>90||
    !Number.isSafeInteger(pcm?.bytes)||pcm.bytes%4||pcm.bytes>181*HZ*4||
    pcm.bytes/4/HZ+.05<duration+musicOffsetSec||!finite(bpm)||bpm<40||bpm>220)
  throw Error('Unmatched long choreography or score');
 if(!Array.isArray(breathsSec)||!breathsSec.length||!finite(climaxSec)||climaxSec>=duration-5||
    !breathsSec.every((t,i)=>finite(t)&&t>0&&t<duration&&(!i||t>breathsSec[i-1])))
  throw Error('Invalid choreography landmarks');
 const breath=breathsSec.filter(t=>t>=5&&t<climaxSec-.5).at(-1);
 if(!breath||meta.reviewed!==true||!Array.isArray(footContacts)||footContacts.length<2)
  throw Error('Missing approved foot contacts or breath');
 const sides=new Set();
 for(const [i,key] of footContacts.entries()){
  if(!finite(key.time)||key.time<0||key.time>duration||i&&key.time<=footContacts[i-1].time||!(key.left||key.right))
   throw Error('Invalid contact key');
  for(const side of ['left','right']){
   const foot=key[side];if(!foot)continue;
   if(!Array.isArray(foot.position)||foot.position.length!==3||!foot.position.every(finite)||
      !finite(foot.confidence)||foot.confidence<.8||foot.confidence>1)throw Error('Invalid foot label');
   sides.add(side);
  }
 }
 if(sides.size!==2)throw Error('Both soles must be reviewed');
 const line=Object.freeze({long:true,bpm,clipPeriod:duration,awakenAtSec:LEAD,openingDuration:10.5,firstDownbeatSec:LEAD,
  freezeAtSec:LEAD+breath,releaseAtSec:LEAD+climaxSec,finaleAtSec:LEAD+duration-4,
  dissolveAtSec:LEAD+duration-1.9,duration:LEAD+duration,petalAtSec:12,breathsSec});
 return {line,open:(audio,prelude)=>new WindowTrack(audio,new RangeSource(new URL('score.pcm',url),pcm.bytes),
  {duration:line.duration,offsetSec:musicOffsetSec-LEAD,lead:LEAD,prelude,fillToEnd:true})};
}
