package com.margelo.nitro.betterpdf

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class LongPressRearmTest {
  private val rearm = LongPressRearm(touchSlop = 20).apply { down(500f, 1000f) }

  @Test
  fun `a drag without a long press needs nothing`() {
    assertFalse(rearm.shouldRearm(500f, 700f))
  }

  @Test
  fun `a drag after a long press re-arms once, from the down point`() {
    rearm.longPressed()
    assertTrue(rearm.shouldRearm(500f, 700f))
    assertEquals(500f, rearm.downX)
    assertEquals(1000f, rearm.downY)
    assertFalse(rearm.shouldRearm(500f, 600f))
  }

  @Test
  fun `jitter within the touch slop keeps the long press`() {
    rearm.longPressed()
    assertFalse(rearm.shouldRearm(512f, 1016f))
    // The detector's own test: whole pixels, strictly past the slop.
    assertFalse(rearm.shouldRearm(520.9f, 1000f))
    assertTrue(rearm.shouldRearm(521f, 1000f))
  }

  @Test
  fun `an ambiguous move needs the detector's raised slop`() {
    rearm.longPressed()
    assertFalse(rearm.shouldRearm(530f, 1000f, slopMultiplier = 2f))
    assertFalse(rearm.shouldRearm(540f, 1000f, slopMultiplier = 2f))
    assertTrue(rearm.shouldRearm(541f, 1000f, slopMultiplier = 2f))
  }

  @Test
  fun `the next gesture starts without a long press`() {
    rearm.longPressed()
    rearm.down(100f, 100f)
    assertFalse(rearm.shouldRearm(100f, 600f))
  }

  @Test
  fun `a second finger or the end of the gesture drops it`() {
    rearm.longPressed()
    rearm.end()
    assertFalse(rearm.shouldRearm(500f, 700f))
  }
}
