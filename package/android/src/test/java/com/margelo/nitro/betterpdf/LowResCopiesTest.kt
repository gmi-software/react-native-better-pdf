package com.margelo.nitro.betterpdf

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Test

class LowResCopiesTest {
  private class Copy(val bytes: Long)

  private val dropped = mutableListOf<Copy>()
  private fun copies(capBytes: Long) = LowResCopies<Copy>(capBytes, { it.bytes }, { dropped += it })

  @Test
  fun `stays within its byte cap, dropping the least recently drawn copy first`() {
    val copies = copies(capBytes = 30)
    val one = Copy(10)
    val two = Copy(10)
    copies.put(1, one)
    copies.put(2, two)
    copies.put(3, Copy(10))
    copies.get(1)
    copies.put(4, Copy(10))
    assertEquals(listOf(two), dropped)
    assertEquals(30L, copies.sizeBytes)
    assertSame(one, copies.get(1))
    assertNull(copies.get(2))
  }

  @Test
  fun `a copy larger than the cap is dropped at once, and replaces none`() {
    val copies = copies(capBytes = 15)
    val kept = Copy(10)
    copies.put(1, kept)
    val tooLarge = Copy(16)
    copies.put(2, tooLarge)
    assertEquals(listOf(tooLarge), dropped)
    assertSame(kept, copies.get(1))
    assertEquals(10L, copies.sizeBytes)
  }

  @Test
  fun `a page's new copy replaces its old one`() {
    val copies = copies(capBytes = 100)
    val old = Copy(10)
    copies.put(1, old)
    copies.put(1, Copy(20))
    assertEquals(listOf(old), dropped)
    assertEquals(20L, copies.sizeBytes)
  }

  @Test
  fun `a lower cap trims, and a zero cap empties it`() {
    val copies = copies(capBytes = 40)
    val first = Copy(10)
    val second = Copy(10)
    copies.put(1, first)
    copies.put(2, second)
    copies.put(3, Copy(10))
    copies.setCap(20)
    assertEquals(listOf(first), dropped)
    assertEquals(20L, copies.sizeBytes)
    copies.setCap(0)
    assertEquals(0, copies.count)
    assertEquals(0L, copies.sizeBytes)
    val late = Copy(1)
    copies.put(4, late)
    assertNull(copies.get(4))
    assertEquals(late, dropped.last())
  }

  @Test
  fun `clear drops every copy`() {
    val copies = copies(capBytes = 100)
    copies.put(1, Copy(10))
    copies.put(2, Copy(10))
    copies.clear()
    assertEquals(2, dropped.size)
    assertEquals(0, copies.count)
    assertEquals(0L, copies.sizeBytes)
  }

  @Test
  fun `remove and removeIf drop only the pages named`() {
    val copies = copies(capBytes = 100)
    copies.put(1, Copy(10))
    copies.put(2, Copy(10))
    copies.put(3, Copy(10))
    copies.put(4, Copy(10))
    copies.remove(1)
    copies.remove(9)
    copies.removeIf { it % 2 == 0 }
    assertEquals(3, dropped.size)
    assertEquals(setOf(3), copies.pages)
  }
}
