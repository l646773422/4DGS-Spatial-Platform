'use strict';
const assert=require('node:assert/strict');

(async()=>{
 const T=await import('../../ar/vendor/three/build/three.module.min.js');
 const {airBeam,updateAir}=await import('../../ar/xr/objects/stage/air-split.js');
 const root=new T.Matrix4().makeRotationY(.76).setPosition(3,.4,-2);
 const u={airPlane:{value:new T.Vector4()},stageInverse:{value:root.clone().invert()},base:{value:new T.Vector2()}};
 const camera=new T.PerspectiveCamera(78,1.08,.06,220);
 const target=new T.Vector3(0,.84,0);
 const cases=[
  [[-8.59,8.09,-12.27],[1.06,-.85,1.51],1.54],
  [[-2.78,1.76,-15.75],[.87,.29,4.93],1.34],
  [[.852,4.268,5.47],[-.41,-.876,-2.64],1.145]
 ];
 let inside=0,checked=0;
 for(const [from,to,radius] of cases){
  const layers={front:new T.Group(),back:new T.Group(),uniforms:u};
  airBeam(layers,{from,to,radius,phase:.6,density:.01,color:[1,1,1]});
  const start=new T.Vector3(...from),axis=new T.Vector3(...to).sub(start),length=axis.length();
  axis.normalize();
  for(let i=0;i<60;i++){
   // Reuse the same solid across translated and stationary poses.
   start.x=u.beamStart.value.x=from[0]-(i%5===1?6:0);
   const r=i%3===0?.28:4.2;
   camera.position.set(r*Math.sin(i),.15+.7*(i%4),r*Math.cos(i));
   camera.lookAt(target);camera.updateMatrixWorld();
   const head=root.clone().multiply(camera.matrixWorld);
   updateAir(u,{interaction:{viewer:head.elements}});
   for(const shift of [-.032,.032]){
    const view=head.clone().multiply(new T.Matrix4().makeTranslation(shift,0,0));
    const viewLocal=view.clone().invert().multiply(root);
    layers.beamEye({matrix:view.elements,projection:camera.projectionMatrix.elements});
    for(const [side,group] of [[1,layers.front],[-1,layers.back]]){
     const {geometry:g,material:m}=group.children[0];
     assert.equal(m.defines.AIR_SIDE,side);
     assert.equal(m.depthWrite,false);assert.ok(m.depthTest&&m.side===T.FrontSide);
     assert.doesNotMatch(m.fragmentShader,/gl_FragDepth|discard/);
     const position=g.getAttribute('position'),n=g.drawRange.count;
     assert.ok(n<=position.count&&n%3===0);
     const points=[],sum=new T.Vector3(),centre=new T.Vector3();
     for(let j=0;j<n;j++){
      const p=new T.Vector3().fromBufferAttribute(position,j);
      const d=p.clone().sub(start),h=d.dot(axis);
      assert.ok(p.y>=-1e-5&&h>=-1e-5&&h<=length+1e-5&&d.addScaledVector(axis,-h).length()<=radius+1e-5);
      assert.ok(side*u.airPlane.value.dot(new T.Vector4(...p.toArray(),1))>=-1e-5);
      if(Math.abs(p.clone().applyMatrix4(viewLocal).z+.0601)<1e-5)inside++;
      points.push(p);centre.add(p);
     }
     if(!n)continue;
     centre.divideScalar(n);
     for(let j=0;j<n;j+=3){
      const a=points[j],b=points[j+1],c=points[j+2];
      const area=b.clone().sub(a).cross(c.clone().sub(a));
      assert.ok(area.dot(a.clone().sub(centre))>=-1e-5,'inward winding');
      sum.add(area);
     }
     assert.ok(sum.length()<1e-4,'open hull');
     checked++;
    }
   }
  }
 }
 assert.ok(inside>0&&checked>600);
 console.log('PASS · '+checked+' closed stereo shaft halves, '+inside+' near-plane vertices');
})().catch(e=>{console.error(e);process.exitCode=1;});
