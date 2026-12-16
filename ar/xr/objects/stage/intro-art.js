// All artwork comes from the active programme. The fallback is an original
// ink silhouette, with no inferred identity or performance ratings.
export const RADAR_LABELS=['节奏','力度','柔韧','表现','空间'];

export function photo(ctx,image,x,y,w,h,contain=false){
 const k=(contain?Math.min:Math.max)(w/image.width,h/image.height);
 const iw=image.width*k,ih=image.height*k;
 ctx.save();
 ctx.beginPath();ctx.rect(x,y,w,h);ctx.clip();
 ctx.drawImage(image,x+(w-iw)/2,y+(h-ih)/2,iw,ih);
 ctx.restore();
}

export function portrait(ctx,image,x,y,w,h){
 if(image){photo(ctx,image,x,y,w,h);return;}
 ctx.save();ctx.translate(x,y);ctx.scale(w/400,h/500);
 const moon=ctx.createLinearGradient(0,20,280,450);
 moon.addColorStop(0,'#fff0bc');moon.addColorStop(.4,'#aaccea');moon.addColorStop(1,'#7766ac');
 ctx.fillStyle=moon;ctx.beginPath();ctx.arc(200,217,171,0,2*Math.PI);ctx.fill();
 ctx.strokeStyle='#ffe4ae';ctx.lineWidth=2;
 for(const radius of [179,192]){ctx.beginPath();ctx.arc(200,217,radius,0,2*Math.PI);ctx.stroke();}
 const ink=ctx.createLinearGradient(0,50,0,475);
 ink.addColorStop(0,'#100f2a');ink.addColorStop(.6,'#182146');ink.addColorStop(1,'#544987');
 ctx.fillStyle=ink;
 ctx.fill(new Path2D('M205,198 Q195,176 195,156 C171,152 176,115 203,114 Q214,88 229,104 Q241,115 226,125 C247,154 227,169 223,183 Q229,191 248,184 C290,173 294,130 293,104 L283,83 L292,90 L292,68 L302,88 Q314,189 268,220 C244,240 225,251 233,275 Q254,327 320,397 Q248,377 177,423 T20,451 Q106,430 161,357 C188,320 195,278 174,241 Q150,223 90,218 L71,207 L91,209 Q139,199 169,203 Z'));
 ctx.fill(new Path2D('M172,228 C93,314 61,260 3,161 Q39,315 133,303 Q172,294 183,256 Z M275,198 Q368,165 361,30 Q403,207 250,245 Z'));
 ctx.strokeStyle='#f1d1b8';ctx.lineWidth=2;
 for(let i=0;i<7;i++){
  ctx.beginPath();ctx.moveTo(32,465-i*3);ctx.bezierCurveTo(182,455-i*8,168,279+i*16,382,403-i*8);ctx.stroke();
 }
 ctx.restore();
}

export function lettering(ctx,s,x,y,width,size,color,align='center'){
 ctx.fillStyle=color;ctx.textAlign=align;ctx.textBaseline='middle';
 ctx.font='600 '+size+'px "LuminaSC","Microsoft YaHei","Noto Sans CJK SC",sans-serif';
 let label=String(s??'').trim();
 // Keep small print legible when the editor supplies a very long line.
 if(ctx.measureText(label).width>width*1.55){
  const letters=Array.from(label);
  while(letters.length&&ctx.measureText(letters.join('')+'…').width>width*1.55)letters.pop();
  label=letters.join('')+'…';
 }
 ctx.fillText(label,x,y,width);
}

export function paintSpread(canvas,config){
 const ctx=canvas.getContext('2d');
 ctx.clearRect(0,0,canvas.width,canvas.height);
 for(const [index,page] of config.pages.entries()){
  ctx.save();ctx.translate(index*512,0);
  const image=config.artwork?.get(page.image);
  const ink='#2d2037',gold='#9d6432';
  ctx.fillStyle='#f6e3bc';ctx.fillRect(0,0,512,608);
  ctx.strokeStyle=gold;ctx.lineWidth=3;ctx.strokeRect(15,14,482,580);
  ctx.lineWidth=1;ctx.strokeRect(21,21,470,566);
  lettering(ctx,page.title,256,81,408,64,ink);
  if(image){
   photo(ctx,image,43,134,426,242);
   ctx.strokeStyle=gold;ctx.lineWidth=4;ctx.strokeRect(43,134,426,242);
  }else{
   // Hand-ruled engraving, leaving room for the authored words below.
   for(let i=0;i<12;i++){
    ctx.beginPath();ctx.moveTo(41,178-4*i);
    ctx.bezierCurveTo(231,332+3*i,269,97+3*i,471,186+i*6);ctx.stroke();
   }
  }
  const body=Array.from(page.body||''),rows=image?4:6;
  const columns=Math.max(10,Math.ceil(body.length/rows));
  for(let i=0;i<rows;i++)lettering(ctx,body.slice(columns*i,columns*(i+1)).join(''),256,
   (image?410:278)+(image?45:51)*i,421,40,ink);
  ctx.restore();
 }
}
