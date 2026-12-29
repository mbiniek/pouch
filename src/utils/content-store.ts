import type { ArticleContent } from "../types/common";
import { logger } from "./logger";

/**
 * Readable copies of saved articles, kept in IndexedDB because they are far
 * too large for storage.local/sync. Only backends that cannot store the
 * article body themselves get an entry (see content-policy.ts); backends that
 * accept an upload keep theirs only until the remote save is confirmed.
 *
 * Every function is best-effort: a missing IndexedDB (tests, locked storage)
 * degrades to "no local content", never to a failed save.
 */
export interface StoredArticleContent extends ArticleContent {
  /** The URL the content was captured for; also the object-store key. */
  url: string;
  capturedAt: string;
}

const DB_NAME = "pouch-content";
const STORE_NAME = "articles";

let dbPromise: Promise<IDBDatabase | undefined> | undefined;

function openDb(): Promise<IDBDatabase | undefined> {
  if (typeof indexedDB === "undefined") return Promise.resolve(undefined);
  dbPromise ??= new Promise((resolve) => {
    try {
      const request = indexedDB.open(DB_NAME, 1);
      request.onupgradeneeded = () => {
        request.result.createObjectStore(STORE_NAME, { keyPath: "url" });
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => resolve(undefined);
      request.onblocked = () => resolve(undefined);
    } catch {
      resolve(undefined);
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

/** Stores the same captured content under every URL variant the save may use. */
export async function putStoredContent(
  urls: readonly string[],
  content: ArticleContent,
): Promise<void> {
  const capturedAt = new Date().toISOString();
  await Promise.all(
    unique(urls).map((url) =>
      run("readwrite", (store) => store.put({ url, ...content, capturedAt })),
    ),
  );
}

export async function findStoredContent(
  urls: readonly string[],
): Promise<StoredArticleContent | undefined> {
  for (const url of unique(urls)) {
    const record = await run<StoredArticleContent>("readonly", (store) => store.get(url));
    if (record && typeof record.html === "string" && record.html) return record;
  }
  return undefined;
}

export async function deleteStoredContent(urls: readonly string[]): Promise<void> {
  await Promise.all(unique(urls).map((url) => run("readwrite", (store) => store.delete(url))));
}

/** Every stored URL key; used by the popup to decide which articles offer EPUB. */
export async function listStoredContentKeys(): Promise<string[]> {
  const keys = await run<IDBValidKey[]>("readonly", (store) => store.getAllKeys());
  return (keys ?? []).filter((key): key is string => typeof key === "string");
}

export async function clearStoredContent(): Promise<void> {
  await run("readwrite", (store) => store.clear());
}

/** Fire-and-forget variant for callers that must never wait on or fail over content. */
export function forgetStoredContent(urls: readonly string[]): void {
  void deleteStoredContent(urls).catch((error) =>
    logger.warn("Failed to delete stored article content:", error),
  );
}

/** Test hook: drops the cached connection so a fresh IndexedDB can be opened. */
export function resetStoredContentForTests(): void {
  dbPromise = undefined;
}
