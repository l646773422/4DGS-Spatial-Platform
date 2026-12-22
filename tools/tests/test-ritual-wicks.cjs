'use strict';
const assert=require('node:assert/strict');
const {run}=require('./show-browser.cjs');
const {mockXR}=require('./test-xr-check-ui.cjs');

// A frontal image sees only part of the two walls. Look at each offering
// with the actual stage transforms, then compare its flame and ground patch
// against a positive control. The opt-out uses an isolated wick for both.
// The baked floor has a separate mean-intensity control.
async function inspectWicks(){
 const T=await import('/ar/vendor/three/build/three.module.min.js');
 const {host}=premiere,{renderer:r,gl}=host,render=r.render;
 const {box}=r.stage,update=box.update;
 const {wick,uLampMean}=box.A.getObjectByName('Deck').material.uniforms;
 if(wick!==box.C.getObjectByName('Oil flames').material.uniforms.wick)throw Error('unshared wicks');
 function region(p,clip,v){
  const q=p.clone().applyMatrix4(clip);
  const x=v.x+Math.round((1+q.x)*.5*v.width),y=v.y+Math.round((1+q.y)*.5*v.height);
  if(Math.abs(q.x)>.8||Math.abs(q.y)>.8||Math.abs(q.z)>1)throw Error('sample clipped');
  const side=25,pixels=new Uint8Array(side*side*4);
  gl.readPixels(x-12,y-12,side,side,gl.RGBA,gl.UNSIGNED_BYTE,pixels);
  let red=0,warm=0,peak=0;
  for(let j=0;j<pixels.length;j+=4){
   red+=pixels[j];peak=Math.max(peak,pixels[j]);
   if(pixels[j]>210&&pixels[j+1]>115)warm++;
  }
  return {red:red/(side*side),warm,peak};
 }
 function run(frame,scene,fb){
  const real=render.call(r,frame,scene,fb),rows=[];
  const root=new T.Matrix4().fromArray(scene.stageRoot.matrix),values=wick.value;
  const previous=gl.getParameter(gl.FRAMEBUFFER_BINDING);
  try{
   for(let index=0;index<12;index++){
    const k=4*index,[x,y,z,strength]=values.slice(k,k+4);
    const side=Math.sign(x),eye=new T.Vector3(x-side*1.45,y+.31,z+.58);
    const view=new T.Matrix4().lookAt(eye,new T.Vector3(x,y*.62,z),new T.Vector3(0,1,0));
    view.setPosition(eye).premultiply(root);
    const fire=new T.Vector3(x,y,z).applyMatrix4(root);
    const ground=new T.Vector3(x-side*.46,.01,z+.1).applyMatrix4(root);
    const views=frame.views.map(v=>{
     const pose=view.clone().multiply(new T.Matrix4().makeTranslation(v.eye==='left'?-.032:.032,0,0));
     return {...v,matrix:pose.toArray(),viewMatrix:pose.invert().toArray()};
    });
    const local={...frame,views,viewerMatrix:view.toArray(),evidence:null};
    function probe(force){
     box.update=function(...args){
      update.apply(this,args);
      if(force){
       values[k+3]=1;
       // The override runs after firelight. Supply the matching mean for
       // one extra lamp, then a full-strength field for the contrast check.
       if(box.experiments.grottoOpt)uLampMean.value=force==='single'?uLampMean.value+1/12:1;
      }
     };
     if(render.call(r,local,scene,fb)!==2)throw Error('missing eye');
     gl.bindFramebuffer(gl.FRAMEBUFFER,fb);
     const result=views.map(v=>{
      const clip=new T.Matrix4().fromArray(v.projection).multiply(new T.Matrix4().fromArray(v.viewMatrix));
      return {eye:v.eye,flame:region(fire,clip,v.viewport),pool:region(ground,clip,v.viewport)};
     });
     gl.bindFramebuffer(gl.FRAMEBUFFER,previous);
     return result;
    }
    const actual=probe(false),lit=index?probe('full'):actual;
    const single=index&&box.experiments.grottoOpt?probe('single'):lit;
    values[k+3]=strength;rows.push({index,strength,actual,lit,single});
   }
  }finally{
   box.update=update;gl.bindFramebuffer(gl.FRAMEBUFFER,previous);
   render.call(r,frame,scene,fb);
  }
  return {real,t:scene.clock.time,rows,baked:box.experiments.grottoOpt,error:gl.getError(),borrowed:r.stage.borrowing};
 }
 return new Promise((resolve,reject)=>{
  r.render=function(frame,scene,fb){
   r.render=render;
   try{const result=run(frame,scene,fb);resolve(result);return result.real;}
   catch(error){reject(error);return render.call(r,frame,scene,fb);}
  };
 });
}

run('ritual-wicks',async({page,origin,save})=>{
 await page.addInitScript(mockXR);
 const sets=[];
 const variants={0:'stageOpt=0',1:'stageOpt=1',individual:'grottoOpt=0'};
 for(const [perf,query] of Object.entries(variants)){
  await page.goto(origin+'/ar/xr/premiere.html?profile=v2&show=dunhuang-grotto&ritual=1&'+query);
  await page.waitForSelector('#vrOnly:visible');await page.click('#enter');
  await page.waitForFunction(()=>premiere.scene?.standby&&premiere.host.renderer?.stage?.primed);
  await page.evaluate(()=>premiere.scene.boot);
  await page.evaluate(()=>premiere.scene.command({action:'snap'}));
  await page.waitForFunction(()=>!premiere.scene.standby&&!premiere.scene.snapshot.opening&&premiere.scene.snapshot.stageState.house===1);
  await page.evaluate(()=>{const d=premiere.scene.director;d.playing=false;d.seek(1.3);});
  await page.waitForFunction(()=>premiere.scene.snapshot.clock.time===1.3);
  const data=await page.evaluate(inspectWicks);
  save('lamps-'+perf,data);sets.push(data);
  assert.equal(data.baked,perf!=='individual');
  assert.deepEqual([data.real,data.t,data.error,!!data.borrowed],[2,1.3,0,false]);
  for(const {index,strength,actual,lit,single} of data.rows){
   assert.equal(strength>0,index===0);
   assert.deepEqual(actual.map(a=>a.eye),['left','right']);
   for(let j=0;j<2;j++){
    const dim=actual[j],on=lit[j],where=perf+' lamp '+index+' '+dim.eye;
    assert.ok(on.flame.warm>2,'positive control '+where);
    if(index){
     assert.equal(dim.flame.warm,0,'stray flame '+where);
     assert.ok(on.flame.red>dim.flame.red+15,'missing flame contrast '+where);
     assert.ok(single[j].pool.red>dim.pool.red,'missing one-wick response '+where);
     assert.ok(on.pool.red>dim.pool.red+3,'missing pool contrast '+where);
    }
   }
  }
  const g=await page.evaluate(async()=>{const g=premiere.preflight.generation;await fakeXR.session.end();return g;});
  await page.waitForSelector('#foyer:visible');await page.waitForFunction(g=>premiere.preflight?.generation>g,g);
  assert.deepEqual(await page.evaluate(()=>premiere.report().errors),[]);
 }
 return {sets:sets.length,darkEyes:sets.length*11*2};
}).catch(e=>{console.error(e);process.exitCode=1;});
