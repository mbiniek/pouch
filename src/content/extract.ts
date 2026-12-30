// Content script injected after vendor/Readability.js and
// vendor/Readability-readerable.js by tabs.executeScript (Firefox) or
// scripting.executeScript (Chromium). The caller receives the script's
// completion value, so the last statement assigns the payload.

interface ReadabilityArticle {
  readonly title?: string | null;
  readonly byline?: string | null;
  readonly excerpt?: string | null;
  readonly siteName?: string | null;
  readonly lang?: string | null;
  readonly publishedTime?: string | null;
  readonly content?: string;
  readonly textContent?: string;
  readonly length?: number;
}

interface ReadabilityInstance {
  parse(): ReadabilityArticle | null;
}

declare const Readability:
  | (new (doc: Document, options?: { charThreshold?: number }) => ReadabilityInstance)
  | undefined;
declare const isProbablyReaderable: ((doc: Document) => boolean) | undefined;

const MAX_HTML_LENGTH = 1_500_000;

const pick = (value: unknown): string | undefined =>
  typeof value === "string" && value.trim() ? value.trim() : undefined;

const extract = (): Record<string, unknown> | null => {
  try {
    if (typeof Readability !== "function") return null;
    let article: ReadabilityArticle | null = null;
    // Readability.parse() mutates its input document, so each attempt gets a
    // fresh clone — the page the user is looking at must stay untouched.
    // The default 500-character threshold rejects short but real articles;
    // retry with no threshold, but only when the page actually looks like an
    // article — charThreshold: 0 would otherwise turn homepages and app
    // shells into "articles".
    for (const options of [undefined, { charThreshold: 0 }] as const) {
      if (options !== undefined) {
        try {
          if (typeof isProbablyReaderable !== "function" || !isProbablyReaderable(document)) {
            return null;
          }
        } catch {
          return null;
        }
      }
      const clone = document.cloneNode(true) as Document;
      article = new Readability(clone, options).parse();
      if (article?.content) break;
      article = null;
    }
    if (!article?.content || article.content.length > MAX_HTML_LENGTH) return null;
    return {
      title: pick(article.title),
      byline: pick(article.byline),
      excerpt: pick(article.excerpt),
      siteName: pick(article.siteName),
      lang: pick(article.lang),
      publishedTime: pick(article.publishedTime),
      html: article.content,
      text: typeof article.textContent === "string" ? article.textContent : "",
    };
  } catch {
    return null;
  }
};

(globalThis as { __pouchExtractedArticle?: unknown }).__pouchExtractedArticle = extract();
