package com.margelo.nitro.betterpdf

import kotlin.math.min

/**
 * How far auto-scroll moves the content in each frame, in whole pixels, so
 * text stays sharp and slow speeds don't redraw every frame.
 *
 * Pure Kotlin so its guarantees are unit tested (`AutoScrollerTest`); iOS's
 * `AutoScroller.swift` follows the same rules.
 */
class AutoScroller {
  private var lastFrameNanos = NOT_STARTED
  /** Distance due and not moved yet, in pixels. */
  private var due = HEAD_START

  fun start() {
    lastFrameNanos = NOT_STARTED
    due = HEAD_START
  }

  /** Whole pixels to move in the frame at [frameNanos]; report what came of them to [moved]. */
  fun pixelsDue(frameNanos: Long, pixelsPerSecond: Double): Int {
    if (lastFrameNanos != NOT_STARTED) {
      // A stalled frame must not turn into a jump.
      val elapsed = min(frameNanos - lastFrameNanos, MAX_FRAME_NANOS)
      due += pixelsPerSecond * elapsed / NANOS_PER_SECOND
    }
    lastFrameNanos = frameNanos
    return due.toInt()
  }

  /** The content moved by [pixels]: less than asked for where the offset is too coarse for it. */
  fun moved(pixels: Double) {
    due -= pixels
  }

  private companion object {
    const val NOT_STARTED = Long.MIN_VALUE
    const val NANOS_PER_SECOND = 1e9
    /** Off the rounding edge, where a microsecond of jitter turns steps of 3, 3, 3 into 2, 4, 3. */
    const val HEAD_START = 0.45
    const val MAX_FRAME_NANOS = 100_000_000L
  }
}
