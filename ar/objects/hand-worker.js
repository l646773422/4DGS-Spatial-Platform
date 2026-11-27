// Classic worker: MediaPipe's WASM loader uses importScripts.
self.exports={};
importScripts('../vendor/objects/vision.js');

const vendor=new URL('../vendor/objects/',self.location.href);
const detector=(async()=>{
  const {FilesetResolver,HandLandmarker}=self.exports;
  const files=await FilesetResolver.forVisionTasks(new URL('wasm',vendor).href);
  return HandLandmarker.createFromOptions(files,{
    canvas:new OffscreenCanvas(1,1),
    baseOptions:{modelAssetPath:new URL('hand_landmarker.task',vendor).href},
    runningMode:'VIDEO',numHands:1,minHandDetectionConfidence:.55,minHandPresenceConfidence:.55,minTrackingConfidence:.6
  });
})();
detector.then(()=>postMessage({ready:true}),error=>postMessage({error:String(error)}));

self.onmessage=async({data})=>{
  try{
    const model=await detector,start=performance.now();
    const {pixels,width,height,time}=data;
    const bytes=new Uint8ClampedArray(pixels),row=width*4;
    const upright=new Uint8ClampedArray(bytes.length);
    for(let y=0;y<height;y++)upright.set(bytes.subarray(y*row,(y+1)*row),(height-1-y)*row);
    const result=model.detectForVideo(new ImageData(upright,width,height),time);
    postMessage({image:result.landmarks[0],world:result.worldLandmarks[0],inferenceMs:performance.now()-start});
  }catch(error){postMessage({error:String(error)});}
};
