import {program} from '../../../spatial/webgl-scene.js';

// Desktop only. The host sizes the canvas. No XR layer or session is referenced here.
const MAX_PIXELS=5_000_000;
export function fitDesktopSize(cssWidth,cssHeight,dpr=1){
 const w=Math.max(1,Number.isFinite(cssWidth)?cssWidth:1);
 const h=Math.max(1,Number.isFinite(cssHeight)?cssHeight:1);
 const pixelRatio=Math.min(2,Number.isFinite(dpr)&&dpr>0?dpr:1,
  Math.sqrt(MAX_PIXELS/(w*h)),MAX_PIXELS/Math.max(w,h));
 return {width:Math.max(1,Math.floor(w*pixelRatio)),height:Math.max(1,Math.floor(h*pixelRatio)),pixelRatio};
}

const triangle=`#version 300 es
out vec2 uv;
void main(){
 uv=vec2(gl_VertexID==1?2.:0., gl_VertexID==2?2.:0.);
 gl_Position=vec4(uv*2.-1.,0.,1.);
}`;
const header=`#version 300 es
precision highp float;
precision highp sampler2D;
uniform sampler2D image;
in vec2 uv;
out vec4 result;
`;

// Isolate bright linear lights before averaging. A single hot LED still contributes
// when its other 15 neighbours are dark. No native splats or HUD enter this pass.
export const extract=header+`
uniform float threshold, knee;
void main(){
 ivec2 size=textureSize(image,0);
 ivec2 first=ivec2(gl_FragCoord.xy)*4;
 vec3 light=vec3(0.);
 int count=0;
 for(int y=0;y<4;y++)for(int x=0;x<4;x++){
  ivec2 p=first+ivec2(x,y);
  if(any(greaterThanEqual(p,size)))continue;
  vec3 c=max(texelFetch(image,p,0).rgb,vec3(0.));
  float peak=max(max(c.r,c.g),c.b);
  float t=clamp(peak-threshold+knee,0.,2.*knee);
  float excess=max(peak-threshold,t*t/(4.*knee+.00001));
  light+=c*(excess/max(peak,.00001));
  count++;
 }
 result=vec4(light/float(count),1.);
}`;

// Gaussian pairs use linear filtering on the quarter-width, quarter-height buffers.
const blur=header+`
uniform vec2 stepUV;
void main(){
 vec3 c=texture(image,uv).rgb*.227027;
 vec2 d=stepUV*1.384615;
 c+=(texture(image,uv-d).rgb+texture(image,uv+d).rgb)*.316216;
 d=stepUV*3.230769;
 c+=(texture(image,uv-d).rgb+texture(image,uv+d).rgb)*.070270;
 result=vec4(c,1.);
}`;

export const tone=header+`
uniform sampler2D glow;
uniform float strength, exposure;
uniform vec3 whiteBalance;
vec3 acesFilm(vec3 x){
 return clamp((x*(2.51*x+.03))/(x*(2.43*x+.59)+.14),0.,1.);
}
vec3 srgb(vec3 x){
 return mix(1.055*pow(x,vec3(1./2.4))-.055,12.92*x,lessThanEqual(x,vec3(.0031308)));
}
void main(){
 vec4 src=texelFetch(image,ivec2(gl_FragCoord.xy),0);
 // Tone map unassociated RGB. Preserve any additive light at zero coverage,
 // but never pull a neighbour's halo into the transparent X-Ray aperture.
 float coverage=src.a>0.?src.a:1.;
 vec3 radiance=max(src.rgb,vec3(0.))/coverage;
 if(strength>0.&&src.a>0.)radiance+=strength*texture(glow,uv).rgb;
 float ign=fract(52.982*fract(dot(gl_FragCoord.xy,vec2(.06711056,.00583715))))-.5;
 vec3 c=srgb(acesFilm(radiance*exposure*whiteBalance))+ign/255.;
 result=vec4(c*coverage,src.a);
}`;

