package com.margelo.nitro.betterpdf

import kotlin.math.abs

/**
 * Whether a drag belongs to the document or to its parents (a pager, a tab
 * view, a scroll view), decided on the drag's first scroll: [dx], [dy] are
 * the content distances moved since touch down, as `GestureDetector.onScroll`
 * reports them, and the offsets and bounds are the document's scroll position
 * and range. A drag mostly along one axis (2:1, as ViewPager) belongs to the
 * document only if it can scroll that way; a diagonal one if it can scroll
 * either way.
 */
internal fun isDocumentDrag(
  dx: Float,
  dy: Float,
  offsetX: Float,
  offsetY: Float,
  minX: Float,
  minY: Float,
  maxX: Float,
  maxY: Float,
): Boolean {
  val canScrollX = canScroll(dx, offsetX, minX, maxX)
  val canScrollY = canScroll(dy, offsetY, minY, maxY)
  return when {
    abs(dx) > 2 * abs(dy) -> canScrollX
    abs(dy) > 2 * abs(dx) -> canScrollY
    else -> canScrollX || canScrollY
  }
}

private fun canScroll(delta: Float, offset: Float, min: Float, max: Float): Boolean = when {
  delta > 0f -> offset < max - EDGE_EPSILON
  delta < 0f -> offset > min + EDGE_EPSILON
  else -> false
}

private const val EDGE_EPSILON = 0.5f
