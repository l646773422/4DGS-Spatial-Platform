import * as T from '../../../vendor/three/build/three.module.min.js';
import {airBeam,airParticles} from './air-split.js';
import {displayGLSL,reliefGLSL} from './display.js';
import {naturalLightGLSL} from './natural-light.js';
import {weather} from './steppe-weather.js';

function ram(){
 const points=[],index=[],bones=[],tint=[];
 function tube(rows,sides,bone,colors,axis=0){
  const start=points.length/3;
  for(const [i,[x,y,z,w,h]] of rows.entries()){
   for(let j=0;j<sides;j++){
    const angle=2*Math.PI*j/sides;
    const a=h*Math.cos(angle),b=w*Math.sin(angle);
    if(axis===0)points.push(x,y+a,z+b);
    if(axis===1)points.push(x+b,y,z+a);
    if(axis===2)points.push(x+a,y+b,z);
    bones.push(bone);tint.push(...colors[i]);
    if(!i)continue;
    const l=start+(i-1)*sides+j,r=start+(i-1)*sides+(j+1)%sides;
    if(rows[i][axis]>rows[i-1][axis])index.push(l,r,l+sides,r,r+sides,l+sides);
    else index.push(l,l+sides,r,r,l+sides,r+sides);
   }
  }
  const end=start+(rows.length-1)*sides;
  for(let i=1;i<sides-1;i++)index.push(start,start+i+1,start+i,end,end+i,end+i+1);
 }
 const fleece=[.72,.635,.524],ruff=[.494,.432,.316],muzzle=[.114,.076,.042],black=[.023,.018,.013];
 tube([[-.52,.582,0,.079,.117],[-.377,.554,0,.228,.274],[-.203,.553,0,.294,.291],
  [.151,.559,0,.28,.283],[.337,.593,0,.24,.255],[.461,.635,0,.091,.139]],8,0,
  [ruff,fleece,fleece,fleece,fleece,ruff]);
 tube([[-.588,.434,0,.031,.04],[-.515,.532,0,.062,.086],[-.469,.624,0,.046,.045]],4,0,
  [ruff,ruff,fleece]);
 tube([[.166,.584,0,.158,.176],[.387,.701,0,.186,.221],[.518,.752,0,.15,.159],
  [.634,.714,0,.124,.116],[.766,.593,0,.068,.056]],7,1,[ruff,fleece,fleece,muzzle,black]);
 for(const s of [-1,1]){
  tube([[.48,.811,s*.084,.049,.055],[.441,.784,s*.258,.026,.036],
   [.394,.748,s*.289,.004,.021]],4,1,[muzzle,muzzle,black],2);
  tube([[.602,.763,s*.107,.019,.021],[.603,.766,s*.137,.016,.011]],4,1,[black,black],2);
  for(const a of [-1,1]){
   const b=a*.287,x=s*.141;
   tube([[b,.434,x,.082,.08],[b-a*.028,.28,x,.054,.047],
    [b+.023,.082,x,.028,.03],[b+.041,-.021,x,.047,.041]],4,a*s<0?2:3,[ruff,ruff,muzzle,black],1);
  }
 }
 const g=new T.InstancedBufferGeometry();
 g.setAttribute('position',new T.Float32BufferAttribute(points,3));
 g.setAttribute('fleece',new T.Float32BufferAttribute(tint,3));
 g.setAttribute('bone',new T.Float32BufferAttribute(bones,1));
 g.setIndex(index);g.computeVertexNormals();
 return g;
}

