import * as T from '../../../vendor/three/build/three.module.min.js';
import {airBeam,airParticles} from './air-split.js';
import {additive,lensGLSL} from './lens.js';
import {displayGLSL} from './display.js';

function flames({front,uniforms}){
 const geometry=new T.InstancedBufferGeometry();
 geometry.setAttribute('position',new T.Float32BufferAttribute([-1,-1,0,1,-1,0,1,1,0,-1,1,0],3));
 geometry.setIndex([0,1,2,0,2,3]);
 geometry.instanceCount=12;
 const material=new T.ShaderMaterial({...additive,uniforms:{...uniforms},
  vertexShader:`
   uniform vec4 wick[12];
   uniform float clock,airMotion;
   varying vec2 st;
   varying vec3 light;
   void main(){
    vec4 source=wick[gl_InstanceID];
    vec4 q=modelViewMatrix*vec4(source.xyz,1.);
    q.xy+=position.xy*.13;
    float flick=sin(27.3*clock+float(gl_InstanceID)*3.25);
    st=position.xy*.5;
    light=vec3(source.w,flick*airMotion,-q.z);
    gl_Position=projectionMatrix*q;
   }`,
  fragmentShader:lensGLSL+displayGLSL+`
   varying vec2 st;
   varying vec3 light;
   uniform float gain;
   void main(){
    if(insideLens()||light.x<.001)discard;
    float y=(st.y+.16)/(.23+.149*light.x);
    float x=st.x-.051*light.y*y*y;
    float taper=.112*(1.076-smoothstep(.16,1.12,y));
    float wick=(1.-smoothstep(.24*taper,1.22*taper,abs(x)))*
     smoothstep(-.141,.13,y)*(1.-smoothstep(.83,1.17,y));
    float glow=.56*exp2(-23.*dot(st,st));
    float alpha=(glow+wick)*light.x*gain*smoothstep(.07,.34,light.z);
    vec3 warm=vec3(1.,.264,.024)+wick*vec3(2.7,1.72,.61);
    gl_FragColor=vec4(displayRGB(warm),min(1.,alpha));
   }`
 });
 const mesh=new T.Mesh(geometry,material);
 mesh.frustumCulled=false;mesh.name='Oil flames';mesh.renderOrder=12;
 front.add(mesh);
 return mesh;
}

export function grottoAir(layers){
 const u=layers.uniforms;
 const lights=flames(layers);
 const shaft=airBeam(layers,{from:[.852,4.268,5.47],to:[-.41,-.876,-2.64],
  phase:.55,density:.086,opacity:.138,radius:1.145,color:[1.,.733,.439]});
 const motes=airParticles(layers,'Motes in sunlight',120,`
  float z=seed.z*7.29-1.86;
  vec2 centre=vec2(0.,.8)+z*sun.xy/sun.z;
  float a=seed.x*6.2831853+.071*sin(t*.931+id);
  float r=sqrt(seed.y);
  float flutter=.058*sin(t*2.65+23.8*seed.z)+.016*cos(t*6.1+id);
  vec2 drift=vec2(.157*wave(vec2(seed.x,z),t)+flutter,.127*sin(.59*t+31.*seed.x)-flutter);
  centre+=airMotion*(drift+vec2(.0,.74*gesture.x*seed.w));
  p=vec3(centre+r*vec2(cos(a),1.141*sin(a)),z);
  size=vec2(.0027+.0087*seed.w);
  float sparkle=.72+.26*sin(t*2.78+id);
  float life=1.-smoothstep(.75,1.,r);
  dust=vec4(.938,.754,.452,life*sparkle*(.25+.65*theatreCues.x)*theatreCues.w);
 `,`a*=exp2(-4.46*r);`);
 return state=>{
  const live=(state.zones?.far??state.reveal)>.001;
  const cue=u.theatreCues.value;
  lights.visible=(state.zones?.deck??state.reveal)>.001;
  motes(state,live&&cue.w>.001);
  const tail=1-T.MathUtils.smoothstep(state.solarAge??state.age??0,5.5,7.5);
  u.beamShape.value.w=(.083*cue.x+.013*cue.w)*tail;
  shaft(state,live&&u.beamShape.value.w>.0001);
 };
}

export const desert=`
 vec3 desert(vec3 eye,vec2 slope,float elevation,float time){
  vec2 q=eye.xy+(46.-eye.z)*slope;
  vec2 farRock=eye.xy+(123.-eye.z)*slope;
  float haze=exp2(-abs(elevation)*4.87);
  float heat=.018*sin(time*2.31+q.x*.98)*haze;
  float high=ridgeNoise(vec2(farRock.x*.165,1.87));
  float back=7.64+4.7*sin(.131*farRock.x)+3.06*sin(.212*farRock.x+.9)+7.4*high;
  vec3 sky=mix(vec3(.151,.344,.538),vec3(.988,.772,.531),haze);
  float strata=ridgeNoise(farRock*vec2(.355,.082)+.06*farRock.y);
  vec3 cliff=mix(vec3(.696,.443,.296),vec3(.439,.302,.241),strata);
  cliff=mix(cliff,sky,.29+.46*bell(farRock.y*.093));
  sky=mix(sky,cliff,1.-smoothstep(-.154,.154,farRock.y-back));
  // The slip face folds away from the lit crest as the sand runs downhill.
  float rim=3.71+heat+1.64*cos(.142*q.x)+.524*cos(.419*q.x-.86);
  float fall=max(0.,rim-q.y);
  float fold=q.x-1.19+fall*(1.66+.48*sin(fall*1.15))+.75*sin(q.x*.36);
  float leeward=smoothstep(-.114,.05+.36*fall,sin(.195*fold));
  float grain=rockNoise(vec2(q.x*.78,15.*fall+.3*fold));
  float drift=rockNoise(vec2(fold*.31,q.y*1.18));
  vec3 dune=mix(vec3(.833,.478,.252),vec3(.364,.167,.082),leeward);
  dune*=.87+.128*drift+.084*grain;
  dune+=vec3(.16,.102,.048)*bell(fall*6.);
  dune=mix(dune,sky,.064+.37*smoothstep(.43,4.68,fall));
  sky=mix(sky,dune,1.-smoothstep(-.036,.036,q.y-rim));
  return sky;
 }
`;

export const desertSky=`
 #ifdef GROTTO_OPT
 uniform highp sampler2D desertMap;
 #else
 ${desert}
 #endif
 vec3 landscape(vec3 eye,vec3 d){
  float day=theatreCues.w;
  vec2 slope=d.xy/max(.23,d.z);
  #ifdef GROTTO_OPT
  vec2 uv=.5+.61*slope/(1.+abs(slope));
  vec3 sky=textureLod(desertMap,uv,0.).rgb;
  #else
  vec3 sky=desert(eye,slope,d.y,clock);
  #endif
  float light=exp2(-length(d-sun)*11.);
  return (sky+light*vec3(1.47,1.135,.716))*(.009+1.03*day);
 }
`;
