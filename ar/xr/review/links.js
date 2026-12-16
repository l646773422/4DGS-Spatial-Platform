// Review and Studio share the same launch surface. Premiere uses its saved
// show. Local files stay on the classic room's device-only picker.
export function headsetLink(query,fragment=''){
 const stage=query.get('stage');
 if(query.get('content')==='id01'&&stage&&stage!=='studio'){
  const next=new URLSearchParams({profile:'v2',show:stage});
  if(query.has('motion'))next.set('motion',query.get('motion'));
  return './premiere.html?'+next;
 }
 return './?'+query+fragment;
}
