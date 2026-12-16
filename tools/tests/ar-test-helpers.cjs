// Click an unobstructed point on the actual rendered patch, using its world geometry.
async function tapSurface(page,kind='floor',offset={x:0,y:0}){
 await page.waitForFunction(kind=>arPrototype.surfaces.some(p=>p.kind===kind),kind);
 const screen=await page.evaluate(async ({kind,offset})=>{
  const plane=arPrototype.surfaces.find(p=>p.kind===kind),reality=arPrototype.state.mode==='preview'?arPrototype.previewReality:arPrototype.state.camera;
  const view=arPrototype.state.mode==='preview'?reality.view:null;
  function project(p){
   let camera;
   if(view)camera=[0,1,2,3].map(r=>view[r]*p.x+view[4+r]*p.y+view[8+r]*p.z+view[12+r]);
   else{
    const q=reality.rotation,dx=p.x-reality.position.x,dy=p.y-reality.position.y,dz=p.z-reality.position.z;
    const tx=2*(-q.y*dz+q.z*dy),ty=2*(-q.z*dx+q.x*dz),tz=2*(-q.x*dy+q.y*dx);
    camera=[dx+q.w*tx-q.y*tz+q.z*ty,dy+q.w*ty-q.z*tx+q.x*tz,dz+q.w*tz-q.x*ty+q.y*tx,1];
   }
   const projection=arPrototype.state.mode==='preview'?reality.intrinsics:window.testIntrinsics;
   const clip=[0,1,2,3].map(r=>camera.reduce((sum,v,k)=>sum+projection[k*4+r]*v,0));
   if(clip[3]<=0)return null;
   return {x:(clip[0]/clip[3]+1)*innerWidth/2,y:(1-clip[1]/clip[3])*innerHeight/2};
  }
  const {pickSurface}=await import(new URL('./surface-detection.js',location.href).href);
  const planes=arPrototype.surfaces.filter(p=>p.id!==arPrototype.placement.plane?.id);
  if(arPrototype.placement.plane)planes.push(arPrototype.placement.plane);
  const camera={...reality,intrinsics:arPrototype.state.mode==='preview'?reality.intrinsics:window.testIntrinsics};
  for(const u of [0,-.6,.6])for(const v of [0,-.6,.6]){
   const p=Object.fromEntries(['x','y','z'].map((key,k)=>[key,plane.origin[key]+plane.right[k]*plane.halfWidth*u+plane.front[k]*plane.halfDepth*v]));
   const screen=project(p);
   if(!screen)continue;
   screen.x+=offset.x;screen.y+=offset.y;
   const target={x:screen.x/innerWidth,y:screen.y/innerHeight},nearest=pickSurface(camera,planes,target);
   if(nearest?.plane.kind!==kind)continue;
   const next=pickSurface(camera,planes.filter(p=>p.id!==nearest.plane.id),target);
   if(next&&next.hit.distance-nearest.hit.distance<.05)continue;
   if(screen.x>5&&screen.y>5&&screen.x<innerWidth-5&&screen.y<innerHeight-5&&document.elementFromPoint(screen.x,screen.y)?.id==='camera')return screen;
  }
  return null;
 },{kind,offset});
 if(!screen)throw new Error('No unobstructed screen point for '+kind);
 await page.mouse.click(screen.x,screen.y);
 try{await page.waitForFunction(kind=>arPrototype.placement.phase==='preview'&&arPrototype.placement.kind===kind,kind,{timeout:3000});}
 catch(error){console.error('Surface tap failed',kind,screen,await page.evaluate(()=>({phase:arPrototype.placement.phase,kind:arPrototype.placement.kind,
  selected:arPrototype.placement.plane,planes:arPrototype.surfaces,events:arPrototype.state.events.slice(-4)})));throw error;}
 return screen;
}
const mockSurfaces=()=>{
 let modules=[],timer;
 window.testTracking='NORMAL';window.testX=0;window.testStarts=0;window.testRecenters=0;window.testHoldEngine=false;window.testSurfaceKind='table';
 window.testReason='';window.testNoPose=false;window.testPaused=false;
 window.XR8={loadChunk:async()=>{if(window.testHoldEngine)await new Promise(resolve=>window.finishEngine=resolve);},
  clearCameraPipelineModules(){modules=[];},addCameraPipelineModules(value){modules=value;window.testCameraModule=value.at(-1);},
  XrConfig:{device:()=>({MOBILE:1}),camera:()=>({BACK:1})},GlTextureRenderer:{pipelineModule:()=>({})},
  XrController:{configure(options){window.testEngineOptions=options;},updateCameraProjectionMatrix(){},pipelineModule:()=>({}),recenter(){window.testRecenters++;}},
  run({canvas}){
   window.testStarts++;const GLctx=canvas.getContext('webgl2',{alpha:false,antialias:false,depth:true});
   for(const m of modules)m.onStart?.({GLctx});
   timer=setInterval(()=>{
    if(window.testPaused)return;
    const f=1/Math.tan(48*Math.PI/360),aspect=canvas.width/canvas.height;
    window.testIntrinsics=[f/aspect,0,0,0,0,f,0,0,0,0,-1.0002,-1,0,0,-.020002,0];
    const tilt=({table:0,slope:30,wall:90})[window.testSurfaceKind]*Math.PI/180,worldPoints=[];
    if(window.testSurfaceKind!=='floor'&&window.testSurfaceKind!=='none')for(let i=-4;i<=4;i++)for(let j=-4;j<=4;j++)worldPoints.push({id:(i+4)*9+j+4,confidence:1,
     position:{x:i*.08,y:.65-Math.sin(tilt)*j*.08,z:-.9+Math.cos(tilt)*j*.08}});
    const reality={position:{x:window.testX,y:1.5,z:0},rotation:{x:-Math.sin(Math.PI/8),y:0,z:0,w:Math.cos(Math.PI/8)},trackingStatus:window.testTracking,trackingReason:window.testReason,intrinsics:window.testIntrinsics,worldPoints};
    for(const m of modules)m.onUpdate?.({processCpuResult:{reality:window.testNoPose?undefined:reality}});for(const m of modules)m.onRender?.();
   },30);
  },stop(){clearInterval(timer);},pause(){window.testPaused=true;for(const m of modules)m.onPaused?.();},resume(){window.testPaused=false;for(const m of modules)m.onResume?.();}};
};
async function overflowAction(page,id){
 if(!await page.locator('#'+id).isVisible())await page.click('#menuButton');
 await page.click('#'+id);
}
async function openDiagnostics(page){await overflowAction(page,'detailsButton');}
async function openCalibration(page){
 if(await page.locator('#appearance').getAttribute('open')===null)await page.click('#appearance summary');
 await page.click('#fitGround');
}
module.exports={tapSurface,mockSurfaces,overflowAction,openDiagnostics,openCalibration};
