const assert=require('node:assert/strict');
const fs=require('node:fs');
const http=require('node:http');
const path=require('node:path');
const {chromium}=require(process.env.PLAYWRIGHT_MODULE||'playwright');
const {mockSurfaces}=require('./ar-test-helpers.cjs');

function mockHands(){
  const NativeWorker=window.Worker;
  window.Worker=class extends NativeWorker{
    constructor(url,...args){
      if(!String(url).endsWith('/hand-worker.js')){super(url,...args);return;}
      const worker={postMessage(){queueMicrotask(()=>worker.onmessage?.({data:{...window.testHand,inferenceMs:7}}));},terminate(){}};
      setTimeout(()=>worker.onmessage?.({data:{ready:true}}),20);
      return worker;
    }
  };
}

async function packageHost(root){
  const mime={'.html':'text/html','.js':'text/javascript','.css':'text/css','.json':'application/json','.wasm':'application/wasm','.obj':'text/plain'};
  const server=http.createServer((req,res)=>{
    const route=new URL(req.url,'http://localhost').pathname.replace(/^\/(?:ar|4dgs)\//,'');
    const file=path.resolve(root,route||'index.html');
    if(!file.startsWith(root+path.sep)||!fs.existsSync(file)||!fs.statSync(file).isFile()){res.writeHead(404).end();return;}
    res.writeHead(200,{'Content-Type':mime[path.extname(file)]||'application/octet-stream'});fs.createReadStream(file).pipe(res);
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));return server;
}

(async()=>{
  const packaged=process.env.MOBILE_PACKAGE_ROOT;
  const server=packaged?await packageHost(path.resolve(packaged)):null;
  const origin=server?`http://127.0.0.1:${server.address().port}`:process.env.TEST_ORIGIN;
  assert.ok(origin,'Set TEST_ORIGIN or MOBILE_PACKAGE_ROOT');
  const browser=await chromium.launch({headless:true,executablePath:process.env.CHROME_EXECUTABLE,args:['--enable-unsafe-swiftshader']});
  const errors=[];
  const open=async(prefix,probe,handMode,demo,grab)=>{
    const page=await browser.newPage({viewport:{width:390,height:780},hasTouch:true,isMobile:true,ignoreHTTPSErrors:true});
    page.on('pageerror',error=>errors.push(error.message));await page.addInitScript(mockSurfaces);
    if(handMode==='mock')await page.addInitScript(mockHands);
    if(handMode==='main')await page.addInitScript(()=>{
      const NativeWorker=window.Worker;
      window.Worker=class extends NativeWorker{
        constructor(url,...args){if(String(url).endsWith('/hand-worker.js'))throw new Error('Worker WebGL unavailable');super(url,...args);}
      };
    });
    await page.goto(`${origin}/${prefix}/?experience=ar&objects=${probe?'probe':'1'}${demo?'&demo='+demo:''}${grab?'&grab='+grab:''}`);
    await page.click('#start');
    await page.waitForFunction(()=>Number(document.querySelector('#objectDock').dataset.planes)>0&&
      arPrototype.surfaces.some(p=>p.kind==='table'));
    return page;
  };
  const locate=async(page,marker=false)=>page.evaluate(async marker=>{
    const {project}=await import('./objects/hand-space.js');const {cameraView}=await import('./gl-renderer.js');
    const {point}=await import('./spatial/math.js');
    const p=marker?arPrototype.objects.marker:Object.values(arPrototype.surfaces.find(p=>p.kind==='table').origin);
    const camera=arPrototype.state.camera;
    const uv=project(window.testIntrinsics,point(cameraView(camera.position,camera.rotation),p));
    return {xy:[uv[0]*innerWidth,uv[1]*innerHeight],p};
  },marker);
  const animate=async(page,tip,closed,imageOnly=false)=>{
    const mock=await page.evaluate(async tip=>{
      const {cameraView}=await import('./gl-renderer.js');const {point}=await import('./spatial/math.js');
      const camera=arPrototype.state.camera;
      return {p:point(cameraView(camera.position,camera.rotation),tip),intrinsics:window.testIntrinsics};
    },tip);
    const {makeHand}=await import('./mobile-hand-fixture.mjs');const {project}=await import('../../ar/objects/hand-space.js');
    const frame=makeHand(mock.p,closed,mock.intrinsics,project);
    if(imageOnly)delete frame.world;
    await page.evaluate(frame=>window.testHand=frame,frame);
  };
  const calibrate=async page=>{
    await page.click('#objectCalibrate');
    await page.waitForFunction(()=>window.arPrototype?.objects?.marker);
    const {p}=await locate(page,true);
    await animate(page,p,false);
    await page.waitForFunction(()=>window.arPrototype?.objects?.calibrations===1,undefined,{timeout:10000});
  };
  const selectAsset=async(page,id)=>{
    await page.click('#objectAdd');await page.selectOption('#objectPreset',id);await page.click('#objectSelect');
  };
  const size=async(page,factor)=>{
    if(!await page.locator('#objectSizePanel').isVisible())await page.click('#objectSize');
    await page.locator('#objectSizeRange').evaluate((input,factor)=>{
      input.value=String(factor);
      input.dispatchEvent(new Event('input',{bubbles:true}));input.dispatchEvent(new Event('change',{bubbles:true}));
    },factor);
    await page.waitForFunction(factor=>document.querySelector('#objectSizeValue').textContent.startsWith(`${factor}×`),factor);
    await page.click('#objectSize');
  };
  const placement=async(page,x,y)=>{
    await page.touchscreen.tap(x,y);
    await page.locator('#objectConfirm').waitFor({state:'visible'});
    await page.click('#objectConfirm');
  };
  const occlusion=async page=>page.evaluate(async()=>{
    const {ObjectRenderer}=await import('./objects/renderer.js');
    const {demoObject,loadCatalog,loadObject}=await import('./objects/assets.js');
    const {cameraPoint}=await import('./objects/hand-space.js');
    const {perspective}=await import('./gl-renderer.js');
    const {identity}=await import('./spatial/math.js');
    const canvas=document.createElement('canvas');canvas.width=canvas.height=256;
    const gl=canvas.getContext('webgl2',{alpha:true,antialias:false}),renderer=new ObjectRenderer(gl);
    const signal=new AbortController().signal;
    const assets=await loadCatalog(signal),actual=await loadObject(assets.find(item=>item.id==='yes_hand'),signal);
    const projection=perspective(1),view=identity(),pixels=new Uint8Array(256*256*4),results=[];
    try{
      for(const asset of [demoObject('ball'),actual]){
        renderer.add(asset);
        let distance=.55;
        const item={asset,body:{rotation:()=>({x:0,y:0,z:0,w:1}),translation:()=>({x:0,y:0,z:-distance})}};
        const render=hand=>{gl.clearColor(0,0,0,0);gl.clear(gl.COLOR_BUFFER_BIT);renderer.draw(projection,view,[item],hand);};
        render(null);gl.readPixels(0,0,256,256,gl.RGBA,gl.UNSIGNED_BYTE,pixels);
        const index=pixels.findIndex((v,i)=>i%4===3&&v>248&&pixels[i-3]>105&&pixels[i-1]<205);
        if(index<0)throw new Error(`No opaque test pixel for ${asset.name}`);
        const pixel=(index-3)/4,x=pixel%256,y=Math.floor(pixel/256),baseline=pixels.slice(index-3,index+1);
        const sample=depth=>{
          const joint=cameraPoint(projection,[(x+.5)/256,1-(y+.5)/256],depth);
          const color=[.15,.95,.98],joints=Array(21).fill(joint);
          render({joints,color});
          const bytes=new Uint8Array(4);gl.readPixels(x,y,1,1,gl.RGBA,gl.UNSIGNED_BYTE,bytes);
          return Array.from(bytes.slice(0,3)).reduce((sum,v,k)=>sum+Math.abs(v-baseline[k]),0);
        };
        const result={asset:asset.name,behind:sample(.80),front:sample(.33),gl:gl.getError()};
        if(asset===actual){
          distance=3.5;
          const renderedWidth=factor=>{
            item.sizeScale=factor;render(null);gl.readPixels(0,0,256,256,gl.RGBA,gl.UNSIGNED_BYTE,pixels);
            let left=256,right=-1;
            for(let i=3;i<pixels.length;i+=4)if(pixels[i]>60){
              const x=((i-3)/4)%256;left=Math.min(left,x);right=Math.max(right,x);
            }
            return right-left+1;
          };
          result.widths=[renderedWidth(1),renderedWidth(10)];
        }
        results.push(result);
      }
    }finally{renderer.dispose();}
    return results;
  });
  try{
    const real=await open('ar',false,'worker');
    await real.waitForFunction(()=>window.arPrototype?.objects?.handDetector==='ready',undefined,{timeout:45000})
      .catch(async error=>{throw new Error(`${error.message} · ${await real.locator('#objectHint').innerText()}`);});
    await real.waitForFunction(()=>window.arPrototype?.objects?.timing?.input?.length===2);
    assert.equal(await real.evaluate(()=>arPrototype.objects.handThread),'worker');
    for(const result of await occlusion(real)){
      assert.ok(result.behind<16&&result.front>65&&result.gl===0,JSON.stringify(result));
      if(result.widths)assert.ok(result.widths[0]>0&&result.widths[1]>6*result.widths[0],JSON.stringify(result));
    }
    if(process.env.MOBILE_HAND_FIXTURE){
      const sample=Array.from(fs.readFileSync(process.env.MOBILE_HAND_FIXTURE));
      const recognized=await real.evaluate(async sample=>{
        const {fitHand}=await import('./objects/hand-space.js');
        const {perspective}=await import('./gl-renderer.js');
        const photo=await createImageBitmap(new Blob([new Uint8Array(sample)],{type:'image/jpeg'}));
        const width=photo.width,height=photo.height,canvas=new OffscreenCanvas(width,height);
        const ctx=canvas.getContext('2d');ctx.translate(0,height);ctx.scale(1,-1);ctx.drawImage(photo,0,0);
        const buffer=ctx.getImageData(0,0,width,height).data.buffer;
        const worker=new Worker(new URL('./objects/hand-worker.js',location.href));
        try{
          const result=await new Promise((resolve,reject)=>{
            const timeout=setTimeout(()=>reject(new Error('Fixture inference timed out')),15000);
            worker.onmessage=({data})=>{
              if(data.ready){worker.postMessage({pixels:buffer,width,height,time:1},[buffer]);return;}
              clearTimeout(timeout);if(data.error)reject(new Error(data.error));else resolve(data);
            };
          });
          return {count:result.image?.length,fit:!!fitHand(result.image,result.world,perspective(width/height),width/height)};
        }finally{worker.terminate();}
      },sample);
      assert.deepEqual(recognized,{count:21,fit:true});
    }
    await real.close();
    const compatible=await open('ar',false,'main');
    await compatible.waitForFunction(()=>window.arPrototype?.objects?.timing?.input?.length===2,undefined,{timeout:45000});
    assert.equal(await compatible.evaluate(()=>arPrototype.objects.handThread),'main');await compatible.close();
    const initial=await open('ar',false,'mock'),table=await locate(initial);
    assert.equal(await initial.locator('#objectGrabMode').inputValue(),'screen');
    assert.equal(await initial.locator('#objectCalibrate').isVisible(),false);
    assert.equal(await initial.evaluate(()=>arPrototype.objects.placementGrids),1);
    await initial.touchscreen.tap(190,95);
    await initial.waitForFunction(()=>document.querySelector('#objectHint').textContent.includes('没有网格'));
    assert.equal(await initial.evaluate(()=>arPrototype.objects.placement),null);
    await initial.touchscreen.tap(...table.xy);
    await initial.waitForFunction(()=>arPrototype.objects.placement?.kind==='table');
    await initial.getByRole('button',{name:'选物品',exact:true}).waitFor();
    assert.equal(await initial.evaluate(()=>arPrototype.objects.metricScale),null);
    await initial.click('#objectVirtualHand');await animate(initial,table.p,false,true);
    await initial.waitForFunction(()=>arPrototype.objects.handOverlay.space==='camera'&&arPrototype.objects.handOverlay.landmarks===21);
    await initial.screenshot({path:`test-results/mobile-3dgs/${packaged?'package':'dev'}-select-and-hand.png`});
    await initial.click('#objectVirtualHand');
    await initial.waitForFunction(()=>arPrototype.objects.handOverlay.landmarks===0);
    await initial.click('#objectVirtualHand');
    await selectAsset(initial,'yes_hand');
    await initial.locator('#objectConfirm').waitFor({state:'visible'});
    assert.deepEqual(await initial.evaluate(()=>arPrototype.objects.pendingSize),{scale:10,meters:1.5});
    assert.equal(await initial.evaluate(()=>arPrototype.objects.instances.length),0);
    await initial.evaluate(()=>window.testTracking='LIMITED');
    await initial.waitForFunction(()=>document.querySelector('#objectConfirm').disabled);
    assert.equal(await initial.evaluate(()=>arPrototype.objects.placement.kind),'table');
    await initial.evaluate(()=>window.testTracking='NORMAL');
    await initial.click('#objectConfirm');
    await initial.waitForFunction(()=>arPrototype.objects.instances[0]?.name==='yes_hand'&&!arPrototype.objects.metricScale);
    const large=await initial.evaluate(()=>arPrototype.objects.instances[0]);
    assert.equal(large.sizeMeters,1.5);
    await initial.locator('#objectConfirm').waitFor({state:'hidden'});
    await initial.click('#objectSize');
    await initial.waitForFunction(()=>document.querySelector('#objectSizeValue').textContent.includes('150 cm'));
    await initial.screenshot({path:`test-results/mobile-3dgs/${packaged?'package':'dev'}-yes-hand-10x.png`});
    await size(initial,1);
    assert.deepEqual(await initial.evaluate(()=>({id:arPrototype.objects.instances[0].id,size:arPrototype.objects.instances[0].sizeMeters})),{id:large.id,size:.15});
    await initial.selectOption('#objectGrabMode','spatial');
    await initial.click('#objectCalibrate');
    await initial.waitForFunction(()=>window.arPrototype?.objects?.marker);
    await initial.waitForFunction(()=>document.querySelector('#objectHandStatus').textContent.includes('让整只手入镜'));
    await initial.click('#objectCancel');
    await initial.waitForFunction(()=>!arPrototype.objects.marker&&arPrototype.objects.instances.length===1);
    await initial.close();

    const cupPage=await open('ar',false,'mock','cup'),cupSpot=await locate(cupPage);
    await size(cupPage,1);
    await placement(cupPage,...cupSpot.xy);
    await cupPage.waitForFunction(()=>arPrototype.objects.instances[0]?.name==='测试杯');
    const {target,eye:cupEye}=await cupPage.evaluate(()=>({target:Object.values(arPrototype.objects.instances[0].position),eye:Object.values(arPrototype.state.camera.position)}));
    const nearer=target.map((v,k)=>v+(cupEye[k]-v)*.23);
    await animate(cupPage,nearer,false,true);
    await cupPage.waitForFunction(()=>arPrototype.objects.aim?.target==='cup'&&arPrototype.objects.gesture?.phase==='open');
    await animate(cupPage,nearer,true,true);
    await cupPage.waitForFunction(()=>arPrototype.objects.gesture?.phase==='held'&&!arPrototype.objects.metricScale);
    await cupPage.click('#objectVirtualHand');
    await cupPage.waitForFunction(()=>arPrototype.objects.handOverlay.space==='target');
    await cupPage.screenshot({path:`test-results/mobile-3dgs/${packaged?'package':'dev'}-screen-cup.png`});
    await animate(cupPage,[nearer[0]+.13,nearer[1]+.13,nearer[2]],true,true);
    await cupPage.waitForFunction(y=>arPrototype.objects.instances[0].position.y>y+.04,target[1]);
    await animate(cupPage,[nearer[0]+.13,nearer[1]+.13,nearer[2]],false,true);
    await cupPage.waitForFunction(()=>arPrototype.objects.gesture?.outcome==='released');
    await cupPage.close();

    const attachPage=await open('ar',false,'mock','cup','attach');
    assert.equal(await attachPage.locator('#objectGrabMode').inputValue(),'attach');
    await attachPage.selectOption('#objectGrabMode','screen');
    await attachPage.touchscreen.tap(...(await locate(attachPage)).xy);
    await attachPage.waitForFunction(()=>arPrototype.objects.placement?.kind==='table');
    await attachPage.selectOption('#objectGrabMode','attach');
    assert.equal(await attachPage.evaluate(()=>arPrototype.objects.placement),null);
    await size(attachPage,2);
    assert.deepEqual(await attachPage.evaluate(()=>arPrototype.objects.pendingSize),{scale:2,meters:.188});
    assert.equal(await attachPage.evaluate(()=>arPrototype.objects.instances.length),0);
    const palm=[0,1.11,-.69];
    await animate(attachPage,palm,false,true);
    await attachPage.waitForFunction(()=>arPrototype.objects.gesture?.phase==='open');
    await animate(attachPage,palm,true,true);
    await attachPage.waitForFunction(()=>arPrototype.objects.gesture?.phase==='held'&&!arPrototype.objects.metricScale);
    await attachPage.click('#objectVirtualHand');
    await attachPage.waitForFunction(()=>arPrototype.objects.handOverlay.space==='pinch');
    const expectMidpoint=()=>attachPage.waitForFunction(()=>{
      const aim=arPrototype.objects.aim?.screen,{image}=window.testHand;
      return aim&&['x','y'].every((key,k)=>Math.abs(aim[k]-(image[4][key]+image[8][key])/2)<.0001);
    });
    await expectMidpoint();
    await attachPage.screenshot({path:`test-results/mobile-3dgs/${packaged?'package':'dev'}-attached-cup.png`});
    const held=await attachPage.evaluate(()=>arPrototype.objects.instances[0]);
    await animate(attachPage,[.18,1.22,-.72],true,true);
    await expectMidpoint();
    await attachPage.waitForFunction(x=>arPrototype.objects.instances[0].position.x>x+.055,held.position.x);
    await animate(attachPage,[.30,1.23,-.76],false,true);
    await attachPage.waitForFunction(()=>arPrototype.objects.gesture?.outcome==='released');
    await attachPage.waitForFunction(({id,y})=>{
      const item=arPrototype.objects.instances[0];return item?.id===id&&item.position.y<y-.13&&item.position.y>0&&item.speed<.06;
    },{id:held.id,y:held.position.y},{timeout:12000});
    await attachPage.close();
    for(const prefix of ['ar','4dgs']){
      const page=await open(prefix,true,'mock'),spot=await locate(page);
      await page.waitForFunction(()=>document.querySelector('#objectHint').textContent.includes('对照球'));
      await placement(page,...spot.xy);
      await page.waitForFunction(()=>arPrototype.objects.instances.length===1&&arPrototype.objects.renderedFrames>3);
      await calibrate(page);
      await page.waitForFunction(()=>arPrototype.objects.handOverlay.space==='world');
      const {position,eye}=await page.evaluate(()=>({position:Object.values(arPrototype.objects.instances[0].position),eye:Object.values(arPrototype.state.camera.position)}));
      const air=position.map((v,k)=>v+(eye[k]-v)*.15/Math.hypot(...eye.map((u,i)=>u-position[i])));
      await animate(page,air,false);await page.waitForTimeout(155);await animate(page,air,true);
      await page.waitForFunction(()=>arPrototype.objects.attempts[0]?.outcome==='miss');
      await page.selectOption('#objectTrial','reach');
      await animate(page,position,false);await page.waitForTimeout(155);await animate(page,position,true);
      await page.waitForFunction(()=>arPrototype.objects.attempts[1]?.outcome==='grabbed');
      await page.waitForFunction(()=>/0\/1.*0\/1/.test(document.querySelector('#objectProbeCounts').textContent),undefined,{timeout:4000})
        .catch(async error=>{throw new Error(`${error.message} · ${JSON.stringify(await page.evaluate(()=>({attempts:arPrototype.objects.attempts,counts:document.querySelector('#objectProbeCounts').textContent})))}`);});
      await page.screenshot({path:`test-results/mobile-3dgs/${packaged?'package':'dev'}-${prefix}-probe.png`});
      await page.evaluate(()=>{window.testTracking='LIMITED';});
      await page.waitForFunction(()=>document.querySelector('#objectDock').dataset.status==='paused');
      assert.equal(await page.evaluate(()=>arPrototype.objects.handOverlay.landmarks),0);
      await page.evaluate(()=>{window.testTracking='NORMAL';});
      await page.waitForFunction(()=>document.querySelector('#objectDock').dataset.status==='ready');
      assert.equal(await page.evaluate(()=>arPrototype.objects.attempts.length),2);
      await selectAsset(page,'yes_hand');
      await page.waitForFunction(()=>document.querySelector('#objectHint').textContent.includes('点网格选 yes_hand'));
      await placement(page,spot.xy[0]+54,spot.xy[1]);
      await page.waitForFunction(()=>arPrototype.objects.instances.some(p=>p.name==='yes_hand'));
      await selectAsset(page,'yes_hand');
      await page.waitForFunction(()=>document.querySelector('#objectHint').textContent.includes('点网格选 yes_hand'));
      await placement(page,spot.xy[0]-55,spot.xy[1]);
      await page.waitForFunction(()=>arPrototype.objects.instances.filter(p=>p.name==='yes_hand').length===2);
      await size(page,.5);
      assert.deepEqual(await page.evaluate(()=>arPrototype.objects.instances.filter(p=>p.name==='yes_hand').map(p=>p.sizeScale)),[1,.5]);
      await page.waitForFunction(()=>document.querySelector('#objectMetrics').textContent.startsWith('3 件'));
      assert.equal(await page.evaluate(()=>document.querySelector('#camera').getContext('webgl2').getError()),0);
      await page.screenshot({path:`test-results/mobile-3dgs/${packaged?'package':'dev'}-${prefix}-objects.png`});
      await selectAsset(page,'jake');
      await page.waitForFunction(()=>document.querySelector('#objectHint').textContent.includes('点网格选 Jake'));
      await page.click('#objectCancel');assert.equal(await page.evaluate(()=>arPrototype.objects.instances.length),3);
      await page.route('**/kunkun/Kunkun.ply?*',route=>route.fulfill({status:503,body:'fixture'}));
      await selectAsset(page,'kunkun');
      await page.waitForFunction(()=>document.querySelector('#objectHint').textContent.includes('Kunkun.ply · HTTP 503'));
      assert.equal(await page.evaluate(()=>arPrototype.objects.instances.length),3);
      await selectAsset(page,'jake');
      await page.waitForFunction(()=>document.querySelector('#objectHint').textContent.includes('点网格选 Jake'));
      await placement(page,spot.xy[0]-5,spot.xy[1]-80);
      await page.waitForFunction(()=>arPrototype.objects.instances.some(p=>p.name==='Jake'));
      await page.click('#menuButton');await page.click('#objectRescan');
      await page.waitForFunction(()=>arPrototype.objects.instances.length===0&&!arPrototype.objects.metricScale);
      assert.equal(await page.evaluate(()=>arPrototype.state.sessionStarts),1);
      await page.close();
    }
    assert.deepEqual(errors,[]);
    console.log(`PASS: ${packaged?'packaged':'dev'} /ar/ and /4dgs/ with the attachment reticle at the fingertip midpoint, cup toss and settling, 10× sizing, spatial and screen grabs, Gaussian occlusion and safe asset handling`);
  }finally{await browser.close();server?.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
