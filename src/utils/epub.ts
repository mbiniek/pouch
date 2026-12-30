import type { StoredArticleContent } from "./content-store";
import { createZipStore } from "./zip";

/**
 * Builds a single-article EPUB 3 from a stored Readability capture. Entries
 * are stored uncompressed; remote images keep their URLs (readers fetch them
 * when online). The popup uses DOM parsing and XML serialization.
 */

const DROP_TAGS =
  "script|style|iframe|object|embed|form|input|button|select|textarea|noscript|svg|video|audio|source|canvas|template|base|link|meta";
const BLOCK_TAGS = new RegExp(`<(${DROP_TAGS})\\b[^>]*>[\\s\\S]*?<\\/\\1\\s*>`, "gi");
const VOID_BLOCK_TAGS = new RegExp(`<(${DROP_TAGS})\\b[^>]*\\/?>`, "gi");
const COMMENT_TAG = /<!--[\s\S]*?-->/g;
// XML 1.0 legal chars only: tab, LF, CR and #x20-#xD7FF etc. Everything below
// #x20 except tab/LF/CR is illegal and must go before serialization.
// eslint-disable-next-line no-control-regex -- stripping control chars is the point
const XML_ILLEGAL_CHARS = /[\x00-\x08\x0B\x0C\x0E-\x1F\uD800-\uDFFF\uFFFE\uFFFF]/gu;
const ON_ATTR = /\son\w+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi;
const JS_URL =
  /(href|src)\s*=\s*(["']?)\s*j[\t\n\r]*a[\t\n\r]*v[\t\n\r]*a[\t\n\r]*s[\t\n\r]*c[\t\n\r]*r[\t\n\r]*i[\t\n\r]*p[\t\n\r]*t[\t\n\r]*:[^"'>\s]*\2/gi;
const DISALLOWED_ATTR =
  /\s(class|id|style|srcset|sizes|loading|width|height|align|bgcolor|face|data-[\w-]*)\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi;

// Readability output is article HTML, but EPUB chapters are XHTML parsed by
// strict readers: unknown elements are unwrapped (text is kept), only
// allowlisted attributes survive, comments and XML-illegal characters are
// dropped, and the result is re-validated as XHTML before use.
const ALLOWED_TAGS = new Set([
  "a",
  "abbr",
  "b",
  "bdi",
  "bdo",
  "blockquote",
  "br",
  "caption",
  "cite",
  "code",
  "col",
  "colgroup",
  "data",
  "dd",
  "del",
  "dfn",
  "div",
  "dl",
  "dt",
  "em",
  "figcaption",
  "figure",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "hr",
  "i",
  "img",
  "ins",
  "kbd",
  "li",
  "mark",
  "ol",
  "p",
  "pre",
  "q",
  "rp",
  "rt",
  "ruby",
  "s",
  "samp",
  "small",
  "span",
  "strike",
  "strong",
  "sub",
  "sup",
  "table",
  "tbody",
  "td",
  "tfoot",
  "th",
  "thead",
  "time",
  "tr",
  "u",
  "ul",
  "var",
  "wbr",
]);
const ALLOWED_ATTRS = new Set([
  "alt",
  "cite",
  "colspan",
  "datetime",
  "href",
  "rowspan",
  "src",
  "start",
  "title",
]);

const DROP_SELECTOR = `${DROP_TAGS.split("|").join(",")}`;

/** Browsers strip tab/LF/CR anywhere in a URL before scheme checks. */
const isJavaScriptUrl = (value: string): boolean =>
  /^\s*javascript:/i.test(value.replace(/[\t\n\r]/g, ""));

function cleanAttributes(element: Element): void {
  for (const attr of Array.from(element.attributes)) {
    const name = attr.name.toLowerCase();
    if (!ALLOWED_ATTRS.has(name)) {
      element.removeAttribute(attr.name);
      continue;
    }
    const value = attr.value.replace(XML_ILLEGAL_CHARS, "");
    if (value !== attr.value) element.setAttribute(attr.name, value);
    if ((name === "href" || name === "src") && isJavaScriptUrl(value)) {
      element.setAttribute(attr.name, "#");
    }
  }
}

function isXhtmlWellFormed(fragment: string): boolean {
  if (typeof DOMParser === "undefined") return true;
  const doc = new DOMParser().parseFromString(
    `<div xmlns="http://www.w3.org/1999/xhtml">${fragment}</div>`,
    "application/xhtml+xml",
  );
  return doc.querySelector("parsererror") === null;
}

/** DOM-based sanitize + XML serialization; produces a well-formed XHTML fragment. */
function toXhtmlFragmentDom(html: string): string | undefined {
  if (typeof DOMParser === "undefined" || typeof XMLSerializer === "undefined") {
    return undefined;
  }
  const doc = new DOMParser().parseFromString(html, "text/html");
  const root = doc.body;
  // Comments can contain "--" which is illegal in XML, and conditional
  // comments carry nothing a reader needs.
  const comments: Comment[] = [];
  const commentWalker = doc.createTreeWalker(root, NodeFilter.SHOW_COMMENT);
  while (commentWalker.nextNode()) comments.push(commentWalker.currentNode as Comment);
  for (const comment of comments) comment.remove();
  for (const el of Array.from(root.querySelectorAll(DROP_SELECTOR))) el.remove();
  for (const el of Array.from(root.querySelectorAll("*"))) {
    if (!ALLOWED_TAGS.has(el.tagName.toLowerCase())) {
      // Unknown elements (o:p, Vue/Angular artifacts, custom elements) are
      // unwrapped so their text survives without their markup or attributes.
      el.replaceWith(...Array.from(el.childNodes));
      continue;
    }
    cleanAttributes(el);
  }
  const textWalker = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const texts: Text[] = [];
  while (textWalker.nextNode()) texts.push(textWalker.currentNode as Text);
  for (const text of texts) {
    text.data = text.data.replace(XML_ILLEGAL_CHARS, "");
  }
  const xml = new XMLSerializer();
  let out = "";
  for (const node of Array.from(root.childNodes)) out += xml.serializeToString(node);
  // XMLSerializer on an HTML tree does not guarantee well-formedness; if the
  // fragment does not re-parse as XHTML, let the caller fall back.
  return isXhtmlWellFormed(out) ? out : undefined;
}

/** Fallback for non-DOM environments: strips what a reader must never see. */
function sanitizeArticleHtml(html: string): string {
  return html
    .replace(COMMENT_TAG, "")
    .replace(XML_ILLEGAL_CHARS, "")
    .replace(BLOCK_TAGS, "")
    .replace(VOID_BLOCK_TAGS, "")
    .replace(ON_ATTR, "")
    .replace(JS_URL, '$1="#"')
    .replace(DISALLOWED_ATTR, "");
}

// EPUB content documents are XHTML: void elements must self-close and
// &nbsp; is not a defined XML entity. This path covers environments without
// DOMParser; it cannot fix entities or markup the regexes cannot see.
const VOID_TAGS = "area|base|br|col|embed|hr|img|input|link|meta|param|source|track|wbr";
const VOID_OPEN = new RegExp(`<(${VOID_TAGS})((?:"[^"]*"|'[^']*'|[^'">])*)>`, "gi");
const VOID_CLOSE = new RegExp(`</(?:${VOID_TAGS})\\s*>`, "gi");

/** Converts sanitized article HTML into an XHTML fragment. */
function toXhtmlFragment(html: string, text: string): string {
  if (typeof DOMParser !== "undefined") {
    return toXhtmlFragmentDom(html) ?? `<p>${escapeXml(text)}</p>`;
  }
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
    .replace(XML_ILLEGAL_CHARS, "")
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
  const chapterBody = `<h1>${escapeXml(title)}</h1>${meta}<div class="article">${toXhtmlFragment(record.html, record.text)}</div>`;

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
