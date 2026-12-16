const assert=require('node:assert/strict'),path=require('node:path'),{pathToFileURL}=require('node:url');
(async()=>{
 const {identity,translated,multiply,inverseRigid,point,rayFromMatrix,insidePolygon,hitPlane,pickPlane,hitPanel,planeLines}=await import(pathToFileURL(path.resolve(__dirname, '../../ar/xr-check/math.js')).href);
 const polygon=[[-1,0,-1],[1,0,-1],[1,0,1],[-1,0,1]],floor={id:'floor',matrix:identity(),polygon};
 assert.equal(hitPlane({origin:[0,1,0],direction:[0,-1,0]},floor).distance,1);
 for(const ray of [{origin:[2,1,0],direction:[0,-1,0]},{origin:[0,1,0],direction:[0,1,0]},{origin:[0,1,0],direction:[1,0,0]}])assert.equal(hitPlane(ray,floor),null);
 const wall=identity();wall[5]=wall[10]=0;wall[6]=-1;wall[9]=1;wall[14]=-2;
 assert.deepEqual(hitPlane({origin:[0,0,0],direction:[0,0,-1]},{id:'wall',matrix:wall,polygon}).position,[0,0,-2]);
 assert.equal(pickPlane({origin:[0,2,0],direction:[0,-1,0]},[floor,{...floor,id:'table',matrix:translated(0,1,0)}]).planeId,'table');
 const concave=[[-1,0,-1],[1,0,-1],[1,0,0],[0,0,0],[0,0,1],[-1,0,1]];
 assert.equal(insidePolygon([.5,0,.5],concave),false);assert.equal(insidePolygon([-.5,0,.5],concave),true);assert.equal(insidePolygon([0,0,0],concave),true);
 const grid=planeLines(concave);assert.equal(grid.length%6,0);for(let i=0;i<grid.length;i+=6)assert.ok(insidePolygon([(grid[i]+grid[i+3])/2,0,(grid[i+2]+grid[i+5])/2],concave),'Grid must respect concave plane boundaries');
 const m=multiply(translated(.3,1.6,-.5),wall),roundtrip=point(inverseRigid(m),point(m,[.2,.4,.6]));roundtrip.forEach((v,k)=>assert.ok(Math.abs(v-[.2,.4,.6][k])<1e-6));
 const ray=rayFromMatrix(translated(.1,.2,1)),panel=hitPanel(ray,identity(),1,1);assert.ok(Math.abs(panel.u-.6)<1e-6&&Math.abs(panel.v-.3)<1e-6);assert.equal(hitPanel({...ray,origin:[2,0,1]},identity(),1,1),null);
 console.log('PASS: real-plane ray intersection, nearest surface, wall orientation, concave boundaries, coordinate transforms and spatial-panel hit testing');
})().catch(error=>{console.error(error);process.exitCode=1;});
