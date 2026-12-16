// Distances in luminous core widths. The outer lobe survives direct LDR output.
export const softGlowGLSL=`
 float softGlow(float d){
  d=abs(d);
  return .78*exp2(-d*1.65)+.22*exp2(-d*.23);
 }
`;