function flock(layers,meshes){
 const count=24;
 const field=meshes.find(m=>m.name==='Steppe');
 field.updateWorldMatrix(true,false);
 const ray=new T.Raycaster(undefined,new T.Vector3(0,-1,0));
 function height(x,z){
  ray.ray.origin.set(x,4,z);
  const hit=ray.intersectObject(field,false)[0];
  if(!hit)throw Error('Sheep trail outside the physical pasture');
  return hit.point.y;
 }
 let seed=962;
 const random=()=>((seed=Math.imul(1664525,seed)+1013904223)>>>0)/4294967296;
 const paths=[],elevation=[],slopes=[];
 for(let i=0;i<count;i++){
  const x=-8.14+(i%8)*2.18+random()*.73,z=12.97+Math.floor(i/8)*2.06+random()*1.73;
  const a=(random()-.5)*1.66+(i%5===1?Math.PI:0);
  const dx=.69*Math.cos(a),dz=.69*Math.sin(a);
  paths.push(x,z,a,random()*6.283);
  elevation.push(height(x-dx,z-dz),height(x,z),height(x+dx,z+dz),.74+random()*.26);
  slopes.push(height(x+.5,z)-height(x-.5,z),height(x,z+.5)-height(x,z-.5));
 }
 const wool=ram(),ground=new T.InstancedBufferGeometry();
 ground.setAttribute('position',new T.Float32BufferAttribute([-1,0,-1, 1,0,-1, 1,0,1,-1,0,1],3));
 ground.setIndex([0,2,1,0,3,2]);
 // InstancedBufferGeometry cannot infer the translated grazing paths.
 // Enclose all three rows, the .69 m walks, heads and projected shadows.
 const bounds=new T.Box3(),centre=new T.Vector3();
 for(let i=0;i<count;i++)bounds.expandByPoint(centre.set(paths[4*i],elevation[4*i+1],paths[4*i+1]));
 const paddock=bounds.getBoundingSphere(new T.Sphere());
 paddock.radius+=2.8;
 const rigs=[];
 for(const [i,g] of [wool,ground].entries()){
  g.instanceCount=count;
  g.boundingSphere=paddock;
  g.setAttribute('trail',new T.InstancedBufferAttribute(new Float32Array(paths),4));
  g.setAttribute('gradient',new T.InstancedBufferAttribute(new Float32Array(slopes),2));
  g.setAttribute('elev',new T.InstancedBufferAttribute(new Float32Array(elevation),4));
  const m=new T.Mesh(g,new T.ShaderMaterial({
   side:T.DoubleSide,forceSinglePass:true,transparent:i===1,depthWrite:i===0,uniforms:{...layers.uniforms},
   vertexShader:`
    attribute vec4 trail,elev;
    attribute vec2 gradient;uniform vec3 sun;
    uniform float clock,airMotion;
    varying vec3 point,shade;
    `+(i?'varying vec2 local;':'attribute float bone;attribute vec3 fleece;')+`
    void main(){
     float phase=clock*.15708+trail.w;
     float walk=clamp(sin(phase)*1.65,-1.,1.);
     float graze=smoothstep(.21,.87,sin(phase*4.+trail.w));
     float y=mix(elev.y,walk<0.?elev.x:elev.z,abs(walk));
     float c=cos(trail.z),s=sin(trail.z);
     mat2 turn=mat2(c,s,-s,c);
     vec3 p=position;
     `+(i?`
     // A second lobe follows the projected body, using the stage sun direction.
     vec2 reach=-.55*transpose(turn)*sun.xz/sun.y;
     local=p.xz*(vec2(.94,.61)+.5*abs(reach))+.5*reach;
     p=vec3(local.x,.025,local.y);
     shade=vec3(reach,graze);
     `:`
     if(bone==1.){
      float angle=1.37*graze;
      vec2 q=p.xy-vec2(.237,.59);
      p.xy=mat2(cos(angle),-sin(angle),sin(angle),cos(angle))*q+vec2(.237,.59);
      p.y-=.013*graze;
     }
     if(bone>1.5){
      float stepper=sin(phase*28.)*(bone>2.5?1.:-1.)*airMotion*(1.-smoothstep(.81,1.,abs(walk)));
      p.x+=stepper*.13*(1.-smoothstep(.0,.4,p.y));
      p.y+=.053*max(0.,stepper);
     }
     vec3 n=normal;n.xz=turn*n.xz;
     float key=.54+.55*max(0.,dot(n,sun));
     float under=.41+.59*smoothstep(.14,.81,p.y);
     float tone=mix(.54,.98,step(.93,trail.w));
     shade=fleece*key*under*tone*(.67+.49*n.y);
     `)+`
     point=vec3(0.,y,0.)+p*elev.w;
     point.xz=trail.xy+turn*(point.xz+vec2(.69*walk,0.));
     point.y+=dot(gradient,turn*p.xz)*elev.w*(1.-smoothstep(.08,.57,p.y));
     gl_Position=projectionMatrix*modelViewMatrix*vec4(point,1.);
    }
   `,
   fragmentShader:`
    uniform float clock,lightLevel,gain;
    uniform vec3 sun;
    uniform vec4 viewport,theatreCues;
    varying vec3 point,shade;
    `+displayGLSL+reliefGLSL+naturalLightGLSL+weather+(i?`
    varying vec2 local;
    void main(){
     vec2 reach=shade.xy;
     vec2 offset=local-reach;
     float light=groundWindow(point);
     float contact=bell(length(local/vec2(.47,.265)));
     vec2 hoof=abs(local)-vec2(.293,.14);
     contact+=.37*bell(length(hoof)*10.);
     float wool=bell(length(offset/vec2(.49,.34)));
     vec2 head=local-vec2(.55,.0)-reach*mix(1.19,.21,shade.z);
     float shape=max(wool,.69*bell(length(head)*4.71));
     float beam=1.-smoothstep(.07,.79,1.-shape);
     gl_FragColor=vec4(.013,.018,.022,min(.78,.64*contact+.52*light*beam));
    }`:`
    void main(){
     float k=groundWindow(point);
     vec3 c=shade*(steppeDiffuse()+amber*k*1.1)*(.76+.41*rockNoise(point.xy*17.+point.z));
     gl_FragColor=vec4(displayRGB(c*gain),1.);
    }`)
  }));
  m.name=i?'Hoof shadow':'Grazing sheep';
  layers.back.add(m);rigs.push(m);
 }
 return shown=>{for(const mesh of rigs)mesh.visible=shown;};
}

