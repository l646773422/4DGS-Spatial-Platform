import * as T from '../../../vendor/three/build/three.module.min.js';
import {additive} from './lens.js';

const TAU=Math.PI*2;
const center=[-.739,1.217,-.025];
function petal(){
 // A closed marquise cut with a raised central ridge. The two tapered rows
 // below the tip remain separate facets as the corolla opens in 3D.
 const g=new T.BufferGeometry(),vertices=[],edge=[];
 function face(a,b,c){
  vertices.push(...a,...b,...c);
  edge.push(1,0,0,0,1,0,0,0,1);
 }
 function ring(width,y,depth,bend){
  return [[-width,y,bend],[-width*.6,y+.04,bend+depth*.73],[0,y+.085,bend+depth],
   [width*.6,y+.04,bend+depth*.73],[width,y,bend],[0,y-.03,bend-depth*.74]];
 }
 const base=[0,0,.007],low=ring(.159,.35,.084,.005),high=ring(.208,.653,.084,-.044),tip=[0,1,-.12];
 for(let i=0;i<6;i++){
  const j=(i+1)%6;
  face(base,low[i],low[j]);face(low[i],high[i],low[j]);
  face(low[j],high[i],high[j]);face(high[i],tip,high[j]);
 }
 g.setAttribute('position',new T.Float32BufferAttribute(vertices,3));
 g.setAttribute('bary',new T.Float32BufferAttribute(edge,3));
 g.computeVertexNormals();return g;
}

const crystalVertex=`
 attribute vec3 bary;
 varying vec3 facets,normV,eye;
 varying float height,layer;
 void main(){
  layer=float(gl_InstanceID);
  height=position.y;
  facets=bary;
  vec4 mv=modelViewMatrix*instanceMatrix*vec4(position,1.);
  normV=normalMatrix*mat3(instanceMatrix)*normal;
  eye=-mv.xyz;gl_Position=projectionMatrix*mv;
 }`;
const crystalFragment=`
 uniform vec3 ice,violet,gold;
 uniform float clock,fade,gain,bloom;
 varying vec3 facets,normV,eye;
 varying float height,layer;
 void main(){
  vec3 n=normalize(normV)*(gl_FrontFacing?1.:-1.),v=normalize(eye);
  vec3 r=reflect(-v,n);
  float rim=pow(1.-clamp(dot(n,v),0.,1.),2.4);
  float glint=pow(max(dot(r,normalize(vec3(-.62,.79,.52))),0.),17.);
  float phase=fract(layer*.618);
  float ref=.5+.5*sin(9.*r.x+5.*r.z+2.*height+7.*phase+.44*clock);
  float bar=pow(ref,11.);
  float t=clamp(height,0.,1.);
  vec3 steep=mix(ice,violet,.1+.88*phase)*vec3(.73,.74,1.19);
  vec3 base=mix(vec3(.012,.013,.076),steep,.18+.47*t*t);
  vec3 color=base*(.13+ref*.69)+steep*(.54*rim+1.1*bar);
  vec3 a=facets/max(fwidth(facets),vec3(.0001));
  float line=1.-smoothstep(.0,.98,min(a.x,min(a.y,a.z)));
  color+=mix(ice,gold,phase)*line*(.33+.58*rim+.25*ref);
  color+=vec3(1.,.92,.76)*(1.9*glint+pow(t,8.)*.97);
  color+=gold*exp(-height*6.)*1.04;
  // Warm satin in the throat grades through rose to cool moonlit tips.
  float tier=smoothstep(1.,21.,layer);
  vec3 silk=mix(mix(vec3(.92,.22,.36),violet,tier),mix(gold,ice,tier),smoothstep(.09,.96,t));
  color=mix(color,silk*(.14+.38*t+.36*rim+.26*glint),.72)+silk*.13*line;
  if(layer<.5)color=mix(gold,vec3(1.),ref)*(.77+bar*1.25+rim);
  gl_FragColor=vec4(color*gain,bloom*fade);
  #include <colorspace_fragment>
 }`;

const auraVertex=`
 varying vec2 p;
 void main(){
  p=uv*2.-1.;
  gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);
 }`;
