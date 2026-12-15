import * as T from '../../../vendor/three/build/three.module.min.js';

// Three non-coplanar shells. Only the first wraps the entire circumference;
// the other two occupy sparse folded bands, with independent pitch and speed.
function shells(){
 const vertices=[],indices=[];
 function web(layer,origin,width,across,along){
  for(let j=0;j<=along;j++){
   for(let i=0;i<=across;i++){
    const k=vertices.length/4,r=across+1;
    vertices.push(origin+width*i/across,j/along,layer,i/across);
    if(i<across&&j<along)indices.push(k,k+1,k+r,k+r,k+1,k+r+1);
   }
  }
 }
 web(0,0,1,56,60);
 for(let i=0;i<5;i++)web(1,i/5,.095,5,104);
 for(let i=0;i<7;i++)web(2,i/7+.026,.034,3,102);
 const mesh=new T.BufferGeometry();
 // Keep position as the actual attribute controlling indexed draw counts.
 const xyz=[],rim=[];
 for(let i=0;i<vertices.length;i+=4){
  xyz.push(vertices[i],vertices[i+1],vertices[i+2]);
  rim.push(vertices[i+3]);
 }
 mesh.setAttribute('position',new T.Float32BufferAttribute(xyz,3));
 mesh.setAttribute('rim',new T.Float32BufferAttribute(rim,1));
 mesh.setIndex(indices);
 return mesh;
}

const spine=`
 vec3 centerline(float dist){
  float s=dist*.13;
  float bow=smoothstep(1.,12.,dist)*(1.-smoothstep(17.,28.,dist));
  return vec3(.43*sin(s+clock*.26)*bow,
   1.55-.1031*dist+.32*cos(s+clock*.19)*bow,4.2-dist);
 }
 float passage(){return smoothstep(.04,.49,trip);}
 float surgeOut(){return smoothstep(.76,1.,trip);}
`;

const vertex=spine+`
 attribute float rim;
 varying vec4 surface;
 varying vec4 motion;
 void main(){
  float layer=position.z;
  float dist=mix(mix(10.2,-4.,passage()),28.,position.y);
  float t=trip*9.+clock*.63;
  float wave=dist+t;
  float a=position.x*tau;
  float twist=layer<.5?.054:layer<1.5?.125:.215;
  float direction=layer>1.5?-1.:1.;
  a+=twist*(dist+direction*t*.77)+.18*sin(wave*.32+layer);
  float radius=2.11-.25*layer+.13*sin(a*3.-wave*.39)+.17*sin(a*2.+wave*.48);
  radius+=.058*cos(7.*a+wave*.41);
  radius=mix(radius,1.27+.035*sin(3.*a),smoothstep(15.,27.,dist));
  radius*=1.-.48*smoothstep(26.8,28.,dist);
  radius*=1.+.64*surgeOut();
  vec3 p=centerline(dist)+vec3(cos(a),sin(a),0.)*radius;
  vec4 v=modelViewMatrix*vec4(p,1.);
  surface=vec4(position.x,dist,layer,rim);
  motion=vec4(position.y,t,length(v.xyz),.5+.5*cos(a+.26*dist+.87*t));
  gl_Position=projectionMatrix*v;
 }`;

const fragment=`
 varying vec4 surface;
 varying vec4 motion;
 void main(){
  float u=surface.x,s=surface.y,layer=surface.z,rim=surface.w;
  float d=motion.x,t=motion.y;
  float speed=layer<.5?.75:layer<1.5?1.16:1.39;
  float flow=s+t*speed;
  float spin=layer>1.5?-1.:1.;
  vec2 coord=vec2(2.*u-.032*spin*t+.014*s,flow*.087);
  vec3 noise=texture2D(mist,coord).rgb;
  vec2 uv=vec2(4.*u+.077*spin*t-.037*s,flow*.164);
  vec3 fine=texture2D(mist,uv+.11*noise.rb).rgb;
  float zone=smoothstep(0.,.86,motion.w+.22*noise.b);
  vec3 blue=ice*vec3(.09,.34,.94);
  vec3 purple=iris*vec3(.93,.23,1.);
  vec3 base=mix(blue,purple,zone);
  vec3 lightEdge=mix(ice,iris,zone);
  float glow=peak(s-26.42,1.16);
  float shade=.22+.78*smoothstep(.25,1.,noise.r+.27*fine.g);
  float travel=flow*1.08+noise.b*2.36+fine.r*.64;
  float filaments=peak(sin(travel+.41*noise.g),4.5);
  vec3 c;
  float alpha=1.;
  if(layer<.5){
   // Broad turbulent walls, with narrow iridescent rifts in the cloud.
   float pocket=pow(.5+.5*cos(travel),2.);
   float cloud=shade*(.54*noise.r+.34*fine.r+.12*fine.g);
   float curl=peak(noise.r-.41-.18*fine.r,11.);
   c=base*cloud*(.046+.47*pocket+.15*filaments);
   c+=lightEdge*shade*(.085*curl+.043*filaments*fine.g);
   c+=mix(base,lightEdge,.42)*glow*(.17+.64*shade);
   c+=lightEdge*(.39+shade)*peak(s-26.98,8.);
   c*=1.-smoothstep(27.08,28.,s);
   c*=smoothstep(1.4,10.,s);
  }else{
   // The countersweeping layers occupy only curved sectors of the view.
   vec2 warp=vec2(rim,flow*.05)+.054*noise.bg;
   float edge=sin(rim*3.14159);
   float ribbon=warp.x-.48-.16*(noise.b-.5)-.06*fine.r;
   float line=peak(ribbon,layer<1.5?38.:18.);
   float spectral=peak(ribbon-.082,54.)+.32*peak(ribbon+.12,29.);
   float head=pow(.5+.5*sin(flow*.79+u*tau*3.),5.);
   float sparkle=.61*line+.36*spectral;
   float weight=(layer<1.5?.84:.61)*edge*shade;
   c=base*(.21*edge+sparkle*.45)+lightEdge*line*(.4+1.75*head);
   c+=gold*(.13+head)*spectral*smoothstep(.64,.84,noise.b);
   alpha=weight*(.46+.54*head)*smoothstep(.4,6.,s)*(1.-smoothstep(20.,27.,s));
  }
  alpha*=smoothstep(.0,.07,d)*smoothstep(.65,1.91,motion.z);
  gl_FragColor=light(c,tunnelAlpha*alpha);
 }`;

