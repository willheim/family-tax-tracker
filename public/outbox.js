// Keeps writes made without a connection in IndexedDB and sends them later.
// FormData (receipt photos) is stored as its parts, since it can't be saved directly.
const DB = 'tax-outbox', STORE = 'items';
function open() {
  return new Promise((res, rej) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore(STORE, { keyPath: 'id', autoIncrement: true });
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}
async function tx(mode, fn) {
  const db = await open();
  return new Promise((res, rej) => {
    const t = db.transaction(STORE, mode);
    const out = fn(t.objectStore(STORE));
    t.oncomplete = () => res(out?.result ?? out);
    t.onerror = () => rej(t.error);
  });
}
async function pack(body) {
  if (!(body instanceof FormData)) return { kind: 'json', body };
  const parts = [];
  for (const [k, v] of body.entries()) parts.push(typeof v === 'string' ? { k, v } : { k, blob: v, name: v.name });
  return { kind: 'form', parts };
}
function unpack(item) {
  if (item.kind !== 'form') return item.body;
  const fd = new FormData();
  for (const p of item.parts) p.blob ? fd.append(p.k, p.blob, p.name || 'file') : fd.append(p.k, p.v);
  return fd;
}
let flushing = false;
export const outbox = {
  async add({ method, url, body, label }) {
    const packed = await pack(body);
    await tx('readwrite', (s) => s.add({ method, url, label, ...packed, at: Date.now() }));
  },
  async count() {
    try { return await tx('readonly', (s) => s.count()); } catch { return 0; }
  },
  async flush(send) {
    if (flushing) return 0;
    flushing = true;
    let sent = 0;
    try {
      const items = await tx('readonly', (s) => s.getAll());
      for (const it of items.sort((a, b) => a.id - b.id)) {
        try { await send(it.method, it.url, unpack(it)); }
        catch (e) { if (!e.status) break; console.warn('outbox item rejected', e); }
        await tx('readwrite', (s) => s.delete(it.id));
        sent++;
      }
    } finally { flushing = false; }
    return sent;
  }
};
