import * as T from '../../../vendor/three/build/three.module.min.js';
import {PILL_WIDTH as W,PILL_HEIGHT as H,PILL_METRES as M,PILL_BUTTONS} from './pill.js';

// Closed, bevelled aluminium rim with a flush glass face. Build one indexed
// solid so that the control uses one transparent submission per eye.
function housing(){
 const vertices=[],indices=[],uv=[],segments=13,count=(segments+1)*2;
 const vertex=(x,y,z)=>{
  vertices.push(x*M,y*M,z*M);
  uv.push(x/W+.5,y/H+.5);
 };
 const face=0;
 vertex(0,0,0);
 let last;
 for(const [radius,z] of [[50,0],[54,-.8],[56,-3],[53,-13]]){
  const start=vertices.length/3;
  for(const side of [1,-1])for(let i=0;i<=segments;i++){
   const a=Math.PI*(i/segments-.5);
   vertex(side*((W-H)*.5+radius*Math.cos(a)),side*radius*Math.sin(a),z);
  }
  for(let i=0;i<count;i++){
   const j=(i+1)%count;
   if(last===undefined)indices.push(face,start+i,start+j);
   else indices.push(last+i,start+i,start+j,last+i,start+j,last+j);
  }
  last=start;
 }
 const base=vertices.length/3;
 vertex(0,0,-13);
 for(let i=0;i<count;i++)indices.push(base,last+(i+1)%count,last+i);
 const g=new T.BufferGeometry();
 g.setAttribute('position',new T.Float32BufferAttribute(vertices,3));
 g.setAttribute('uv',new T.Float32BufferAttribute(uv,2));
 g.setIndex(indices);
 g.computeVertexNormals();
 return g;
}

// Two static rows of alpha-only markings. All state changes are uniforms.
// No per-frame canvas redraws, texture uploads, image requests or font fetches.
function markings(){
 const canvas=document.createElement('canvas');
 canvas.width=2*W;canvas.height=4*H;
 const c=canvas.getContext('2d');
 c.scale(2,2);
 c.lineCap=c.lineJoin='round';
 c.fillStyle=c.strokeStyle='white';c.textAlign='center';c.textBaseline='middle';
 const line=(...points)=>{
  c.beginPath();c.moveTo(...points[0]);for(const p of points.slice(1))c.lineTo(...p);c.stroke();
 };
 const arc=(x,y,r,a=0,b=2*Math.PI)=>{c.beginPath();c.arc(x,y,r,a,b);c.stroke();};
 const star=(x,y,r)=>{
  c.beginPath();c.moveTo(x,y-r);
  for(let i=0;i<4;i++){
   const a=Math.PI*.5*i;
   c.quadraticCurveTo(x,y,x+r*Math.cos(a),y+r*Math.sin(a));
  }
  c.fill();
 };
 for(const active of [0,1])for(const {id,x} of PILL_BUTTONS){
  c.save();c.translate(x,active*H+H*.5);
  c.lineWidth=4;
  c.font='600 21px "LuminaSC", "Microsoft YaHei", "Noto Sans CJK SC", sans-serif';
  if(id==='reality'){
   c.scale(.87,.87);c.font='700 31px Arial, sans-serif';
   c.fillText(active?'MR':'VR',27,2);
   c.translate(-33,0);
   if(active){
    // A room corner with a break for the entrance.
    line([-19,9],[-19,-11],[0,-19],[19,-11],[19,10],[9,15]);
    line([0,-18],[0,2],[-18,10]);
    line([0,2],[18,10]);
    line([-1,18],[-1,9]);
   }else{
    c.beginPath();c.moveTo(-4,9);c.lineTo(-13,13);c.quadraticCurveTo(-24,15,-23,2);
    c.lineTo(-20,-9);c.quadraticCurveTo(-19,-14,-12,-14);c.lineTo(12,-14);
    c.quadraticCurveTo(19,-14,20,-9);c.lineTo(23,2);c.quadraticCurveTo(24,15,13,13);
    c.lineTo(4,9);c.quadraticCurveTo(0,6,-4,9);c.closePath();c.stroke();
    line([-11,-3],[11,-3]);
   }
  }else if(id==='play'){
   if(active){
    c.fillRect(-14,-16,9,32);c.fillRect(5,-16,9,32);
   }else{
    c.beginPath();c.moveTo(-11,-19);c.lineTo(19,0);c.lineTo(-11,19);c.closePath();c.fill();
   }
  }else{
   const label={replay:active?'跳过':'重播',bullet:active?'解冻':'定格',snap:active?'继续':'响指',palm:active?'归台':'掌上',venue:'换台',menu:'菜单'}[id];
   c.fillText(label,0,23);
   c.translate(0,-13);
   if(id==='replay'){
    if(active){line([-14,-12],[4,0],[-14,12]);line([12,-12],[12,12]);}
    else{
    arc(0,0,16,-2.48,2.5);
    line([-14,-18],[-14,-7],[-3,-7]);
    c.beginPath();c.moveTo(-4,-7);c.lineTo(7,0);c.lineTo(-4,7);c.closePath();c.fill();
    }
   }else if(id==='bullet'){
    c.lineWidth=3;
    for(let i=0;i<6;i++){
     line([0,0],[0,-19]);line([-5,-15],[0,-10],[5,-15]);c.rotate(Math.PI/3);
    }
   }else if(id==='snap'){
    star(-3,1,22);star(13,-13,8);star(13,14,6);
   }else if(id==='palm'){
    c.lineWidth=3;
    line([-18,6],[-6,14],[9,14],[20,4],[17,2],[7,7],[-5,7],[-12,2],[-18,3],[-18,6]);
    if(active){line([-7,-9],[0,-2],[7,-9]);line([0,-2],[0,-20]);}
    else star(0,-9,12);
   }else if(id==='venue'){
    c.lineWidth=3;
    line([-16,-8],[16,-8],[9,-15]);
    line([16,8],[-16,8],[-9,15]);
   }else{
    line([-16,-11],[16,-11]);line([-16,0],[16,0]);line([-16,11],[7,11]);
   }
  }
  c.restore();
 }
 // Pack both variants at 2x resolution into one 768x224 RGBA8 texture.
 // R/G are the left/right half of the first row, B/A the same in row two.
 const data=c.getImageData(0,0,2*W,4*H).data,packed=new Uint8Array(4*W*2*H);
 const half=4*W,variant=4*2*W*2*H;
 for(let y=0;y<2*H;y++)for(let x=0;x<W;x++){
  const i=4*(y*W+x),j=4*(y*2*W+x)+3;
  packed[i]=data[j];packed[i+1]=data[j+half];
  packed[i+2]=data[j+variant];packed[i+3]=data[j+variant+half];
 }
 const atlas=new T.DataTexture(packed,W,2*H);
 atlas.generateMipmaps=true;
 atlas.magFilter=T.LinearFilter;atlas.minFilter=T.LinearMipmapLinearFilter;
 atlas.needsUpdate=true;
 return atlas;
}

