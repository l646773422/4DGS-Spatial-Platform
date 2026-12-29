import * as T from '../../vendor/three/build/three.module.min.js';
import {rows,standbyControls} from './dock.js';
import {createDockGuide} from './dock-guide.js';

const stamp=t=>Math.floor(t/60)+':'+String(Math.floor(t%60)).padStart(2,'0');
function labels(v){
 return {
  title:v.title,play:v.ended?'再演':v.playing?'暂停':'播放',reality:v.opaque?'仅 VR':v.inVR?'切至 MR':'切至 VR',
  recenter:'归位',venue:v.cinemaMode?'影院选片':'下一场',more:v.expanded?'收起':'更多',exit:'退出',replay:v.skippable?'跳过序章':'重播',mute:v.muted?'开声':'静音',
  seek:stamp(v.time)+' / '+(v.continuous?'∞':stamp(v.duration)),lens:v.lens?'收镜':'透视镜',palm:v.palm?'归台':'掌上',
  comfort:v.reduced?'标准':'低运动',sandbox:v.sandbox?'收回莲灯':'流金莲灯'
 };
}
function icon(c,id,v){
 c.lineWidth=4;c.lineCap='round';c.lineJoin='round';
 c.beginPath();
 if(id==='play'){
  if(v.playing){c.fillRect(-14,-16,9,32);c.fillRect(5,-16,9,32);}
  else{c.moveTo(-11,-18);c.lineTo(17,0);c.lineTo(-11,18);c.fill();}
 }else if(id==='mute'){
  c.moveTo(-23,-6);c.lineTo(-14,-6);c.lineTo(-3,-16);c.lineTo(-3,16);c.lineTo(-14,6);c.lineTo(-23,6);c.fill();
  if(v.muted){c.moveTo(6,-7);c.lineTo(20,7);c.moveTo(20,-7);c.lineTo(6,7);}
  else for(const r of [12,21]){c.moveTo(r*Math.cos(.77),-r*Math.sin(.77));c.arc(0,0,r,-.77,.77);}
  c.stroke();
 }else if(id==='more'){
  for(const x of [-15,0,15]){c.moveTo(x+4,0);c.arc(x,0,4,0,2*Math.PI);}c.fill();
 }else{c.moveTo(-12,-12);c.lineTo(12,12);c.moveTo(12,-12);c.lineTo(-12,12);c.stroke();}
}

function build(parent,row){
 const canvas=document.createElement('canvas'),c=canvas.getContext('2d');
 const w=canvas.width=Math.round(row.width*1400),h=canvas.height=138;
 const map=new T.CanvasTexture(canvas);
 map.colorSpace=T.SRGBColorSpace;map.minFilter=T.LinearMipmapLinearFilter;map.magFilter=T.LinearFilter;map.anisotropy=4;
 const progress={value:0},range={value:new T.Vector2(-2,-1)};
 const material=new T.ShaderMaterial({
  uniforms:{glass:{value:map},progress,range,alpha:{value:0}},
  transparent:true,depthWrite:false,toneMapped:false,
  vertexShader:`
   varying vec2 st;
   void main(){st=uv;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}
  `,
  fragmentShader:`
   varying vec2 st;
   uniform sampler2D glass;
   uniform float alpha,progress;
   uniform vec2 range;
   void main(){
    vec4 paint=texture2D(glass,st);
    float x=mix(range.x,range.y,progress);
    float edge=abs(st.y-.61);
    float grain=fract(52.982*fract(dot(gl_FragCoord.xy,vec2(.06711,.00584))))-.5;
    if(st.x>range.x&&st.x<range.y){
     float line=1.-smoothstep(.019,.029,edge);
     paint.rgb=mix(paint.rgb,st.x<=x?vec3(.017,.093,.132):vec3(.26,.36,.4),line);
    }
    float knob=length(vec2((st.x-x)*${(w/h).toFixed(4)},edge));
    paint.rgb=mix(paint.rgb,vec3(.016,.11,.15),1.-smoothstep(.058,.073,knob));
    gl_FragColor=vec4(paint.rgb+grain*.033,paint.a*alpha);
    #include <colorspace_fragment>
   }`
 });
 const mesh=new T.Mesh(new T.PlaneGeometry(row.width,row.height),material);
 mesh.position.y=row.y;mesh.renderOrder=992;parent.add(mesh);
 let last;
 return (state,l,blend)=>{
  mesh.visible=!row.y||state.expanded;
  if(!mesh.visible)return;
  material.uniforms.alpha.value=state.opacity*(blend==='additive'?.68:1);
  progress.value=state.duration?Math.min(1,state.time/state.duration):0;
  const key=state.standby+row.cells.map(({id})=>l[id]+(id===state.focus?'*':'')).join();
  if(key===last)return;
  last=key;
  const fill=c.createLinearGradient(0,0,0,h);
  fill.addColorStop(0,'#ffffffee');fill.addColorStop(.55,'#ecf4f9d9');fill.addColorStop(1,'#c2d3e0cd');
  c.clearRect(0,0,w,h);c.fillStyle=fill;c.strokeStyle='#ffffffdc';c.lineWidth=2;
  c.beginPath();c.roundRect(2,2,w-4,h-4,h/2);c.fill();c.stroke();
  c.textAlign='center';c.textBaseline='middle';
  for(const {id,left,width} of row.cells){
   const x=(.5+(left+width/2)/row.width)*w,size=width/row.width*w;
   c.save();c.translate(x,h/2);
   if(state.standby&&id!=='title'&&!standbyControls.has(id))c.globalAlpha=.27;
   if(id===state.focus||id==='play'){
    const focused=id===state.focus;
    c.fillStyle=focused?(id==='exit'?'#d94b5f':'#f4d6a1'):'#ffffff94';
    c.beginPath();c.roundRect(-size/2+8,-55,size-16,110,55);c.fill();
    if(focused){
     c.strokeStyle=id==='exit'?'#ffd3da':'#fff7e2';c.lineWidth=4;
     c.stroke();
    }
   }
   c.strokeStyle=c.fillStyle=id==='exit'?(id===state.focus?'#ffffff':'#603b46'):'#172e41';
   if(['play','mute','more','exit'].includes(id))icon(c,id,state);
   else if(id==='seek'){
    range.value.set((x-size*.445)/w,(x+size*.445)/w);
    c.font='500 23px sans-serif';c.fillText(l.seek,0,21);
   }else{
    c.font='600 31px "Microsoft YaHei","Noto Sans CJK SC",sans-serif';
    c.fillText(l[id]??'',id==='title'?10:0,1,size-(id==='title'?60:24));
   }
   c.restore();
  }
  map.needsUpdate=true;
 };
}
export function createDock(C){
 const group=new T.Group();group.name='Premiere controls';C.add(group);
 group.matrixAutoUpdate=false;group.visible=false;
 const paint=rows.map(row=>build(group,row));
 const guide=createDockGuide(group,rows[0].width);
 return {update(view,blend,nowMs){
  group.visible=!!view&&view.opacity>0;
  if(!group.visible)return;
  group.matrix.fromArray(view.matrix);group.matrixWorldNeedsUpdate=true;
  const l=labels(view);for(const fn of paint)fn(view,l,blend);
  guide(view,blend,nowMs);
 }};
}