const auraFragment=`
 uniform vec3 ice,violet,gold;
 uniform float clock,bloom,fade,gain;
 varying vec2 p;
 float aa;
 float wire(float d){return 1.-smoothstep(.0006,.0006+aa,abs(d));}
 void main(){
  float r=length(p),a=atan(p.y,p.x),t=clock*.15;
  aa=max(.001,fwidth(r)*.79);
  float key=abs(fract((a+t)*1.90986)-.5);
  float notch=abs(fract((a+t)*15.2789)-.5);
  float narrow=abs(fract((a-t)*.95493)-.5);
  float ring=.37*wire(r-.836)+.29*wire(r-.814)+.52*wire(r-.742)*(1.-smoothstep(.34,.46,key));
  ring+=wire(r-.887)*(.28+1.2*pow(.5+.5*cos(a*4.-t),9.));
  float marks=(1.-smoothstep(.002,.015,abs(r-.771)))*(1.-smoothstep(.02,.17,notch));
  float gems=wire(abs(r-.838)+key*.45-.032);
  float tracks=.3*wire(r-.68)*(1.-smoothstep(.22,.31,narrow));
  float wave=r-.61-.045*cos(6.*a+t);
  float corona=exp(-r*r*6.6);
  vec3 hue=mix(ice,violet,.5+.5*p.x);
  vec3 color=hue*(tracks+.61*wire(wave)+.35*corona+.099*exp(-abs(wave)*30.));
  color+=gold*(ring+.72*marks+gems);
  color+=gold*.56*exp(-r*r*21.);
  gl_FragColor=vec4(color*gain,fade*bloom*.75);
  #include <colorspace_fragment>
 }`;

const motesVertex=`
 uniform float clock,bloom,turn;
 attribute vec4 seed;
 varying float intensity,hue;
 varying vec2 tex;
 void main(){
  vec4 a=seed;
  float phase=fract(a.x+clock*(.17+.23*a.y));
  float spin=6.2831853*(a.z+.12*clock);
  float h=smoothstep(.0,.12,phase)*(1.-smoothstep(.69,1.,phase));
  vec3 center;
  if(a.w<.54){
   float r=.04+phase*phase*(.27+.52*a.y);
   center=vec3(-.739+cos(spin)*r,.675+phase*1.59,-.025+sin(spin)*r);
  }else if(a.w<.81){
   float t=spin+phase*1.4;
   center=vec3(.54+.625*phase*cos(t),.69+phase*.62,.14+.297*phase*sin(t));
  }else{
   float theta=spin+turn*.71;
   center=vec3(1.46*cos(theta),.47+.8*phase+.1*sin(theta*2.),.75*sin(theta));
  }
  vec4 mv=modelViewMatrix*vec4(center,1.);
  float size=(.006+.025*pow(a.y,3.))*(1.+.31*sin(a.x*481.+clock*3.));
  mv.xy+=position.xy*size;
  intensity=h*bloom;
  hue=a.y;tex=uv*2.-1.;
  gl_Position=projectionMatrix*mv;
 }`;
const motesFragment=`
 varying float intensity,hue;
 varying vec2 tex;
 uniform vec3 gold,ice;
 uniform float fade,gain;
 void main(){
  float r=length(tex);
  float sparkle=exp(-r*r*14.)+.65*exp(-abs(tex.x*tex.y)*35.)*(1.-smoothstep(.09,.96,r));
  vec3 color=mix(ice,gold,hue)*1.7;
  gl_FragColor=vec4(color*gain,sparkle*intensity*fade);
  #include <colorspace_fragment>
 }`;

function starfield(){
 const q=new T.PlaneGeometry(1,1),g=new T.InstancedBufferGeometry();
 g.index=q.index;g.attributes=q.attributes;
 const a=new Float32Array(4*438);
 let seed=791;
 for(let i=0;i<a.length;i++)a[i]=(seed=Math.imul(seed,1664525)+1013904223>>>0)/4294967296;
 g.setAttribute('seed',new T.InstancedBufferAttribute(a,4));g.instanceCount=a.length/4;
 return g;
}

const spindleVertex=`
 varying vec2 coord;
 void main(){
  coord=uv;
  gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);
 }`;
const spindleFragment=`
 uniform float clock,gain,bloom,fade;
 uniform vec3 ice,violet,gold;
 varying vec2 coord;
 void main(){
  float y=coord.y;
  float a=coord.x*6.283185;
  float ribbons=pow(max(0.,.5+.5*sin(a*8.+5.*y-clock*2.)),18.);
  float fine=pow(max(0.,.5+.5*sin(19.*a-y*7.+clock*1.5)),11.);
  float taper=smoothstep(.0,.18,y)*(1.-smoothstep(.35,.99,y));
  vec3 color=mix(ice,violet,y)*(.037+.19*ribbons+.081*fine)+gold*.12*exp(-y*4.);
  gl_FragColor=vec4(color*gain,.49*taper*bloom*fade);
  #include <colorspace_fragment>
 }`;

