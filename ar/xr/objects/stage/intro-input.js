// Transform all rays by the same room pose used by the renderer. A near
// fingertip can also touch the surface without a pinch or controller.
export function consultCard(op,frame,root,hit){
 if(!op?.active||!root||!hit)return null;
 const s=op.state;
 const input=frame.inputs.find(i=>i.kind==='controller'||i.handedness==='right');
 if(!input){op.held=false;return null;}
 const tip=input.joints?.[8],thumb=input.joints?.[4];
 const pressed=input.kind==='controller'?
  input.pressed||input.buttons?.[0]?.pressed||input.buttons?.[0]?.value>.65:
  tip&&thumb&&Math.hypot(...tip.map((x,i)=>x-thumb[i]))<(op.held?.039:.024);
 const c=Math.cos(root.yaw),k=Math.sin(root.yaw);
 const rotate=([x,y,z])=>[x*c-z*k,y,x*k+z*c];
 const point=p=>rotate(Array.from(p,(v,i)=>v-root.center[i]));
 const eye=Array.from(frame.viewerMatrix.slice(12,15));
 const ray=input.ray??(tip?{origin:eye,direction:tip.map((x,i)=>x-eye[i])}:null);
 const touch=s?.card>.65&&tip&&hit(point(tip),null);
 const first=!op.held&&(pressed||touch);
 op.held=!!(pressed||touch);
 if(!first||op.options.mode==='auto')return null;
 const aimed=s?.card>.65&&ray?.origin&&ray.direction&&hit(null,{
  origin:point(ray.origin),direction:rotate(ray.direction)});
 if((aimed||touch)&&op.advance('card'))return input.id;
 if(op.waiting&&op.advance())return input.id;
 return null;
}
