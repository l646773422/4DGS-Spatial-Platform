import {softGlowGLSL} from './soft-glow.js';
import * as T from '../../../vendor/three/build/three.module.min.js';

// A concave optical well. View-dependent refraction bends the far shells
// behind the mechanical frame as the spectator moves past the aperture.
export function aperture(center,shared){
 const glass=new T.RingGeometry(.0001,2.238,84,2);
 const pos=glass.attributes.position;
 for(let i=0;i<pos.count;i++){
  const r2=(pos.getX(i)**2+pos.getY(i)**2)/5.009;
  pos.setZ(i,-.13-.82*(1-r2));
 }
 glass.computeBoundingSphere();
 const mat=new T.ShaderMaterial({
  side:T.DoubleSide,uniforms:{...shared,origin:{value:center}},
  vertexShader:`
   varying vec3 atGlass;
   void main(){
    atGlass=position;
    gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);
   }`,
  fragmentShader:softGlowGLSL+`
   varying vec3 atGlass;
   uniform float gain,clock,impact;
   uniform vec3 prism;
   uniform vec4 viewport,music;
   uniform mat4 stageInverse;
   uniform vec3 origin;
   float hash(vec2 q){
    vec3 r=fract(q.xyx*vec3(.1092,.1055,.0973));
    r+=dot(r,r.yzx+21.52);
    return fract((r.x+r.y)*r.z);
   }
   float dust(vec2 p,float seed){
    vec2 f=floor(p);
    float h=hash(f+seed);
    vec2 q=fract(p)-(.16+.68*vec2(hash(f+1.),hash(f+7.)));
    float size=.015+.02*h;
    float d=length(q),width=max(.017,length(fwidth(p)));
    return step(.68,h)*(1.-smoothstep(size,size+width,d))*min(1.,size/width)
     *(.74+.26*sin(h*568.+clock*1.3));
   }
   void main(){
    vec3 direction=normalize(atGlass+origin-(stageInverse*vec4(cameraPosition,1.)).xyz);
    vec2 uv=atGlass.xy/2.238;
    vec2 sampleAt=uv+direction.xy*.41;
    float r=length(uv),a=atan(uv.y,uv.x);
    float t=clock*.082;
    vec3 pastel=mix(vec3(.73,.179,.46),vec3(.083,.34,1.),.44+.45*cos(a+t));
    vec3 c=vec3(.0018,.002,.009);
    float glow=exp2((r-1.)*5.9);
    float strand=.43+.23*sin(a*6.+t*5.-r*7.)+.34*cos(a*3.-t*7.+r*16.);
    c+=glow*(.27+.15*strand+.04*music.y)*pastel;
    float band=pow(abs(sin(a*2.5+t+.44*r)),12.);
    c+=pastel*band*glow*.26;
    c+=vec3(.146,.24,.37)*dust(sampleAt*52.,1.);
    c+=vec3(.7,.47,.31)*dust((uv+direction.xy*.22)*18.,4.);
    float fringe=softGlow((r-.986)*52.);
    c+=pastel*(.36+impact*.34)*fringe;
    float horizon=length(sampleAt-vec2(.22,-1.23));
    c+=vec3(.042,.065,.183)*exp2(-abs(horizon-.94)*10.)*min(1.,r*1.3);
    float corridor=smoothstep(.47,.95,r);
    c*=.18+.82*corridor;
    c+=prism.z*(.012+.12*corridor)*pastel;
    gl_FragColor=linearToOutputTexel(vec4(c*gain,1.));
    gl_FragColor.rgb+=(fract(52.982*fract(dot(gl_FragCoord.xy-viewport.xy,vec2(.06711056,.00583715))))-.5)/650.;
   }`
 });
 const well=new T.Mesh(glass,mat);
 well.name='NovaWell';
 well.position.copy(center);
 return well;
}

