const assert = require('node:assert/strict');

(async () => {
  const {readResponseBuffer} = await import('../../ar/load-progress.js');
  const updates = [];
  const body = new ReadableStream({start(controller) {
    controller.enqueue(new Uint8Array([1,2,3]));
    controller.enqueue(new Uint8Array([4,5,6,7,8]));
    controller.close();
  }});
  const result = await readResponseBuffer(new Response(body, {headers: {'Content-Length': '8'}}), (...progress) => updates.push(progress));
  assert.deepEqual([...new Uint8Array(result)], [1,2,3,4,5,6,7,8]);
  assert.deepEqual(updates, [[0,8],[3,8],[8,8]]);
  const unknown = [];
  await readResponseBuffer(new Response(new Uint8Array([1,2,3])), (...progress) => unknown.push(progress));
  assert.ok(unknown.every(([,total]) => total === null), 'Missing length must stay indeterminate');
  await assert.rejects(readResponseBuffer(new Response(new Uint8Array([1,2,3]), {headers: {'Content-Length':'5'}})), /传输未完成/);
  await assert.rejects(readResponseBuffer(new Response(new Uint8Array([1,2,3]), {headers: {'Content-Length':'2'}})), /大小与声明不一致/);
  const encoded = [];
  await readResponseBuffer(new Response(new Uint8Array([1,2,3]), {headers: {'Content-Length':'2','Content-Encoding':'gzip'}}), (...progress) => encoded.push(progress));
  assert.ok(encoded.every(([,total]) => total === null), 'Compressed transfer length is not decoded body length');
  await assert.rejects(readResponseBuffer(new Response(new ReadableStream({start(controller) { controller.error(new Error('connection lost')); }}))), /connection lost/);
  console.log('Streaming download bytes, unknown totals, truncated transfer and network failure: PASS');
})().catch(error => { console.error(error); process.exitCode = 1; });
