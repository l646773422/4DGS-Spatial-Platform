// Uniform across a draw, including all fragments involved in dFdx/dFdy.
// Skip both the sample and normal transformation when pressure or policy disables it.
export function gateDetail(shader,uniforms){
 if(!uniforms.detailPbr)return;
 shader.uniforms.stageDetail=uniforms.detailPbr;
 shader.fragmentShader='uniform bool stageDetail;\n'+shader.fragmentShader.replace(
  '#include <normal_fragment_maps>',`if(stageDetail){
   #include <normal_fragment_maps>
  }`);
}
