import * as T from '../../../vendor/three/build/three.module.min.js';

const tau=2*Math.PI;
const point=(a,r,y,x=0)=>[r*Math.sin(a)+x*Math.cos(a),y,-r*Math.cos(a)+x*Math.sin(a)];
const brass=0,black=1,copper=2,bulbs=3,wine=4,filament=5;
const opening=.87;

// Adjacent faces deliberately have separate normals at each chased edge.
function metalwork(){
 const pos=[],finish=[],index=[];
 let lite;
 function quad(a,b,c,d,material){
  const i=pos.length/3;
  pos.push(...a,...b,...c,...d);
  finish.push(material,material,material,material);
  index.push(i,i+1,i+2,i,i+2,i+3);
 }
 function sweep(steps,rows,at){
  for(let j=1;j<rows.length;j++){
   const from=rows[j-1],to=rows[j];
   let a=at(0,from),b=at(0,to);
   for(let i=1;i<=steps;i++){
    const c=at(i/steps,to),d=at(i/steps,from);
    quad(a,b,c,d,to[2]);
    a=d;b=c;
   }
  }
 }
 function build(){
  const g=new T.BufferGeometry();
  g.setAttribute('position',new T.Float32BufferAttribute(pos,3));
  g.setAttribute('finish',new T.Float32BufferAttribute(finish,1));
  g.setIndex(index);g.computeVertexNormals();
  g.userData.liteCount=lite??index.length;
  return g;
 }
 return {quad,sweep,build,endStructure(){lite=index.length;}};
}

export function velvet(wall){
 const end=Math.PI-opening,folds=wall.panels*2;
 const g=new T.PlaneGeometry(1,1,folds*6,5);
 const {uv,position}=g.attributes;
 const phase=new T.BufferAttribute(new Float32Array(position.count),1);
 g.setAttribute('finish',phase);
 for(let i=0;i<position.count;i++){
  const u=uv.getX(i),v=uv.getY(i),a=(u*2-1)*end;
  const y=v*(wall.height+.61)-.81;
  const pleat=u*folds*tau+.62*Math.sin(13.*a+v*1.45)+.21*Math.cos(31.*a-v*.7);
  phase.setX(i,pleat);
  const r=wall.radius+.072*Math.cos(pleat)+.019*Math.cos(pleat*2)+.035*Math.sin(21.*a);
  position.setXYZ(i,...point(a,r,y));
 }
 g.computeVertexNormals();
 return g;
}

