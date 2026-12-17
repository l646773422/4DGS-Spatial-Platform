export function gust(t){
 return .54+.26*Math.sin(.91*t+.4)+.14*Math.sin(.43*t-1.1)+.06*Math.sin(1.57*t);
}
export function wave(x,z,t){
 const u=.86*x+.5*z;
 return gust(t)*(.65*Math.sin(.80554*(u-1.6*t))+.35*Math.sin(2.99199*(u-1.23*t)+.7*z));
}
export const windGLSL=`
 float gust(float t){
  return .54+.26*sin(.91*t+.4)+.14*sin(.43*t-1.1)+.06*sin(1.57*t);
 }
 float wave(vec2 p,float t){
  float u=dot(p,vec2(.86,.5));
  return gust(t)*(.65*sin(.80554*(u-1.6*t))+.35*sin(2.99199*(u-1.23*t)+.7*p.y));
 }
`;
