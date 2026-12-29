package com.margelo.nitro.betterpdf

import java.io.IOException
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

class StickyOpenFailureTest {
  private val sticky = StickyOpenFailure(isEnabled = true)
  private var closed = 0
  private val renderer = AutoCloseable { closed++ }

  @Test
  fun `needed on Android 8, both API levels`() {
    assertFalse(StickyOpenFailure.isNeeded(25))
    assertTrue(StickyOpenFailure.isNeeded(26))
    assertTrue(StickyOpenFailure.isNeeded(27))
    assertFalse(StickyOpenFailure.isNeeded(28))
  }

  @Test
  fun `a file without a PDF header is rejected before the renderer, and the next one opens`() {
    assertThrows(IOException::class.java) { sticky.open({ false }) { error("asked the renderer") } }
    assertEquals("opened", sticky.open({ true }) { "opened" })
    sticky.close(renderer)
    assertEquals(1, closed)
  }

  @Test
  fun `after a failure nothing is opened or closed`() {
    assertThrows(SecurityException::class.java) { sticky.open({ true }) { throw SecurityException("password required") } }

    val failure = assertThrows(PdfFailure::class.java) { sticky.open({ true }) { error("asked the renderer") } }
    // Not invalid-pdf: that would drop a good copy from the cache.
    assertEquals(PdfErrorCode.UNSUPPORTED_PDF, failure.code)
    assertThrows(PdfFailure::class.java) { sticky.openPage { error("asked the renderer") } }
    sticky.close(renderer)
    assertEquals(0, closed)
    assertEquals(1, sticky.keptCount)
  }

  @Test
  fun `a close that fails counts as a failure, one out of order does not`() {
    assertThrows(IllegalStateException::class.java) { sticky.openPage { error("Current page not closed") } }
    assertThrows(IllegalStateException::class.java) { sticky.close { error("Already closed") } }
    assertEquals("page", sticky.openPage { "page" })

    // Another PdfRenderer in the app failed before.
    sticky.close { throw IOException("file not in PDF format or corrupted") }
    assertEquals(1, sticky.keptCount)
    assertThrows(PdfFailure::class.java) { sticky.openPage { "page" } }
  }

  @Test
  fun `after a page that fails nothing is opened`() {
    assertThrows(IOException::class.java) { sticky.openPage { throw IOException("cannot load page") } }
    assertThrows(PdfFailure::class.java) { sticky.openPage { "page" } }
  }

  @Test
  fun `a file that is not seekable does not count as a failure`() {
    assertThrows(IllegalArgumentException::class.java) {
      sticky.open({ true }) { throw IllegalArgumentException("file descriptor not seekable") }
    }
    assertEquals("opened", sticky.open({ true }) { "opened" })
  }

  @Test
  fun `when off, everything passes through`() {
    val off = StickyOpenFailure(isEnabled = false)
    assertThrows(IOException::class.java) { off.open({ error("read the header") }) { throw IOException() } }
    assertEquals("opened", off.open({ error("read the header") }) { "opened" })
    off.close(renderer)
    assertEquals(1, closed)
  }
}
