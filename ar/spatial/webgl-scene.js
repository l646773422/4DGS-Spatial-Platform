import {resetUnpackState} from './gl-state.js';
import {identity,multiply,translated,scaled,planeLines} from './math.js';

export const PANEL_WIDTH=.82,PANEL_HEIGHT=.58;
export const panelMatrix=viewer=>multiply(viewer,translated(.5,.02,-1.6));
const GREEN=[.34,.92,.65,.85],AMBER=[1,.74,.22,1],CYAN=[.24,.8,.95,1];
export function program(gl,vertex,fragment){
 const p=gl.createProgram();
 try{
  for(const [type,source] of [[gl.VERTEX_SHADER,vertex],[gl.FRAGMENT_SHADER,fragment]]){
   const shader=gl.createShader(type);try{gl.shaderSource(shader,source);gl.compileShader(shader);if(!gl.getShaderParameter(shader,gl.COMPILE_STATUS))throw new Error(gl.getShaderInfoLog(shader));gl.attachShader(p,shader);}finally{gl.deleteShader(shader);}
  }
  gl.linkProgram(p);if(!gl.getProgramParameter(p,gl.LINK_STATUS))throw new Error(gl.getProgramInfoLog(p));return p;
 }catch(error){gl.deleteProgram(p);throw error;}
}
export class SpatialOverlayRenderer{
 constructor(gl,{paintHud=()=>{},hudHeight=724,testGeometry=false,panelWidth=PANEL_WIDTH,panelHeight=PANEL_HEIGHT,eyeMarkers=true}={}){
  Object.assign(this,{paintHud,testGeometry,panelWidth,panelHeight,eyeMarkers});
  this.gl=gl;this.planes=new Map();this.buffers=[];this.textures=[];this.programs=[];
  try{
   this.lines=program(gl,`#version 300 es\nlayout(location=0) in vec3 position;uniform mat4 mvp;void main(){gl_Position=mvp*vec4(position,1.);}`,`#version 300 es\nprecision mediump float;uniform vec4 tint;out vec4 color;void main(){color=tint;}`);this.programs.push(this.lines);
   this.lu={mvp:gl.getUniformLocation(this.lines,'mvp'),tint:gl.getUniformLocation(this.lines,'tint')};
   this.texProgram=program(gl,`#version 300 es\nlayout(location=0) in vec3 position;uniform mat4 mvp;out vec2 uv;void main(){uv=vec2(position.x+.5,.5-position.y);gl_Position=mvp*vec4(position,1.);}`,`#version 300 es\nprecision mediump float;uniform sampler2D image;uniform vec4 tint;in vec2 uv;out vec4 color;void main(){color=texture(image,uv)*tint;}`);this.programs.push(this.texProgram);
   this.tu={mvp:gl.getUniformLocation(this.texProgram,'mvp'),image:gl.getUniformLocation(this.texProgram,'image'),tint:gl.getUniformLocation(this.texProgram,'tint')};
   this.vao=gl.createVertexArray();gl.bindVertexArray(this.vao);gl.enableVertexAttribArray(0);
   const cube=[];for(let axis=0;axis<3;axis++)for(const a of [-.5,.5])for(const b of [-.5,.5]){const p=[a,b],one=[],two=[];for(let k=0,j=0;k<3;k++)if(k===axis){one.push(-.5);two.push(.5);}else{one.push(p[j]);two.push(p[j++]);}cube.push(...one,...two);}
   this.cube=this.buffer(cube);this.axes=this.buffer([0,0,0,.3,0,0,0,0,0,0,.3,0,0,0,0,0,0,.3]);
   this.quad=this.buffer([-.5,-.5,0,.5,-.5,0,-.5,.5,0,.5,.5,0]);this.dynamic=this.buffer([0,0,0,0,0,0]);
   const ring=[];for(let i=0;i<40;i++)for(const t of [i/40,(i+1)/40])ring.push(Math.cos(t*Math.PI*2)*.045,.003,Math.sin(t*Math.PI*2)*.045);this.ring=this.buffer(ring);
   this.hudCanvas=document.createElement('canvas');this.hudCanvas.width=1024;this.hudCanvas.height=hudHeight;this.hudTexture=this.texture(this.hudCanvas);
   this.eyeTextures={};for(const [eye,color,label] of [['left','#9be8f7','L · 左眼'],['right','#e6ef90','R · 右眼'],['none','#f2c493','MONO']]){
    const c=document.createElement('canvas');c.width=512;c.height=160;const ctx=c.getContext('2d');ctx.fillStyle='#152328';ctx.fillRect(0,0,512,160);ctx.fillStyle=color;ctx.font='bold 65px "Microsoft YaHei",sans-serif';ctx.textAlign='center';ctx.fillText(label,256,104);this.eyeTextures[eye]=this.texture(c);
   }
   gl.bindVertexArray(null);
  }catch(error){this.dispose();throw error;}
 }
 buffer(values){const gl=this.gl,b={handle:gl.createBuffer(),count:values.length/3};this.buffers.push(b.handle);gl.bindBuffer(gl.ARRAY_BUFFER,b.handle);gl.bufferData(gl.ARRAY_BUFFER,new Float32Array(values),gl.STATIC_DRAW);return b;}
 texture(canvas){const gl=this.gl,t=gl.createTexture();this.textures.push(t);gl.bindTexture(gl.TEXTURE_2D,t);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.LINEAR);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.LINEAR);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_S,gl.CLAMP_TO_EDGE);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_T,gl.CLAMP_TO_EDGE);resetUnpackState(gl);gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,gl.RGBA,gl.UNSIGNED_BYTE,canvas);return t;}
 updateHud(state,hover){
  if(state?.hudKey!=null){
   if(state.hudKey===this.lastHudKey)return;
   this.lastHudKey=state.hudKey;
  }else{
   this.lastHudKey=null;
   const now=performance.now();if(now-(this.lastHud||-Infinity)<250&&hover===this.lastHover)return;this.lastHud=now;this.lastHover=hover;
  }
  const c=this.hudCanvas;this.paintHud(c.getContext('2d'),c,state,hover);
  const gl=this.gl;gl.activeTexture(gl.TEXTURE0);gl.bindTexture(gl.TEXTURE_2D,this.hudTexture);resetUnpackState(gl);gl.texSubImage2D(gl.TEXTURE_2D,0,0,0,gl.RGBA,gl.UNSIGNED_BYTE,c);
 }
 syncPlanes(planes){
  const gl=this.gl,seen=new Set();for(const p of planes){seen.add(p.id);let cached=this.planes.get(p.id);if(!cached){cached={handle:gl.createBuffer()};this.planes.set(p.id,cached);}if(cached.revision!==p.revision){const data=planeLines(p.polygon);gl.bindBuffer(gl.ARRAY_BUFFER,cached.handle);gl.bufferData(gl.ARRAY_BUFFER,data,gl.STATIC_DRAW);cached.count=data.length/3;cached.revision=p.revision;}}
  for(const [id,b] of this.planes)if(!seen.has(id)){gl.deleteBuffer(b.handle);this.planes.delete(id);}
 }
 drawLines(mesh,vp,model,color){const gl=this.gl;gl.useProgram(this.lines);gl.uniformMatrix4fv(this.lu.mvp,false,multiply(vp,model));gl.uniform4fv(this.lu.tint,color);gl.bindBuffer(gl.ARRAY_BUFFER,mesh.handle);gl.vertexAttribPointer(0,3,gl.FLOAT,false,0,0);gl.drawArrays(gl.LINES,0,mesh.count);}
 drawTexture(texture,vp,model,opacity=1,tint){const gl=this.gl;gl.useProgram(this.texProgram);gl.uniformMatrix4fv(this.tu.mvp,false,multiply(vp,model));gl.activeTexture(gl.TEXTURE0);gl.bindTexture(gl.TEXTURE_2D,texture);gl.uniform1i(this.tu.image,0);gl.uniform4f(this.tu.tint,tint?.[0]??1,tint?.[1]??1,tint?.[2]??1,opacity);gl.bindBuffer(gl.ARRAY_BUFFER,this.quad.handle);gl.vertexAttribPointer(0,3,gl.FLOAT,false,0,0);gl.drawArrays(gl.TRIANGLE_STRIP,0,4);}
 drawRay(vp,frame,ray){
  const gl=this.gl,end=ray.end||ray.origin.map((v,k)=>v+ray.direction[k]*4);
  gl.bindBuffer(gl.ARRAY_BUFFER,this.dynamic.handle);
  gl.bufferData(gl.ARRAY_BUFFER,new Float32Array([...ray.origin,...end]),gl.DYNAMIC_DRAW);
  this.drawLines(this.dynamic,vp,identity(),ray.kind==='hand'?GREEN:CYAN);
 }
 clear(framebuffer,opaque=false){
  const gl=this.gl;
  gl.bindFramebuffer(gl.FRAMEBUFFER,framebuffer);gl.disable(gl.SCISSOR_TEST);
  gl.colorMask(true,true,true,true);gl.depthMask(true);
  gl.clearColor(0,0,0,opaque?1:0);
  gl.clear(gl.COLOR_BUFFER_BIT|gl.DEPTH_BUFFER_BIT);
 }
 render(frame,scene,framebuffer){
  const gl=this.gl;this.beforeRender?.(frame,scene);
  frame.evidence?.step('beforeRender');
  this.afterPrepare?.(frame,framebuffer);
  const maxEye={width:0,height:0};
  for(const {viewport:v} of frame.views)if(v){
   maxEye.width=Math.max(maxEye.width,v.width);maxEye.height=Math.max(maxEye.height,v.height);
  }
  this.syncPlanes(frame.planes);
  if(scene.panel)this.updateHud(scene.state,scene.hover);
  else{this.lastHud=null;this.lastHudKey=null;}
  this.clear(framebuffer,this.opaqueBackground?.(scene));
  frame.evidence?.step('clear');
  gl.bindVertexArray(this.vao);gl.enable(gl.BLEND);gl.blendFuncSeparate(gl.SRC_ALPHA,gl.ONE_MINUS_SRC_ALPHA,gl.ONE,gl.ONE_MINUS_SRC_ALPHA);gl.disable(gl.CULL_FACE);let count=0;
  for(const view of frame.views){
   const v=view.viewport;if(!v||v.width<=0||v.height<=0)continue;gl.viewport(v.x,v.y,v.width,v.height);gl.enable(gl.SCISSOR_TEST);gl.scissor(v.x,v.y,v.width,v.height);
   this.renderBackground?.(view,frame,scene,framebuffer);
   gl.enable(gl.DEPTH_TEST);gl.depthMask(true);
   const depthTest=this.renderOpaque?.(view)===true;
   gl.bindVertexArray(this.vao);gl.depthMask(false);
   const vp=multiply(view.projection,view.viewMatrix);
   if(scene.planesVisible!==false)for(const p of frame.planes)this.drawLines(this.planes.get(p.id),vp,p.matrix,scene.hits.some(h=>h?.planeId===p.id)?AMBER:GREEN);
   if(this.testGeometry){
    for(const [x,y,z,s,color] of [[-.22,-.08,-.85,.1,AMBER],[0,-.03,-1.55,.18,CYAN],[-.35,.08,-2.65,.3,[.88,.92,.85,1]]])this.drawLines(this.cube,vp,scaled(multiply(scene.origin,translated(x,y,z)),s),color);
    if(scene.placement){this.drawLines(this.cube,vp,scaled(multiply(scene.placement,translated(0,.1,0)),.2),AMBER);this.drawLines(this.axes,vp,scene.placement,GREEN);}
   }
   if(scene.preview)this.drawLines(this.cube,vp,scaled(multiply(scene.preview,translated(0,scene.height/2,0)),scene.height*.35,scene.height,scene.height*.35),AMBER);
   this.renderContent?.(view,frame,scene,{framebuffer,viewport:v,depthTest,maxEye});
   // Content renderers own their GL state. Restore the overlay's binding/state.
   gl.bindFramebuffer(gl.FRAMEBUFFER,framebuffer);gl.viewport(v.x,v.y,v.width,v.height);gl.enable(gl.SCISSOR_TEST);gl.scissor(v.x,v.y,v.width,v.height);
   gl.bindVertexArray(this.vao);gl.enable(gl.BLEND);gl.blendFuncSeparate(gl.SRC_ALPHA,gl.ONE_MINUS_SRC_ALPHA,gl.ONE,gl.ONE_MINUS_SRC_ALPHA);
   for(const h of scene.hits)if(h?.matrix)this.drawLines(this.ring,vp,h.matrix,AMBER);
   gl.disable(gl.DEPTH_TEST);gl.depthMask(false);
   this.renderOverlay?.(vp,frame,scene);
   for(const ray of scene.rays)if(!ray.panelHit)this.drawRay(vp,frame,ray);
   if(scene.panel){
    const [width,height]=scene.panelSize??[this.panelWidth,this.panelHeight];
    this.drawTexture(this.hudTexture,vp,scaled(scene.panel,width,height,1),scene.panelOpacity);
   }
   for(const ray of scene.rays)if(ray.panelHit)this.drawRay(vp,frame,ray);
   if(this.eyeMarkers)this.drawTexture(this.eyeTextures[view.eye]||this.eyeTextures.none,vp,scaled(multiply(frame.viewerMatrix,translated(view.eye==='left'?-.2:.2,.32,-.8)),.23,.072,1));
   frame.evidence?.eye(view.eye);count++;
  }
  gl.depthMask(true);gl.disable(gl.SCISSOR_TEST);gl.disable(gl.BLEND);gl.bindVertexArray(null);return count;
 }
 dispose(){const gl=this.gl;for(const b of this.buffers)gl.deleteBuffer(b);for(const b of this.planes.values())gl.deleteBuffer(b.handle);this.planes.clear();for(const t of this.textures)gl.deleteTexture(t);for(const p of this.programs)gl.deleteProgram(p);if(this.vao)gl.deleteVertexArray(this.vao);}
}
