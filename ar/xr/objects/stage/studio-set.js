import * as T from '../../../vendor/three/build/three.module.min.js';

// A neutral rehearsal cyclorama for shot matching and inspection before a
// production set is selected. Coordinates below are in metres from the feet.
export function buildStudio({back,uniforms}){
 const {gain,beat}=uniforms;
 function solid(geometry,fragment,side=T.FrontSide){
  const material=new T.ShaderMaterial({
   uniforms,side,
   vertexShader:`varying vec3 p;
    void main(){p=position;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}`,
   fragmentShader:`varying vec3 p;
    uniform float gain,beat,clock;
    uniform vec2 base;
    float line(float d,float w){
     return 1.-smoothstep(w,w+max(fwidth(d),.00001),abs(d));
    }
    float noise(vec2 v){return fract(52.982*fract(dot(v,vec2(.06711056,.00583715))))-.5;}
    void main(){
     vec3 c;
     ${fragment}
     gl_FragColor=vec4(c*gain,1.);
     #include <colorspace_fragment>
     gl_FragColor.rgb+=noise(gl_FragCoord.xy)/255.;
    }`
  });
  const mesh=new T.Mesh(geometry,material);
  back.add(mesh);
  return mesh;
 }
 const floor=solid(new T.PlaneGeometry(30,30),`
   vec2 q=vec2(p.x,-p.y);
   float r=length(q),a=atan(q.y,q.x);
   float pool=exp(-dot(q,q)*.38);
   vec2 tile=abs(fract(q*.5+.5)-.5);
   vec2 grid=1.-smoothstep(vec2(.00035),vec2(.00035)+fwidth(q),tile);
   float film=pow(max(0.,cos(a*2.+3.)),4.)*exp(-pow(abs(r-2.)*.9,2.));
   c=vec3(.014,.022,.031)+pool*vec3(.076,.091,.110);
   c+=film*vec3(.052,.062,.075);
   c*=1.-.17*max(grid.x,grid.y);
   c+=vec3(.35,.53,.58)*(.46*line(r-1.68,.003)+.14*line(r-1.625,.001));
   float scale=abs(fract(a*22.9183)-.5);
   c+=vec3(.43,.56,.62)*line(r-1.59,.018)*(1.-smoothstep(.012,.075,scale));
   c+=vec3(1.,.413,.117)*(line(r-2.55,.006)*1.35+.074*exp(-abs(r-2.55)*32.));
   c+=vec3(.18,.22,.25)*line(r-2.595,.003);
   c*=1.-.55*exp(-dot(q-base,q-base)*9.);
   c+=.003*noise(q*712.);
 `);
 floor.rotation.x=-Math.PI*.5;
 floor.position.y=-.009;
 const wall=solid(new T.CylinderGeometry(7,7,12,112,1,true),`
   float y=p.y+5.,a=atan(p.x,-p.z);
   float s=min(abs(a-.71),abs(a+.71));
   float wash=exp(-.28*pow(abs(y-2.),2.)-s*s*9.);
   c=vec3(.005,.009,.015)+vec3(.031,.055,.076)*wash;
   c+=vec3(.021,.033,.037)*exp(-abs(y-.35)*1.8);
   c*=.6+.4*smoothstep(.003,.018,abs(fract(a*11.46)-.5));
   c+=vec3(.082,.124,.16)*exp(-pow(abs(y-.18)*6.,2.));
   c+=vec3(.36,.54,.64)*line(y-.11,.009);
   float slot=abs(fract((a+.15)*2.8)-.5);
   c+=vec3(.32,.55,.68)*line(slot,.0015)*smoothstep(.26,.4,abs(a))*(1.-smoothstep(2.,5.,y));
   float rim=length(vec2(a*6.95,y-2.15));
   c+=vec3(.92,.44,.18)*(line(rim-1.995,.007)*1.6+(.02+beat*.01)*exp(-abs(rim-1.995)*6.));
   c+=vec3(.145,.18,.19)*line(rim-2.12,.003);
   c+=vec3(.041,.032,.021)*exp(-abs(rim-1.7)*1.6);
 `,T.BackSide);
 wall.position.y=5;
 const roof=solid(new T.CircleGeometry(7.2,80),`float r=length(p.xy);
  c=vec3(.008,.012,.02)+vec3(.2,.27,.31)*line(r-4.,.03);`);
 roof.rotation.x=Math.PI*.5;roof.position.y=10.9;
 // Narrow aluminium light blades with a thin opal face.
 const blade=new T.BoxGeometry(.14,4,.17);
 const face=new T.BoxGeometry(.045,3.92,.018);
 const metal=new T.MeshStandardMaterial({color:0x34505c,metalness:.6,roughness:.32});
 const glass=new T.MeshBasicMaterial({color:new T.Color(1.78,2.7,3.4)});
 const n=24;
 const racks=new T.InstancedMesh(blade,metal,n),lamps=new T.InstancedMesh(face,glass,n);
 for(let i=0;i<n;i++){
  const a=(i%2?1:-1)*(.57+Math.floor(i/2)*.21);
  for(const [m,r] of [[racks,6.82],[lamps,6.726]]){
   m.setMatrixAt(i,new T.Matrix4().makeRotationY(-a).setPosition(r*Math.sin(a),2.25,-r*Math.cos(a)));
  }
 }
 const fill=new T.HemisphereLight(0xd6f7ff,0x38404e,2.4);
 back.add(fill,racks,lamps);
 return {update(state){
  back.visible=state.reveal>.001;
  gain.value*=state.reveal;
  fill.intensity=2.4*gain.value;
  glass.color.setRGB(1.36,2.3,3.1).multiplyScalar(gain.value*(.82+beat.value*.18));
 }};
}
