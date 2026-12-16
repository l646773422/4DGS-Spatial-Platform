import * as T from '../../../vendor/three/build/three.module.min.js';
import {additive} from './lens.js';
import {softGlowGLSL} from './soft-glow.js';

// One batch follows the three rim profiles, the orrery and the twelve lenses.
export function novaGlow(back,uniforms){
 const vertices=[],uv=[],indices=[];
 function quad(points,kind){
  const p=vertices.length/3;
  for(const [i,v] of points.entries()){
   vertices.push(...v);
   uv.push(i%2?1:-1,i<2?-1:1,kind);
  }
  indices.push(p,p+1,p+2,p+2,p+1,p+3);
 }
 for(let i=0;i<120;i++){
  const a=i*Math.PI/60,b=(i+1)*Math.PI/60;
  const angles=[a,a,b,b];
  quad(angles.map((angle,j)=>{
   const r=2.24+(j%2?.25:-.25);
   return [r*Math.sin(angle),1.96+r*Math.cos(angle),-8.96];
  }),0);
  for(let k=0;k<3;k++){
   const r=3.226+.375*k;
   quad(angles.map((angle,j)=>[r*Math.sin(angle),-.03-k*.171+(j%2?.113:-.113),-r*Math.cos(angle)]),1);
  }
 }
 for(let i=0;i<12;i++){
  const a=(i+.5)*Math.PI/6;
  quad([-1,1,-1,1].map((x,j)=>[6.04*Math.sin(a)+x*.68,6.66+(j<2?-.68:.68),-6.04*Math.cos(a)]),2);
 }
 const geometry=new T.BufferGeometry();
 geometry.setIndex(indices);
 geometry.setAttribute('position',new T.Float32BufferAttribute(vertices,3));
 geometry.setAttribute('field',new T.Float32BufferAttribute(uv,3));
 const mesh=new T.Mesh(geometry,new T.ShaderMaterial({
  ...additive,side:T.DoubleSide,forceSinglePass:true,uniforms,
  vertexShader:`
   attribute vec3 field;
   varying vec3 v;
   void main(){
    v=field;
    gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);
   }`,
  fragmentShader:softGlowGLSL+`
   uniform float gain,beat;
   varying vec3 v;
   void main(){
    float d=v.z>1.5?length(v.xy):abs(v.x);
    float energy=softGlow(d*(v.z>1.5?4.5:11.))*(1.-smoothstep(.7,1.,d));
    gl_FragColor=vec4(mix(vec3(.24,.52,1.),vec3(.73,.5,1.),v.z*.44),gain*energy*(.45+beat*.25));
    #include <colorspace_fragment>
   }`
 }));
 mesh.name='Nova luminous rims';mesh.renderOrder=19;back.add(mesh);
 return mesh;
}