const vertexShader=`
 varying vec2 panel;
 varying vec3 viewDir,surface;
 void main(){
  panel=(uv-vec2(0.,.5))*vec2(768.,112.);
  vec4 mv=modelViewMatrix*vec4(position,1.);
  viewDir=-mv.xyz;surface=normalMatrix*normal;
  gl_Position=projectionMatrix*mv;
 }`;
const fragmentShader=`
 varying vec2 panel;
 varying vec3 viewDir,surface;
 uniform sampler2D atlas;
 uniform vec4 state;
 uniform vec4 hover;
 uniform vec2 pointer;
 uniform float opacity,gain,palmMode;
 float aa;
 float mask(float d){return 1.-smoothstep(-aa,aa,d);}
 float capsule(vec2 p,float halfLine,float radius){
  return length(vec2(max(abs(p.x)-halfLine,0.),p.y))-radius;
 }
 void main(){
  vec2 p=panel;
  aa=max(.5,fwidth(p.x)*.48);
  float rim=capsule(p-vec2(384.,0.),328.,56.);
  vec3 n=normalize(surface),v=normalize(viewDir);
  float edge=1.-max(dot(n,v),0.);
  float polish=pow(max(dot(n,normalize(v+vec3(-.65,.68,.16))),0.),9.);
  vec3 ice=vec3(.27,.84,1.),warm=vec3(1.,.53,.18);
  vec3 accent=mix(mix(warm,ice,state.x),vec3(.38,.49,.57),state.w);
  float grain=fract(52.982*fract(dot(p,vec2(.06711,.00584))))-.5;
  vec3 glass=mix(vec3(.006,.013,.026),vec3(.043,.076,.112),.5+p.y/112.);
  glass+=.02*polish+grain*.004;
  glass+=.012*ice*exp(-abs(p.y-43.+sin(p.x*.018)*4.)*.26);
  glass+=.018*accent*exp(-abs(p.x-94.)*.013);
  vec3 metal=vec3(.018,.039,.059)+ice*(.1+.53*polish+.2*edge);
  glass=mix(glass,metal,mask(-rim-5.));
  glass+=vec3(.36,.48,.58)*mask(abs(rim+4.9)-.95)*(.45+.55*smoothstep(-20.,40.,p.y));
  glass*=1.-.75*mask(-rim-1.6);
  float divs=min(abs(p.x-164.),abs(p.x-657.));
  glass+=vec3(.09,.12,.15)*mask(divs-1.)*(1.-smoothstep(15.,35.,abs(p.y)));
  float key=capsule(p-vec2(94.,0.),31.,32.);
  float play=length(p-vec2(288.,0.))-34.;
  float slow=length(p-vec2(370.,0.))-35.;
  float focus=capsule(p-vec2(hover.x,0.),hover.y,35.);
  float control=mask(key);
  glass=mix(glass,accent*(.11+.06*p.y/56.),control);
  glass+=accent*.23*mask(abs(key)-1.);
  glass+=warm*.15*mask(slow)*state.z;
  glass+=ice*.18*mask(focus);
  glass+=ice*(.17+hover.z*.52)*mask(abs(focus)-1.2);
  glass+=ice*.035*exp(-max(0.,play)*.15);
  glass=mix(glass,mix(vec3(.45,.89,1.),vec3(.94,1.,1.),.5+p.y/80.),mask(play));
  glass+=ice*.22*mask(abs(play+2.)-1.);
  float reality=1.-step(164.,p.x);
  float alternate=reality*state.x+step(247.,p.x)*(1.-step(329.,p.x))*state.y
   +step(329.,p.x)*(1.-step(411.,p.x))*state.z
   +step(493.,p.x)*(1.-step(575.,p.x))*palmMode
   +hover.w*(step(164.,p.x)-step(247.,p.x)+step(411.,p.x)-step(493.,p.x));
  vec2 tex=vec2(p.x/384.,.5-p.y/112.);
  float right=step(1.,tex.x);
  vec4 marks=textureGrad(atlas,tex-vec2(right,0.),dFdx(tex),dFdy(tex));
  vec2 choices=mix(marks.rb,marks.ga,right);
  float ink=mix(choices.x,choices.y,alternate);
  vec3 text=mix(vec3(.82,.93,1.),mix(accent,vec3(1.),.45),reality);
  text=mix(text,warm,state.z*mask(slow));
  text=mix(text,vec3(.006,.033,.056),mask(play));
  vec3 color=mix(glass,text,ink*(1.-reality*state.w*.73));
  float cursor=length(p-pointer);
  color=mix(color,vec3(.012,.03,.08),mask(cursor-7.5));
  color=mix(color,vec3(1.),mask(cursor-4.3));
  float alpha=mix(.87,.99,max(ink,max(mask(play),mask(-rim-5.))));
  gl_FragColor=vec4(color*gain,alpha*opacity);
  #include <colorspace_fragment>
 }`;

