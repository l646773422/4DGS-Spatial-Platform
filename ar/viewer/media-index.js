// Optional on static hosts. Probe once, independently of local file loading.
async function list() {
 try {
  const res = await fetch('/api/local-media', {
   mode:'same-origin', redirect:'error', cache:'no-store', signal:AbortSignal.timeout(10000),
  });
  if (!res.ok) return [];
  return (await res.json()).sequences.filter(row => [1, 2, 3, 4].includes(row.version));
 } catch {
  return [];
 }
}
list().then(rows => {
 postMessage(rows);
 close();
});
