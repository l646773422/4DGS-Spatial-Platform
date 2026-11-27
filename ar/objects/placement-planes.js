import {pickSurface} from '../surface-detection.js';

const aimPoints=[[.5,.56],[.5,.65],[.36,.56],[.64,.56],[.5,.46],[.34,.69],[.66,.69]];
export const horizontal=plane=>plane.normal[1]>=.965;

export function placementPlane(reality,planes){
  const horizontalPlanes=planes.filter(horizontal);
  const fitted=horizontalPlanes.filter(plane=>plane.source==='FEATURE_ESTIMATED_PLANE');
  for(const candidates of [fitted,horizontalPlanes])for(const [x,y] of aimPoints){
    const hit=pickSurface(reality,candidates,{x,y});
    if(hit)return hit.plane;
  }
  return null;
}

export function physicalPlane(plane){
  return horizontal(plane)||Math.abs(plane.normal[1])<=.18||
    plane.seen>=5&&plane.support>=24&&plane.rms<=.012&&Math.min(plane.halfWidth,plane.halfDepth)>=.15;
}