export function createCrown(root,shared){
 const uniforms={...shared,bloom:{value:0},turn:{value:0}};
 const solid=new T.ShaderMaterial({vertexShader:crystalVertex,fragmentShader:crystalFragment,uniforms,
  transparent:true,side:T.DoubleSide,depthWrite:true,toneMapped:false});
 solid.forceSinglePass=true;
 const petals=new T.InstancedMesh(petal(),solid,22);
 petals.name='Crystal corolla';petals.frustumCulled=false;
 petals.renderOrder=58;
 petals.instanceMatrix.setUsage(T.DynamicDrawUsage);
 root.add(petals);
 function light(name,geometry,vertexShader,fragmentShader,order){
  const mat=new T.ShaderMaterial({vertexShader,fragmentShader,uniforms,toneMapped:false,...additive});
  const mesh=new T.Mesh(geometry,mat);
  mesh.name=name;mesh.renderOrder=order;root.add(mesh);return mesh;
 }
 const halo=light('Orrery',new T.PlaneGeometry(1.49,1.49),auraVertex,auraFragment,70);
 halo.position.set(-.750,1.44,-.44);
 const dust=light('Suspended stars',starfield(),motesVertex,motesFragment,74);
 dust.frustumCulled=false;
 const beam=light('Crystal well',new T.CylinderGeometry(.257,.056,.65,32,1,true),spindleVertex,spindleFragment,72);
 beam.position.set(-.739,.995,-.025);
 const cardBeam=new T.Mesh(beam.geometry,beam.material);
 cardBeam.name='Reading light';cardBeam.position.set(.54,1.01,.14);
 cardBeam.scale.set(1.49,1,.65);cardBeam.renderOrder=72;root.add(cardBeam);
 const orbit=new T.Matrix4(),arc=new T.Matrix4(),tilt=new T.Matrix4(),size=new T.Vector3();
 const layers=[[1,.54,0],[5,.495,.44],[7,.546,.88],[9,.591,1.29]];
 let lastTime,lastBloom,lastTurn;
 return ({book,card,turn,reducedMotion,config,quality})=>{
  const t=shared.clock.value,click=reducedMotion?0:Math.sin(turn*Math.PI);
  const opening=reducedMotion?1:T.MathUtils.smoothstep(book,.317,.578);
  const bloom=opening*(reducedMotion?1:1-T.MathUtils.smoothstep(book,.92,1));
  halo.visible=petals.visible=beam.visible=bloom>.002;
  cardBeam.visible=halo.visible&&card>.18;
  const amount=T.MathUtils.clamp(config?.particles??1,0,1);
  dust.visible=halo.visible&&amount>0&&!reducedMotion;
  dust.geometry.instanceCount=Math.ceil((quality==='lite'?236:438)*amount);
  uniforms.turn.value=turn;
  uniforms.bloom.value=bloom;
  const phase=reducedMotion?0:turn;
  if(!petals.visible||t===lastTime&&bloom===lastBloom&&phase===lastTurn)return;
  lastTime=t;lastBloom=bloom;lastTurn=phase;
  // The corolla lifts out of the path of the returning sheet.
  const lift=T.MathUtils.smoothstep(phase,.31,.7)*(1-T.MathUtils.smoothstep(phase,.78,1));
  petals.position.set(center[0],center[1]-.47*(1-bloom)+.013*Math.sin(t*1.9)+.492*lift,center[2]);
  halo.position.y=1.44+.29*lift;
  beam.scale.y=1+.67*lift;
  beam.position.y=.995+.218*lift;
  petals.rotation.x=.48;
  petals.scale.setScalar((.135+.726*bloom)*(1-.29*lift));
  let index=0;
  for(let band=0;band<layers.length;band++){
   const [count,length,spread]=layers[band];
   for(let k=0;k<count;k++){
    const a=TAU*(k/count+.03*band)+t*(band%2?.079:-.066)+click*.19;
    const angle=spread*(.12+.88*bloom)+Math.sin(t*1.24+band)*.023+click*.095;
    orbit.makeRotationY(a);
    arc.makeRotationX(angle);
    const l=length*(1+.041*Math.cos(k*3.42));
    size.set(l*1.51,l,.83*l);
    tilt.multiplyMatrices(orbit,arc).scale(size);
    const r=band*.021;
    tilt.setPosition(r*Math.sin(a),.017*(3-band),r*Math.cos(a));
    petals.setMatrixAt(index++,tilt);
   }
  }
  petals.instanceMatrix.needsUpdate=true;
 };
}
