package com.margelo.nitro.betterpdf

/**
 * How long visible pages are drawn blank, and how long a `goToPage` takes
 * to show its page. A page is blank from the first frame that draws it
 * without pixels to the first frame that draws it with pixels of any
 * resolution, or to the first frame that no longer draws it.
 *
 * The draw callbacks run on the UI thread; [beginJump] and [read] on any.
 */
class PlaceholderStats {
  data class Snapshot(val pages: Long, val totalMs: Long, val jumps: Long, val lastJumpMs: Long)

  private class Blank(val sinceMs: Long, var frame: Long)

  private val lock = Any()

  // UI thread only.
  private val blank = HashMap<Int, Blank>()
  private var frame = 0L

  // Under [lock].
  private var pages = 0L
  private var closedMs = 0L
  private var openCount = 0L
  private var openSinceSum = 0L
  private var jumps = 0L
  private var lastJumpMs = -1L
  private var jumpId = 0L
  private var jumpStartMs = 0L
  private var lastReadMs = 0L

  /** -1 when no jump waits. Read on every drawn page. */
  @Volatile private var jumpPage = -1

  fun onPlaceholder(page: Int, nowMs: Long) {
    val open = blank[page]
    if (open != null) {
      open.frame = frame
      return
    }
    blank[page] = Blank(nowMs, frame)
    synchronized(lock) {
      pages++
      openCount++
      openSinceSum += nowMs
    }
  }

  fun onPixels(page: Int, nowMs: Long) {
    if (blank.isNotEmpty()) blank.remove(page)?.let { close(it, nowMs) }
    if (page == jumpPage) {
      synchronized(lock) {
        if (page != jumpPage) return
        jumps++
        lastJumpMs = nowMs - jumpStartMs
        jumpPage = -1
      }
    }
  }

  /** After the pages of a frame: pages it did not draw are no longer blank on screen. */
  fun onFrameDrawn(nowMs: Long) {
    if (blank.isNotEmpty()) {
      val iterator = blank.values.iterator()
      while (iterator.hasNext()) {
        val open = iterator.next()
        if (open.frame == frame) continue
        iterator.remove()
        close(open, nowMs)
      }
    }
    frame++
  }

  fun onHidden(nowMs: Long) = onFrameDrawn(nowMs)

  /** A newer jump replaces a waiting one. */
  fun beginJump(nowMs: Long): Long = synchronized(lock) {
    jumpPage = -1
    jumpStartMs = nowMs
    ++jumpId
  }

  fun setJumpTarget(id: Long, page: Int) {
    synchronized(lock) {
      if (id == jumpId) jumpPage = page
    }
  }

  /** A jump asked for before the document loaded still waits for its page. */
  fun reset() {
    blank.clear()
    synchronized(lock) {
      pages = 0
      closedMs = 0
      openCount = 0
      openSinceSum = 0
      jumps = 0
      lastJumpMs = -1
    }
  }

  /** [now] is read under the lock, after any blank page opened before it. */
  fun read(now: () -> Long): Snapshot = synchronized(lock) {
    val nowMs = now()
    lastReadMs = maxOf(lastReadMs, nowMs)
    Snapshot(pages, closedMs + openCount * nowMs - openSinceSum, jumps, lastJumpMs)
  }

  private fun close(open: Blank, nowMs: Long) {
    synchronized(lock) {
      // A read after this frame's timestamp already counted the page up to then.
      closedMs += maxOf(nowMs, lastReadMs) - open.sinceMs
      openCount--
      openSinceSum -= open.sinceMs
    }
  }
}
