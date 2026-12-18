// Original linework for the apsara frieze and the pipa ensemble. Rasterize
// at build time only. Motif coordinates are in the painter's 2048 × 1024 sheet.
const fs=require('node:fs');
const path=require('node:path');
const sharp=require(path.join(process.env.STAGE_TOOLS,'node_modules/sharp'));
const output=path.resolve('dist/stage-v2/dunhuang-grotto');
const ink='#563726',black='#392e2c',clay='#b7845c',parchment='#debc86',saffron='#d0a04c';
const red='#963f29',peach='#bc6845',teal='#447975',jade='#659478',blue='#415f69',skin='#cb9875';
const repeat=(n,f)=>Array.from({length:n},(_,i)=>f(i)).join('');
const g=(attr,body)=>`<g transform="${attr}">${body}</g>`;
const at=(x,y,s,children,rot=0,flip=false)=>g(`translate(${x} ${y}) rotate(${rot}) scale(${flip?-s:s} ${s})`,children);
const rect=(x,y,w,h,c)=>`<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="${c}" stroke="none"/>`;
const pathD=(d,c='none',w=2.7,line=ink)=>`<path d="${d}" fill="${c}" stroke="${line}" stroke-width="${w}"/>`;
const line=(d,w=2,c=ink)=>pathD(d,'none',w,c);
const dot=(x,y,r,c,line=ink,w=2)=>`<circle cx="${x}" cy="${y}" r="${r}" fill="${c}" stroke="${line}" stroke-width="${w}"/>`;
const orbit=(n,r,body)=>repeat(n,i=>g(`rotate(${360*i/n}) translate(0 ${-r})`,body));

