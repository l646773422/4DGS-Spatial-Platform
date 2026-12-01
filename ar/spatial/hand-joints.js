const fingers=['index','middle','ring','pinky'];
const joints=['wrist','thumb-metacarpal','thumb-phalanx-proximal','thumb-phalanx-distal','thumb-tip',
 ...fingers.flatMap(finger=>['phalanx-proximal','phalanx-intermediate','phalanx-distal','tip'].map(part=>`${finger}-finger-${part}`))];

export function readHandJoints(frame,hand,reference){
 if(!hand?.get||!frame.getJointPose)return null;
 return joints.map(name=>{
  const space=hand.get(name),pose=space&&frame.getJointPose(space,reference);
  if(!pose)return null;
  const m=pose.transform.matrix,p=[m[12],m[13],m[14]];
  return p.every(Number.isFinite)?p:null;
 });
}
