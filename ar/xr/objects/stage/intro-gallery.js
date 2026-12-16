import * as T from '../../../vendor/three/build/three.module.min.js';
import {portrait} from './intro-art.js';

// One wall-sized gauze and a single instanced necklace of faceted prisms.
// Both are in stage metres. An off-axis spectator sees real parallax.
export function createGallery(root,shared){
 const canvas=document.createElement('canvas');
 canvas.width=512;canvas.height=640;
 const print=new T.CanvasTexture(canvas);print.colorSpace=T.SRGBColorSpace;
 const uniforms={...shared,print:{value:print},visibility:{value:0}};
 const backdrop=new T.Mesh(new T.PlaneGeometry(4.4,5.5),new T.ShaderMaterial({
  uniforms,depthWrite:false,transparent:true,
  vertexShader:`varying vec2 panel;
   void main(){
    panel=uv;
    gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);
   }`,
  fragmentShader:`varying vec2 panel;
   uniform sampler2D print;
   uniform float visibility,gain;
   uniform vec3 ice,violet;
   void main(){
    vec4 px=texture2D(print,panel);
    float rim=1.-smoothstep(.32,.51,length(panel-.5));
    vec3 hue=mix(violet,ice,panel.y);
    vec3 ink=mix(.007*hue,.33*hue,dot(px.rgb,vec3(.24,.65,.11)));
    gl_FragColor=vec4(ink*gain,px.a*rim*visibility*.58);
    #include <colorspace_fragment>
   }`
 }));
 backdrop.name='Moonlit gauze';backdrop.renderOrder=39;
 backdrop.position.set(-2.68,1.34,-4.25);backdrop.rotation.y=.18;root.add(backdrop);
 const material=new T.ShaderMaterial({
  uniforms,depthWrite:false,transparent:true,
  vertexShader:`varying float facet,phase;
   uniform float clock;
   void main(){
    phase=float(gl_InstanceID)*2.41;
    vec4 p=instanceMatrix*vec4(position,1.);
    p.y+=.055*sin(phase+clock*.83);
    vec3 n=normalize(normalMatrix*mat3(instanceMatrix)*normal);
    facet=pow(abs(dot(n,normalize(vec3(.33,.77,.58)))),3.);
    gl_Position=projectionMatrix*modelViewMatrix*p;
   }`,
  fragmentShader:`varying float facet,phase;
   uniform float clock,visibility,gain;
   uniform vec3 ice,violet,gold;
   void main(){
    float glint=pow(.5+.5*cos(phase+facet*3.+clock*1.46),8.);
    vec3 color=mix(ice,violet,.5+.5*sin(phase))*(.036+.7*facet)+gold*glint*.82;
    gl_FragColor=vec4(color*gain,visibility*.68);
    #include <colorspace_fragment>
   }`
 });
 const crystals=new T.InstancedMesh(new T.OctahedronGeometry(1),material,16);
 crystals.name='Prismatic fragments';crystals.renderOrder=43;
 const m=new T.Object3D();
 for(let i=0;i<16;i++){
  const side=i%2?1:-1,s=.078+.054*Math.sin(2.76*i);
  m.position.set(side*(1.87+.61*Math.cos(i*2.87)),.04+(i*1.78)%2.6,-.65-Math.sin(3.7*i));
  m.rotation.set(.18*i,.79*i,.11*i);m.scale.set(s,s*2.18,s*.88);
  m.updateMatrix();crystals.setMatrixAt(i,m.matrix);
 }
 root.add(crystals);
 let last;
 return ({config,book,bookAlpha})=>{
  const alpha=bookAlpha*T.MathUtils.smoothstep(book,.01,.24);
  crystals.visible=backdrop.visible=alpha>.001;
  uniforms.visibility.value=alpha;
  if(!backdrop.visible)return;
  const image=config?.artwork?.get(config?.artist?.portrait)??null;
  if(last!==image){
   const ctx=canvas.getContext('2d');
   ctx.clearRect(0,0,512,640);portrait(ctx,image,0,0,512,640);
   print.needsUpdate=true;last=image;
  }
 };
}
