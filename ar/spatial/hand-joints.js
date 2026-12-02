const fingers=['index','middle','ring','pinky'];
export const XR_HAND_JOINTS=['wrist','thumb-metacarpal','thumb-phalanx-proximal','thumb-phalanx-distal','thumb-tip',
 ...fingers.flatMap(finger=>['metacarpal','phalanx-proximal','phalanx-intermediate','phalanx-distal','tip'].map(part=>`${finger}-finger-${part}`))];
const gestureJoint=name=>!name.endsWith('-finger-metacarpal');
const gestureJoints=XR_HAND_JOINTS.filter(gestureJoint);

export function readHandJoints(frame,hand,reference,jointMatrices){
 if(!hand?.get||!frame.getJointPose)return null;
 const tracked=jointMatrices?XR_HAND_JOINTS:gestureJoints,positions=[];
 for(const name of tracked){
  const space=hand.get(name),matrix=space&&frame.getJointPose(space,reference)?.transform.matrix;
  const position=matrix?[matrix[12],matrix[13],matrix[14]]:null;
  if(jointMatrices)jointMatrices.push(matrix?.every(Number.isFinite)?matrix:null);
  if(gestureJoint(name))positions.push(position?.every(Number.isFinite)?position:null);
 }
 return positions;
}
