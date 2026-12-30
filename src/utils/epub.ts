import type { StoredArticleContent } from "./content-store";
import { createZipStore } from "./zip";

/**
 * Builds a single-article EPUB 3 from a stored Readability capture. Entries
 * are stored uncompressed; remote images keep their URLs (readers fetch them
 * when online). No DOM is used so this runs in the popup and stays testable.
 */

const BLOCK_TAGS =
  /<(script|style|iframe|object|embed|form|input|button|select|textarea|noscript|svg|video|audio|source|canvas|template)\b[^>]*>[\s\S]*?<\/\1\s*>/gi;
const VOID_BLOCK_TAGS =
  /<(script|style|iframe|object|embed|form|input|button|select|textarea|noscript|svg|video|audio|source|canvas|template)\b[^>]*\/?>/gi;
const PICTURE_TAG = /<\/?picture\b[^>]*>/gi;
const ON_ATTR = /\son\w+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi;
const JS_URL = /(href|src)\s*=\s*(["']?)\s*javascript:[^"'>\s]*\2/gi;
const DISALLOWED_ATTR =
  /\s(class|id|style|srcset|sizes|loading|width|height|align|bgcolor|face|data-[\w-]*)\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi;

// EPUB content documents are XHTML: void elements must self-close, boolean
// attributes need an explicit value, and &nbsp; is not a defined XML entity.
// Readability emits HTML serialization. Where a DOM exists (the popup) the
// fragment is sanitized and re-serialized properly; the regex path below is a
// fallback for non-DOM environments and covers the common cases.
const VOID_TAGS = "area|base|br|col|embed|hr|img|input|link|meta|param|source|track|wbr";
const VOID_OPEN = new RegExp(`<(${VOID_TAGS})((?:"[^"]*"|'[^']*'|[^'">])*)>`, "gi");
const VOID_CLOSE = new RegExp(`</(?:${VOID_TAGS})\\s*>`, "gi");

const DROP_SELECTOR =
  "script,style,iframe,object,embed,form,input,button,select,textarea,noscript,svg,video,audio,source,canvas,template";
const DROP_ATTRS = new Set([
  "class",
  "id",
  "style",
  "srcset",
  "sizes",
  "loading",
  "width",
  "height",
  "align",
  "bgcolor",
  "face",
]);

function dropAttrs(element: Element): void {
  for (const attr of Array.from(element.attributes)) {
    const name = attr.name.toLowerCase();
    if (name.startsWith("on") || name.startsWith("data-") || DROP_ATTRS.has(name)) {
      element.removeAttribute(attr.name);
    } else if (
      (name === "href" || name === "src") &&
      /^\s*javascript:/i.test(attr.value)
    ) {
      element.setAttribute(name, "#");
    }
  }
}

/** DOM-based sanitize + XML serialization; produces a well-formed XHTML fragment. */
function toXhtmlFragmentDom(html: string): string | undefined {
  if (typeof DOMParser === "undefined" || typeof XMLSerializer === "undefined") {
    return undefined;
  }
  const doc = new DOMParser().parseFromString(html, "text/html");
  const root = doc.body;
  for (const el of Array.from(root.querySelectorAll(DROP_SELECTOR))) el.remove();
  // <picture> wraps sources plus an <img> fallback; keep the fallback, drop the rest.
  for (const picture of Array.from(root.querySelectorAll("picture"))) {
    picture.replaceWith(...Array.from(picture.childNodes));
  }
  for (const el of Array.from(root.querySelectorAll("*"))) dropAttrs(el);
  const xml = new XMLSerializer();
  let out = "";
  for (const node of Array.from(root.childNodes)) out += xml.serializeToString(node);
  return out;
}

/** Readability output is already article HTML; this strips what a reader must never see. */
function sanitizeArticleHtml(html: string): string {
  return html
    .replace(BLOCK_TAGS, "")
    .replace(VOID_BLOCK_TAGS, "")
    .replace(PICTURE_TAG, "")
    .replace(ON_ATTR, "")
    .replace(JS_URL, '$1="#"')
    .replace(DISALLOWED_ATTR, "");
}

/** Converts sanitized article HTML into a well-formed XHTML fragment. */
function toXhtmlFragment(html: string): string {
  const dom = toXhtmlFragmentDom(html);
  if (dom !== undefined) return dom;
  return sanitizeArticleHtml(html)
    .replace(VOID_CLOSE, "")
    .replace(VOID_OPEN, (_match, tag: string, attrs: string) => {
      const cleaned = attrs.replace(/\/?\s*$/, "");
      return `<${tag}${cleaned}/>`;
    })
    .replace(/&nbsp;/g, "&#160;");
}

const escapeXml = (text: string): string =>
  text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");

const escapeAttr = escapeXml;

const XHTML_TEMPLATE = (
  lang: string,
  title: string,
  body: string,
) => `<?xml version="1.0" encoding="utf-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" xml:lang="${escapeAttr(lang)}" lang="${escapeAttr(lang)}">
<head>
<meta charset="utf-8"/>
<title>${escapeXml(title)}</title>
<style>
body { font-family: serif; line-height: 1.6; margin: 0 auto; max-width: 40em; padding: 1em; }
h1 { font-size: 1.5em; } h2 { font-size: 1.2em; } h3 { font-size: 1.1em; }
img { max-width: 100%; height: auto; }
</style>
</head>
<body>
${body}
</body>
</html>
`;

const NAV_TEMPLATE = (lang: string, title: string) => `<?xml version="1.0" encoding="utf-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" xml:lang="${escapeAttr(lang)}" lang="${escapeAttr(lang)}">
<head><meta charset="utf-8"/><title>${escapeXml(title)}</title></head>
<body>
<nav epub:type="toc" id="toc"><h1>${escapeXml(title)}</h1>
<ol><li><a href="chapter.xhtml">${escapeXml(title)}</a></li></ol>
</nav>
</body>
</html>
`;

const OPF_TEMPLATE = (options: {
  uid: string;
  title: string;
  creator?: string;
  description?: string;
  language: string;
  modified: string;
}) => `<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="pub-id" xml:lang="${escapeAttr(options.language)}">
<metadata xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/">
<dc:identifier id="pub-id">${escapeXml(options.uid)}</dc:identifier>
<dc:title>${escapeXml(options.title)}</dc:title>
${options.creator ? `<dc:creator>${escapeXml(options.creator)}</dc:creator>` : ""}
<dc:language>${escapeXml(options.language)}</dc:language>
${options.description ? `<dc:description>${escapeXml(options.description)}</dc:description>` : ""}
<meta property="dcterms:modified">${escapeXml(options.modified)}</meta>
</metadata>
<manifest>
<item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
<item id="chapter" href="chapter.xhtml" media-type="application/xhtml+xml"/>
</manifest>
<spine><itemref idref="chapter"/></spine>
</package>
`;

const CONTAINER_XML = `<?xml version="1.0" encoding="utf-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
<rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles>
</container>
`;

export function buildEpub(record: StoredArticleContent): Uint8Array {
  const title = record.title?.trim() || record.url;
  const lang = /^[a-zA-Z]{2,3}(-[a-zA-Z0-9]{1,8})*$/.test(record.lang ?? "")
    ? (record.lang as string)
    : "en";
  const modified = (record.capturedAt || new Date().toISOString()).replace(/\.\d+Z$/, "Z");
  const uid = `urn:pouch:article:${encodeURIComponent(record.url).slice(0, 200)}`;

  const meta = [
    record.byline ? `<p class="author"><strong>${escapeXml(record.byline)}</strong></p>` : "",
    record.publishedTime
      ? `<p class="date"><time datetime="${escapeAttr(record.publishedTime)}">${escapeXml(record.publishedTime.slice(0, 10))}</time></p>`
      : "",
    record.siteName ? `<p class="site">${escapeXml(record.siteName)}</p>` : "",
  ].join("");
  const chapterBody = `<h1>${escapeXml(title)}</h1>${meta}<div class="article">${toXhtmlFragment(record.html)}</div>`;

  return createZipStore([
    { name: "mimetype", data: "application/epub+zip" },
    { name: "META-INF/container.xml", data: CONTAINER_XML },
    {
      name: "OEBPS/content.opf",
      data: OPF_TEMPLATE({
        uid,
        title,
        ...(record.byline ? { creator: record.byline } : {}),
        ...(record.excerpt ? { description: record.excerpt } : {}),
        language: lang,
        modified,
      }),
    },
    { name: "OEBPS/nav.xhtml", data: NAV_TEMPLATE(lang, title) },
    { name: "OEBPS/chapter.xhtml", data: XHTML_TEMPLATE(lang, title, chapterBody) },
  ]);
}

export function epubFileName(record: StoredArticleContent): string {
  const base = (record.title?.trim() || "article")
    // eslint-disable-next-line no-control-regex -- stripping control chars from a filename is the point
    .replace(/[\\/:*?"<>|\x00-\x1f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 120);
  return `${base || "article"}.epub`;
}
