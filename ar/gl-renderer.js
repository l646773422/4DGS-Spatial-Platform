// Small shared-context WebGL2 renderer. No camera pixels are read back to JS.
import {surfaceMatrix} from './surfaces.js';
export const identity=()=>new Float32Array([1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1]);
export function multiply(a,b){
  const out=new Float32Array(16);
  for(let c=0;c<4;c++)for(let r=0;r<4;r++)for(let k=0;k<4;k++)out[c*4+r]+=a[k*4+r]*b[c*4+k];
  return out;
}
export function cameraView(position,rotation){
  let {x=0,y=0,z=0,w=1}=rotation;
  const length=Math.hypot(x,y,z,w)||1;x/=length;y/=length;z/=length;w/=length;
  // Transpose of the camera-to-world rotation, then inverse translation.
  const m=new Float32Array([
    1-2*(y*y+z*z),2*(x*y-z*w),2*(x*z+y*w),0,
    2*(x*y+z*w),1-2*(x*x+z*z),2*(y*z-x*w),0,
    2*(x*z-y*w),2*(y*z+x*w),1-2*(x*x+y*y),0,0,0,0,1]);
  for(let r=0;r<3;r++)m[12+r]=-(m[r]*position.x+m[4+r]*position.y+m[8+r]*position.z);
  return m;
}
export function modelMatrix(position,size,yaw=0){
  const m=identity(),c=Math.cos(yaw)*size,s=Math.sin(yaw)*size;
  m[0]=c;m[2]=-s;m[5]=size;m[8]=s;m[10]=c;
  m[12]=position.x;m[13]=position.y;m[14]=position.z;return m;
}
export function perspective(aspect,fov=48){
  const f=1/Math.tan(fov*Math.PI/360),near=.01,far=100,m=new Float32Array(16);
  m[0]=f/aspect;m[5]=f;m[10]=(far+near)/(near-far);m[11]=-1;m[14]=2*far*near/(near-far);return m;
}
export function lookAt(eye,target){
  const norm=v=>{const n=Math.hypot(...v);return v.map(x=>x/n);};
  const cross=(a,b)=>[a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]];
  const back=norm(eye.map((v,i)=>v-target[i])),right=norm(cross([0,1,0],back)),up=cross(back,right);
  return new Float32Array([right[0],up[0],back[0],0,right[1],up[1],back[1],0,right[2],up[2],back[2],0,
    -eye.reduce((s,v,i)=>s+v*right[i],0),-eye.reduce((s,v,i)=>s+v*up[i],0),-eye.reduce((s,v,i)=>s+v*back[i],0),1]);
}

