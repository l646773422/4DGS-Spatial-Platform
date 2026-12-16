import {imageSlots,isShowId} from '../show-blueprint.js';

export function imageURL(id){
 if(!isShowId(id))throw Error('无效的图片编号');
 return new URL('../../content/local-media/images/'+id+'/image.png',import.meta.url);
}

async function bitmap(id,signal){
 const response=await fetch(imageURL(id),{signal,mode:'same-origin',redirect:'error'});
 if(!response.ok||response.headers.get('Content-Type')!=='image/png')throw Error('无法读取本机图片');
 const blob=await response.blob();
 if(blob.size>2*1024*1024)throw Error('图片过大');
 const image=await createImageBitmap(blob);
 if(image.width>1024||image.height>1024||signal.aborted){
  image.close();
  throw Error('图片已取消或超出尺寸');
 }
 return image;
}

export function releaseArtwork(artwork,keep){
 for(const [id,image] of artwork)if(!keep?.has(id))image?.close();
}

// Bitmaps are shared by the folio, sign and particle lettering. Each scene
// owns only its current set. Missing artwork uses the silhouette or title.
export async function loadArtwork(show,previous,signal){
 const ids=new Set(imageSlots(show).filter(([slot])=>show.opening.enabled||slot.startsWith('/opening/artist/'))
  .map(([,id])=>id));
 if(ids.size===previous.size&&[...ids].every(id=>previous.has(id)))return previous;
 const next=new Map();
 await Promise.all([...ids].map(async id=>{
  const image=previous.has(id)?previous.get(id):await bitmap(id,signal).catch(()=>null);
  next.set(id,image);
 }));
 if(signal.aborted){
  releaseArtwork(next,previous);
  signal.throwIfAborted();
 }
 return next;
}
