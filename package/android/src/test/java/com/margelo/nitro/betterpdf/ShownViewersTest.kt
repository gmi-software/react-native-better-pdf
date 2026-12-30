package com.margelo.nitro.betterpdf

import org.junit.Assert.assertEquals
import org.junit.Test

class ShownViewersTest {
  private val notified = ArrayList<String>()
  private val viewers = ShownViewers<String> { notified += it }

  @Test
  fun `a viewer counts once it is shown and no longer once it is not`() {
    assertEquals(0, viewers.count)
    viewers.update("a", shown = true)
    viewers.update("a", shown = true)
    viewers.update("b", shown = true)
    assertEquals(2, viewers.count)
    viewers.update("a", shown = false)
    assertEquals(1, viewers.count)
  }

  @Test
  fun `the other shown viewers hear of a change to their share`() {
    viewers.update("a", shown = true)
    viewers.update("b", shown = true)
    assertEquals(listOf("a"), notified)
    notified.clear()
    viewers.update("c", shown = true)
    assertEquals(listOf("a", "b"), notified)
    notified.clear()
    viewers.update("b", shown = false)
    assertEquals(listOf("a", "c"), notified)
  }

  @Test
  fun `nothing changes, nobody hears`() {
    viewers.update("a", shown = true)
    viewers.update("b", shown = true)
    notified.clear()
    viewers.update("b", shown = true)
    viewers.update("c", shown = false)
    assertEquals(emptyList<String>(), notified)
  }
}
