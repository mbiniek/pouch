/** Article text captured in the page by Readability at save time. */
export interface ArticleContent {
  title?: string;
  byline?: string;
  excerpt?: string;
  siteName?: string;
  lang?: string;
  publishedTime?: string;
  /** Sanitized article HTML from Readability's serializer. */
  html: string;
  /** Plain-text rendering, kept for search and EPUB fallback. */
  text: string;
}

export interface Article {
  reused?: boolean;
  excludeFromReconciliation?: boolean;
  id: number | string;
  title: string;
  url: string;
  givenUrl?: string;
  canonicalUrl?: string;
  canonicalGivenUrl?: string;
  created_at: string;
}
