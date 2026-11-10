import {copyBytes,yieldToBrowser} from './task-scheduler.js';
export const formatBytes = bytes => `${(bytes / 1048576).toFixed(1)} MiB`;

export async function readResponseBuffer(response, onProgress = () => {}, signal) {
  signal?.throwIfAborted();
  const length = Number(response.headers.get('Content-Length'));
  const total = !response.headers.get('Content-Encoding') && Number.isSafeInteger(length) && length > 0 ? length : null;
  if (!response.body) {
    const buffer = await response.arrayBuffer();
    onProgress(buffer.byteLength, total);
    return buffer;
  }
  const reader = response.body.getReader(), chunks = [];
  const abort=()=>{reader.cancel(signal.reason).catch(()=>{});};
  signal?.addEventListener('abort',abort,{once:true});
  const target = total && total <= 256*1048576 ? new Uint8Array(total) : null;
  let received = 0, turnStarted = performance.now(), turnBytes = 0;
  onProgress(0, total);
  try {
    while (true) {
      const {done, value} = await reader.read();
      signal?.throwIfAborted();
      if (done) break;
      if(total && received+value.byteLength>total)throw new Error('素材传输大小与声明不一致，请重新加载。');
      if(target)await copyBytes(value,target,received,signal);else chunks.push(value);
      received += value.byteLength;
      onProgress(received, total);
      turnBytes += value.byteLength;
      if(turnBytes>=1048576||performance.now()-turnStarted>=2){
        await yieldToBrowser(signal);turnStarted=performance.now();turnBytes=0;
      }
    }
    if (total && received !== total) throw new Error('素材传输未完成，请重新加载。');
  } catch (error) {
    await reader.cancel().catch(() => {});
    throw error;
  } finally {
    signal?.removeEventListener('abort',abort);
    reader.releaseLock();
  }
  if(target)return target.buffer;
  const result = new Uint8Array(received);
  let offset = 0;
  turnStarted=performance.now();turnBytes=0;
  for (const chunk of chunks) {
    await copyBytes(chunk,result,offset,signal);offset+=chunk.byteLength;turnBytes+=chunk.byteLength;
    if(turnBytes>=1048576||performance.now()-turnStarted>=2){
      await yieldToBrowser(signal);turnStarted=performance.now();turnBytes=0;
    }
  }
  return result.buffer;
}

export class LoadProgress {
  constructor(container, steps) {
    this.container = container;
    this.reset(steps);
  }
  reset(steps) {
    clearInterval(this.timer);
    this.timer = null;
    this.rows = new Map();
    this.container.replaceChildren();
    for (const [id, label] of steps) {
      const row = document.createElement('div'); row.className = 'loadStep'; row.dataset.stage = id;
      const heading = document.createElement('div'); heading.className = 'loadStepHeading';
      const title = document.createElement('b'); title.textContent = label;
      const value = document.createElement('output');
      const bar = document.createElement('progress'); bar.max = 1; bar.value = 0; bar.setAttribute('aria-label', label);
      const detail = document.createElement('p'), elapsed = document.createElement('small');
      heading.append(title, value); row.append(heading, bar, detail, elapsed); this.container.append(row);
      this.rows.set(id, {row, value, bar, detail, elapsed, state: 'pending'});
      row.dataset.state = 'pending'; value.textContent = '等待';
    }
  }
  update(id, {state = 'active', completed = null, total = null, detail = ''} = {}) {
    const entry = this.rows.get(id);
    if (!entry) return;
    const now = performance.now();
    if (state === 'active' && entry.state !== 'active') entry.started = now;
    if (state === 'active') entry.updated = now;
    entry.state = state; entry.row.dataset.state = state; entry.detail.textContent = detail;
    if (state === 'done') {
      entry.bar.value = 1; entry.value.textContent = '完成';
    } else if (state === 'active' && total > 0 && completed !== null) {
      entry.bar.value = Math.max(0, Math.min(1, completed / total));
      entry.value.textContent = `${Math.round(entry.bar.value * 100)}%`;
    } else {
      entry.value.textContent = state === 'error' ? '失败' : state === 'active' ? '进行中' : '等待';
      if (state === 'active') entry.bar.removeAttribute('value');
      else if (state === 'pending' || !entry.bar.hasAttribute('value')) entry.bar.value = 0;
    }
    if(state!=='active')entry.elapsed.textContent=entry.started===undefined?'':`已用 ${Math.floor((now-entry.started)/1000)} 秒`;
    this.tick();
    const active = [...this.rows.values()].some(row => row.state === 'active');
    if (active && !this.timer) this.timer = setInterval(() => this.tick(), 500);
    if (!active) { clearInterval(this.timer); this.timer = null; }
  }
  tick() {
    const now = performance.now();
    for (const entry of this.rows.values()) {
      if (entry.started===undefined) { entry.elapsed.textContent = ''; continue; }
      if (entry.state !== 'active') continue;
      const seconds = Math.floor((now-entry.started)/1000), quiet = Math.floor((now-entry.updated)/1000);
      entry.elapsed.textContent = `已用 ${seconds} 秒` + (quiet >= 8 ? ` · ${quiet} 秒未收到新进度，仍在等待此步骤` : '');
    }
  }
  fail(message) {
    for (const [id, entry] of this.rows) if (entry.state === 'active') this.update(id, {state: 'error', detail: message});
  }
  dispose() { clearInterval(this.timer); this.timer = null; }
}
