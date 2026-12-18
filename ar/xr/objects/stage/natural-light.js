// Kilometres inside the atmospheric integral, metres everywhere else.
export const DEG=Math.PI/180;
export const ALTITUDES=[-6,-3,-1,.5,2,4.5];
const R=6371,top=R+86;
const ray=[.005802,.013558,.0331],ozone=[.00065,.001881,.000085],g=.76;
const clamp=x=>Math.min(1,Math.max(0,x));
function smooth(lo,hi,x){const t=clamp((x-lo)/(hi-lo));return t*t*(3-2*t);}
const chord=(r,b)=>Math.sqrt(b*b+top*top-r*r)-b;
const ozoneLayer=h=>Math.max(0,1-Math.abs(h-25)/15);

export function direction(azimuth,altitude){
 const a=azimuth*DEG,e=altitude*DEG;
 return [Math.sin(a)*Math.cos(e),Math.sin(e),-Math.cos(a)*Math.cos(e)];
}

export function sunriseAltitude(age,wake=6){
 if(age<-.25)return -5.5+6.05*smooth(-Math.max(.26,wake),-.25,age);
 if(age<0)return .55+1.8*(age+.25);
 return 1+1.4*smooth(0,2.1,age)+1.4*smooth(1.6,3,age)+.3*smooth(2.6,3.8,age);
}

// The radial dot product at a sample is R*sin(sunAltitude)+s*cos(scatterAngle).
// Factor out the observer column shared by all 128 azimuths of a row.
function skyRow(data,row,altitude){
 const sy=Math.sin(altitude*DEG),sx=Math.cos(altitude*DEG);
 const y=Math.sin((row%64/63)**2*Math.PI/2),horizontal=Math.sqrt(Math.max(0,1-y*y));
 const end=chord(R,R*y),steps=[];
 let vr=0,vm=0,vo=0;
 for(let i=0;i<16;i++){
  const s=end*((i+.5)/16)**2,ds=end*(2*i+1)/256;
  const r=Math.sqrt(R*R+s*(s+2*R*y)),h=r-R;
  const dr=Math.exp(-h/8)*ds,dm=Math.exp(-h/1.2)*ds,do3=ozoneLayer(h)*ds;
  steps.push({s,r,dr,dm,rr:vr+.5*dr,mm:vm+.5*dm,oo:vo+.5*do3});
  vr+=dr;vm+=dm;vo+=do3;
 }
 for(let x=0;x<128;x++){
  const mu=horizontal*sx*Math.cos(x*Math.PI/127)+y*sy;
  const pr=3/(16*Math.PI)*(1+mu*mu),pm=(1-g*g)/(4*Math.PI*(1+g*g-2*g*mu)**1.5);
  const k=(row*128+x)*4;
  for(const sample of steps){
   const {r,s,dr,dm}=sample,b=R*sy+s*mu;
   if(b<0&&r*r-b*b<R*R)continue;
   const distance=chord(r,b);
   let {rr,mm,oo}=sample;
   for(let j=0;j<8;j++){
    const t=distance*((j+.5)/8)**2,dt=distance*(2*j+1)/64;
    const h=Math.sqrt(r*r+t*(t+2*b))-R;
    rr+=Math.exp(-h/8)*dt;mm+=Math.exp(-h/1.2)*dt;oo+=ozoneLayer(h)*dt;
   }
   for(let c=0;c<3;c++){
    const trans=Math.exp(-ray[c]*rr-.00444*mm-ozone[c]*oo);
    data[k+c]+=trans*(dr*ray[c]*pr+dm*.003996*pm)*14;
   }
  }
  data[k+3]=1;
 }
}

export function skyViewLUT(alts=ALTITUDES){
 const data=new Float32Array(128*64*4*alts.length);
 for(let y=0;y<64*alts.length;y++)skyRow(data,y,alts[y>>6]);
 return data;
}