export class CubeRenderer{
  constructor(gl){
    if(!gl.createVertexArray)throw new Error('此原型需要 WebGL2');
    this.gl=gl;
    const vs=`#version 300 es
      precision highp float;
      layout(location=0) in vec3 position;layout(location=1) in vec3 color;
      uniform mat4 mvp;uniform float opacity;uniform vec3 tint;out vec4 vColor;
      void main(){gl_Position=mvp*vec4(position,1.);vColor=vec4(color*tint,opacity);}`;
    const fs=`#version 300 es
      precision highp float;in vec4 vColor;out vec4 outColor;
      void main(){outColor=vec4(vColor.rgb*vColor.a,vColor.a);}`;
    const program=gl.createProgram();
    for(const [type,source] of [[gl.VERTEX_SHADER,vs],[gl.FRAGMENT_SHADER,fs]]){
      const shader=gl.createShader(type);gl.shaderSource(shader,source);gl.compileShader(shader);
      if(!gl.getShaderParameter(shader,gl.COMPILE_STATUS))throw new Error(gl.getShaderInfoLog(shader));
      gl.attachShader(program,shader);gl.deleteShader(shader);
    }
    gl.linkProgram(program);if(!gl.getProgramParameter(program,gl.LINK_STATUS))throw new Error(gl.getProgramInfoLog(program));
    this.program=program;this.mvp=gl.getUniformLocation(program,'mvp');this.opacity=gl.getUniformLocation(program,'opacity');this.tint=gl.getUniformLocation(program,'tint');
    const faces=[
      {c:[.67,.9,.45],p:[[-.5,0,.5],[.5,0,.5],[.5,1,.5],[-.5,1,.5]]},
      {c:[.29,.55,.27],p:[[.5,0,-.5],[-.5,0,-.5],[-.5,1,-.5],[.5,1,-.5]]},
      {c:[.42,.7,.3],p:[[.5,0,.5],[.5,0,-.5],[.5,1,-.5],[.5,1,.5]]},
      {c:[.24,.44,.24],p:[[-.5,0,-.5],[-.5,0,.5],[-.5,1,.5],[-.5,1,-.5]]},
      {c:[.84,.96,.61],p:[[-.5,1,.5],[.5,1,.5],[.5,1,-.5],[-.5,1,-.5]]},
      {c:[.2,.35,.2],p:[[-.5,0,-.5],[.5,0,-.5],[.5,0,.5],[-.5,0,.5]]}];
    const vertices=[];for(const f of faces)for(const i of [0,1,2,0,2,3])vertices.push(...f.p[i],...f.c);
    this.cube=this.mesh(vertices);
    const lines=[];
    for(let i=0;i<64;i++){
      for(const angle of [i/64*Math.PI*2,(i+1)/64*Math.PI*2])lines.push(Math.cos(angle)*.5,.004,Math.sin(angle)*.5,.8,1,.55);
    }
    lines.push(-.15,.004,0,.8,1,.55,.15,.004,0,.8,1,.55,0,.004,-.15,.8,1,.55,0,.004,.15,.8,1,.55);
    this.reticle=this.mesh(lines);
    const grid=[];
    for(let i=-5;i<=5;i++){
      grid.push(i/5,0,-1,.18,.23,.22,i/5,0,1,.18,.23,.22,-1,0,i/5,.18,.23,.22,1,0,i/5,.18,.23,.22);
    }
    this.grid=this.mesh(grid);
    this.fitGrid=this.mesh(grid.map((value,i)=>i%6>=3?[.7,.9,.5][i%6-3]:value));
    this.planeFill=this.mesh([[-1,0,-1],[1,0,-1],[1,0,1],[-1,0,-1],[1,0,1],[-1,0,1]].flatMap(p=>[...p,.6,.9,.65]));
    this.planeEdge=this.mesh([[-1,0,-1],[1,0,-1],[1,0,-1],[1,0,1],[1,0,1],[-1,0,1],[-1,0,1],[-1,0,-1]].flatMap(p=>[...p,.7,1,.7]));
  }
  mesh(data){
    const gl=this.gl,vao=gl.createVertexArray(),buffer=gl.createBuffer();
    gl.bindVertexArray(vao);gl.bindBuffer(gl.ARRAY_BUFFER,buffer);gl.bufferData(gl.ARRAY_BUFFER,new Float32Array(data),gl.STATIC_DRAW);
    for(let i=0;i<2;i++){gl.enableVertexAttribArray(i);gl.vertexAttribPointer(i,3,gl.FLOAT,false,24,i*12);}
    gl.bindVertexArray(null);return {vao,buffer,count:data.length/6};
  }
  draw(projection,view,{anchor,hit,size=.3,preview=false,yaw=0,showCube=true,groundGuide=false,surface=null,alignment='surface',surfaceGuide=false,ghost=false,planes=[]}={}){
    const gl=this.gl;
    // The SDK camera background already occupies the color buffer in AR.
    gl.bindFramebuffer(gl.FRAMEBUFFER,null);gl.viewport(0,0,gl.drawingBufferWidth,gl.drawingBufferHeight);
    gl.colorMask(true,true,true,true);gl.depthMask(true);gl.clearDepth(1);
    if(preview){gl.clearColor(.035,.055,.052,1);gl.clear(gl.COLOR_BUFFER_BIT|gl.DEPTH_BUFFER_BIT);}
    else gl.clear(gl.DEPTH_BUFFER_BIT);
    gl.enable(gl.DEPTH_TEST);gl.depthFunc(gl.LEQUAL);gl.disable(gl.CULL_FACE);gl.disable(gl.SCISSOR_TEST);
    gl.enable(gl.BLEND);gl.blendFunc(gl.ONE,gl.ONE_MINUS_SRC_ALPHA);gl.useProgram(this.program);
    const vp=multiply(projection,view);
    const draw=(mesh,model,mode,opacity=1,tint=[1,1,1])=>{
      gl.uniformMatrix4fv(this.mvp,false,multiply(vp,model));gl.uniform1f(this.opacity,opacity);
      gl.uniform3fv(this.tint,tint);
      gl.bindVertexArray(mesh.vao);gl.drawArrays(mode,0,mesh.count);
    };
    if(preview)draw(this.grid,identity(),gl.LINES);
    const drawPlane=(plane,selected)=>{
      const model=surfaceMatrix(plane.origin,1,0,plane);
      for(let k=0;k<3;k++){model[k]*=plane.halfWidth;model[8+k]*=plane.halfDepth;}
      const tint=selected?[.2,.9,1.7]:[1,1,1];
      gl.depthMask(false);draw(this.planeFill,model,gl.TRIANGLES,selected?.26:.045,tint);
      draw(this.fitGrid,model,gl.LINES,selected?.85:.22,tint);draw(this.planeEdge,model,gl.LINES,selected?1:.4,tint);gl.depthMask(true);
    };
    for(const plane of planes)if(plane.id!==surface?.id)drawPlane(plane,false);
    if(surface&&surfaceGuide)drawPlane(surface,true);
    if(anchor&&groundGuide){
      draw(this.fitGrid,surfaceMatrix(anchor,.5,0,surface),gl.LINES,.8);
      draw(this.reticle,surfaceMatrix(anchor,.45,0,surface),gl.LINES,.95);
    }
    if(anchor&&showCube)draw(this.cube,surfaceMatrix(anchor,size,yaw,surface,alignment),gl.TRIANGLES,ghost?.45:1);
    if(hit){
      draw(this.reticle,surfaceMatrix(hit.position,Math.max(.15,size),0,surface),gl.LINES,1,[.25,1,1.8]);
      draw(this.planeFill,surfaceMatrix(hit.position,.018,0,surface),gl.TRIANGLES,1,[.25,1,1.8]);
    }
    gl.bindVertexArray(null);gl.disable(gl.DEPTH_TEST);gl.depthMask(true);gl.disable(gl.BLEND);
  }
  dispose(){const gl=this.gl;for(const m of [this.cube,this.reticle,this.grid,this.fitGrid,this.planeFill,this.planeEdge]){gl.deleteBuffer(m.buffer);gl.deleteVertexArray(m.vao);}gl.deleteProgram(this.program);}
}
