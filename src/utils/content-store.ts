import type { ArticleContent } from "../types/common";
import { logger } from "./logger";

/**
 * Readable copies of saved articles, kept in IndexedDB because they are far
 * too large for storage.local/sync. Only backends that cannot store the
 * article body themselves get an entry (see content-policy.ts); backends that
 * accept an upload keep theirs only until the remote save is confirmed.
 *
 * Each article is stored once under its first URL; the other URL variants the
 * save may use become small alias records pointing at it, so a 1.5 MB body is
 * never duplicated per variant.
 *
 * Every function is best-effort: a missing IndexedDB (tests, locked storage)
 * degrades to "no local content", never to a failed save.
 */
export interface StoredArticleContent extends ArticleContent {
  /** The URL the content was stored under; also the object-store key. */
  url: string;
  capturedAt: string;
}

/** A pointer from an alternate URL variant to the record holding the content. */
interface StoredContentAlias {
  url: string;
  aliasOf: string;
  capturedAt: string;
}

type StoredRecord = StoredArticleContent | StoredContentAlias;

const isContent = (record: StoredRecord | undefined): record is StoredArticleContent =>
  typeof record === "object" && record !== null && "html" in record;

const DB_NAME = "pouch-content";
const STORE_NAME = "articles";

let dbPromise: Promise<IDBDatabase | undefined> | undefined;

function openDb(): Promise<IDBDatabase | undefined> {
  if (typeof indexedDB === "undefined") return Promise.resolve(undefined);
  dbPromise ??= new Promise((resolve) => {
    const fail = () => {
      // A blocked or failed open is usually transient (another context holding
      // the DB); don't cache the failure for the life of the page.
      dbPromise = undefined;
      resolve(undefined);
    };
    try {
      const request = indexedDB.open(DB_NAME, 1);
      request.onupgradeneeded = () => {
        request.result.createObjectStore(STORE_NAME, { keyPath: "url" });
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = fail;
      request.onblocked = fail;
    } catch {
      fail();
    }
  });
  return dbPromise;
}

function run<T>(
  mode: IDBTransactionMode,
  work: (store: IDBObjectStore) => IDBRequest<T> | undefined,
): Promise<T | undefined> {
  return openDb().then(
    (db) =>
      new Promise<T | undefined>((resolve) => {
        if (!db) {
          resolve(undefined);
          return;
        }
        try {
          const transaction = db.transaction(STORE_NAME, mode);
          const request = work(transaction.objectStore(STORE_NAME));
          if (request) {
            request.onsuccess = () => resolve(request.result);
            request.onerror = () => resolve(undefined);
          } else {
            transaction.oncomplete = () => resolve(undefined);
          }
          transaction.onerror = () => resolve(undefined);
          transaction.onabort = () => resolve(undefined);
        } catch {
          resolve(undefined);
        }
      }),
  );
}

const unique = (urls: readonly string[]): string[] => [...new Set(urls)];

/** Stores the captured content once, with alias records for the other URL variants. */
export async function putStoredContent(
  urls: readonly string[],
  content: ArticleContent,
): Promise<void> {
  const keys = unique(urls.filter((u) => u.length > 0));
  const [primary, ...aliases] = keys;
  if (!primary) return;
  const capturedAt = new Date().toISOString();
  // Only ArticleContent fields are stored; callers may pass a record read back
  // from the store, whose url/capturedAt must not leak into the new record.
  const { url: _url, capturedAt: _capturedAt, ...fields } = content as StoredArticleContent;
  await Promise.all([
    run("readwrite", (store) =>
      store.put({ url: primary, ...fields, capturedAt } satisfies StoredArticleContent),
    ),
    ...aliases.map((url) =>
      run("readwrite", (store) => store.put({ url, aliasOf: primary, capturedAt })),
    ),
  ]);
}

export async function findStoredContent(
  urls: readonly string[],
): Promise<StoredArticleContent | undefined> {
  for (const url of unique(urls)) {
    const record = await run<StoredRecord>("readonly", (store) => store.get(url));
    if (isContent(record)) return record;
    if (record && "aliasOf" in record) {
      const target = await run<StoredRecord>("readonly", (store) => store.get(record.aliasOf));
      if (isContent(target)) return target;
    }
  }
  return undefined;
}

/**
 * Deletes the content stored under any of the URLs. With `notAfter`, records
 * captured later than that instant are kept: a delete that was already in
 * flight must not wipe the capture of a quick re-save of the same page.
 */
export async function deleteStoredContent(
  urls: readonly string[],
  options?: { notAfter?: string },
): Promise<void> {
  const db = await openDb();
  if (!db) return;
  const notAfter = options?.notAfter;
  await Promise.all(
    unique(urls).map(
      (url) =>
        new Promise<void>((resolve) => {
          try {
            const transaction = db.transaction(STORE_NAME, "readwrite");
            const store = transaction.objectStore(STORE_NAME);
            const get = store.get(url);
            get.onsuccess = () => {
              const record = get.result as StoredRecord | undefined;
              const keep =
                notAfter !== undefined &&
                typeof record?.capturedAt === "string" &&
                record.capturedAt > notAfter;
              if (!keep) store.delete(url);
            };
            get.onerror = () => resolve();
            transaction.oncomplete = () => resolve();
            transaction.onerror = () => resolve();
            transaction.onabort = () => resolve();
          } catch {
            resolve();
          }
        }),
    ),
  );
}

/** Every stored URL key; used by the popup to decide which articles offer EPUB. */
export async function listStoredContentKeys(): Promise<string[]> {
  const keys = await run<IDBValidKey[]>("readonly", (store) => store.getAllKeys());
  return (keys ?? []).filter((key): key is string => typeof key === "string" && key !== OWNER_KEY);
}

export async function clearStoredContent(): Promise<void> {
  await run("readwrite", (store) => store.clear());
}

/**
 * The account scope that owns the store, kept as a record inside the DB so it
 * survives cold starts without touching storage.local. It uses a key no article
 * URL can collide with and is invisible to findStoredContent.
 */
const OWNER_KEY = "__pouchContentOwner";

export async function getStoredContentOwner(): Promise<string | undefined> {
  const record = await run<{ owner?: unknown }>("readonly", (store) => store.get(OWNER_KEY));
  return typeof record?.owner === "string" ? record.owner : undefined;
}

export async function setStoredContentOwner(scope: string): Promise<void> {
  await run("readwrite", (store) => store.put({ url: OWNER_KEY, owner: scope }));
}

/** Fire-and-forget variant for callers that must never wait on or fail over content. */
export function forgetStoredContent(
  urls: readonly string[],
  options?: { notAfter?: string },
): void {
  void deleteStoredContent(urls, options).catch((error) =>
    logger.warn("Failed to delete stored article content:", error),
  );
}

/** Test hook: drops the cached connection so a fresh IndexedDB can be opened. */
export function resetStoredContentForTests(): void {
  dbPromise = undefined;
}