// Edge-directed FXAA in display space. Use the centre alpha unchanged and do
// not mix RGB across transparent cutouts. Flat patches bypass all smoothing.
const present=header+`
uniform bool antialias;
float luma(vec3 c){return dot(c,vec3(.299,.587,.114));}
vec3 sampleEdge(vec2 p,vec4 center){
 vec4 tap=texture(image,p);
 return abs(tap.a-center.a)<.02?tap.rgb:center.rgb;
}
void filterImage(){
 vec4 center=texture(image,uv);
 result=center;
 if(!antialias||center.a<.01)return;
 vec2 px=1./vec2(textureSize(image,0));
 float a=luma(sampleEdge(uv-px,center));
 float b=luma(sampleEdge(uv+vec2(px.x,-px.y),center));
 float c=luma(sampleEdge(uv+vec2(-px.x,px.y),center));
 float d=luma(sampleEdge(uv+px,center));
 float l=luma(center.rgb);
 float lo=min(l,min(min(a,b),min(c,d)));
 float hi=max(l,max(max(a,b),max(c,d)));
 if(hi-lo<max(.03125,.125*hi))return;
 vec2 direction=vec2(c+d-a-b,a+c-b-d);
 float bias=max((a+b+c+d)*.03125,.0078125);
 vec2 delta=px*clamp(direction/(min(abs(direction.x),abs(direction.y))+bias),-8.,8.);
 vec3 inner=.5*(sampleEdge(uv-delta/6.,center)+sampleEdge(uv+delta/6.,center));
 vec3 wide=.5*inner+.25*(sampleEdge(uv-delta*.5,center)+sampleEdge(uv+delta*.5,center));
 float filtered=luma(wide);
 result.rgb=filtered<lo||filtered>hi?inner:wide;
}`;

