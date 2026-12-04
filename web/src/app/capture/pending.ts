/**
 * ملفات لم يكتمل رفعها: تُحفظ في IndexedDB على جهاز العميل حتى يؤكد الخادم استلامها،
 * فإذا انقطع الاتصال أو خرج العميل يرجع ويلقاها ويعيد رفع كل ملف وحده.
 * تبقى على الجهاز فقط وتُحذف فور نجاح الرفع أو عند حذفها.
 */
export type Pending = { id: string; draftId: string; name: string; type: string; blob: Blob; replaceId?: string; createdAt: number };

const DB = 'miftah-pending', STORE = 'uploads';
function open(): Promise<IDBDatabase | null> {
  return new Promise((res) => {
    try {
      const r = indexedDB.open(DB, 1);
      r.onupgradeneeded = () => r.result.createObjectStore(STORE, { keyPath: 'id' });
      r.onsuccess = () => res(r.result);
      r.onerror = () => res(null);
    } catch { res(null); }
  });
}
async function tx<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T | null> {
  const db = await open();
  if (!db) return null;
  return new Promise((res) => {
    const t = db.transaction(STORE, mode);
    const rq = fn(t.objectStore(STORE));
    rq.onsuccess = () => res(rq.result);
    rq.onerror = () => res(null);
    t.oncomplete = () => db.close();
  });
}
export const pendingStore = {
  async put(p: Pending) { await tx('readwrite', (s) => s.put(p)); },
  async remove(id: string) { await tx('readwrite', (s) => s.delete(id)); },
  async list(draftId: string): Promise<Pending[]> {
    const all = ((await tx('readonly', (s) => s.getAll())) ?? []) as Pending[];
    return all.filter((p) => p.draftId === draftId).sort((a, b) => a.createdAt - b.createdAt);
  },
};
export const newKey = () => (crypto as any).randomUUID?.() ?? String(Date.now()) + Math.random().toString(16).slice(2);
