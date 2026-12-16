import * as T from '../../../vendor/three/build/three.module.min.js';
import {additive} from './lens.js';
import {softGlowGLSL} from './soft-glow.js';

// A downbeat originates on one wing. The opposite facet and the central diodes
// answer only after the incoming ray reaches the ring.
export function refractionAt(line,t,age=-1,side=0){
 const beat=(t-line.awakenAtSec)*line.bpm/60;
 if(beat<0||t>=line.dissolveAtSec)return [0,0,0];
 const triggered=side&&age>=0&&age<60/line.bpm;
 const phase=triggered?age*line.bpm/60:beat%2;
 const wing=triggered?side:Math.floor(beat/2)%2===0?-1:1;
 const pause=t>=line.freezeAtSec&&t<line.releaseAtSec;
 return [wing,phase,pause||phase<.5?0:Math.exp(-6*(phase-.5))];
}

export function createRefraction(back,u){
 const xyz=[],fields=[],indices=[];
 function ribbon(a,b,kind,side,width){
  const i=xyz.length/3;
  for(const k of [0,1]){
   const p=k?b:a;
   for(const s of [-1,1]){
    xyz.push(p[0],p[1]+width*s,p[2]);fields.push(k,s,kind,side);
   }
  }
  indices.push(i,i+1,i+2,i+2,i+1,i+3);
 }
 for(const side of [-1,1]){
  const emitter=[side*6.1,2.72,-4.23];
  ribbon(emitter,[side*2.12,2.33,-8.89],0,side,.113);
  for(let i=1;i<=3;i++)
   ribbon([side*2.12,2.31,-8.89],[side*6.1,2.72+(i-2)*.96,-4.23],i,side,.08);
  const [x,y,z]=emitter;
  const corners=[[x,y+.49,z],[x+.34,y-.31,z+.12],[x-.34,y-.31,z+.12],[x,y,z-.62]];
  for(let a=0;a<4;a++)for(let b=a+1;b<4;b++)ribbon(corners[a],corners[b],4,side,.039);
 }
 const geometry=new T.BufferGeometry();
 geometry.setIndex(indices);
 geometry.setAttribute('position',new T.Float32BufferAttribute(xyz,3));
 geometry.setAttribute('field',new T.Float32BufferAttribute(fields,4));
 const mesh=new T.Mesh(geometry,new T.ShaderMaterial({
  ...additive,side:T.DoubleSide,forceSinglePass:true,uniforms:u,
  vertexShader:`
   attribute vec4 field;
   varying vec4 ray;
   void main(){
    ray=field;
    gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);
   }`,
  fragmentShader:softGlowGLSL+`
   uniform float gain;
   uniform vec3 prism;
   varying vec4 ray;
   void main(){
    bool source=prism.x==ray.w;
    float k=ray.x,t=prism.y;
    vec3 color=vec3(.43,.87,1.);
    float sweep=0.;
    if(ray.z>3.5){
     color=mix(color,vec3(1.,.48,.93),step(.5,t));
     sweep=.18+1.33*(source?exp2(-5.*t):prism.z);
    }else if(ray.z<.5&&source){
     sweep=smoothstep(k*.42-.12,k*.42,t)*(1.-smoothstep(.38,.64,t));
    }else if(ray.z>.5&&!source){
     color=ray.z<1.5?vec3(.24,.62,1.):ray.z<2.5?vec3(.58,.26,1.):vec3(1.,.12,.49);
     sweep=smoothstep(.43+k*.33,.53+k*.33,t)*(1.-smoothstep(.72,1.22,t));
    }
    float soft=softGlow(ray.y*8.)*(1.-smoothstep(.72,1.,abs(ray.y)));
    gl_FragColor=vec4(color,gain*sweep*soft);
    #include <colorspace_fragment>
   }`
 }));
 mesh.name='Wing prisms';mesh.renderOrder=18;back.add(mesh);
 return mesh;
}