function flower(c=red,t=parchment){
 return orbit(8,4,pathD('M0 0 Q-12 -3 -10 -10 Q-8 -18 0 -24 Q8 -18 10 -10 Q12 -3 0 0',c,1.6)+
  line('M0 -2 Q-5 -10 0 -18 Q6 -9 0 -2',1.55,t))+
  dot(0,0,10,saffron)+orbit(8,7,dot(0,0,1.82,parchment,red,.8))+dot(0,0,3,teal);
}
function halo(r){
 const ray=pathD('M-5 0 Q-5 -11 0 -17 Q6 -11 6 0',red,1.6)+dot(0,-8,2.7,parchment,saffron,1);
 return dot(0,0,r+15,teal)+orbit(40,r,ray)+dot(0,0,r,red,ink,2.5)+dot(0,0,r-6,blue,saffron,3)+
  orbit(56,r-11,dot(0,0,2.5,parchment,clay,1))+dot(0,0,r-17,jade,ink,2.6)+
  dot(0,0,r-24,parchment,saffron,2)+dot(0,0,r-30,'none',clay,1.7);
}
function head(){
 const tresses=pathD('M-35 -10 C-53 -27 -35 -53 -18 -47 C-38 -75 -12 -89 11 -72 C23 -71 24 -58 18 -48 C53 -51 61 -20 38 -1 Q51 29 25 31 L3 15 L-17 6 Z',black)+
  line('M-32 -16 Q-45 -42 -15 -40 M-13 -55 C-28 -83 18 -83 16 -55 M-21 -47 C-11 -41 38 -54 41 -28 M25 -36 Q57 -21 32 -6',1.7,clay);
 const face=pathD('M-28 -21 Q-32 -11 -35 -5 L-33 0 L-39 7 Q-40 12 -32 12 Q-30 16 -28 22 Q-22 36 -11 36 Q-1 37 7 28 L20 14 Q32 19 32 7 Q34 0 23 2 C19 -22 -8 -2 -20 -29 Z',skin,2.65)+
  pathD('M0 -11 Q18 -5 17 8 Q20 22 -1 32 C11 20 9 12 7 3 Z',clay,0)+
  pathD('M-24 17 Q-20 11 -13 16 Q-16 23 -23 19Z',red,1.1)+
  line('M-29 -9 Q-27 -14 -22 -11 M-16 -9 Q-2 -19 9 -7',3,black)+
  line('M-31 -4 Q-29 -1 -24 -2 M-16 -1 Q-8 4 0 -2 M-26 9 Q-24 12 -19 10 M24 6 Q28 4 26 11',2.2)+
  dot(-20,-16,2.4,red,red,.4)+dot(-10,7,3.7,peach,clay,1.2);
 const hairband=line('M-35 -27 Q1 -42 30 -32',7,saffron)+line('M-35 -27 Q1 -42 30 -32',2,parchment)+
  at(-2,-44,.54,flower(teal))+at(23,-34,.39,flower(peach))+at(-25,-32,.36,flower(red))+
  dot(23,14,4,saffron)+dot(25,24,7,'none',saffron,3)+dot(25,34,4,parchment,red,1.8);
 return tresses+face+hairband;
}
function silk(d,c=teal,w=26){
 return line(d,w+5,ink)+line(d,w,c)+line(d,w*.52,c===teal?jade:peach)+line(d,2.1,parchment);
}
function strings(){
 return pathD('M-5 -172 L-2 -202 Q9 -208 23 -196 L15 -178 L8 -173 L12 -44 C12 -27 46 7 43 28 C38 77 -38 76 -45 33 C-49 -3 -12 -24 -10 -41Z',peach,4)+
  pathD('M-6 -50 Q-8 -21 -27 3 C-64 56 30 86 37 33 C39 1 19 2 5 -50Z',saffron)+
  pathD('M-7 -62 L-4 -172 L9 -172 L9 -62Z',black)+
  repeat(7,i=>line(`M-9 ${-151+14*i} h19`,3,parchment))+
  repeat(4,i=>pathD(`M3 ${-196+i*7} h${i%2?25:-26} v4 h${i%2?-25:26}Z`,black,1))+
  line('M-24 35 L22 35',8,black)+at(-20,17,.27,flower(red))+at(20,17,.27,flower(teal))+
  repeat(4,i=>line(`M${-4+3*i} -175 L${-8+5*i} 36`,1.5,parchment));
}
function hand(){
 return pathD('M-10 16 Q-9 5 -17 0 L-26 -9 Q-19 -15 -11 -9 L-18 -27 Q-15 -33 -11 -27 L-5 -15 L-8 -32 Q-4 -38 0 -29 L3 -15 Q6 -36 11 -27 L13 -13 Q19 -24 22 -19 Q23 -12 13 7 L10 17',skin,2.5)+
  line('M-11 -9 Q-1 -6 3 1 M-3 -12 L0 -7 M5 -12 L7 -7',1.6)+line('M-11 17 L11 17',6,saffron);
}
function collar(){
 return pathD('M-68 1 C-36 40 -13 76 11 81 Q41 70 65 -5 L48 0 Q27 41 8 53 Q-20 39 -47 0Z',teal)+
  line('M-61 1 Q-19 62 11 68 Q40 49 56 -3',4,saffron)+
  repeat(12,i=>dot(-46+9*i,12+42*Math.sin(i/11*Math.PI),3.8,parchment,ink,1.5))+at(10,79,.48,flower(red));
}
function pipa(){
 // Both arms reach back. The neck passes behind the nimbus and the lifted wrist.
 const aura=at(-19,-110,1,halo(110));
 const lute=at(-151,-37,1.36,strings(),68);
 const hair=pathD('M0 -116 C69 -141 73 -117 120 -114 Q161 -110 169 -77 C152 -87 138 -91 132 -86 C163 -72 199 -81 212 -79 Q147 -33 79 -82 Q46 -92 10 -76Z',black)+
  line('M27 -111 C103 -126 81 -68 174 -74 M28 -106 Q92 -97 102 -79',2,clay);
 const back=silk('M-26 -32 C-132 -4 -145 167 -252 104 S-281 -59 -260 -42 C-203 -1 -348 34 -383 134 S-328 238 -311 202 C-282 138 -422 192 -441 284',red,25)+
  silk('M9 -19 C154 82 183 -27 257 -84 S400 -39 321 -6 C244 26 216 -70 307 -142 Q366 -188 441 -146',teal,26);
 const arms=pathD('M-49 -20 Q-81 -35 -107 -2 Q-132 24 -163 -7 Q-183 -23 -232 -42 L-249 -18 Q-197 24 -153 61 C-120 83 -83 35 -41 24Z',skin)+
  pathD('M29 7 Q67 -3 102 -16 Q148 -38 140 -84 L129 -161 L101 -158 Q111 -121 104 -83 Q103 -63 50 -58 L12 -52Z',skin)+
  line('M-170 -2 L-183 31 M-88 -16 Q-81 8 -78 22 M79 -59 L90 -15 M105 -116 L134 -119',8,saffron)+
  at(-243,-33,.85,hand(),-64)+at(114,-165,.93,hand(),-25);
 const chest=pathD('M-41 -87 Q-41 -62 -83 -42 Q-55 10 -40 20 Q-26 33 -34 71 Q-12 98 43 74 Q28 16 71 -46 Q-7 -46 2 -99Z',skin)+
  pathD('M-57 8 C-34 -4 -26 27 5 10 Q23 -1 47 18 L40 54 Q3 72 -31 55 Z',red)+
  at(-4,-41,.99,collar(),1)+at(-14,-113,1.06,head(),-12);
 const feet=pathD('M-49 286 Q-58 344 -44 369 Q-26 383 -38 395 Q-73 390 -91 397 C-127 404 -131 386 -105 383 Q-79 377 -79 360 L-103 274Z',skin)+
  pathD('M131 175 Q170 157 182 131 Q187 119 188 103 Q192 85 207 79 Q223 71 229 78 Q230 86 222 90 Q207 99 211 120 Q220 141 185 179 L154 206Z',skin)+
  line('M-86 350 L-46 351 M174 143 L203 157',9,saffron);
 const skirt=pathD('M-39 57 Q0 81 46 51 C84 101 126 112 173 137 Q138 215 50 256 Q13 271 -11 328 Q-117 375 -186 282 Q-120 266 -128 234 C-194 179 -57 144 -39 57Z',blue,3.6)+
  pathD('M-28 89 C-88 174 -144 171 -104 221 Q-81 249 -141 275 Q-60 319 -8 293 C-27 243 66 179 48 97Z',jade)+
  pathD('M38 81 Q99 103 140 150 Q136 195 -10 270 Q64 197 20 166Z',peach)+
  line('M-170 281 Q-87 350 -17 313 M62 101 Q148 142 153 155 M32 114 Q85 151 33 213 M-10 92 Q-30 170 -95 203 Q-59 235 -100 272 M-3 99 Q43 162 -44 249 Q-63 270 -55 302',5,saffron)+
  line('M-21 101 C-30 152 -130 185 -95 228 Q-83 242 -109 259 M14 111 C53 183 -85 222 -75 293 M-29 285 Q-36 248 37 194 M46 234 Q112 184 103 139',2.4)+
  repeat(7,i=>at(-142+i*18,303+18*Math.sin(i/6*Math.PI),.26,flower(saffron,red)));
 const girdle=pathD('M-57 58 Q-1 80 51 49 L59 77 Q-14 111 -62 88 Z',red)+
  silk('M-6 81 C-74 87 -105 157 -159 155 C-299 152 -191 76 -159 161 S-269 291 -353 269',teal,20)+
  silk('M7 72 C13 163 184 308 303 242 S251 156 235 247 Q214 387 386 351',red,17)+
  at(-12,78,.76,flower(saffron,blue));
 return back+aura+hair+lute+feet+arms+skirt+chest+girdle;
}
function fly(){
 const wing=silk('M-43 10 C-146 -47 -194 67 -246 21 S-196 -55 -247 -7 C-310 51 -369 -4 -455 -14',teal,23)+
  silk('M-69 22 Q-160 126 -265 87 Q-382 42 -481 82',red,17);
 const leg=pathD('M-128 -32 Q-173 -5 -219 -51 L-249 -73 Q-276 -97 -281 -81 L-256 -62 Q-198 8 -137 12Z',skin)+
  line('M-220 -50 L-240 -28',8,saffron);
 const robe=pathD('M-43 -8 Q-92 -59 -173 -55 Q-182 -21 -219 14 Q-88 81 -10 24Z',red)+
  pathD('M-53 15 Q-163 -1 -171 -76 Q-185 -34 -251 -19 Q-192 12 -81 37Z',jade)+
  line('M-82 23 Q-154 -4 -182 -43 M-68 37 Q-134 52 -185 22 M-86 -9 Q-116 -52 -153 -43',4,parchment);
 const reach=pathD('M15 -21 Q84 -43 105 -27 Q156 -14 203 -46 L216 -19 Q126 13 98 -1 Q75 -8 22 34 L-68 35 L-75 -6Z',skin)+
  line('M74 -30 L78 -3 M171 -35 L181 -10',9,saffron)+at(206,-32,.83,hand(),58);
 const face=at(43,-45,1,head(),20,true);
 const scarf=silk('M-56 -29 Q-11 53 54 30 T168 43 Q270 50 265 -20 Q268 -65 302 -42',red,16)+
  at(-55,3,.63,flower(saffron))+at(37,21,.38,flower(jade));
 return wing+leg+at(43,-40,.77,halo(83))+robe+reach+face+scarf;
}
function accompanist(c,cymbal){
 const tail=silk('M-40 -11 C-154 -72 -97 -133 -167 -166 Q-240 -179 -239 -118 Q-233 -89 -189 -146',teal,20)+
  silk('M45 21 Q127 83 177 -21 C229 -129 232 19 296 -14',red,22);
 const gown=pathD('M-55 -44 Q-109 -47 -103 57 Q-107 92 -134 132 Q-94 189 -152 227 Q-119 269 -74 263 Q-54 302 47 288 Q160 316 213 262 Q116 240 126 171 Q160 104 116 50 Q104 -20 32 -40Z',c)+
  pathD('M-29 48 Q-54 174 -82 243 Q-32 300 59 269 Q-11 214 28 148 Q54 82 42 41Z',saffron)+
  line('M-90 -14 C-58 58 -154 197 -108 212 M-72 19 Q-73 129 -98 172 M-27 221 Q-4 151 -11 65 M90 67 Q77 209 163 260 M81 227 Q113 258 148 266',4,parchment)+
  line('M-118 238 Q-57 270 -20 266 Q139 290 186 257 M-41 248 Q1 142 -1 92 M22 80 Q9 223 27 252 M52 105 Q71 113 73 192 Q127 253 139 251',2.7);
 const player=pathD('M-41 -113 Q-17 -43 -59 -35 L11 -5 L57 -26 Q-11 -44 0 -100Z',skin)+
  at(0,-32,1,collar())+at(-19,-96,1,head(),-8)+
  pathD('M-81 53 Q-128 82 -170 4 L-195 17 Q-172 119 -84 88Z',skin)+
  pathD('M119 64 Q10 119 -134 -11 L-146 7 Q-9 145 111 106Z',skin)+
  line('M-151 40 L-168 61 M34 62 L35 101 M-160 30 L-177 54',9,saffron);
 const object=cymbal?
  dot(-191,4,45,saffron)+dot(-191,4,31,'none',red,3)+dot(-191,4,17,clay)+dot(-112,-1,41,saffron)+dot(-112,-1,15,clay):
  (line('M-43 -78 L-287 54',17,ink)+line('M-43 -78 L-287 54',11,saffron)+
   repeat(7,i=>dot(-84-i*22,-56+i*11.8,3.7,ink,ink)));
 return tail+at(-19,-106,1,halo(106))+gown+player+object+
  at(-188,13,.9,hand(),-37)+at(-128,-13,.92,hand(),-14)+at(22,98,.46,flower(teal));
}
function scroll(c){
 return pathD('M-174 26 C-148 7 -92 34 -96 2 C-104 -10 -124 2 -110 9 C-149 -3 -110 -34 -76 -16 Q-12 -88 27 -28 C45 -46 90 -46 89 -16 Q139 -4 102 22 Q131 3 167 33 Q135 24 100 31 Q4 66 -71 37 C-83 46 -114 29 -174 26Z',c)+
  line('M-103 30 C-66 22 -107 0 -44 -3 C-27 -3 -17 21 -41 17 Q-10 33 -6 10 Q1 -23 36 2 C45 13 72 -26 92 6',4,parchment)+
  line('M-71 -16 Q-52 -28 -38 -16 M24 -24 Q51 -24 43 -6 M58 15 Q85 -9 98 21',2.5);
}
function lotus(c){
 return pathD('M-77 -16 Q-31 -17 -13 15 Q-9 -47 1 -60 Q19 -27 15 15 Q38 -15 77 -16 Q67 18 0 21 Q-68 11 -77 -16Z',c)+
  pathD('M0 14 Q-36 11 -42 -38 Q-26 -40 0 -13 Q26 -40 42 -38 Q41 11 0 14Z',peach)+
  pathD('M0 18 Q-35 -5 0 -53 Q33 -11 0 18Z',parchment)+line('M-64 -7 L-42 1 M64 -7 L42 1 M0 -39 L0 10',3,saffron);
}
function edge(y){
 return rect(0,y,2048,52,red)+rect(0,y+5,2048,42,teal)+
  repeat(32,i=>at(32+i*64,y+26,.72,flower(i%2?peach:blue)))+
  repeat(32,i=>at(i*64,y+26,.86,pathD('M-18 0 Q0 -10 0 -19 Q3 -7 17 0 Q2 3 0 19 Q-2 5 -18 0Z',jade,2,saffron)))+
  repeat(128,i=>dot(8+i*16,y+4,2.1,parchment,saffron,1));
}
function fresco(){
 const songs=rect(0,0,2048,1024,'#c69769')+
  rect(0,0,2048,263,'#49726d')+rect(0,880,2048,134,blue)+
  repeat(8,i=>at(100+293*i,172+28*Math.sin(i*3.74),.93,scroll(i%2?jade:blue)))+
  repeat(21,i=>at(23+i*97,48+20*Math.cos(i*2.53),.42,flower(i%2?saffron:red)))+
  repeat(3,i=>at(435+i*692,134+11*Math.sin(i*3.8),.81,fly(),-4+i*2))+
  edge(231)+edge(966);
 const scenery=repeat(14,i=>at(50+i*154,798+39*Math.cos(i*14),1.36,
  pathD('M-138 73 Q-121 32 -88 24 Q-64 -55 -56 -30 Q-18 -151 0 -151 C30 -124 33 -66 67 -60 Q74 -14 128 61Z',i%2?jade:teal)+
  line('M-65 6 Q-38 -38 -61 38 M-38 16 Q-5 -8 -3 -102 M55 34 Q44 -24 31 -21',5,clay)))+
  repeat(8,i=>at(123+260*i,850+23*Math.sin(i*5.),1,scroll(i%2?teal:jade)))+
  repeat(8,i=>at(33+280*i,380+39*Math.cos(i*3.21),.69,scroll(i%2?parchment:clay)))+
  repeat(14,i=>at(65+147*i,937+6*Math.sin(i*2.81),1.04,lotus(i%2?jade:blue)));
 const music=at(260,594,.87,accompanist(red,false),-4,true)+at(540,602,.80,accompanist(blue,true),3,true)+
  at(1800,605,.86,accompanist(blue,true),3)+at(1538,592,.81,accompanist(red,false),-2)+
  at(1024,531,.96,pipa());
 return songs+scenery+music;
}

async function raster(){
 fs.mkdirSync(output,{recursive:true});
 const svg=`<svg xmlns="http://www.w3.org/2000/svg" width="2048" height="1024" stroke-linejoin="round" stroke-linecap="round">${fresco()}</svg>`;
 await sharp(Buffer.from(svg),{density:144}).resize(2048,1024).png().toFile(path.join(output,'pipa.png'));
}
raster().catch(err=>{console.error(err);process.exitCode=1;});
