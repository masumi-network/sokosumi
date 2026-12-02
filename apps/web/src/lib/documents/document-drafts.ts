/**
 * Unsaved text kept in the browser, one record per file and revision, so a
 * crash or a dropped connection never costs what was typed. IndexedDB is
 * async and off the typing path; every call is best effort.
 */
const DB = "sokosumi-documents";
const STORE = "drafts";

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function run<T>(
  mode: IDBTransactionMode,
  f: (s: IDBObjectStore) => IDBRequest<T>,
) {
  const db = await open();
  return new Promise<T>((resolve, reject) => {
    const req = f(db.transaction(STORE, mode).objectStore(STORE));
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export const draftKey = (id: string, etag: string) => `${id}:${etag}`;

export const saveDraft = (key: string, text: string) =>
  run("readwrite", (s) => s.put(text, key)).catch(() => undefined);

export const loadDraft = (key: string) =>
  run<string | undefined>("readonly", (s) => s.get(key)).catch(() => undefined);

export const clearDraft = (key: string) =>
  run("readwrite", (s) => s.delete(key)).catch(() => undefined);
