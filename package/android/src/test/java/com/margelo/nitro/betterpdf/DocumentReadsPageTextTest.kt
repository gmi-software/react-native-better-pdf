package com.margelo.nitro.betterpdf

import android.graphics.Bitmap
import android.graphics.Matrix
import android.graphics.Rect
import android.os.ParcelFileDescriptor
import com.margelo.nitro.betterpdf.PdfMethodException.Code
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Test

class DocumentReadsPageTextTest {
  private val descriptor = object : ParcelFileDescriptor(null as ParcelFileDescriptor?) {
    override fun close() = Unit
  }

  @Test
  fun `a page's text is read on a renderer of its own, closed afterwards`() {
    val renderer = FakeRenderer { "Text of page $it" }
    val reads = DocumentReads("secret", { descriptor }, openRenderer = { _, password ->
      assertEquals("secret", password)
      renderer
    })

    assertEquals("Text of page 2", reads.readPageText(2))
    assertEquals(listOf(2), renderer.openedPages)
    assertEquals(1, renderer.closedPages)
    assertEquals(1, renderer.closeCount)
  }

  @Test
  fun `a page without text reads as empty`() {
    val reads = DocumentReads(null, { descriptor }, openRenderer = { _, _ -> FakeRenderer { "" } })

    assertEquals("", reads.readPageText(0))
  }

  @Test
  fun `a renderer without text APIs is not supported`() {
    val renderer = FakeRenderer { null }
    val reads = DocumentReads(null, { descriptor }, openRenderer = { _, _ -> renderer })

    val error = assertThrows(PdfMethodException::class.java) { reads.readPageText(0) }
    assertEquals(Code.NOT_SUPPORTED, error.code)
    assertEquals(1, renderer.closeCount)
  }

  @Test
  fun `page arguments must be whole pages inside the document`() {
    assertEquals(0, requirePage(0.0, pageCount = 3))
    assertEquals(2, requirePage(2.0, pageCount = 3))
    for (page in listOf(-1.0, 3.0, 1.5, Double.NaN, Double.POSITIVE_INFINITY, -0.5)) {
      val error = assertThrows(PdfMethodException::class.java) { requirePage(page, pageCount = 3) }
      assertEquals(Code.INVALID_ARGUMENT, error.code)
      assertEquals("[invalid-argument] Page $page is outside the document (0–2)", error.message)
    }
  }

  private class FakeRenderer(private val text: (Int) -> String?) : DocumentRenderer {
    val openedPages = mutableListOf<Int>()
    var closedPages = 0
    var closeCount = 0

    override val pageCount = 3
    override val canFillForm = false

    override fun openPage(index: Int): DocumentPage {
      openedPages += index
      return object : DocumentPage {
        override val width = 612
        override val height = 792

        override fun renderForDisplay(target: Bitmap, clip: Rect?, matrix: Matrix) = Unit

        override fun readLinks() = emptyList<PageLink>()

        override fun searchText(query: String): List<List<PageRect>>? = null

        override fun readText() = text(index)

        override fun selectText(query: TextSelectionQuery): PageTextSelection? = null

        override fun formWidgets() = emptyList<FormWidget>()

        override fun applyFormEdit(edit: FormEdit) = Unit

        override fun close() {
          closedPages += 1
        }
      }
    }

    override fun writeUnprotected(destination: ParcelFileDescriptor) = Unit

    override fun writeProtected(destination: ParcelFileDescriptor) = Unit

    override fun close() {
      closeCount += 1
    }
  }
}
