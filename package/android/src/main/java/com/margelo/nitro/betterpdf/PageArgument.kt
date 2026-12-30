package com.margelo.nitro.betterpdf

/**
 * [page] from JS as an index of a document of [pageCount] pages.
 *
 * @throws PdfMethodException for a page that is not a whole page of the
 *   document (rejected rather than rounded or clamped).
 */
internal fun requirePage(page: Double, pageCount: Int): Int {
  requireArgument(page.isFinite() && page == Math.floor(page) && page >= 0 && page < pageCount) {
    "Page $page is outside the document (0–${pageCount - 1})"
  }
  return page.toInt()
}
