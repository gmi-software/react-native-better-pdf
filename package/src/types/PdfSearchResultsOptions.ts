/** Which part of the results `PdfViewRef.getSearchResults()` returns. */
export interface PdfSearchResultsOptions {
  /** Index of the first result returned. Default 0. */
  offset?: number;
  /** Most results returned. Default all of them. */
  limit?: number;
}