export function arcade(wall,rig){
 const {sweep,quad,endStructure,build}=metalwork();
 const end=Math.PI-opening,start=.495,bays=4,span=(end-start)/bays;
 const r=wall.radius-.71,spring=2.04,half=r*Math.sin(span/2),face=r*Math.cos(span/2);
 const anchors=[],pins=[];
 const gallery=(n,rows,angle=end)=>sweep(n,rows,(u,[radius,y])=>point((u*2-1)*angle,radius,y));
 // Three stepped balcony fronts and an overhanging gallery cornice.
 for(let j=0;j<3;j++){
  const b=r-.74+.39*j,y=-.512+j*.227;
  gallery(90,[[b,y],[b,y+.186,j===0?black:wine],[b-.017,y+.193,brass],
   [b-.017,y+.215,copper],[b+.018,y+.23,brass],[b+.41,y+.23,black]],Math.PI);
 }
 gallery(80,[[r+.58,3.32],[r-.015,3.32,black],[r-.04,3.354,brass],
  [r-.04,3.45,copper],[r-.018,3.479,brass],[r+.08,3.54,black],[r+.08,4.01,wine],
  [r+.015,4.02,copper],[r+.015,4.08,brass],[r+.36,4.23,black],[r+.58,4.28,brass],
  [r+.7,4.28,black],[r+.7,4.85,black],[.01,4.85,black]]);
 for(const dy of [0,.23]){
  gallery(72,[[rig.radius+.035,rig.height+.09+dy],[rig.radius-.03,rig.height+.095+dy,copper],
   [rig.radius-.04,rig.height+.138+dy,black],[rig.radius+.031,rig.height+.17+dy,brass]]);
 }
 // Leave the crown of the sun clear of the two innermost yokes.
 for(let i=0;i<rig.heads;i++){
  const offset=i-(rig.heads-1)/2;
  const a=.252*offset+.216*Math.sign(offset);
  pins.push(point(a,rig.radius,rig.height));
  sweep(6,[[.062,-.018],[.065,.028,black],[.027,.034,copper],[.027,.193,black],
   [.036,.202,brass],[.024,.217,copper],[.024,.36,black]],
   (t,[width,y])=>point(a,rig.radius+width*Math.cos(t*tau),rig.height+y,width*Math.sin(t*tau)));
 }
 const frame=(a,rows)=>sweep(16,rows,(u,[w,z])=>{
  const t=(u-.5)*Math.PI;
  return point(a,face+z,spring+1.23*w*Math.cos(t),w*Math.sin(t));
 });
 for(const side of [-1,1]){
  for(let k=0;k<=bays;k++){
   const a=side*(start+span*k);
   sweep(10,[[.195,-.06],[.195,.31,black],[.206,.347,brass],[.142,.406,copper],
    [.138,.463,brass],[.122,.489,black],[.11,1.93,copper],[.138,1.96,brass],
    [.161,2.018,black],[.193,2.053,brass],[.193,2.15,copper],[.11,2.177,brass],
    [.11,3.35,black]],(u,[radius,y])=>point(a,r+radius*Math.cos(u*tau),y,radius*Math.sin(u*tau)));
   if(k===bays)continue;
   const mid=a+side*span*.5;
   frame(mid,[[half-.126,.18],[half-.126,.014,black],[half-.099,-.014,brass],
    [half-.071,-.014,copper],[half-.052,.003,brass],[half+.021,.003,black],[half+.021,.19,copper]]);
   // Set the suspension pins into the underside of each vault.
   for(const j of [0,-2,2,-1,1]){
    const theta=j*.28,rad=half-.109;
    const p=point(mid,face+.019,spring+1.23*rad*Math.cos(theta),rad*Math.sin(theta));
    anchors.push([...p,.51+.25*Math.cos(j*1.46)+.075*Math.sin(k+side*2)]);
   }
  }
 }
 endStructure();
 // Two ranks of scalloped box seats sit in silhouette below the brass rail.
 for(let row=0;row<2;row++){
  const count=34+row*4,b=r-.62+.39*row,y=-.285+row*.227;
  const span=end*2/count;
  for(let i=0;i<count;i++){
   const a=span*(i+.5)-end;
   const top=(t,z,h)=>point(a+t*span*.455,b+.039*t*t+z,y+h+.13-.036*t**4);
   for(const t of [-1,-.5,0,.5]){
    const u=t+.5;
    quad(top(t,0,-.14),top(t,0,0),top(u,0,0),top(u,0,-.14),wine);
    quad(top(t,0,0),top(t,.064,.009),top(u,.064,.009),top(u,0,0),copper);
   }
  }
 }
 for(const side of [-1,1])for(let k=0;k<bays;k++){
  const a=side*(start+span*k),mid=a+side*span*.5;
  frame(mid,[[half-.216,.126],[half-.202,.126,brass],[half-.19,.15,copper]]);
  for(let j=-2;j<=2;j++){
   const x=j*.063,y=spring+1.23*half-.04;
   const p=(w,h,z)=>point(mid,face+z,y+h,x+w);
   const h=.27-.061*Math.abs(j);
   quad(p(-.027,-.069,-.033),p(-.023,h,-.081),p(.023,h,-.081),p(.027,-.069,-.033),brass);
   quad(p(.027,-.069,-.033),p(.023,h,-.081),p(.023,h,.017),p(.027,-.069,.017),copper);
  }
  // Recessed acoustic fins leave a pool of velvet visible beneath each arch.
  for(let j=-8;j<=8;j++){
   if(Math.abs(j)<4&&k%2===0)continue;
   const x=j*.118,z=wall.radius-.32-.11*Math.cos(j*.72);
   const p=(dx,dz,y)=>point(mid,z+dz,y,x+dx);
   const h=2.83-.008*j*j;
   quad(p(-.026,0,.16),p(-.026,0,h),p(.026,0,h),p(.026,0,.16),black);
   quad(p(.026,0,.16),p(.026,0,h),p(.034,.04,h),p(.034,.04,.16),copper);
  }
  for(let j=0;j<8;j++){
   const angle=a+side*(j+.5)*span/8;
   const p=(x,y)=>point(angle,r-.11,3.68+y,x);
   quad(p(-.033,0),p(0,.048),p(.033,0),p(0,-.048),bulbs);
  }
  for(const y of [.245,.318]){
   const b=r-.186;
   sweep(12,[[b-.008,y],[b-.008,y+.012,brass],[b+.02,y+.016,copper]],
    (t,[radius,h])=>point(a+side*span*t,radius,h));
  }
 }
 return {geometry:build(),anchors,pins};
}

export function solarFrame({position:[x,y,z],radius}){
 const {quad,sweep,endStructure,build}=metalwork();
 const p=(a,d,h)=>[x+Math.sin(a)*(radius+d),y+Math.cos(a)*(radius+d),z+h];
 sweep(128,[[-.094,-.073],[-.094,.011,copper],[-.076,.044,brass],[-.055,.044,black],
  [-.047,.029,copper],[-.024,.029,brass],[.024,.029,filament],[.043,.031,copper],
  [.063,.058,brass],[.117,.058,copper],[.136,.032,brass],[.136,-.082,black],
  [-.094,-.073,black]],(u,[offset,depth])=>p(u*tau,offset,depth));
 endStructure();
 // Short fluted rays fan out behind the outer bezel.
 for(let i=0;i<84;i++){
  const a=tau*i/84;
  const height=.18+.077*Math.cos(a*4)**8+(i%7===0?.19:i%2===0?.07:0);
  const base=p(a,.09,.006),tip=p(a,height,-.029);
  quad(p(a-.022,.094,-.057),base,tip,p(a-.006,height-.023,-.055),brass);
  quad(p(a+.022,.094,-.057),base,tip,p(a+.006,height-.023,-.055),copper);
 }
 return build();
}