// A cutaway daylight studio for desktop MR inspection. All distances in metres.
// The visible room, reflected glazing and sun projection use the same window bays.
// No texture allocation and no extra render pass. Compiled only on first MR resolve.
const roomShader=`
uniform mat4 cameraWorld, inverseProjection;

float seed(vec2 p){
 vec3 s=fract(p.xyx*vec3(.1031,.1030,.0973));
 s+=dot(s,s.yzx+33.33);
 return fract((s.x+s.y)*s.z);
}
float grain(vec2 p){
 vec2 i=floor(p),f=fract(p);
 f=f*f*(3.-2.*f);
 return mix(mix(seed(i),seed(i+vec2(1.,0.)),f.x),
            mix(seed(i+vec2(0.,1.)),seed(i+1.),f.x),f.y);
}
float line(float dist,float w,float aa){
 return clamp(.5+(w-abs(dist))/aa,0.,1.)*min(1.,2.*w/aa);
}
float tile(float s,float pitch){
 return mod(s+pitch*.5,pitch)-pitch*.5;
}
float opening(vec2 st,bool side){
 float x=abs(st.x);
 return max(max(x-10.8,side?-1.:3.6-x),abs(st.y-4.3)-3.6);
}
float frame(vec2 st,float aa){
 float post=tile(st.x,1.8),rail=tile(st.y-.7,2.4);
 return max(line(post,.049,aa),max(line(rail,.045,aa),line(tile(st.x,.9),.015,aa)));
}
float daylight(vec2 st,bool side,float blur){
 return (1.-smoothstep(-blur,blur,opening(st,side)))*(1.-frame(st,blur));
}
// Recessed, slightly frosted glass. Subdued skyline layers shift at different
// rates from the frame when the camera trucks parallel to a window.
vec3 glass(vec2 st,vec2 slope,float aa){
 vec2 outer=st+.19*slope;
 float sky=smoothstep(-.12,.48,slope.y);
 vec3 c=mix(vec3(1.,.985,.932),vec3(.71,.848,.951),sky);
 for(int i=0;i<2;i++){
  float layer=float(i);
  vec2 q=st+slope*(52.-layer*28.);
  float skyline=q.x/4.8+17.*layer;
  float tower=floor(skyline);
  float peak=mix(seed(vec2(tower,5.+layer)),seed(vec2(tower+1.,5.+layer)),smoothstep(.85,1.,fract(skyline)));
  float h=peak*7.-4.-3.*layer;
  c=mix(c,vec3(.62,.718,.75)-.135*layer,.52*(1.-smoothstep(h-.9,h+.9,q.y)));
 }
 c+=.045*grain(outer*vec2(13.,.7));
 c=mix(c,vec3(.25,.278,.292),.68*frame(outer,aa));
 return c;
}
vec3 studioWall(vec3 p,vec3 ray,bool side,float aa){
 vec2 st=vec2(side?p.z:p.x,p.y);
 vec2 slope=vec2(side?ray.z:ray.x,ray.y)/max(.001,abs(side?ray.x:ray.z));
 float x=abs(st.x),y=st.y;
 float edge=opening(st,side);
 float ambient=exp(-max(edge,0.)*1.32);
 float occlusion=exp(-3.*min(min(y,10.-y),12.-x));
 // Lime plaster with expansion joints, washed by daylight from the left.
 vec3 c=vec3(.624,.603,.563)+vec3(.082,.083,.091)*(-p.x/12.-.12*y);
 c+=.049*grain(st*2.4)+.028*grain(st*41.)+.152*ambient;
 c-=.06*max(line(tile(x+.6,1.2),.006,aa),line(tile(y,2.4),.006,aa));
 // Fluted walnut surrounds with a thin warm recessed reveal.
 float panel=side?10.825-x:min(10.825-x,max(2.38-x,x-3.52));
 float slat=tile(x,.12);
 vec3 timber=mix(vec3(.304,.207,.156),vec3(.439,.312,.219),seed(vec2(floor(x/.12+.5),3.)));
 timber*=.96+.11*grain(st*vec2(42.,.8));
 timber*=1.+.15*line(slat-.032,.006,aa)-.46*line(slat+.051,.014,aa);
 c=mix(c,timber+.1*ambient,1.-smoothstep(-aa,aa,panel));
 c+=vec3(.28,.187,.085)*exp(-16.*abs(panel));
 c=mix(c,vec3(1.,.901,.68),line(panel,.016,aa));
 c=mix(c,vec3(.255,.231,.204),1.-smoothstep(.106-aa,.106+aa,y));
 c*=1.-.45*occlusion;
 if(!side)c+=vec3(.249,.202,.121)*daylight(p.zy+(12.+p.x)*vec2(.36,.56),true,.28);
 c=mix(c,vec3(.18,.2,.215),1.-smoothstep(.09-aa,.09+aa,edge));
 if(edge<aa){
  vec3 pane=glass(st,slope,aa);
  vec3 steel=vec3(.17,.198,.215)+.114*line(tile(st.x-.036,1.8),.01,aa);
  c=mix(c,mix(pane,steel,frame(st,aa)),1.-smoothstep(-aa,aa,edge));
 }
 // Narrow floating sill and its shadow.
 float sill=1.-smoothstep(.17-aa,.17+aa,opening(vec2(st.x,4.),side));
 c*=1.-.31*sill*exp(-9.*abs(y-.52));
 c=mix(c,vec3(.28,.194,.137),sill*line(y-.55,.069,aa));
 c+=vec3(.39,.344,.285)*sill*line(y-.61,.012,aa);
 return c;
}

vec3 studioFloor(vec3 p,vec3 ray,float aa){
 // Staggered satin oak, grain tangent to the long edge. Attenuate detail as
 // the footprint grows with grazing angle to avoid sparkling at the horizon.
 float row=floor(p.z/.212);
 float end=p.x+seed(vec2(row,3.))*2.75;
 float joint=min(abs(tile(p.z,.212)),abs(tile(end,2.75)));
 float board=seed(vec2(row,floor(end/2.75)));
 float detail=1.-smoothstep(.013,.15,aa);
 vec3 c=vec3(.529,.452,.374)+.063*mix(.5,board,detail);
 c+=.051*(grain(p.xz*vec2(1.4,68.)+board)-.5)*detail;
 c+=.029*(grain(p.xz*vec2(3.,12.))-.5);
 c*=1.-.392*line(joint,.0018,aa)+.089*line(joint-.004,.0019,aa);
 float incidence=12.+p.x;
 float penumbra=max(aa,.028+.009*incidence);
 float sun=daylight(vec2(p.z,0.)+incidence*vec2(.36,.56),true,penumbra);
 c+=vec3(.279,.216,.131)*sun;
 c*=.84+.26*exp(-.088*incidence)-.32*exp(-4.*(12.-max(abs(p.x),abs(p.z))));
 // A rough floor reflection. Trace the mirrored eye ray back to a wall.
 vec2 t=(12.-sign(ray.xz)*p.xz)/max(vec2(.000001),abs(ray.xz));
 bool side=t.x<t.y;
 vec3 hit=p+min(t.x,t.y)*vec3(ray.x,-ray.y,ray.z);
 vec2 st=vec2(side?hit.z:hit.x,hit.y);
 float rough=.44+.7*mix(.5,grain(p.xz*vec2(.93,6.)),detail);
 float light=daylight(st,side,rough);
 float fresnel=pow(clamp(1.+ray.y,0.,1.),4.);
 c=mix(c,vec3(.89,.928,.94),(.076+.51*fresnel)*light+.066*fresnel);
 vec2 q=p.xz*vec2(1.,1.54);
 float r2=dot(q,q);
 return c*(1.-.10*exp(-r2*1.6)-.156*exp(-r2*12.));
}
vec3 studioCeiling(vec3 p,float aa){
 float joist=tile(p.z,1.8);
 float trim=abs(p.x)-9.8;
 vec3 c=vec3(.713,.72,.71)-.088*line(tile(p.x,.3),.012,aa);
 c*=1.-.17*exp(-2.7*abs(joist));
 c=mix(c,vec3(.388,.342,.291),line(joist,.107,aa));
 c=mix(c,vec3(1.,.977,.912),line(trim,.103,aa));
 return c+.088*exp(-1.9*abs(trim));
}
vec3 studio(){
 vec3 origin=cameraWorld[3].xyz;
 vec3 v=(inverseProjection*vec4(2.*uv-1.,-1.,1.)).xyz;
 vec3 ray=normalize(mat3(cameraWorld)*v);
 vec3 dir=mix(vec3(-1.),vec3(1.),greaterThanEqual(ray,vec3(0.)));
 vec3 inv=dir/max(abs(ray),vec3(.000001));
 vec3 center=vec3(0.,5.,0.),halfSize=vec3(12.,5.,12.);
 vec3 farHit=(center-origin+dir*halfSize)*inv;
 vec3 nearHit=(center-origin-dir*halfSize)*inv;
 float t=min(min(farHit.x,farHit.z),farHit.y);
 if(t<=max(0.,max(nearHit.x,max(nearHit.y,nearHit.z))))return vec3(.108,.121,.14);
 vec3 p=origin+ray*t;
 float footprint=2.*abs(inverseProjection[1].y)*t/float(textureSize(image,0).y);
 vec3 aa=clamp(footprint/max(abs(ray),vec3(.001)),.0002,.55);
 vec3 c;
 if(t==farHit.y){
  c=ray.y<0.?studioFloor(p,ray,aa.y):studioCeiling(p,aa.y);
 }else{
  bool side=t==farHit.x;
  c=studioWall(p,ray,side,side?aa.x:aa.z);
 }
 float noise=fract(52.982*fract(dot(gl_FragCoord.xy,vec2(.06711056,.00583715))))-.5;
 return clamp(c+noise/255.,0.,1.);
}
void main(){
 filterImage();
 if(result.a<1.)result.rgb+=studio()*(1.-result.a);
 result.a=1.;
}`;

