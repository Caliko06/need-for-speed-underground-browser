// OPFS Chunk Cache Pager (zero-dependency, Jetsam-safe).
// Streams /data-chunks/* and .wasm binaries directly to Origin Private File System
// under `rn-cache-v1/` in bounded 2 MiB chunks using a dedicated SyncAccessHandle
// worker (with createWritable fallback), avoiding duplicated blobs in Cache Storage / RAM.
'use strict';

(function (global) {
  const DIR_NAME = 'rn-cache-v1';
  const MANIFEST_NAME = 'manifest.json';
  const CHUNK_BYTES = 2 * 1024 * 1024; // 2 MiB (bounded 1-4 MiB streaming window)
  const MANIFEST_VERSION = 1;

  // Deterministic 64-bit hex id (two 32-bit FNV-1a lanes) so keys map safely to filenames.
  function hashKey(key) {
    const s = String(key);
    let h1 = 0x811c9dc5 >>> 0;
    let h2 = 0x9e3779b9 >>> 0;
    for (let i = 0; i < s.length; i++) {
      const c = s.charCodeAt(i);
      h1 ^= c;
      h1 = Math.imul(h1, 0x01000193) >>> 0;
      h2 ^= c + ((h1 >>> 13) & 0xff);
      h2 = Math.imul(h2, 0x85ebca6b) >>> 0;
    }
    return h1.toString(16).padStart(8, '0') + h2.toString(16).padStart(8, '0');
  }

  function guessContentType(urlOrKey) {
    const clean = String(urlOrKey || '').split('?')[0].toLowerCase();
    if (clean.endsWith('.wasm')) return 'application/wasm';
    if (clean.endsWith('.json')) return 'application/json';
    if (clean.endsWith('.js') || clean.endsWith('.mjs')) return 'text/javascript';
    return 'application/octet-stream';
  }

  // Dedicated lightweight Worker using FileSystemSyncAccessHandle for fast,
  // low-heap sequential writes and atomic manifest updates (works in Safari & Chrome).
  function workerMain() {
    const openHandles = new Map();
    let dirPromise = null;

    function getDir(dirName) {
      if (!dirPromise) {
        dirPromise = navigator.storage.getDirectory().then(root =>
          root.getDirectoryHandle(dirName, { create: true })
        );
      }
      return dirPromise;
    }

    onmessage = async ({ data }) => {
      const { id, op } = data;
      try {
        if (op === 'probe') {
          const dir = await getDir(data.dirName);
          const testName = '.probe.tmp';
          const fh = await dir.getFileHandle(testName, { create: true });
          const hasSync = typeof fh.createSyncAccessHandle === 'function';
          if (hasSync) {
            const h = await fh.createSyncAccessHandle();
            h.close();
          }
          await dir.removeEntry(testName).catch(() => {});
          postMessage({ id, ok: true, sync: hasSync });
          return;
        }

        if (op === 'open') {
          const dir = await getDir(data.dirName);
          const fh = await dir.getFileHandle(data.file, { create: true });
          const handle = await fh.createSyncAccessHandle();
          handle.truncate(0);
          openHandles.set(data.handleId, { handle, file: data.file, offset: 0, dirName: data.dirName });
          postMessage({ id, ok: true });
          return;
        }

        if (op === 'write') {
          const entry = openHandles.get(data.handleId);
          if (!entry) throw new Error('missing opfs handle');
          const view = new Uint8Array(data.buf, 0, data.len);
          const written = entry.handle.write(view, { at: entry.offset });
          if (written !== data.len) throw new Error(`short write: ${written}/${data.len}`);
          entry.offset += written;
          postMessage({ id, ok: true, offset: entry.offset });
          return;
        }

        if (op === 'close') {
          const entry = openHandles.get(data.handleId);
          if (entry) {
            openHandles.delete(data.handleId);
            try {
              entry.handle.flush();
            } finally {
              entry.handle.close();
            }
            if (data.remove) {
              const dir = await getDir(entry.dirName);
              await dir.removeEntry(entry.file).catch(() => {});
            }
            postMessage({ id, ok: true, size: entry.offset });
            return;
          }
          postMessage({ id, ok: true, size: 0 });
          return;
        }

        if (op === 'writeText') {
          const dir = await getDir(data.dirName);
          const fh = await dir.getFileHandle(data.file, { create: true });
          const handle = await fh.createSyncAccessHandle();
          try {
            const bytes = new TextEncoder().encode(data.text);
            handle.truncate(0);
            const written = handle.write(bytes, { at: 0 });
            if (written !== bytes.byteLength) throw new Error(`short manifest write: ${written}/${bytes.byteLength}`);
            handle.flush();
          } finally {
            handle.close();
          }
          postMessage({ id, ok: true });
          return;
        }

        throw new Error('unknown op: ' + op);
      } catch (err) {
        postMessage({ id, ok: false, error: String(err && err.message || err) });
      }
    };
  }

  function createCache() {
    let available = false;
    let dirHandle = null;
    let manifest = { v: MANIFEST_VERSION, entries: Object.create(null) };
    let fileCount = 0;
    let totalBytes = 0;
    let orphans = 0;
    let seq = 1;
    let writeGen = 1;
    let manifestChain = Promise.resolve();

    let worker = null;
    let workerUrl = null;
    let workerReady = null;
    let useSyncWorker = false;
    const workerPending = new Map();

    function recalcStats() {
      let count = 0;
      let bytes = 0;
      const entries = manifest.entries;
      for (const k in entries) {
        if (Object.prototype.hasOwnProperty.call(entries, k)) {
          count++;
          bytes += entries[k].s || 0;
        }
      }
      fileCount = count;
      totalBytes = bytes;
    }

    function sendWorker(msg, transfer) {
      return new Promise((resolve, reject) => {
        const id = seq++;
        workerPending.set(id, { resolve, reject });
        msg.id = id;
        try {
          worker.postMessage(msg, transfer || []);
        } catch (err) {
          workerPending.delete(id);
          reject(err);
        }
      });
    }

    function ensureWorker() {
      if (workerReady) return workerReady;
      if (typeof Worker !== 'function' || typeof Blob !== 'function' || typeof URL?.createObjectURL !== 'function') {
        useSyncWorker = false;
        workerReady = Promise.resolve(false);
        return workerReady;
      }
      workerReady = (async () => {
        try {
          workerUrl = URL.createObjectURL(new Blob([`(${workerMain})()`], { type: 'text/javascript' }));
          worker = new Worker(workerUrl);
          worker.onmessage = ({ data }) => {
            const p = workerPending.get(data.id);
            if (!p) return;
            workerPending.delete(data.id);
            if (data.ok) p.resolve(data);
            else p.reject(new Error(data.error || 'opfs worker error'));
          };
          worker.onerror = (e) => {
            const err = new Error(e && e.message || 'opfs worker crashed');
            for (const p of workerPending.values()) p.reject(err);
            workerPending.clear();
            useSyncWorker = false;
          };
          const res = await sendWorker({ op: 'probe', dirName: DIR_NAME });
          useSyncWorker = !!res.sync;
          if (!useSyncWorker) {
            worker.terminate();
            worker = null;
          }
          return useSyncWorker;
        } catch {
          if (worker) {
            try { worker.terminate(); } catch {}
            worker = null;
          }
          useSyncWorker = false;
          return false;
        } finally {
          if (workerUrl) {
            try { URL.revokeObjectURL(workerUrl); } catch {}
            workerUrl = null;
          }
        }
      })();
      return workerReady;
    }

    async function writeManifestFile(text) {
      if ((await ensureWorker()) && useSyncWorker && worker) {
        await sendWorker({ op: 'writeText', dirName: DIR_NAME, file: MANIFEST_NAME, text });
        return;
      }
      const fh = await dirHandle.getFileHandle(MANIFEST_NAME, { create: true });
      if (typeof fh.createWritable !== 'function') {
        throw new Error('neither SyncAccessHandle nor createWritable is supported');
      }
      const writable = await fh.createWritable();
      try {
        await writable.write(text);
        await writable.close();
      } catch (err) {
        await writable.abort().catch(() => {});
        throw err;
      }
    }

    function queueManifestSave() {
      const snapshot = JSON.stringify({ v: MANIFEST_VERSION, entries: manifest.entries });
      manifestChain = manifestChain.then(() => writeManifestFile(snapshot)).catch(() => {});
      return manifestChain;
    }

    async function removeFileQuietly(fileName) {
      if (!dirHandle || !fileName) return;
      try { await dirHandle.removeEntry(fileName); } catch {}
    }

    // Files no manifest entry names (a tab closed mid-write, a manifest lost). Another tab may be writing one now, or have written one after this
    // tab read the manifest: a file younger than ORPHAN_AGE_MS (its name carries the time) stays, and so does one that cannot be dated.
    const ORPHAN_AGE_MS = 10 * 60 * 1000;
    async function collectOrphans() {
      const names = [];
      for await (const name of dirHandle.keys()) if (name.endsWith('.bin')) names.push(name);
      let removed = 0;
      for (const name of names) {
        const born = parseInt((/^[0-9a-f]{16}_([0-9a-z]+)_[0-9a-z]+\.bin$/.exec(name) || [])[1], 36);
        if (!(Date.now() - born > ORPHAN_AGE_MS)) continue;
        if (Object.values(manifest.entries).some(e => e.f === name)) continue;   // asked per file: an entry can land while this runs
        try { await dirHandle.removeEntry(name); removed++; } catch {}            // open in another tab: refused, next visit
      }
      orphans = removed;
      return removed;
    }

    async function init() {
      if (!global.navigator?.storage?.getDirectory) return false;
      try {
        const root = await global.navigator.storage.getDirectory();
        dirHandle = await root.getDirectoryHandle(DIR_NAME, { create: true });
      } catch {
        available = false;
        dirHandle = null;
        return false;
      }

      // Probe write path once (worker SyncAccessHandle or main-thread createWritable).
      const hasWorkerSync = await ensureWorker();
      if (!hasWorkerSync) {
        try {
          const probe = await dirHandle.getFileHandle('.probe.tmp', { create: true });
          const hasWritable = typeof probe.createWritable === 'function';
          await dirHandle.removeEntry('.probe.tmp').catch(() => {});
          if (!hasWritable) {
            available = false;
            dirHandle = null;
            return false;
          }
        } catch {
          available = false;
          dirHandle = null;
          return false;
        }
      }

      // Load manifest (recover gracefully if missing or corrupt).
      let known = true;   // false: the manifest is there but could not be read now, so nothing can be called an orphan
      try {
        const mf = await dirHandle.getFileHandle(MANIFEST_NAME);
        const text = await (await mf.getFile()).text();
        const parsed = JSON.parse(text);
        if (parsed && parsed.v === MANIFEST_VERSION && parsed.entries && typeof parsed.entries === 'object') {
          const entries = Object.create(null);
          for (const k in parsed.entries) {
            if (Object.prototype.hasOwnProperty.call(parsed.entries, k)) {
              const e = parsed.entries[k];
              if (e && typeof e.f === 'string' && typeof e.s === 'number' && e.s >= 0) {
                entries[k] = e;
              }
            }
          }
          manifest = { v: MANIFEST_VERSION, entries };
        }
      } catch (err) {
        known = err?.name === 'NotFoundError' || err?.name === 'SyntaxError';
        manifest = { v: MANIFEST_VERSION, entries: Object.create(null) };
      }

      recalcStats();
      available = true;
      if (known) collectOrphans().catch(() => {});   // not awaited: a boot never waits for it
      return true;
    }

    const ready = init();

    async function get(key) {
      if (!(await ready) || !available) return null;
      const entry = manifest.entries[key];
      if (!entry) return null;

      try {
        const fh = await dirHandle.getFileHandle(entry.f);
        const file = await fh.getFile();
        if (entry.s && file.size !== entry.s) {
          delete manifest.entries[key];
          recalcStats();
          await queueManifestSave();
          await removeFileQuietly(entry.f);
          return null;
        }
        const headers = new Headers({
          'Content-Type': entry.t || guessContentType(key),
          'Content-Length': String(file.size),
          'X-RN-Cache': 'hit',
        });
        return new Response(file.stream(), { status: 200, headers });
      } catch (err) {
        if (err && err.name === 'NotFoundError') {
          delete manifest.entries[key];
          recalcStats();
          await queueManifestSave();
          return null;
        }
        return null;
      }
    }

    async function writeStreamSyncWorker(fileName, reader) {
      const handleId = seq++;
      await sendWorker({ op: 'open', dirName: DIR_NAME, file: fileName, handleId });
      let buf = new Uint8Array(CHUNK_BYTES);
      let used = 0;
      let total = 0;
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (!value || !value.byteLength) continue;
          let srcOff = 0;
          while (srcOff < value.byteLength) {
            const take = Math.min(CHUNK_BYTES - used, value.byteLength - srcOff);
            buf.set(value.subarray(srcOff, srcOff + take), used);
            used += take;
            srcOff += take;
            total += take;
            if (used === CHUNK_BYTES) {
              const sendBuf = buf.buffer;
              await sendWorker({ op: 'write', handleId, buf: sendBuf, len: used }, [sendBuf]);
              buf = new Uint8Array(CHUNK_BYTES);
              used = 0;
            }
          }
        }
        if (used > 0) {
          const sendBuf = buf.buffer;
          await sendWorker({ op: 'write', handleId, buf: sendBuf, len: used }, [sendBuf]);
        }
        await sendWorker({ op: 'close', handleId, remove: false });
        return total;
      } catch (err) {
        await sendWorker({ op: 'close', handleId, remove: true }).catch(() => {});
        throw err;
      }
    }

    async function writeStreamFallback(fileName, reader) {
      const fh = await dirHandle.getFileHandle(fileName, { create: true });
      const writable = await fh.createWritable();
      let buf = new Uint8Array(CHUNK_BYTES);
      let used = 0;
      let total = 0;
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (!value || !value.byteLength) continue;
          let srcOff = 0;
          while (srcOff < value.byteLength) {
            const take = Math.min(CHUNK_BYTES - used, value.byteLength - srcOff);
            buf.set(value.subarray(srcOff, srcOff + take), used);
            used += take;
            srcOff += take;
            total += take;
            if (used === CHUNK_BYTES) {
              await writable.write(buf);
              used = 0;
            }
          }
        }
        if (used > 0) {
          await writable.write(buf.subarray(0, used));
        }
        await writable.close();
        return total;
      } catch (err) {
        await writable.abort().catch(() => {});
        await removeFileQuietly(fileName);
        throw err;
      }
    }

    async function putStream(key, readableStream, meta) {
      if (!(await ready) || !available || !readableStream || typeof readableStream.getReader !== 'function') {
        return false;
      }
      const id = hashKey(key);
      const gen = (Date.now().toString(36)) + '_' + (writeGen++).toString(36);
      const fileName = `${id}_${gen}.bin`;
      const reader = readableStream.getReader();
      let size = 0;
      try {
        if (useSyncWorker && worker) {
          size = await writeStreamSyncWorker(fileName, reader);
        } else {
          size = await writeStreamFallback(fileName, reader);
        }
      } catch {
        try { await reader.cancel(); } catch {}
        await removeFileQuietly(fileName);
        return false;
      } finally {
        try { reader.releaseLock(); } catch {}
      }

      const prev = manifest.entries[key];
      const contentType = (meta && meta.contentType) || guessContentType(key);
      manifest.entries[key] = { f: fileName, s: size, t: contentType, ts: Date.now() };
      recalcStats();
      await queueManifestSave();

      if (prev && prev.f && prev.f !== fileName) {
        removeFileQuietly(prev.f);
      }
      return true;
    }

    async function fetchCached(url, key) {
      const cacheKey = key != null ? String(key) : String(url);
      if ((await ready) && available) {
        const hit = await get(cacheKey);
        if (hit) return hit;
      }

      const res = await fetch(url);
      if (res.status !== 200 || !res.body || !available) return res;

      const rawType = res.headers.get('content-type') || guessContentType(url);
      const headers = new Headers(res.headers);
      if (headers.has('content-encoding')) {
        headers.delete('content-encoding');
        headers.delete('content-length');
      }
      headers.set('X-RN-Cache', 'miss');

      // Backpressure-bounded pass-through: each chunk is written to OPFS before pulling the next,
      // avoiding unbounded RAM growth of body.tee() if disk lags network.
      const ts = new TransformStream({}, { highWaterMark: 1 }, { highWaterMark: 1 });
      const cacheWriter = ts.writable.getWriter();
      putStream(cacheKey, ts.readable, { contentType: rawType }).catch(() => {});
      const srcReader = res.body.getReader();
      let cacheOk = true;
      const clientStream = new ReadableStream({
        async pull(controller) {
          const { value, done } = await srcReader.read();
          if (done) {
            if (cacheOk) cacheWriter.close().catch(() => {});
            controller.close();
            return;
          }
          if (cacheOk) {
            try { await cacheWriter.write(value); }
            catch { cacheOk = false; cacheWriter.abort().catch(() => {}); }
          }
          controller.enqueue(value);
        },
        cancel(reason) {
          srcReader.cancel(reason).catch(() => {});
          if (cacheOk) cacheWriter.abort(reason).catch(() => {});
        },
      }, { highWaterMark: 1 });

      return new Response(clientStream, {
        status: res.status,
        statusText: res.statusText,
        headers,
      });
    }

    function stats() {
      return { available, files: fileCount, bytes: totalBytes, orphans };
    }

    // Drops the entries whose key the test accepts (older versions of a file that has just been stored).
    async function evict(test) {
      if (!(await ready) || !available) return;
      const gone = Object.keys(manifest.entries).filter(test).map(k => { const f = manifest.entries[k].f; delete manifest.entries[k]; return f; });
      if (!gone.length) return;
      recalcStats();
      await queueManifestSave();
      await Promise.all(gone.map(removeFileQuietly));
    }

    async function clear() {
      if (!(await ready) || !available || !dirHandle) return;
      const toDelete = [];
      try {
        for await (const name of dirHandle.keys()) {
          if (name !== MANIFEST_NAME) toDelete.push(name);
        }
      } catch {
        for (const k in manifest.entries) {
          if (Object.prototype.hasOwnProperty.call(manifest.entries, k)) {
            toDelete.push(manifest.entries[k].f);
          }
        }
      }
      manifest = { v: MANIFEST_VERSION, entries: Object.create(null) };
      recalcStats();
      await queueManifestSave();
      await Promise.all(toDelete.map(removeFileQuietly));
    }

    return { ready, get, putStream, fetchCached, stats, evict, clear };
  }

  global.RN_OPFS = createCache();
})(typeof window !== 'undefined' ? window : globalThis);
