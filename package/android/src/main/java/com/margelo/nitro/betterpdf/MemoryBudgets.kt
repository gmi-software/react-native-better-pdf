package com.margelo.nitro.betterpdf

/**
 * Byte budgets for bitmaps the viewer keeps without drawing them.
 *
 * They are per process: the viewers shown at once ([ShownViewers]) share
 * what one viewer has on its own, and a viewer that is not shown keeps none.
 */
object MemoryBudgets {
  const val MIN_POOL_BYTES = 8L * 1024 * 1024
  const val MIN_CACHE_BYTES = 24L * 1024 * 1024
  const val MAX_CACHE_BYTES = 128L * 1024 * 1024

  /** The ARGB band grey pages render through ([renderPixels]). */
  const val BAND_BYTES = 1L shl 20

  /**
   * Free bitmaps [BitmapPool] keeps: a viewport-sized tile or one base page of
   * [baseBitmapBytes] (counted at 4 bytes per pixel), whichever is larger;
   * both when [tilesAtFit], so a page and the tile drawn over it do not push
   * each other out. For [greyPages] the same bitmaps as coverage, a byte per
   * pixel, plus the band they render through. Viewers shown together split
   * the minimum but keep what each one reuses.
   */
  fun pool(viewWidth: Int, viewHeight: Int, baseBitmapBytes: Long, tilesAtFit: Boolean, greyPages: Boolean = false, viewers: Int = 1): Long {
    val tileBytes = viewWidth.toLong() * viewHeight * BYTES_PER_PIXEL
    val inUse = if (tilesAtFit) baseBitmapBytes + tileBytes else maxOf(baseBitmapBytes, tileBytes)
    val argb = maxOf(MIN_POOL_BYTES / viewers.coerceAtLeast(1), inUse)
    return if (greyPages) argb / BYTES_PER_PIXEL + BAND_BYTES else argb
  }

  /**
   * A copy has a sixteenth of its page's pixels: room for twice the pages the
   * cache keeps. None on the Java heap: [javaHeapCaps] has no room left for them.
   */
  fun lowResCopies(cacheBudgetBytes: Long, bitmapsOnJavaHeap: Boolean = false): Long =
    if (bitmapsOnJavaHeap) 0L else cacheBudgetBytes / 8

  data class HeapCaps(val cacheBytes: Long, val poolBytes: Long)

  /**
   * Before API 26 bitmap pixels are on the Java heap, so the viewers'
   * bitmaps get a third of [maxHeapBytes], split between them. Of each
   * share: at most a quarter for the pool, one viewport for a tile or the
   * page being rendered (each viewer renders on its own thread), the rest for
   * the cache (which keeps the visible pages regardless).
   */
  fun javaHeapCaps(maxHeapBytes: Long, viewportBytes: Long, poolBytes: Long, greyPages: Boolean = false, viewers: Int = 1): HeapCaps {
    val share = maxHeapBytes / JAVA_HEAP_SHARE / viewers.coerceAtLeast(1)
    val pool = minOf(poolBytes, share / 4)
    val rendering = if (greyPages) viewportBytes / BYTES_PER_PIXEL + BAND_BYTES else viewportBytes
    return HeapCaps(cacheBytes = maxOf(0L, share - pool - rendering), poolBytes = pool)
  }

  /** [baseBytes] is the page cache's budget, which may grow to [maxBytes] to hold a whole render plan. */
  data class CacheBudget(val baseBytes: Long, val maxBytes: Long)

  /**
   * A sixth of [maxHeapBytes] (24–128 MB), and always four viewports, so the
   * visible pages and some look-ahead fit. A viewer on its own may grow to
   * 128 MB when its plan needs it (many small pages on screen); viewers
   * shown together split the default and do not grow, but each keeps three
   * of its largest pages ([pageBytes]): a short viewer's page is taller than
   * four of its viewports. Pages are at most two viewports of pixels
   * ([BaseResolution]), so together they hold at most the default or six of
   * their viewports, whichever is larger. [heapCacheCapBytes] ([javaHeapCaps]) bounds all
   * of it before API 26, where [greyOnJavaHeap] pages also take a quarter of
   * the bytes.
   */
  fun cache(
    maxHeapBytes: Long,
    viewportBytes: Long,
    viewers: Int,
    pageBytes: Long = 0L,
    heapCacheCapBytes: Long? = null,
    greyOnJavaHeap: Boolean = false,
  ): CacheBudget {
    val shared = viewers.coerceAtLeast(1)
    val pages = if (shared == 1) 0L else pageBytes * 3
    val lookAhead = minOf(maxOf(viewportBytes * 4, pages), MAX_CACHE_BYTES)
    val argb = maxOf((maxHeapBytes / 6).coerceIn(MIN_CACHE_BYTES, MAX_CACHE_BYTES) / shared, lookAhead)
    val base = if (greyOnJavaHeap) argb / BYTES_PER_PIXEL else argb
    val max = minOf(if (shared == 1) MAX_CACHE_BYTES else base, heapCacheCapBytes ?: Long.MAX_VALUE)
    return CacheBudget(baseBytes = minOf(base, max), maxBytes = max)
  }

  private const val BYTES_PER_PIXEL = 4
  private const val JAVA_HEAP_SHARE = 3
}
