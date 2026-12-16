const assert=require('node:assert/strict'),path=require('node:path'),{pathToFileURL}=require('node:url');
(async()=>{
 const {chooseExperience,experienceUrl}=await import(pathToFileURL(path.resolve(__dirname, '../../ar/experience.js')).href);
 const calls=[],xr={async isSessionSupported(mode){assert.equal(this,xr);calls.push(mode);return true;}};
 assert.deepEqual(await chooseExperience({secure:true,xr}),{mode:'xr',reason:'immersive-ar-supported'});assert.deepEqual(calls,['immersive-ar']);
 assert.equal((await chooseExperience({secure:true,xr,search:'?experience=ar'})).reason,'manual');assert.equal(calls.length,1,'Manual ordinary AR must not probe XR');
 assert.equal((await chooseExperience({secure:false,xr})).reason,'insecure-context');assert.equal(calls.length,1);
 for(const api of [null,{}, {isSessionSupported:undefined}])assert.equal((await chooseExperience({secure:true,xr:api})).reason,'webxr-unavailable');
 assert.equal((await chooseExperience({secure:true,xr:{isSessionSupported:async()=>false}})).reason,'immersive-ar-unavailable');
 for(const api of [{get isSessionSupported(){throw new Error('API access blocked');}},{isSessionSupported(){throw new Error('Synchronous failure');}},{isSessionSupported:async()=>{throw new Error('Permission denied');}}])assert.equal((await chooseExperience({secure:true,xr:api})).reason,'check-failed');
 assert.equal((await chooseExperience({secure:true,xr:{isSessionSupported:()=>new Promise(()=>{})},timeoutMs:5})).reason,'check-timeout');
 for(const base of ['/ar/','/4dgs/','/deployment/player/']){
  const query='?content=menggu-dance&tag=a%2Bb&tag=two#placement';
  for(const entry of [base,base+'index.html'])assert.equal(experienceUrl('https://example.test'+entry+query,'xr'),'https://example.test'+base+'xr/'+query);
  for(const entry of [base+'xr/',base+'xr/index.html']){
   const ordinary=new URL(experienceUrl('https://example.test'+entry+query,'ar'));
   assert.equal(ordinary.pathname,base);assert.equal(ordinary.searchParams.get('content'),'menggu-dance');assert.deepEqual(ordinary.searchParams.getAll('tag'),['a+b','two']);assert.equal(ordinary.hash,'#placement');assert.equal(ordinary.searchParams.get('experience'),'ar');
  }
 }
 console.log('PASS: immersive AR capability selection, explicit ordinary AR, missing/denied/failed/timed-out probes and relocatable query/hash-preserving URLs');
})().catch(error=>{console.error(error);process.exitCode=1;});
