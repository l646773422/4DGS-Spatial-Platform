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
  float s=dist*.11;
  float bow=smoothstep(2.,13.,dist)*(1.-smoothstep(18.,28.,dist));
  return vec3(.22*sin(s+clock*.18)*bow,
   1.55-.082*dist+.18*cos(s+clock*.14)*bow,4.2-dist);
 }
 // Silky PICO-style traversal curve:
 // 0.00..0.32: slow breathing expansion of a compact distant nebula portal
 // 0.32..0.76: smooth velvety cloud surge sweeping softly past the viewer
 // 0.76..1.00: gentle deceleration & cloud parting into pure dark space
 float warpDistance(){
  float s1=smoothstep(.24,.84,trip);
  float s2=smoothstep(.34,.72,trip);
  return trip*1.1+5.6*s1+3.4*s2;
 }
 float warpSpeed(){
  float accel=smoothstep(.22,.52,trip);
  float decel=1.-smoothstep(.60,.94,trip);
  return pow(clamp(accel*decel,0.,1.),1.2);
 }
 float portalBloom(){return smoothstep(.02,.62,trip);}
 float exitPart(){return smoothstep(.68,.98,trip);}
`;

const vertex=spine+`
 attribute float rim;
 varying vec4 surface;
 varying vec4 motion;
 void main(){
  float layer=position.z;
  float bloom=portalBloom();
  float part=exitPart();
  float dist=mix(mix(16.2,-3.8,smoothstep(.16,.74,trip)),28.,position.y);
  float t=warpDistance()*.92+clock*.18;
  float wave=dist+t;
  float a=position.x*tau;
  float twist=layer<.5?.042:layer<1.5?.095:.14;
  float direction=layer>1.5?-1.:1.;
  a+=twist*(dist+direction*t*.62)+.16*sin(wave*.24+layer);
  // Start as a compact distant cloud ring (~1/8 viewport), swell smoothly to engulf, then part open.
  float baseR=mix(.56,2.35,pow(bloom,1.25))-.18*layer;
  float radius=baseR+.16*sin(a*3.-wave*.28)+.14*cos(a*2.+wave*.34);
  radius+=.07*sin(5.*a+wave*.31);
  radius=mix(radius,mix(.32,1.15,bloom)+.04*sin(3.*a),smoothstep(16.,27.5,dist));
  radius*=1.-.42*smoothstep(26.5,28.,dist);
  radius*=1.+1.95*part*part;
  vec3 p=centerline(dist)+vec3(cos(a),sin(a),0.)*radius;
  vec4 v=modelViewMatrix*vec4(p,1.);
  surface=vec4(position.x,dist,layer,rim);
  motion=vec4(position.y,t,length(v.xyz),.5+.5*cos(a+.22*dist+.64*t));
  gl_Position=projectionMatrix*v;
 }`;

const fragment=spine+`
 varying vec4 surface;
 varying vec4 motion;
 void main(){
  float u=surface.x,s=surface.y,layer=surface.z,rim=surface.w;
  float d=motion.x,t=motion.y;
  float speed=warpSpeed();
  float bloom=portalBloom();
  float part=exitPart();
  float flowRate=layer<.5?.62:layer<1.5?.92:1.12;
  float flow=s+t*flowRate;
  float spin=layer>1.5?-1.:1.;
  vec2 coord=vec2(2.*u-.024*spin*t+.012*s,flow*.068);
  vec3 noise=texture2D(mist,coord).rgb;
  vec2 uv=vec2(4.*u+.052*spin*t-.028*s,flow*.128);
  vec3 fine=texture2D(mist,uv+.14*noise.rb).rgb;
  // Soft smoky nebula palette: deep indigo -> soft violet -> subtle aqua/rose iridescent crests.
  float zone=smoothstep(.08,.92,motion.w+.26*noise.b);
  vec3 deepIndigo=vec3(.07,.06,.24);
  vec3 softViolet=iris*vec3(.52,.22,.78);
  vec3 aquaMist=ice*vec3(.32,.84,.96);
  vec3 rosePearl=vec3(.78,.42,.74);
  vec3 base=mix(deepIndigo,softViolet,zone);
  vec3 irid=mix(aquaMist,rosePearl,smoothstep(.28,.78,fine.g));
  float billow=smoothstep(.16,.92,.58*noise.r+.32*fine.r+.18*fine.g);
  float wisp=pow(max(0.,sin(flow*.72+noise.b*2.6+fine.r*.9)*.5+.5),2.2);
  vec3 c;
  float alpha=1.;
  if(layer<.5){
   // Broad velvety nebula clouds with gentle iridescent cresting.
   float rimGlow=peak(s-24.8,1.35)*.48;
   c=base*billow*(.22+.62*wisp);
   c+=irid*billow*pow(fine.r,1.8)*(.12+.28*speed+.22*wisp);
   c+=mix(softViolet,aquaMist,.45)*rimGlow*billow;
   // Feather softly at both outer mouth and inner dark pupil — zero hard edges.
   float mouth=smoothstep(.04,.34,d);
   float pupil=1.-smoothstep(25.2,28.,s);
   float nearFade=smoothstep(1.2,7.5,s);
   alpha=mouth*pupil*nearFade*billow*(.32+.68*bloom)*(1.-.85*part);
  }else{
   // Overlapping silky translucent cloud veils (no sharp neon wireframe lines).
   float edge=pow(sin(rim*3.14159),1.4);
   float veil=smoothstep(.22,.88,noise.r*.65+fine.b*.45);
   float shimmer=pow(.5+.5*sin(flow*.58+u*tau*2.+noise.b*2.),2.5);
   c=mix(base,irid,.42+.35*shimmer)*veil*(.24+.48*speed);
   c+=gold*shimmer*pow(fine.g,3.)*.12*speed;
   float depthFade=smoothstep(.8,6.5,s)*(1.-smoothstep(19.5,27.,s))*smoothstep(.06,.34,d);
   alpha=edge*veil*depthFade*(.28+.52*speed)*(1.-part);
  }
  alpha*=smoothstep(.75,2.2,motion.z)*smoothstep(.0,.08,trip);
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
  float laneSpeed=(.65+.26*lane)*(.72+.42*seed.z);
  float speed=warpSpeed();
  float part=exitPart();
  float clocked=(warpDistance()*.085+clock*.014)*laneSpeed;
  float f=fract(seed.x-clocked);
  float s=.6+f*26.;
  float a=tau*seed.y-.018*clock+.018*s;
  float radius=(.82+.95*seed.z)+lane*.78+.6*part;
  vec3 across=vec3(cos(a),sin(a),0.);
  vec3 p=centerline(s)+across*radius;
  float rush=speed*(1.-still);
  // Gentle celestial star-glints with delicate short coma — never harsh laser rods.
  float streak=(.055+.78*rush)*(.45+.55*seed.z)*laneSpeed;
  vec3 tail=centerline(s+streak)+across*radius;
  vec3 headView=(modelViewMatrix*vec4(p,1.)).xyz;
  vec3 tailView=(modelViewMatrix*vec4(tail,1.)).xyz;
  vec2 axis=headView.xy*tailView.z-tailView.xy*headView.z;
  axis/=max(1e-5,length(axis));
  vec2 normal=vec2(-axis.y,axis.x);
  float width=(1.45+1.35*seed.z)*min(1.6,viewport.w/640.);
  vec4 clip=projectionMatrix*vec4(mix(headView,tailView,position.y),1.);
  clip.xy+=clip.w*(normal*position.x+axis*(position.y*2.-1.))*width/viewport.zw;
  gl_Position=clip;
  local=position.xy;
  // Restrained PICO star budget: only ~8-24 delicate twinkling stars visible at once.
  float density=smoothstep(.05,.52,trip)*(1.-.65*part);
  float sparseGate=smoothstep(.88-.72*density,.96-.72*density,seed.z);
  float weight=smoothstep(.05,.18,f)*(1.-smoothstep(.76,1.,f))*sparseGate;
  weight*=smoothstep(1.3,2.8,length(headView));
  weight*=smoothstep(.05,.16,length(headView.xy)/max(.1,-headView.z));
  vec3 tint=mix(ice,iris,.42+.45*seed.y);
  if(seed.w>.92)tint=mix(gold,vec3(1.),.35);
  glow=vec4(tint*(.85+1.35*seed.z),weight*(.32+.52*seed.z*seed.z)*tunnelAlpha);
 }`;

const streakFragment=`
 varying vec2 local;
 varying vec4 glow;
 void main(){
  // Soft glowing star head with a silky tapering tail
  float core=peak(local.x,2.4)*peak(local.y*3.2,2.2);
  float tail=peak(local.x,2.6)*smoothstep(0.,.08,local.y)*pow(max(0.,1.-local.y),2.6)*.65;
  gl_FragColor=light(glow.rgb,glow.a*(core+tail));
 }`;

export function buildFlow(make,random){
 const tube=make('Twilight vortex',shells(),vertex,fragment,-890);
 const stars=make('Warp particles',streaks(random,96),streakVertex,streakFragment,-880);
 return (alpha,particles,lite,minimal=false)=>{
  tube.visible=alpha>.001;
  stars.visible=tube.visible&&particles>0;
  const maxCount=minimal?(lite?32:56):(lite?56:96);
  stars.geometry.instanceCount=Math.round(maxCount*particles);
 };
}
