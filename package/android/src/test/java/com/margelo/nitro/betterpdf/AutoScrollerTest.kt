package com.margelo.nitro.betterpdf

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class AutoScrollerTest {
  /** Runs [frames] frames at [hz]; [write] moves the content and returns how far it went. */
  private fun run(speed: Double, hz: Int, frames: Int, write: (Int) -> Double = { it.toDouble() }): List<Int> {
    val scroller = AutoScroller()
    scroller.start()
    return List(frames + 1) { frame ->
      // Frame times waver by a few microseconds.
      val jitter = if (frame % 3 == 1) 20_000L else 0L
      val pixels = scroller.pixelsDue(frame * 1_000_000_000L / hz + jitter, speed)
      if (pixels > 0) scroller.moved(write(pixels))
      pixels
    }
  }

  @Test
  fun `the distance follows the speed at any frame rate`() {
    for (hz in listOf(30, 60, 90, 120)) {
      for (speed in listOf(3.0, 13.1, 52.5, 157.5, 2400.0)) {
        assertEquals("$speed px/s at $hz Hz", speed * 30, run(speed, hz, 30 * hz).sum().toDouble(), 1.0)
      }
    }
  }

  @Test
  fun `slow speeds move one pixel at a time, evenly`() {
    val steps = run(speed = 13.0, hz = 120, frames = 1200)
    assertEquals(1, steps.max())
    val at = steps.indices.filter { steps[it] > 0 }
    val gaps = at.zipWithNext { a, b -> b - a }
    assertTrue("gaps ${gaps.toSet()}", gaps.max() - gaps.min() <= 1)
  }

  @Test
  fun `whole pixels per frame stay the same in every frame`() {
    assertEquals(setOf(3), run(speed = 180.0, hz = 60, frames = 600).drop(1).toSet())
  }

  @Test
  fun `the first frame moves nothing and a stalled one does not jump`() {
    val scroller = AutoScroller()
    scroller.start()
    assertEquals(0, scroller.pixelsDue(5_000_000_000L, 100.0))
    assertEquals(10, scroller.pixelsDue(9_000_000_000L, 100.0))
  }

  @Test
  fun `a restart forgets the pause`() {
    val scroller = AutoScroller()
    scroller.start()
    scroller.pixelsDue(0, 100.0)
    scroller.pixelsDue(4_000_000, 100.0)
    scroller.start()
    assertEquals(0, scroller.pixelsDue(60_000_000_000L, 100.0))
    assertEquals(0, scroller.pixelsDue(60_004_000_000L, 100.0))
  }

  @Test
  fun `an offset too coarse for a pixel still keeps the speed`() {
    // Floats above 2^24 are two apart.
    var offset = 20_000_000f
    run(speed = 26.0, hz = 120, frames = 1200) { pixels ->
      val before = offset
      offset += pixels
      (offset - before).toDouble()
    }
    assertEquals(260.0, (offset - 20_000_000f).toDouble(), 2.0)
  }
}
