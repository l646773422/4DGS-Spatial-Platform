const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
(async()=>{
 const {inspectLocalFtc,inspectFtcSequence,estimateFtcBasis,finishFtcCalibration,validateFtcHeader}=await import('../../ar/generated/ftc-core.js');
 const {actorTransform}=await import('../../ar/actor.js'),{orientationMatrix,wrapDegrees}=await import('../../ar/model-orientation.js');
 const root=path.resolve(__dirname, '../..');
 for(const id of ['id01','menggu-dance']){
  const bytes=fs.readFileSync(path.join(root,`ar/content/${id}/model.ftc`));let maxRead=0,totalRead=0;
  const file={size:bytes.length,slice(start,end){maxRead=Math.max(maxRead,end-start);totalRead+=end-start;return new Blob([bytes.subarray(start,end)]);}};
  const metadata=await inspectLocalFtc(file),expected=inspectFtcSequence(bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.byteLength));
  assert.deepEqual(metadata.sequence,expected);assert.ok(maxRead<=1048576);assert.ok(totalRead<bytes.length/100);
  const axes=[metadata.basis.sourceRight,metadata.basis.sourceUp,metadata.basis.sourceFront];
  for(let i=0;i<3;i++)for(let j=0;j<3;j++)assert.ok(Math.abs(axes[i].reduce((v,x,k)=>v+x*axes[j][k],0)-(i===j?1:0))<1e-6);
  assert.deepEqual(metadata.basis.sourceUp,id==='id01'?[0,0,1]:[0,-1,0]);
  const header=JSON.parse(bytes.subarray(8,8+bytes.readUInt32LE(4)));
  assert.throws(()=>validateFtcHeader({...header,count:1000001}),/100 万/);
  assert.throws(()=>validateFtcHeader({...header,blocks:[header.blocks[0],...header.blocks.slice(0,-1)]}),/重复/);
  const config=JSON.parse(fs.readFileSync(path.join(root,`ar/content/${id}/config.json`)));
  const apply=(m,p)=>[0,1,2].map(r=>m[r]*p[0]+m[4+r]*p[1]+m[8+r]*p[2]+m[12+r]);
  for(const pitch of [-180,-90,-17,0,37,90,180])for(const roll of [-180,-90,0,53,90,180]){
   const orientation=orientationMatrix({pitch,roll}),a=[orientation[0],orientation[1],orientation[2]],b=[orientation[4],orientation[5],orientation[6]],c=[orientation[8],orientation[9],orientation[10]];
   const determinant=(a[1]*b[2]-a[2]*b[1])*c[0]+(a[2]*b[0]-a[0]*b[2])*c[1]+(a[0]*b[1]-a[1]*b[0])*c[2];
   assert.ok(Math.abs(determinant-1)<1e-6,'Manual rotation must preserve handedness');
   const anchor={x:2,y:.7,z:-3},m=actorTransform(config,anchor,1.6,.4,null,'surface',{pitch,roll}),pivot=apply(m,config.pivot);
   assert.ok(pivot.every((v,k)=>Math.abs(v-[2,.7,-3][k])<1e-5),'Every manual rotation preserves the placed pivot');
  }
 }
 await assert.rejects(inspectLocalFtc(new Blob(['not an FTC file'])),/不是 FTC1/);
 let accessed=false;await assert.rejects(inspectLocalFtc({size:257*1048576,slice(){accessed=true;}}),/256 MiB/);assert.equal(accessed,false);
 const fallback=estimateFtcBasis({camera:{position:[0,0,0],target:[0,0,0],up:[0,0,0]}});
 assert.deepEqual(fallback.sourceUp,[0,1,0]);
 const flat=finishFtcCalibration([[[0,.5,1],[0,0,0],[0,.5,1]]],fallback);
 assert.equal(flat.calibrationEstimated,true);assert.equal(flat.referenceHeight,1,'Flat/wrong-up models remain available for manual correction');
 assert.equal(wrapDegrees(360),0);assert.equal(wrapDegrees(270),-90);
 console.log('Local file header-only validation, both coordinate conventions, allocation limits, fallback calibration and pivot-preserving manual rotations: PASS');
})().catch(e=>{console.error(e);process.exitCode=1;});