let cached;
export async function prepareSky(signal){
 if(cached)return cached;
 globalThis.premiere?.trace?.step('sky-lut');
 const data=new Float32Array(128*384*4);
 let start=performance.now();
 for(let row=0;row<384;row++){
  skyRow(data,row,ALTITUDES[row>>6]);
  if(performance.now()-start>5){
   await new Promise(resolve=>setTimeout(resolve,0));
   signal.throwIfAborted();
   start=performance.now();
  }
 }
 return cached=data;
}

export function skySlice(alt){
 let i=0;
 while(i<ALTITUDES.length-2&&ALTITUDES[i+1]<alt)i++;
 return [i,clamp((alt-ALTITUDES[i])/(ALTITUDES[i+1]-ALTITUDES[i]))];
}

export function ringHit(x,z,dx,dz,radius){
 const b=x*dx+z*dz;
 const t=Math.sqrt(Math.max(0,b*b+radius*radius-x*x-z*z))-b;
 return [Math.atan2(x+dx*t,-z-dz*t),t];
}

export function sampleProfile(profile,ring,az){
 const n=profile.length/4,u=(az/(2*Math.PI)+.5)*n-.5,i=Math.floor(u),f=u-i;
 const base=ring*n;
 return profile[base+(i+n)%n]*(1-f)+profile[base+(i+1)%n]*f;
}

export function sunVisibleAt(profile,[x,y,z],sun){
 const h=Math.hypot(sun[0],sun[2]),alt=Math.atan2(sun[1],h);
 let amount=1;
 for(const [i,radius] of [46,90,180].entries()){
  const [az,d]=ringHit(x,z,sun[0]/h,sun[2]/h,radius);
  const slope=Math.atan2(sampleProfile(profile,i,az)-y,d);
  amount*=smooth(-.00466,.00466,alt-slope);
 }
 return amount;
}

export function cloudGap([x,y,z],sun,opening,spread){
 const a=x-y*sun[0]/sun[1]+(1-opening)*12,b=z-y*sun[2]/sun[1];
 return 1-smooth(.6+spread,1.8+spread,Math.hypot(a,b*.72));
}

export function windowLight([x,y,z],sun){
 const d=Math.hypot(x-z*sun[0]/sun[2],(y-z*sun[1]/sun[2]-.8)*.76);
 return 1-smooth(.68,1.43,d);
}

export const naturalLightGLSL=`
 const float PI_N=3.14159265359;
 vec2 ringHit(vec2 p,vec2 d,float radius){
  float b=dot(p,d);
  float t=sqrt(max(0.,b*b+radius*radius-dot(p,p)))-b;
  vec2 q=p+d*t;
  return vec2(atan(q.x,-q.y),t);
 }
 float profileHeight(sampler2D profile,float ring,float az){
  return textureLod(profile,vec2(az*.15915494309+.5,(ring+.5)*.25),0.).r;
 }
 float sunThrough(sampler2D profile,vec3 p,vec3 sun,float ring,float radius){
  vec2 hit=ringHit(p.xz,normalize(sun.xz),radius);
  float slope=atan(profileHeight(profile,ring,hit.x)-p.y,hit.y);
  return smoothstep(-.00466,.00466,atan(sun.y,length(sun.xz))-slope);
 }
 float sunVisibleAt(sampler2D profile,vec3 p,vec3 sun){
  return sunThrough(profile,p,sun,0.,46.)*sunThrough(profile,p,sun,1.,90.)*sunThrough(profile,p,sun,2.,180.);
 }
 float cloudGap(vec3 p,vec3 sun,float opening,float spread){
  vec2 q=p.xz-p.y*sun.xz/sun.y+vec2((1.-opening)*12.,0.);
  return 1.-smoothstep(.6+spread,1.8+spread,length(q*vec2(1.,.72)));
 }
 float windowLight(vec3 p,vec3 sun){
  vec2 q=p.xy-p.z*sun.xy/sun.z-vec2(0.,.8);
  return 1.-smoothstep(.68,1.43,length(q*vec2(1.,.76)));
 }
`;
