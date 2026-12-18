export const stageDetail=level=>level===0?1:level===1?.5:0;

// Uniform across a draw, including all fragments involved in dFdx/dFdy.
// Skip both the sample and normal transformation when pressure or policy disables it.
export function gateDetail(shader,uniforms){
 if(!uniforms.stageNormals)return;
 shader.uniforms.stageDetail=uniforms.stageDetail;
 shader.uniforms.stageNormals=uniforms.stageNormals;
 shader.fragmentShader='uniform float stageDetail; uniform bool stageNormals;\n'+shader.fragmentShader.replace(
  '#include <normal_fragment_maps>',`if(stageDetail>=1.&&stageNormals){
   #include <normal_fragment_maps>
  }`);
}
