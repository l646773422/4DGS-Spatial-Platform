import {LoadProgress,formatBytes} from '../load-progress.js';
const $ = id => document.getElementById(id);
const endpoint = new URL('../api/uploads', import.meta.url);
const steps=[['upload','传送文件'],['check','检查已有内容'],['validate','校验与展示配置'],['save','保存到内容库']];
const loading=new LoadProgress($('uploadProgress'),steps);
let maxBytes = 256 * 1024 * 1024, available = false, request = null;

function error(message) {
  $('error').textContent = message;
  $('error').hidden = !message;
  if (message) {
    $('status').textContent = '';
    loading.fail(message);
  }
}
function controls() {
  $('file').disabled = !available || !!request;
  $('submit').disabled = !available || !!request || !$('file').files.length;
  $('submit').textContent = request ? '正在上传与校验…' : '上传并共享';
  $('cancel').hidden = !request;
}
$('file').addEventListener('change', () => {
  error('');
  $('result').hidden = true;
  $('status').textContent = '';
  loading.reset(steps);$('uploadStages').hidden = true;
  const file = $('file').files[0];
  $('fileInfo').textContent = file ? `${file.name} · ${(file.size / 1048576).toFixed(1)} MiB` : '支持当前播放器使用的 FTC1 分段文件';
  controls();
});
$('uploadForm').addEventListener('submit', async event => {
  event.preventDefault();
  if (!available || request) return;
  error('');
  $('result').hidden = true;
  const file = $('file').files[0];
  if (!file || !/\.ftc$/i.test(file.name)) return error('请选择 .ftc 文件。');
  if (file.size <= 8 || file.size > maxBytes) return error('FTC 文件为空或超过 256 MiB。');
  const prefix = new Uint8Array(await file.slice(0, 4).arrayBuffer());
  if (String.fromCharCode(...prefix) !== 'FTC1') return error('文件不是 FTC1，改名为 .ftc 不能转换格式。');
  const xhr = new XMLHttpRequest();
  request = xhr;
  controls();
  loading.reset(steps);$('uploadStages').hidden = false;
  loading.update('upload',{completed:0,total:file.size,detail:'正在连接上传服务…'});
  $('status').textContent = '正在上传…';
  xhr.open('POST', endpoint);
  xhr.timeout = 300000;
  xhr.setRequestHeader('Content-Type', 'application/octet-stream');
  xhr.setRequestHeader('X-File-Name', encodeURIComponent(file.name));
  xhr.setRequestHeader('Accept', 'application/x-ndjson');
  xhr.upload.onprogress = event => {
    if (!event.lengthComputable) return;
    const percent = Math.round(event.loaded / event.total * 100);
    loading.update('upload',{state:percent===100?'done':'active',completed:event.loaded,total:event.total,
      detail:`已传送 ${formatBytes(event.loaded)} / ${formatBytes(event.total)}`});
    if(percent===100)loading.update('check',{detail:'文件已传送，等待服务器检查内容库…'});
    $('status').textContent = percent < 100 ? `正在上传 ${percent}%…` : '文件已传送，正在校验、保存并生成展示配置…';
  };
  let cursor=0,resultData=null,failure=null;
  function consumeProgress(){
    if(!xhr.getResponseHeader('Content-Type')?.includes('application/x-ndjson'))return;
    const text=xhr.responseText;
    let end;
    while((end=text.indexOf('\n',cursor))!==-1){
      const line=text.slice(cursor,end);cursor=end+1;
      if(!line.trim())continue;
      try{
        const message=JSON.parse(line);
        if(message.type==='progress'){
          loading.update(message.stage,message);
          $('status').textContent=message.detail;
        }else if(message.type==='result')resultData=message;
        else if(message.type==='error')failure=message.error;
      }catch{failure='上传服务的进度信息不完整，请重试。';}
    }
  }
  xhr.onprogress=consumeProgress;
  xhr.onload = () => {
    let data;
    if(xhr.getResponseHeader('Content-Type')?.includes('application/x-ndjson')){
      consumeProgress();
      if(failure)return error(failure);
      if(!resultData)return error('连接已结束，但服务器尚未确认保存成功，请重试。');
      data=resultData;
    }else{
      try { data = JSON.parse(xhr.responseText); } catch { return error(`上传服务返回异常（HTTP ${xhr.status}）。`); }
    }
    if (xhr.status < 200 || xhr.status >= 300) return error(data.error || `上传失败（HTTP ${xhr.status}）。`);
    const shareUrl = new URL(data.shareUrl, location.href).href;
    $('resultTitle').textContent = data.item.name;
    $('metadata').textContent = `${data.item.duration} 秒 · ${data.item.segmentCount} 段 · ${(data.item.bytes / 1048576).toFixed(1)} MiB`;
    $('open').href = shareUrl;
    $('shareUrl').value = shareUrl;
    $('download').href = new URL(data.downloadUrl, location.href).href;
    $('download').download = data.item.filename;
    $('result').hidden = false;
    $('copyStatus').textContent = '';
    $('status').textContent = data.duplicate ? '这份文件已在内容库中，可直接使用原有链接。' : '上传成功。其他用户刷新内容列表即可选择这份素材。';
    $('result').scrollIntoView({behavior: 'smooth', block: 'nearest'});
  };
  xhr.onerror = () => error('网络连接失败，请检查连接后重试。');
  xhr.ontimeout = () => error('上传或校验超时，请重试。');
  xhr.onabort = () => { loading.fail('已取消等待');$('status').textContent = '已取消上传。如果文件已传完并开始校验，服务器仍可能完成保存。'; };
  xhr.onloadend = () => { request = null; controls(); };
  xhr.send(file);
});
$('cancel').onclick = () => request?.abort();
addEventListener('pagehide',()=>loading.dispose());
$('copy').onclick = async () => {
  try {
    await navigator.clipboard.writeText($('shareUrl').value);
    $('copyStatus').textContent = '链接已复制。';
  } catch {
    $('shareUrl').focus();
    $('shareUrl').select();
    $('copyStatus').textContent = '请复制上方已选中的链接。';
  }
};
function pauseUploads(message){
  available=false;$('uploadForm').hidden=true;$('uploadPaused').hidden=false;$('file').disabled=$('submit').disabled=true;
  document.title='上传已暂停 · GROUND';$('pageTitle').textContent='上传已暂停。';$('disabledReason').textContent=message;
}
try {
  const response = await fetch(endpoint, {cache: 'no-store'});
  if (!response.ok) throw new Error();
  const capability = await response.json();
  if(capability.enabled!==true){pauseUploads('上传功能已暂停，请返回普通 AR 页面打开本地 FTC 文件。');}
  else{
  if (!Number.isFinite(capability.maxBytes)) throw new Error();
  maxBytes = capability.maxBytes;
  available = true;
  document.title='上传 FTC · GROUND';$('pageTitle').textContent='上传一段动态。';$('pageIntro').textContent='把 FTC 素材加入共享内容库。上传成功后，其他用户可以从内容列表选择，也可以通过链接直接打开。';$('uploadPaused').hidden=true;$('uploadForm').hidden=false;
  controls();
  }
} catch {
  pauseUploads('当前站点未开放上传，请返回普通 AR 页面打开本地 FTC 文件。');
}
