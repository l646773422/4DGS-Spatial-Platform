export const MAX_HAND_AGE=180;

export class CameraHand {
  constructor(gl,onHand,onStatus){
    this.gl=gl;this.onHand=onHand;this.onStatus=onStatus;this.last=-Infinity;this.epoch=0;
    this.texture=gl.createTexture();this.fbo=gl.createFramebuffer();
    this.startWorker();
  }

  startWorker(){
    try{
      this.worker=new Worker(new URL('./hand-worker.js',import.meta.url));
      this.worker.onmessage=({data})=>{
        if(data.ready){this.markReady('worker');return;}
        if(data.error){this.workerError(data.error);return;}
        this.deliver(data);
      };
      this.worker.onerror=event=>{event.preventDefault();this.workerError(event.message||'Worker 无法启动');};
      this.timeout=setTimeout(()=>this.workerError('Worker 加载超时'),18000);
    }catch(error){this.workerError(error.message);}
  }

  markReady(thread){
    clearTimeout(this.timeout);this.ready=true;this.thread=thread;this.onStatus('');
  }

  deliver(data){
    const pending=this.pending;this.pending=null;
    if(pending&&pending.epoch===this.epoch&&performance.now()-pending.time<=MAX_HAND_AGE)this.onHand({...pending,...data});
  }

  workerError(message){
    if(this.ready){this.fail(message);return;}
    clearTimeout(this.timeout);this.worker?.terminate();this.worker=null;
    this.startMain();
  }

  async startMain(){
    this.onStatus('正在使用兼容模式加载手部识别');
    let expired=false;
    this.timeout=setTimeout(()=>{expired=true;this.fail('兼容模式加载超时');},23000);
    try{
      const {FilesetResolver,HandLandmarker}=await import('../vendor/objects/vision-main.js');
      const vendor=new URL('../vendor/objects/',import.meta.url);
      const files=await FilesetResolver.forVisionTasks(new URL('wasm',vendor).href);
      const model=await HandLandmarker.createFromOptions(files,{canvas:document.createElement('canvas'),
        baseOptions:{modelAssetPath:new URL('hand_landmarker.task',vendor).href},runningMode:'VIDEO',numHands:1,
        minHandDetectionConfidence:.55,minHandPresenceConfidence:.55,minTrackingConfidence:.6});
      if(this.disposed||expired){model.close();return;}
      this.main=model;this.markReady('main');
    }catch(error){if(!this.disposed&&!expired)this.fail(error.message);}
  }

  inferMain(pixels,width,height,time){
    setTimeout(()=>{
      if(!this.main||this.pending?.time!==time)return;
      if(this.pending.epoch!==this.epoch){this.pending=null;return;}
      try{
        const start=performance.now(),row=width*4,upright=new Uint8ClampedArray(pixels.length);
        for(let y=0;y<height;y++)upright.set(pixels.subarray(y*row,(y+1)*row),(height-1-y)*row);
        const result=this.main.detectForVideo(new ImageData(upright,width,height),time);
        this.deliver({image:result.landmarks[0],world:result.worldLandmarks[0],inferenceMs:performance.now()-start});
      }catch(error){this.fail(error.message);}
    },0);
  }

  fail(message){
    clearTimeout(this.timeout);this.ready=false;this.worker?.terminate();this.worker=null;this.main?.close();this.main=null;this.pending=null;
    this.onStatus(`手部识别未就绪 · ${message}`);
  }

  invalidate(){this.epoch++;}

  capture(time,projection,view){
    if(this.pending&&time-this.pending.time>1800){this.fail('推理超时，请从菜单重启手部识别');return;}
    if(!this.ready||this.pending||time-this.last<(this.main?88:62))return;
    const gl=this.gl,w=gl.drawingBufferWidth,h=gl.drawingBufferHeight;
    if(!w||!h)return;
    const ratio=Math.min(1,448/Math.max(w,h)),width=Math.round(w*ratio),height=Math.round(h*ratio);
    const read=gl.getParameter(gl.READ_FRAMEBUFFER_BINDING),draw=gl.getParameter(gl.DRAW_FRAMEBUFFER_BINDING);
    const scissor=gl.isEnabled(gl.SCISSOR_TEST),pack=gl.getParameter(gl.PIXEL_PACK_BUFFER_BINDING);
    try{
      gl.disable(gl.SCISSOR_TEST);
      gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER,this.fbo);
      if(this.width!==width||this.height!==height){
        const bound=gl.getParameter(gl.TEXTURE_BINDING_2D),unpack=gl.getParameter(gl.PIXEL_UNPACK_BUFFER_BINDING);
        gl.bindBuffer(gl.PIXEL_UNPACK_BUFFER,null);gl.bindTexture(gl.TEXTURE_2D,this.texture);
        gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.LINEAR);
        gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA8,width,height,0,gl.RGBA,gl.UNSIGNED_BYTE,null);
        gl.framebufferTexture2D(gl.DRAW_FRAMEBUFFER,gl.COLOR_ATTACHMENT0,gl.TEXTURE_2D,this.texture,0);
        gl.bindTexture(gl.TEXTURE_2D,bound);gl.bindBuffer(gl.PIXEL_UNPACK_BUFFER,unpack);
        if(gl.checkFramebufferStatus(gl.DRAW_FRAMEBUFFER)!==gl.FRAMEBUFFER_COMPLETE)throw new Error('相机取帧缓冲区不可用');
        this.width=width;this.height=height;
      }
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER,null);
      gl.blitFramebuffer(0,0,w,h,0,0,width,height,gl.COLOR_BUFFER_BIT,gl.LINEAR);
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER,this.fbo);gl.bindBuffer(gl.PIXEL_PACK_BUFFER,null);
      const pixels=new Uint8Array(width*height*4);
      gl.readPixels(0,0,width,height,gl.RGBA,gl.UNSIGNED_BYTE,pixels);
      this.last=time;this.pending={time,projection,view,aspect:w/h,width,height,epoch:this.epoch};
      if(this.worker)this.worker.postMessage({pixels:pixels.buffer,width,height,time},[pixels.buffer]);
      else this.inferMain(pixels,width,height,time);
    }catch(error){this.fail(error.message);}
    finally{
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER,read);gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER,draw);
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER,pack);if(scissor)gl.enable(gl.SCISSOR_TEST);
    }
  }

  dispose(){
    this.disposed=true;clearTimeout(this.timeout);this.worker?.terminate();this.main?.close();this.main=null;this.pending=null;
    this.gl.deleteFramebuffer(this.fbo);this.gl.deleteTexture(this.texture);
  }
}