function streaks(random,count){
 const mesh=new T.InstancedBufferGeometry();
 mesh.setAttribute('position',new T.Float32BufferAttribute([-1,0,0,1,0,0,-1,1,0,1,1,0],3));
 mesh.setIndex([0,1,2,2,1,3]);
 const seed=[];
 for(let i=0;i<count;i++)seed.push(random(),random(),random(),random());
 mesh.setAttribute('seed',new T.InstancedBufferAttribute(new Float32Array(seed),4));
 mesh.instanceCount=count;
 return mesh;
}

const streakVertex=spine+`
 attribute vec4 seed;
 varying vec2 local;
 varying vec4 glow;
 void main(){
  float lane=floor(seed.w*3.);
  float speed=(.75+.32*lane)*(.69+.48*seed.z);
  float clocked=(trip*1.13+clock*.047)*speed;
  float f=fract(seed.x-clocked);
  float s=.24+f*27.;
  float a=tau*seed.y-.036*clock+.035*s;
  float radius=(.42+.75*seed.z)+lane*.72;
  vec3 across=vec3(cos(a),sin(a),0.);
  vec3 p=centerline(s)+across*radius;
  float rush=passage()*(1.-still);
  float streak=(.065+1.16*rush)*(.27+.73*seed.z)*speed;
  vec3 tail=centerline(s+streak)+across*radius;
  vec3 headView=(modelViewMatrix*vec4(p,1.)).xyz;
  vec3 tailView=(modelViewMatrix*vec4(tail,1.)).xyz;
  vec2 axis=headView.xy*tailView.z-tailView.xy*headView.z;
  axis/=max(1e-5,length(axis));
  vec2 normal=vec2(-axis.y,axis.x);
  float width=(1.73+1.61*seed.z)*min(1.7,viewport.w/640.);
  vec4 clip=projectionMatrix*vec4(mix(headView,tailView,position.y),1.);
  clip.xy+=clip.w*(normal*position.x+axis*(position.y*2.-1.))*width/viewport.zw;
  gl_Position=clip;
  local=position.xy;
  float weight=smoothstep(.035,.15,f)*(1.-smoothstep(.8,1.,f));
  weight*=smoothstep(1.1,2.5,length(headView));
  weight*=smoothstep(.027,.104,length(headView.xy)/max(.1,-headView.z));
  vec3 tint=mix(ice,iris,seed.y);
  if(seed.w>.972)tint=gold;
  glow=vec4(tint*(1.+2.*seed.z),weight*(.22+.55*seed.z*seed.z)*tunnelAlpha);
 }`;

const streakFragment=`
 varying vec2 local;
 varying vec4 glow;
 void main(){
  float energy=peak(local.x,1.89)*smoothstep(0.,.065,local.y)*sq(1.-local.y);
  gl_FragColor=light(glow.rgb,glow.a*energy);
 }`;

export function buildFlow(make,random){
 const tube=make('Twilight vortex',shells(),vertex,fragment,-890);
 const stars=make('Warp particles',streaks(random,1520),streakVertex,streakFragment,-880);
 return (alpha,particles,lite)=>{
  tube.visible=alpha>.001;
  stars.visible=tube.visible&&particles>0;
  stars.geometry.instanceCount=Math.round((lite?710:1520)*particles);
 };
}
