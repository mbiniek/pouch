import type { Settings } from "./settings";

type Backend = Settings["backend"];

/**
 * Backends that keep no readable copy of the article: Bookmarks stores only the
 * URL, and LinkAce/Linkwarden keep link metadata without the article body. For
 * these Pouch keeps the captured content locally (it powers EPUB export).
 */
const LOCAL_CONTENT_BACKENDS: ReadonlySet<Backend> = new Set<Backend>([
  "bookmarks",
  "linkace",
  "linkwarden",
]);

/**
 * Backends whose save API accepts the captured article body. Wallabag's
 * entries endpoint takes an HTML `content` field; the others fetch the page
 * themselves, so client-side content is never sent to them.
 */
const CONTENT_UPLOAD_BACKENDS: ReadonlySet<Backend> = new Set<Backend>(["wallabag"]);

export const backendKeepsLocalContent = (backend: Backend): boolean =>
  LOCAL_CONTENT_BACKENDS.has(backend);

export const backendAcceptsContentUpload = (backend: Backend): boolean =>
  CONTENT_UPLOAD_BACKENDS.has(backend);

/** Whether a page save should extract the article in the tab at all. */
export const backendNeedsContentCapture = (backend: Backend): boolean =>
  backendKeepsLocalContent(backend) || backendAcceptsContentUpload(backend);
