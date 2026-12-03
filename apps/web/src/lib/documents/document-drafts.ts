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

export interface Draft {
  text: string;
  /** Tag of the saved copy. Absent while the text has never reached Core. */
  savedEtag?: string;
  at: number;
}

/**
 * Storage can answer with the file as it was before the last save for a short
 * while. A just-saved copy is kept this long so a reopen shows what was typed.
 */
export const SAVED_COPY_MS = 2 * 60 * 1000;

export const draftKey = (id: string) => id;

export const saveDraft = (key: string, text: string, savedEtag?: string) =>
  run("readwrite", (s) =>
    s.put(
      JSON.stringify({ text, savedEtag, at: Date.now() } satisfies Draft),
      key,
    ),
  ).catch(() => undefined);

export const loadDraft = (key: string) =>
  run<string | undefined>("readonly", (s) => s.get(key))
    .then((raw) => (raw ? (JSON.parse(raw) as Draft) : undefined))
    .catch(() => undefined);

export const clearDraft = (key: string) =>
  run("readwrite", (s) => s.delete(key)).catch(() => undefined);
