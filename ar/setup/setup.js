fetch('/ar/setup/certificate.json').then(r=>r.json()).then(config=>{
  document.getElementById('fingerprint').textContent=config.fingerprintSHA256;
  document.getElementById('expiry').textContent=`当前服务证书有效期至 ${new Date(config.serverExpires).toLocaleDateString()}。`;
  const host=location.hostname==='localhost'||location.hostname==='127.0.0.1'?'localhost':location.hostname;
  document.getElementById('openAR').href=`https://${host.includes(':')?'['+host+']':host}:${config.port}/ar/`;
}).catch(()=>{document.getElementById('fingerprint').textContent='无法读取证书信息，请检查服务。';});