export function makeProgram(gl,fragment,names){
 const handle=program(gl,triangle,fragment);
 const u={};
 for(const name of ['image',...names])u[name]=gl.getUniformLocation(handle,name);
 return {handle,u};
}

export class DesktopTarget{
 constructor(gl,{hdr=true,bloom=true,fxaa=true}={}){
  this.gl=gl;
  this.requestedHDR=hdr;
  this.bloom=bloom;
  this.fxaa=fxaa;
  this.supportsHDR=!!(gl.getExtension('EXT_color_buffer_float')||gl.getExtension('EXT_color_buffer_half_float'));
  this.maxSize=Math.min(gl.getParameter(gl.MAX_TEXTURE_SIZE),gl.getParameter(gl.MAX_RENDERBUFFER_SIZE));
  this.width=this.height=this.peakAllocatedBytes=0;
  this.hdr=false;
  this.samples=this.requestedSamples=0;
  this.hdrFallback=null;
  this.drawBuffer=[gl.COLOR_ATTACHMENT0];
  this.canvasBuffer=[gl.BACK];
  this.shaders={};
  this.vao=gl.createVertexArray();
  if(!this.vao)throw Error('Cannot allocate desktop postprocess VAO');
  try{this.shaders.present=makeProgram(gl,present+'\nvoid main(){filterImage();}',['antialias']);}
  catch(error){this.dispose();throw error;}
 }

 get framebuffer(){return this.msaaFb??this.display?.fb??null;}
 get stageFramebuffer(){return this.linear?.fb??this.framebuffer;}
 get depthTexture(){return this.depth??null;}

