// Persistent client-side cache for content-addressed 4DGS (.ftc) and 3DGS (.ply / collider) assets.
// Uses Cache Storage API (supports large 40+ MB blobs on PICO/Chromium without HTTP disk-cache eviction)
// with an IndexedDB fallback, and gracefully becomes a no-op when neither API is available (e.g. Node tests).

import {offline} from './xr/offline/api.js';

export const ASSET_CACHE_NAME = '4dgs-assets-v1';
const IDB_NAME = '4dgs-assets-db-v1';
const IDB_STORE = 'blobs';

let cachePromise = null;
let idbPromise = null;

async function openCacheStorage() {
 if (typeof caches === 'undefined' || typeof Response === 'undefined') return null;
 try {
  return await (cachePromise ??= caches.open(ASSET_CACHE_NAME));
 } catch {
  cachePromise = null;
  return null;
 }
}

function openIndexedDB() {
 if (typeof indexedDB === 'undefined') return Promise.resolve(null);
 return (idbPromise ??= new Promise(resolve => {
  try {
   const req = indexedDB.open(IDB_NAME, 1);
   req.onupgradeneeded = () => {
    const db = req.result;
    if (!db.objectStoreNames.contains(IDB_STORE)) db.createObjectStore(IDB_STORE);
   };
   req.onsuccess = () => resolve(req.result);
   req.onerror = () => { idbPromise = null; resolve(null); };
  } catch {
   idbPromise = null;
   resolve(null);
  }
 }));
}

export async function readCachedBytes(key) {
 if (offline || !key) return null;
 const cache = await openCacheStorage();
 if (cache) {
  try {
   const hit = await cache.match(key);
   if (hit?.ok) return await hit.arrayBuffer();
  } catch {}
 }
 const db = await openIndexedDB();
 if (db) {
  try {
   return await new Promise(resolve => {
    const tx = db.transaction(IDB_STORE, 'readonly');
    const req = tx.objectStore(IDB_STORE).get(key);
    req.onsuccess = () => resolve(req.result instanceof ArrayBuffer ? req.result : null);
    req.onerror = () => resolve(null);
   });
  } catch {}
 }
 return null;
}

export async function writeCachedBytes(key, buffer, contentType = 'application/octet-stream') {
 if (offline || !key || !(buffer instanceof ArrayBuffer) || buffer.byteLength === 0) return false;
 const cache = await openCacheStorage();
 if (cache) {
  try {
   const response = new Response(buffer.slice(0), {
    status: 200,
    headers: {'Content-Type': contentType, 'Content-Length': String(buffer.byteLength)},
   });
   await cache.put(key, response);
   return true;
  } catch {}
 }
 const db = await openIndexedDB();
 if (db) {
  try {
   return await new Promise(resolve => {
    const tx = db.transaction(IDB_STORE, 'readwrite');
    tx.objectStore(IDB_STORE).put(buffer.slice(0), key);
    tx.oncomplete = () => resolve(true);
    tx.onerror = () => resolve(false);
    tx.onabort = () => resolve(false);
   });
  } catch {}
 }
 return false;
}
