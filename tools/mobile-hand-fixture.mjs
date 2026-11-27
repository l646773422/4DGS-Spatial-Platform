const hand=[
  [0,-.034,0],[-.035,-.012,.002],[-.044,.015,.004],[-.045,.035,.008],[-.042,.052,.012],
  [-.031,.035,.001],[-.032,.062,.006],[-.033,.081,.011],[-.034,.101,.014],
  [-.009,.043,.005],[-.009,.075,.004],[-.009,.098,.006],[-.009,.119,.009],
  [.015,.041,.006],[.015,.07,.005],[.016,.091,.007],[.016,.111,.009],
  [.039,.033,.002],[.04,.057,.003],[.041,.072,.004],[.042,.089,.005]
];
const palmSize=(Math.hypot(...hand[5].map((v,i)=>v-hand[17][i]))+Math.hypot(...hand[9].map((v,i)=>v-hand[0][i])))/2;
const model=hand.map(p=>p.map((v,i)=>(v-hand[8][i])*.08/palmSize));

export function makeHand(tip,closed,projection,project){
  const points=model.map(p=>p.slice());
  if(closed)points[4]=[.01,0,0];
  return {
    image:points.map(p=>{const [x,y]=project(projection,p.map((v,i)=>v+tip[i]));return {x,y,z:p[2]};}),
    world:points.map(([x,y,z])=>({x,y:-y,z:-z}))
  };
}
