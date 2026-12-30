import type { PdfRect } from './PdfRect';

/** One match of a search, from `PdfViewRef.getSearchResults()`. */
export interface PdfSearchResult {
  /** Zero-based page. */
  page: number;
  /** Where the match is highlighted: one rectangle, or one per line it runs over. */
  rects: PdfRect[];
}
