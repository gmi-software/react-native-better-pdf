package com.margelo.nitro.betterpdf

import org.junit.Assert.assertEquals
import org.junit.Test

class PlaceholderStatsTest {
  private val stats = PlaceholderStats()

  private fun frame(nowMs: Long, placeholders: List<Int> = emptyList(), pixels: List<Int> = emptyList()) {
    placeholders.forEach { stats.onPlaceholder(it, nowMs) }
    pixels.forEach { stats.onPixels(it, nowMs) }
    stats.onFrameDrawn(nowMs)
  }

  @Test
  fun `a page counts from its first blank frame to its first frame with pixels`() {
    frame(100, placeholders = listOf(3))
    frame(116, placeholders = listOf(3))
    frame(250, pixels = listOf(3))
    val read = stats.read { 1000 }
    assertEquals(1L, read.pages)
    assertEquals(150L, read.totalMs)
  }

  @Test
  fun `pages drawn with pixels from the start are not counted`() {
    frame(100, pixels = listOf(1, 2))
    frame(116, pixels = listOf(1, 2, 3))
    assertEquals(PlaceholderStats.Snapshot(0, 0, 0, -1), stats.read { 200 })
  }

  @Test
  fun `a page that leaves view still blank counts until the frame that stops drawing it`() {
    frame(100, placeholders = listOf(5))
    frame(180, placeholders = listOf(5))
    frame(200, pixels = listOf(6))
    assertEquals(100L, stats.read { 5000 }.totalMs)
    frame(6000, placeholders = listOf(5))
    frame(6040, pixels = listOf(5))
    val read = stats.read { 7000 }
    assertEquals(2L, read.pages)
    assertEquals(140L, read.totalMs)
  }

  @Test
  fun `a page blank when the view stops showing counts until then, and again once shown`() {
    frame(100, placeholders = listOf(4))
    stats.onHidden(nowMs = 300)
    assertEquals(200L, stats.read { 60_000 }.totalMs)
    frame(61_000, placeholders = listOf(4))
    frame(61_050, pixels = listOf(4))
    val read = stats.read { 62_000 }
    assertEquals(2L, read.pages)
    assertEquals(250L, read.totalMs)
  }

  @Test
  fun `a page still blank when read counts up to the read`() {
    frame(100, placeholders = listOf(2, 3))
    frame(150, placeholders = listOf(3), pixels = listOf(2))
    val read = stats.read { 400 }
    assertEquals(2L, read.pages)
    assertEquals(50L + 300L, read.totalMs)
    // Its time is counted once, not again when it ends.
    frame(500, pixels = listOf(3))
    assertEquals(50L + 400L, stats.read { 900 }.totalMs)
  }

  @Test
  fun `a read between a frame's timestamp and its close never makes the total shrink`() {
    frame(90, placeholders = listOf(1))
    assertEquals(15L, stats.read { 105 }.totalMs)
    frame(100, pixels = listOf(1))
    assertEquals(15L, stats.read { 106 }.totalMs)
  }

  @Test
  fun `a jump counts from the call to the first frame that shows its page`() {
    val id = stats.beginJump(nowMs = 1000)
    stats.setJumpTarget(id, page = 40)
    frame(1016, placeholders = listOf(40))
    frame(1032, pixels = listOf(39), placeholders = listOf(40))
    assertEquals(0L, stats.read { 1040 }.jumps)
    frame(1300, pixels = listOf(40))
    val read = stats.read { 1400 }
    assertEquals(1L, read.jumps)
    assertEquals(300L, read.lastJumpMs)
    frame(1500, pixels = listOf(40))
    assertEquals(read, stats.read { 1400 })
  }

  @Test
  fun `a newer jump replaces one still waiting`() {
    val first = stats.beginJump(nowMs = 0)
    stats.setJumpTarget(first, page = 10)
    val second = stats.beginJump(nowMs = 500)
    // The first's target arrives late; it must not be timed.
    stats.setJumpTarget(first, page = 10)
    frame(600, pixels = listOf(10))
    assertEquals(0L, stats.read { 700 }.jumps)
    stats.setJumpTarget(second, page = 20)
    frame(800, pixels = listOf(20))
    val read = stats.read { 900 }
    assertEquals(1L, read.jumps)
    assertEquals(300L, read.lastJumpMs)
  }

  @Test
  fun `a jump to a page already on screen takes one frame`() {
    frame(0, pixels = listOf(0))
    val id = stats.beginJump(nowMs = 100)
    stats.setJumpTarget(id, page = 0)
    frame(116, pixels = listOf(0))
    assertEquals(16L, stats.read { 200 }.lastJumpMs)
  }

  @Test
  fun `reset drops counts and open pages, but keeps a jump waiting for its page`() {
    frame(0, placeholders = listOf(1))
    val id = stats.beginJump(nowMs = 10)
    stats.setJumpTarget(id, page = 7)
    stats.reset()
    assertEquals(PlaceholderStats.Snapshot(0, 0, 0, -1), stats.read { 100 })
    frame(200, pixels = listOf(1, 7))
    val read = stats.read { 300 }
    assertEquals(0L, read.pages)
    assertEquals(1L, read.jumps)
    assertEquals(190L, read.lastJumpMs)
  }
}
