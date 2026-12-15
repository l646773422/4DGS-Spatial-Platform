'use strict';
const fs=require('node:fs'),path=require('node:path');
const {evidence,summarize}=require('./soak-report.cjs');

function draw(folder){
 const capture=evidence(folder),stats=summarize(capture);
 const {meta,rows}=capture,frames=rows.flatMap(r=>r.batch),samples=rows.flatMap(r=>r.samples);
 if(stats.status!=='pass'||meta.mode!=='desktop')throw Error('Use a completed, validated desktop run');
 const full=meta.duration>0,unit=full?60000:1000,bucket=full?10000:1000;
 const colors=['#437ce6','#b97713','#118169','#9c58c8'];
 const body=[],w=1160,left=98,right=1114;
 const x=t=>left+(right-left)*t/meta.elapsed;
 const n=t=>Number(t.toFixed(2));
 const line=(a,b,c,d,stroke,width=1)=>body.push(
  `<path d="M${n(a)} ${n(b)}L${n(c)} ${n(d)}" stroke="${stroke}" stroke-width="${width}"/>`);
 const label=(x,y,text,size=14,weight=400,color='#455363',align='start')=>body.push(
  `<text x="${n(x)}" y="${y}" font-size="${size}" fill="${color}" font-weight="${weight}" text-anchor="${align}">${text}</text>`);
 const dot=(x,y,fill,r=2.7)=>body.push(`<circle cx="${n(x)}" cy="${n(y)}" r="${r}" fill="${fill}"/>`);
 const pathLine=(points,stroke,width=2)=>body.push(
  `<polyline fill="none" stroke="${stroke}" stroke-width="${width}" stroke-linejoin="round" points="${points.map(([a,b])=>n(a)+','+n(b)).join(' ')}"/>`);
 const mi=b=>b/1048576,by=s=>mi(s.ledger.trackedBytes);
 const min=Math.floor(Math.min(...samples.map(by))-.15),max=Math.ceil(Math.max(...samples.map(by))+.15);
 const yMiB=t=>268-132*(t-min)/(max-min);
 label(38,46,'连续耐久 · 桌面 WebGL2',26,700,'#101f36');
 label(1114,43,`${stats.rounds} 轮  /  ${(stats.elapsed/1000).toFixed(1)} 秒  /  ${frames.length.toLocaleString('en-US')} 个帧间隔`,15,600,'#404e62','end');
 line(38,65,1114,65,'#d8dfe7');
 label(38,103,'应用追踪的 GPU 分配 · MiB',17,600,'#172942');
 ['星穹棱镜','天宫镜水','深渊极光','赛博星轨'].forEach((name,i)=>{
  const px=658+i*123;
  if(stats.rounds<=i)return;
  dot(px,97,colors[i],5);label(px+12,102,name,14);
 });
 const grid='#e3e8ef';
 const step=Math.ceil((max-min)/6);
 for(let m=min;m<=max;m+=step){
  line(left,yMiB(m),right,yMiB(m),grid);
  label(left-14,n(yMiB(m))+4,m,13,500,'#4e6177','end');
 }
 for(let round=1;round<=meta.rounds;round++){
  const points=samples.filter(s=>s.round===round).map(s=>[x(s.at),yMiB(by(s))]);
  const c=colors[(round-1)%4];
  pathLine(points,c,2.3);
  for(const [a,b] of points)dot(a,b,c,1.85);
  label(x(samples.find(s=>s.round===round).at)+1,288,String(round).padStart(2,'0'),11,600,c);
 }
 label(38,335,'帧间隔 · ms（对数刻度）',17,600,'#172942');
 dot(799,329,'#145c9d',4);label(812,334,'窗口 P95');
 dot(948,329,'#c0643d',4);label(960,334,'窗口最慢一帧');
 const bins=[];
 let t=0;
 for(const f of frames){
  t+=f[3];
  const i=Math.floor(t/bucket);
  (bins[i]??=[]).push(f[3]);
 }
 const levels=Math.max(3,Math.ceil(Math.log(stats.periodMs.max)/Math.log(4)));
 const log=v=>528-158*Math.log(v)/Math.log(4)/levels;
 for(let i=0;i<=levels;i++){
  const v=4**i;
  line(left,log(v),right,log(v),grid);
  label(left-14,n(log(v))+5,v,13,500,'#4e6177','end');
 }
 const values=[];
 bins.forEach((b,i)=>{
  b.sort((a,b)=>a-b);
  const a=x((i*bucket+Math.min((i+1)*bucket,meta.elapsed))*.5);
  const p=log(b[Math.ceil(.95*b.length)-1]),slow=log(b.at(-1));
  line(a,p,a,slow,'#e5b9a9',1.2);dot(a,slow,'#c0643d',2.3);
  values.push([a,p]);
 });
 pathLine(values,'#145c9d');
 for(let i=0;i<=meta.elapsed/unit;i+=full?3:10){
  label(x(i*unit),553,i,13,500,'#435771','middle');
 }
 label(602,580,full?'连续运行时间（分钟）':'连续运行时间（秒）',14,500,'#435771','middle');
 label(38,616,`上图按采样点绘制，切台加载期留白。下图按 ${bucket/1000} 秒分组，包含切台、预热与并行测试负载。`,14);
 return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="644" viewBox="0 0 ${w} 644">
<title>桌面耐久分配与帧间隔</title>
<rect width="100%" height="100%" fill="#fff"/>
<g font-family="Segoe UI, Microsoft YaHei, sans-serif">
${body.join('\n')}
</g></svg>\n`;
}

if(require.main===module){
 const folder=process.argv[2];
 if(!folder)throw Error('node tools/stages/soak-chart.cjs <desktop evidence directory>');
 fs.writeFileSync(path.join(folder,'chart.svg'),draw(folder));
}
module.exports={draw};
