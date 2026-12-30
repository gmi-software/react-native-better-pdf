package com.margelo.nitro.betterpdf

internal fun SearchMatch.toPdfSearchResult() = PdfSearchResult(
  page = page.toDouble(),
  rects = rects.map { rect ->
    PdfRect(
      x = rect.left.toDouble(),
      y = rect.top.toDouble(),
      width = (rect.right - rect.left).toDouble(),
      height = (rect.bottom - rect.top).toDouble(),
    )
  }.toTypedArray(),
)
