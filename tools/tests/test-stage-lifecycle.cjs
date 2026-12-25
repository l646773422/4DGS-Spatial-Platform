'use strict';
// Exercise a single WebGL context across replacements. Check deletion, not
// just reachability after GC, including maps that never reached a material.
const assert=require('node:assert/strict');
const {monitorGL}=require('../stages/soak-driver.cjs');
const {run}=require('./show-browser.cjs');

const pavilion=process.argv.includes('--pavilion');
run(pavilion?'pavilion-lifecycle':'stage-lifecycle',async({page,origin,save})=>{
 await page.addInitScript(monitorGL);
 await page.goto(origin+'/ar/content/catalog.json?stageOpt=1&ritual=1');
 const rows=await page.evaluate(async pavilion=>{
  const T=await import('/ar/vendor/three/build/three.module.min.js');
  const {ThreeStageHost}=await import('/ar/xr/objects/stage/three-stage-host.js');
  const gl=document.createElement('canvas').getContext('webgl2');
  const check=(ok,msg)=>{if(!ok)throw Error(msg);};
  const ids=['snowfield-sunrise','steppe-horizon','dunhuang-grotto'];
  const width=256,height=144;
  const camera=new T.PerspectiveCamera(68,width/height,.06,600);
  camera.position.set(0,1.5,4.2);
  camera.updateMatrixWorld();
  const view={eye:'left',viewport:{x:0,y:0,width,height},matrix:camera.matrixWorld.elements,
   viewMatrix:camera.matrixWorldInverse.elements,projection:camera.projectionMatrix.elements};
  const scene={stageRoot:{center:[0,0,0],yaw:0,matrix:new T.Matrix4().elements},
   intro:{reducedMotion:false},motions:[],stageState:{light:1,reveal:1,pulse:0,solarAge:4},
   clock:{time:13.5,stageTime:13.5,bass:0,mid:0,high:0,pulse:0,onset:0}};
  async function draw(host){
   const fb=gl.createFramebuffer(),buffers=[];
   gl.bindFramebuffer(gl.FRAMEBUFFER,fb);
   function attach(at,format){
    const buffer=gl.createRenderbuffer();buffers.push(buffer);
    gl.bindRenderbuffer(gl.RENDERBUFFER,buffer);
    gl.renderbufferStorage(gl.RENDERBUFFER,format,width,height);
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER,at,gl.RENDERBUFFER,buffer);
   }
   attach(gl.COLOR_ATTACHMENT0,gl.RGBA8);attach(gl.DEPTH_ATTACHMENT,gl.DEPTH_COMPONENT24);
   check(gl.checkFramebufferStatus(gl.FRAMEBUFFER)===gl.FRAMEBUFFER_COMPLETE,'incomplete target');
   gl.clear(gl.COLOR_BUFFER_BIT|gl.DEPTH_BUFFER_BIT);
   try{
    const start=performance.now();
    for(let frameId=0;!host.warmed;frameId++){
     check(performance.now()-start<30000,'warm-up timeout');
     host.update({frameId,time:0,framebufferWidth:width,framebufferHeight:height},scene,'opaque');
     for(const pass of ['A','C'])host.draw(pass,view,fb);
     if(!host.warmed)await new Promise(requestAnimationFrame);
    }
    const d=host.diagnostics();
    check(d.calls>0&&d.textures>0&&d.ledger.ktx2Bytes>0&&d.stageExperiments.stageOpt,'no stage draw');
    let samplers=0;
    for(const {program} of host.renderer.info.programs){
     let count=0;
     for(let i=0;i<gl.getProgramParameter(program,gl.ACTIVE_UNIFORMS);i++){
      const u=gl.getActiveUniform(program,i);
      if([gl.SAMPLER_2D,gl.SAMPLER_CUBE,gl.SAMPLER_2D_ARRAY].includes(u.type))count+=u.size;
     }
     samplers=Math.max(samplers,count);
    }
    check(samplers<=gl.getParameter(gl.MAX_TEXTURE_IMAGE_UNITS),'sampler budget');
    return {calls:d.calls,textures:d.textures,samplers,bytes:d.ledger.textureBytes};
   }finally{
    gl.bindFramebuffer(gl.FRAMEBUFFER,null);gl.deleteFramebuffer(fb);
    for(const buffer of buffers)gl.deleteRenderbuffer(buffer);
   }
  }
  const result=[];
  for(let round=0;round<20;round++){
   for(const cancel of [true,false]){
    const id=pavilion?'celestial-pavilion':ids[(round+(cancel?1:0))%ids.length];
    const host=new ThreeStageHost(gl,{production:true});
    const caps=host.renderer.capabilities;
    if(round<2)caps.maxTextureSize=2048;
    const panoramaWidth=caps.maxTextureSize>=4096?4096:2048;
    const controller=new AbortController(),maps=new Map(),sources=new Set();
    const phase=cancel?(pavilion?['textures-upload','assets-ready','pavilion-sky','pavilion-sky'][round%4]:
     round===12?'steppe-skyline':round===15?'steppe-clouds':
     round===14?'snowfield-ridges':round===17?'snowfield-cirrus':round===11?'snowfield-air':
     round===8?'snowfield-lake':round===7?'grotto-pavement':round===10?'grotto-desert':
     ['textures-upload','assets-ready','generated','generated'][round%4]):null;
    const targets=new Map(),bind=host.renderer.setRenderTarget.bind(host.renderer);
    host.renderer.setRenderTarget=(rt,...rest)=>{
     if(rt&&/^(Steppe|Snowfield|Grotto|Pavilion) /.test(rt.texture.name)&&!targets.has(rt)){
      const t=rt.texture,panorama=['Steppe skyline','Snowfield ridges','Pavilion panorama'].includes(t.name);
      check(!rt.depthBuffer&&t.generateMipmaps===panorama,'unexpected attachments for '+t.name);
      if(panorama){
       check(rt.width===panoramaWidth&&rt.height===panoramaWidth*(t.name==='Steppe skyline'?3/16:1/4),t.name+' resolution');
       check(t.wrapS===T.RepeatWrapping&&t.minFilter===T.LinearMipmapLinearFilter&&t.magFilter===T.LinearFilter&&
        t.anisotropy===Math.min(4,host.renderer.capabilities.getMaxAnisotropy()||1),t.name+' filtering');
      }
      targets.set(rt,0);
      rt.addEventListener('dispose',()=>targets.set(rt,targets.get(rt)+1));
     }
     return bind(rt,...rest);
    };
    window.premiere={trace:{step(name){if(name===phase)controller.abort();}}};
    const proto=T.DataTexture.prototype,update=Object.getOwnPropertyDescriptor(T.Texture.prototype,'needsUpdate').set;
    Object.defineProperty(proto,'needsUpdate',{configurable:true,set(value){
     update.call(this,value);
     // ShaderMaterial.clone briefly clones uniform wrappers during
     // reconstruction. The stage registers only the original source.
     if(!value||sources.has(this.source))return;
     if(this.name==='Pavilion ink'||this.name==='Pavilion wind slopes'||
        this.name==='Periodic colour detail'||this.name==='Painted silk'||(this.image.width===2048&&this.image.height===1)){
      sources.add(this.source);
      maps.set(this,0);
      this.addEventListener('dispose',()=>maps.set(this,maps.get(this)+1));
      if(phase==='generated')controller.abort();
     }
    }});
    let stats;
    try{
     await host.load(id,controller.signal,{profile:'premiere-v2'});
     check(!cancel,'missed cancellation at '+phase);
     stats=await draw(host);
     check(maps.size===(id===ids[1]||id==='snowfield-sunrise'?1:2),id+' generated '+[...maps.keys()].map(m=>m.name));
     for(const map of maps.keys()){
      if(map.name==='Pavilion ink')check(maps.get(map)===1,'bake source retained');
      else check(host.renderer.properties.get(map).__webglTexture,'unused '+map.name);
     }
     if(id==='snowfield-sunrise'){
      const strip=host.box.A.getObjectByName('Horizon').material.uniforms.mountainMap.value;
      check(!host.box.A.getObjectByName('Seracs')&&host.box.A.getObjectByName('Drifts'),'snowfield foreground');
      check(strip.image.width===panoramaWidth&&strip.image.height===panoramaWidth/4&&strip.format===T.RGBAFormat&&
       strip.type===T.UnsignedByteType&&strip.name==='Snowfield ridges','mountain panorama');
     }
     if(pavilion){
      const moon=host.box.A.getObjectByName('Wax moon'),pool=host.box.A.getObjectByName('Mirror pool');
      const sky=moon.material.uniforms.pavilionSkyMap.value;
      check(sky===pool.material.uniforms.pavilionSkyMap.value&&sky.image.width===panoramaWidth&&sky.image.height===panoramaWidth/4,'shared panorama');
      for(const [name,count] of [['Water reeds',128],['Floating lotus leaves',24],['Fireflies',24]]){
       check(host.box.A.getObjectByName(name).geometry.instanceCount===count,name+' density');
      }
      check(!moon.material.transparent&&!moon.material.depthWrite&&moon.renderOrder>pool.renderOrder,'opaque sky order');
     }
    }catch(error){
     if(!cancel||!controller.signal.aborted||error.name!=='AbortError')throw error;
     if(phase==='generated')check(maps.size>0,'missing partial upload');
    }finally{
     delete proto.needsUpdate;
     host.dispose();host.dispose();
    }
    for(const [map,n] of maps)check(n===1,map.name+' disposed '+n+' times');
    const names=pavilion?['Pavilion panorama']:id===ids[1]?['Steppe skyline','Steppe clouds']:
     id===ids[0]?['Snowfield ridges','Snowfield cirrus','Snowfield air','Snowfield lake']:['Grotto pavement','Grotto desert'];
    const expected=!cancel||phase==='pavilion-sky'||phase==='steppe-clouds'||phase==='snowfield-lake'||phase==='grotto-desert'?names.length:
     phase==='snowfield-air'?3:
     phase==='snowfield-cirrus'?2:
     phase==='steppe-skyline'||phase==='snowfield-ridges'||phase==='grotto-pavement'?1:0;
    check(targets.size===expected,'unexpected target count at '+phase+': '+targets.size);
    [...targets.keys()].forEach((rt,i)=>check(rt.texture.name===names[i],'unexpected target '+rt.texture.name));
    for(const [rt,n] of targets)check(n===1,rt.texture.name+' disposed '+n+' times');
    const glError=gl.getError(),handles=window.__handles(gl);
    check(!gl.isContextLost()&&!glError,id+' GL '+glError);
    for(const [kind,h] of Object.entries(handles))
     check(h.created===h.deleted&&h.reachable===0,id+' '+kind+' '+JSON.stringify(h));
    result.push({round,id,phase,glError,handles,maps:[...maps.keys()].map(m=>m.name),
     targets:[...targets.keys()].map(rt=>rt.texture.name),...stats});
   }
  }
  return result;
 },pavilion);
 save('cycles',rows);
 assert.equal(rows.length,40);
 return {loaded:rows.filter(r=>!r.phase).length,cancelled:rows.filter(r=>r.phase).length,
  maxSamplers:Math.max(...rows.map(r=>r.samplers||0)),handles:rows.at(-1).handles};
});
