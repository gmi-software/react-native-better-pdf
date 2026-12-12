package com.margelo.nitro.betterpdf

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class DragOwnerTest {
  // An unzoomed vertical document at fit width: no horizontal room.
  private fun vertical(offsetY: Float, dx: Float, dy: Float) =
    isDocumentDrag(dx, dy, offsetX = 0f, offsetY = offsetY, minX = 0f, minY = 0f, maxX = 0f, maxY = 5000f)

  // A horizontal document of three pages, as tall as the view.
  private fun horizontal(offsetX: Float, dx: Float, dy: Float) =
    isDocumentDrag(dx, dy, offsetX = offsetX, offsetY = 0f, minX = 0f, minY = 0f, maxX = 2000f, maxY = 0f)

  @Test
  fun `a sideways drag with no horizontal room goes to the parents`() {
    assertFalse(vertical(offsetY = 1000f, dx = 40f, dy = 5f))
    assertFalse(vertical(offsetY = 1000f, dx = -40f, dy = 5f))
  }

  @Test
  fun `a drag along the document stays with it`() {
    assertTrue(vertical(offsetY = 1000f, dx = 5f, dy = 40f))
    assertTrue(vertical(offsetY = 1000f, dx = 5f, dy = -40f))
    assertTrue(horizontal(offsetX = 1000f, dx = 40f, dy = 5f))
  }

  @Test
  fun `a drag past an edge goes to the parents`() {
    assertFalse(horizontal(offsetX = 2000f, dx = 40f, dy = 0f))
    assertFalse(horizontal(offsetX = 0f, dx = -40f, dy = 0f))
    assertFalse(vertical(offsetY = 5000f, dx = 0f, dy = 40f))
    assertFalse(vertical(offsetY = 0f, dx = 0f, dy = -40f))
  }

  @Test
  fun `a drag away from an edge stays with the document`() {
    assertTrue(horizontal(offsetX = 2000f, dx = -40f, dy = 0f))
    assertTrue(horizontal(offsetX = 0f, dx = 40f, dy = 0f))
  }

  @Test
  fun `rounding at an edge counts as the edge`() {
    assertFalse(horizontal(offsetX = 1999.7f, dx = 40f, dy = 0f))
  }

  @Test
  fun `a vertical drag on a horizontal document goes to the parents`() {
    assertFalse(horizontal(offsetX = 1000f, dx = 5f, dy = 40f))
  }

  @Test
  fun `a zoomed page pans to its edge before the parents get a drag`() {
    val zoomed = { offsetX: Float -> isDocumentDrag(40f, 0f, offsetX, 300f, 0f, 0f, 800f, 4000f) }
    assertTrue(zoomed(400f))
    assertTrue(zoomed(799f))
    assertFalse(zoomed(800f))
  }

  @Test
  fun `the dominant axis needs twice the other`() {
    assertFalse(vertical(offsetY = 1000f, dx = 41f, dy = 20f))
    // 2:1 exactly is diagonal: the document can still scroll vertically.
    assertTrue(vertical(offsetY = 1000f, dx = 40f, dy = 20f))
  }

  @Test
  fun `a diagonal drag goes to the parents only when the document can't scroll either way`() {
    assertTrue(vertical(offsetY = 1000f, dx = 30f, dy = 30f))
    assertFalse(vertical(offsetY = 5000f, dx = 30f, dy = 30f))
    assertTrue(vertical(offsetY = 5000f, dx = 30f, dy = -30f))
  }
}
