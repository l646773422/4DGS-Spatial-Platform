// Test pages only. Observe native calls immediately, before Three resets them.
export function createCanaryV2(gl){
 const failures=[],hits={},poison=gl.createTexture();
 const sampler=gl.createSampler(),foreign=gl.createFramebuffer();
 const inspect=(name,ok)=>{if(!ok)failures.push(name);};
 function pollute(){
  gl.bindFramebuffer(gl.READ_FRAMEBUFFER,foreign);gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER,foreign);
  gl.colorMask(false,true,false,true);
  for(let i=0;i<6;i++){
   gl.activeTexture(gl.TEXTURE0+i);
   gl.bindSampler(i,sampler);gl.bindTexture(gl.TEXTURE_2D,poison);
  }
  gl.activeTexture(gl.TEXTURE5);
 }
 function verify(phase,fb,expected,depth=false){
  hits[phase]=(hits[phase]??0)+1;
  const get=k=>gl.getParameter(k);
  inspect(phase+'.draw',get(gl.DRAW_FRAMEBUFFER_BINDING)===fb);
  inspect(phase+'.read',get(gl.READ_FRAMEBUFFER_BINDING)===fb);
  inspect(phase+'.color',get(gl.COLOR_WRITEMASK).every(Boolean));
  inspect(phase+'.unit',get(gl.ACTIVE_TEXTURE)===gl.TEXTURE0);
  inspect(phase+'.mrt',get(gl.DRAW_BUFFER0)===gl.COLOR_ATTACHMENT0&&get(gl.DRAW_BUFFER1)===gl.NONE);
  inspect(phase+'.depthWrite',get(gl.DEPTH_WRITEMASK));
  if(depth){
   inspect(phase+'.LESS',get(gl.DEPTH_FUNC)===gl.LESS);
   inspect(phase+'.depthTest',!gl.isEnabled(gl.DEPTH_TEST));
   inspect(phase+'.blend',!gl.isEnabled(gl.BLEND));
  }
  for(let i=0;i<expected.length;i++){
   gl.activeTexture(gl.TEXTURE0+i);
   inspect(phase+'.sampler'+i,get(gl.SAMPLER_BINDING)===null);
   inspect(phase+'.texture'+i,get(gl.TEXTURE_BINDING_2D)===expected[i]);
  }
  gl.activeTexture(gl.TEXTURE0);
  inspect(phase+'.error',gl.getError()===gl.NO_ERROR);
  if(failures.length)throw Error('V2 Canary '+failures.join(', '));
 }
 function dispose(){gl.deleteTexture(poison);gl.deleteSampler(sampler);gl.deleteFramebuffer(foreign);}
 return {failures,hits,pollute,verify,dispose};
}