export function steppeLife(layers,meshes){
 const animals=flock(layers,meshes);
 const fluff=airParticles(layers,'Thistledown',24,`
  float x=mod(seed.x*16.+t*(.34+.23*seed.w),16.)-8.;
  float y=.37+seed.y*1.76+.29*sin(t*1.14+seed.x*62.);
  float z=seed.z*9.-5.;
  p=vec3(x,y+abs(gesture.z)*.76*seed.w,z);
  p.z+=.28*wave(p.xz,t);
  size=vec2(.007+.016*seed.w);
  dust=vec4(.92,.849,.607,.69*smoothstep(.45,1.46,abs(x)));
 `,`
  a*=exp2(-3.5*r);
 `);
 const wake=airParticles(layers,'Loess',24,`
  float phase=seed.x*6.283185;
  float age=clamp((uFootWake.z-seed.z*.15)*1.54,0.,1.);
  vec2 dir=vec2(cos(phase),sin(phase));
  p.xz=uFootWake.xy+dir*age*seed.y*.24+vec2(age*.16,0.);
  p.y=.017+seed.y*age*(1.-age)*.62;
  size=vec2(.054,.031)*(1.+age);
  dust=vec4(.64,.386,.145,(uFootWake.w+.4*gesture.w)*age*(1.-age)*.51);
 `,`a*=exp2(-3.67*r);`);
 // Grounding resets the shared float array before update and writes the
 // current strike after actor sampling. Refresh visibility before drawing.
 const {uFootWake,gesture}=layers.uniforms;
 let current;
 layers.wakeEye=()=>{
  const foot=uFootWake?.value;
  const active=(foot?.w??foot?.[3]??0)>.005||(gesture?.value.w??0)>.005;
  wake(current,active&&(current.zones?.deck??current.reveal)>.005);
 };
 const from=[-8.59,8.09,-12.27],tint=new T.Vector3(1,1,1);
 const window=airBeam(layers,{from,to:[1.06,-.85,1.51],
  phase:.59,density:.013,radius:1.54,color:[1,.781,.427],tint});
 return state=>{
  const live=(state.zones?.far??state.reveal)>.001;
  animals(live);
  fluff(state,live);
  current=state;
  layers.wakeEye();
  const {theatreCues,beamShape,beamOpacity,beamStart,passage}=layers.uniforms;
  const age=state.solarAge;
  if(state.prologue){
   // Match the projection in cloudGap. Direct adds the shaft after tone
   // mapping, so preserve its warm edge against the bright cloud layer.
   beamStart.value.x=from[0]-12*(1-passage.value.x);
   beamOpacity.value=.18;
   if(state.accumulation==='direct')tint.set(1.72,1.12,.35);
   else tint.set(1,.85,.61);
   const swell=T.MathUtils.smoothstep(age,-.3,.8)*(1-T.MathUtils.smoothstep(age,2.2,4.8));
   beamShape.value.w=.071*swell;
  }else{
   beamStart.value.x=from[0];
   beamOpacity.value=.06;
   tint.setScalar(1);
   // Retire the residual .00189 density after the short opening.
   const tail=age==null?1:1-T.MathUtils.smoothstep(age,4.8,7.2);
   beamShape.value.w=.021*theatreCues.value.x*(1.-theatreCues.value.z*.91)*tail;
  }
  window(state,live&&beamShape.value.w>.001);
 };
}
