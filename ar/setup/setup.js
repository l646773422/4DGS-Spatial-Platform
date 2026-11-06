fetch(new URL('./certificate.json',location.href)).then(r=>{
  if(!r.ok)throw new Error(`HTTP ${r.status}`);return r.json();
}).then(config=>{
  document.getElementById('fingerprint').textContent=config.fingerprintSHA256;
  document.getElementById('expiry').textContent=`当前服务证书有效期至 ${new Date(config.serverExpires).toLocaleDateString()}。`;
  const appUrl=new URL('../',location.href),host=location.hostname==='localhost'||location.hostname==='127.0.0.1'?'localhost':location.hostname;
  appUrl.protocol='https:';appUrl.host=`${host.includes(':')?'['+host+']':host}:${config.port}`;
  document.getElementById('openAR').href=appUrl.href;
}).catch(()=>{document.getElementById('fingerprint').textContent='无法读取证书信息，请检查服务。';});