export function createPillRenderer(C){
 const uniforms={atlas:{value:markings()},state:{value:new T.Vector4()},hover:{value:new T.Vector4()},
  pointer:{value:new T.Vector2()},opacity:{value:1},gain:{value:1},palmMode:{value:0}};
 const material=new T.ShaderMaterial({uniforms,vertexShader,fragmentShader,
  transparent:true,depthTest:true,depthWrite:false,toneMapped:false});
 const mesh=new T.Mesh(housing(),material);
 mesh.name='Stage controls';mesh.matrixAutoUpdate=false;
 mesh.visible=false;mesh.renderOrder=990;
 C.add(mesh);
 // Stage-set inventory owns all resources, including the atlas uniform.
 return {update(view,blend,opening){
  mesh.visible=!!view&&view.opacity>0;
  if(!mesh.visible)return;
  mesh.matrix.fromArray(view.matrix);mesh.matrixWorldNeedsUpdate=true;
  const focus=PILL_BUTTONS.find(b=>b.id===view.focus);
  uniforms.state.value.set(+view.inVR,+view.playing,+view.bullet,+view.opaque);
  uniforms.hover.value.set(focus?.x??-256,Math.max(0,(focus?.w??0)/2-35),view.pulse,opening?1:0);
  uniforms.pointer.value.set(view.pointer?.[0]??-256,view.pointer?.[1]??0);
  uniforms.palmMode.value=view.palmMode?1:0;
  uniforms.opacity.value=view.opacity;
  uniforms.gain.value=blend==='additive'?.28:1;
 }};
}