 get ledger(){
  const pixels=this.width*this.height;
  const colorBytes=pixels*4;
  const depthBytes=pixels*4; // One DEPTH_COMPONENT24 renderbuffer, budgeted at 32 bits.
  const msaaBytes=this.samples*(colorBytes+depthBytes);
  const linearBytes=this.hdr?pixels*8:0;
  const bloomBytes=this.hdr?(this.pyramid?this.pyramid.reduce((sum,b)=>sum+b.width*b.height*8,0):this.ping.width*this.ping.height*8*2):0;
  return {width:this.width,height:this.height,hdr:this.hdr,bloomWidth:this.ping?.width??0,
   bloomHeight:this.ping?.height??0,colorBytes,depthBytes,linearBytes,bloomBytes,
   samples:this.samples,msaaBytes,totalAllocatedBytes:msaaBytes+colorBytes+depthBytes+linearBytes+bloomBytes,peakAllocatedBytes:this.peakAllocatedBytes};
 }

 resize(width,height,{hdr=this.requestedHDR,samples=0}={}){
  if(this.disposed)throw Error('DesktopTarget was disposed');
  if(![width,height].every(n=>Number.isInteger(n)&&n>0&&n<=this.maxSize)||width*height>MAX_PIXELS)
   throw RangeError('Use fitDesktopSize before resizing the desktop framebuffer');
  samples=!hdr&&samples>1?Math.floor(samples):0;
  if(width===this.width&&height===this.height&&hdr===this.requestedHDR&&samples===this.requestedSamples)return;
  const gl=this.gl;
  this.releaseBuffers();
  this.requestedHDR=hdr;
  this.hdrFallback=null;
  this.width=width;this.height=height;
  this.requestedSamples=samples;
  try{
   this.depth=gl.createTexture();
   if(!this.depth)throw Error('Desktop depth allocation failed');
   gl.activeTexture(gl.TEXTURE0);
   gl.bindTexture(gl.TEXTURE_2D,this.depth);
   gl.texStorage2D(gl.TEXTURE_2D,1,gl.DEPTH_COMPONENT24,width,height);
   gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.NEAREST);
   gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.NEAREST);
   gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_S,gl.CLAMP_TO_EDGE);
   gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_T,gl.CLAMP_TO_EDGE);
   this.display=this.makeBuffer(width,height,gl.RGBA8,this.depth);
   if(!this.display)throw Error('Incomplete desktop display framebuffer');
   if(samples)this.allocateMSAA(Math.min(samples,gl.getParameter(gl.MAX_SAMPLES)));
   if(hdr&&this.supportsHDR){
    const w=Math.ceil(width/4),h=Math.ceil(height/4);
    this.linear=this.makeBuffer(width,height,gl.RGBA16F,this.depth);
    if(this.linear&&this.allocatePyramid){
     this.hdr=this.allocatePyramid();
     if(!this.hdr){this.hdrFallback='HDR pyramid incomplete';this.releaseHDR();}
    }else{
    if(this.linear)this.ping=this.makeBuffer(w,h,gl.RGBA16F);
    if(this.ping)this.pong=this.makeBuffer(w,h,gl.RGBA16F);
    this.hdr=!!this.pong;
    if(this.hdr){
     this.shaders.extract??=makeProgram(gl,extract,['threshold','knee']);
     this.shaders.blur??=makeProgram(gl,blur,['stepUV']);
     this.shaders.tone??=makeProgram(gl,tone,['glow','exposure','strength','whiteBalance']);
    }else{
     this.hdrFallback='RGBA16F framebuffer incomplete';
     this.releaseHDR();
    }
    }
   }else if(hdr)this.hdrFallback='RGBA16F rendering unavailable';
   this.peakAllocatedBytes=Math.max(this.peakAllocatedBytes,this.ledger.totalAllocatedBytes);
  }catch(error){
   this.releaseBuffers();
   throw error;
  }finally{
   gl.bindRenderbuffer(gl.RENDERBUFFER,null);
   gl.bindTexture(gl.TEXTURE_2D,null);
   gl.bindFramebuffer(gl.FRAMEBUFFER,null);
  }
 }

 allocateMSAA(samples){
  if(samples<2)return;
  const {gl,width,height}=this;
  this.msaaFb=gl.createFramebuffer();
  this.msaaColor=gl.createRenderbuffer();
  this.msaaDepth=gl.createRenderbuffer();
  if(!this.msaaFb||!this.msaaColor||!this.msaaDepth)return this.releaseMSAA();
  gl.bindFramebuffer(gl.FRAMEBUFFER,this.msaaFb);
  const attach=(buffer,format,attachment)=>{
   gl.bindRenderbuffer(gl.RENDERBUFFER,buffer);
   gl.renderbufferStorageMultisample(gl.RENDERBUFFER,samples,format,width,height);
   gl.framebufferRenderbuffer(gl.FRAMEBUFFER,attachment,gl.RENDERBUFFER,buffer);
  };
  attach(this.msaaColor,gl.RGBA8,gl.COLOR_ATTACHMENT0);
  attach(this.msaaDepth,gl.DEPTH_COMPONENT24,gl.DEPTH_ATTACHMENT);
  if(gl.checkFramebufferStatus(gl.FRAMEBUFFER)!==gl.FRAMEBUFFER_COMPLETE)return this.releaseMSAA();
  this.samples=gl.getParameter(gl.SAMPLES);
 }

 releaseMSAA(){
  if(this.msaaFb)this.gl.deleteFramebuffer(this.msaaFb);
  if(this.msaaColor)this.gl.deleteRenderbuffer(this.msaaColor);
  if(this.msaaDepth)this.gl.deleteRenderbuffer(this.msaaDepth);
  this.msaaFb=this.msaaColor=this.msaaDepth=null;
  this.samples=0;
 }

 makeBuffer(width,height,format,depth=null){
  const gl=this.gl;
  const buffer={width,height,fb:gl.createFramebuffer(),texture:gl.createTexture()};
  if(!buffer.fb||!buffer.texture){
   this.deleteBuffer(buffer);
   throw Error('Cannot create desktop color buffer');
  }
  gl.bindTexture(gl.TEXTURE_2D,buffer.texture);
  gl.texStorage2D(gl.TEXTURE_2D,1,format,width,height);
  gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_S,gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_T,gl.CLAMP_TO_EDGE);
  gl.bindFramebuffer(gl.FRAMEBUFFER,buffer.fb);
  gl.framebufferTexture2D(gl.FRAMEBUFFER,gl.COLOR_ATTACHMENT0,gl.TEXTURE_2D,buffer.texture,0);
  if(depth)gl.framebufferTexture2D(gl.FRAMEBUFFER,gl.DEPTH_ATTACHMENT,gl.TEXTURE_2D,depth,0);
  if(gl.checkFramebufferStatus(gl.FRAMEBUFFER)===gl.FRAMEBUFFER_COMPLETE)return buffer;
  this.deleteBuffer(buffer);
  return null;
 }

 prepare(){
  if(!this.framebuffer)throw Error('No desktop framebuffer. Call resize() before rendering.');
  const gl=this.gl;
  gl.disable(gl.SCISSOR_TEST);gl.disable(gl.RASTERIZER_DISCARD);
  gl.disable(gl.SAMPLE_COVERAGE);gl.disable(gl.SAMPLE_ALPHA_TO_COVERAGE);
  gl.disable(gl.BLEND);gl.disable(gl.DEPTH_TEST);gl.disable(gl.STENCIL_TEST);gl.disable(gl.CULL_FACE);
  gl.colorMask(true,true,true,true);gl.depthMask(false);
  gl.bindVertexArray(this.vao);
  gl.bindSampler(0,null);gl.bindSampler(1,null);
 }

 pass(dst,src,shader){
  const gl=this.gl;
  gl.bindFramebuffer(gl.FRAMEBUFFER,dst?.fb??null);
  gl.drawBuffers(dst?this.drawBuffer:this.canvasBuffer);
  gl.viewport(0,0,dst?.width??gl.drawingBufferWidth,dst?.height??gl.drawingBufferHeight);
  gl.useProgram(shader.handle);
  gl.activeTexture(gl.TEXTURE0);gl.bindTexture(gl.TEXTURE_2D,src.texture);
  gl.uniform1i(shader.u.image,0);
  return shader.u;
 }

 endPasses(){
  const gl=this.gl;
  gl.activeTexture(gl.TEXTURE1);gl.bindTexture(gl.TEXTURE_2D,null);
  gl.activeTexture(gl.TEXTURE0);gl.bindTexture(gl.TEXTURE_2D,null);
  gl.depthMask(true);gl.bindVertexArray(null);gl.useProgram(null);
 }

 // The scene host clears stageFramebuffer once. Its depth is shared with
 // framebuffer, so this fullscreen resolve never blits or clears depth.
 finishStage({bloom=this.bloom,exposure=1,bloomStrength=.22,threshold=1,knee=.45,whiteBalance=[1,1,1],scissor=null}={}){
  if(!this.hdr)return;
  const {gl,linear,ping,pong,shaders}=this;
  this.prepare();
  const strength=bloom?Math.max(0,bloomStrength):0;
  if(strength>0){
   const hi=this.pass(ping,linear,shaders.extract);
   gl.uniform1f(hi.threshold,Math.max(0,threshold));gl.uniform1f(hi.knee,Math.max(0,knee));
   gl.drawArrays(gl.TRIANGLES,0,3);
   const h=this.pass(pong,ping,shaders.blur);
   gl.uniform2f(h.stepUV,1/ping.width,0);gl.drawArrays(gl.TRIANGLES,0,3);
   const v=this.pass(ping,pong,shaders.blur);
   gl.uniform2f(v.stepUV,0,1/ping.height);gl.drawArrays(gl.TRIANGLES,0,3);
  }
  const u=this.pass(this.display,linear,shaders.tone);
  if(scissor){gl.enable(gl.SCISSOR_TEST);gl.scissor(scissor.x,scissor.y,scissor.width,scissor.height);}
  gl.activeTexture(gl.TEXTURE1);gl.bindTexture(gl.TEXTURE_2D,ping.texture);
  gl.uniform1i(u.glow,1);gl.uniform1f(u.strength,strength);gl.uniform1f(u.exposure,Math.max(0,exposure));
  if(u.whiteBalance)gl.uniform3fv(u.whiteBalance,whiteBalance);
  gl.drawArrays(gl.TRIANGLES,0,3);
  if(scissor)gl.disable(gl.SCISSOR_TEST);
  this.endPasses();
 }

 // Native 4DGS colors are already display-referred. Never tone map them again.
 resolve({fxaa=this.fxaa,room=null}={}){
  const {gl,shaders}=this;
  this.prepare();
  if(this.msaaFb){
   // prepare() disables scissoring. pass(null,...) resets both bindings.
   const {width:w,height:h}=this;
   gl.bindFramebuffer(gl.READ_FRAMEBUFFER,this.msaaFb);
   gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER,this.display.fb);
   gl.blitFramebuffer(0,0,w,h,0,0,w,h,gl.COLOR_BUFFER_BIT,gl.NEAREST);
   fxaa=false;
  }
  if(room)shaders.room??=makeProgram(gl,present+roomShader,['antialias','cameraWorld','inverseProjection']);
  const u=this.pass(null,this.display,room?shaders.room:shaders.present);
  gl.uniform1i(u.antialias,fxaa?1:0);
  if(room){
   gl.uniformMatrix4fv(u.cameraWorld,false,room.matrix);
   gl.uniformMatrix4fv(u.inverseProjection,false,room.inverseProjection);
  }
  gl.drawArrays(gl.TRIANGLES,0,3);
  this.endPasses();
 }

 deleteBuffer(buffer){
  if(!buffer)return;
  this.gl.deleteFramebuffer(buffer.fb);
  this.gl.deleteTexture(buffer.texture);
 }

 releaseHDR(){
  this.deleteBuffer(this.linear);this.deleteBuffer(this.ping);this.deleteBuffer(this.pong);
  this.linear=this.ping=this.pong=null;
  this.hdr=false;
 }

 releaseBuffers(){
  this.releaseMSAA();
  this.releaseHDR();
  this.deleteBuffer(this.display);
  this.display=null;
  if(this.depth)this.gl.deleteTexture(this.depth);
  this.depth=null;
  this.width=this.height=0;
 }

 dispose(){
  if(this.disposed)return;
  this.disposed=true;
  this.releaseBuffers();
  for(const shader of Object.values(this.shaders))this.gl.deleteProgram(shader.handle);
  this.shaders={};
  if(this.vao)this.gl.deleteVertexArray(this.vao);
  this.vao=null;
 }
}
