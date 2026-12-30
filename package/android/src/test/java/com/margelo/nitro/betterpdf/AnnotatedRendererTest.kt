package com.margelo.nitro.betterpdf

import android.graphics.Bitmap
import android.graphics.Matrix
import android.graphics.Rect
import android.os.ParcelFileDescriptor
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Test

/** The annotation layer over a renderer that draws no annotations, with fakes that record their calls. */
class AnnotatedRendererTest {
  private val calls = mutableListOf<String>()

  private fun layer(pages: List<Int>, open: () -> DocumentRenderer = { Renderer("layer") }) = AnnotationLayer(Descriptor(), pages) { open() }

  private fun DocumentRenderer.render(page: Int, times: Int = 1) = openPage(page).use { opened ->
    repeat(times) { opened.renderForDisplay(bitmap(), null, Matrix()) }
  }

  @Test
  fun `a page with annotations draws the layer's page over its own, opened once`() {
    val layer = layer(pages = listOf(1, 4))
    val renderer = AnnotatedRenderer(Renderer("base")) { layer }
    renderer.render(page = 4, times = 2)
    renderer.close()
    assertEquals(
      listOf(
        "base open 4", "base render 4", "layer open 1", "layer render 1", "base render 4", "layer render 1",
        "layer close page", "base close page", "layer close", "base close",
      ),
      calls,
    )
  }

  @Test
  fun `pages without annotations, and documents without a layer yet, draw as before`() {
    var layer: AnnotationLayer? = null
    val renderer = AnnotatedRenderer(Renderer("base")) { layer }
    renderer.render(page = 1)
    layer = layer(pages = listOf(1))
    renderer.render(page = 0)
    assertEquals(listOf("base open 1", "base render 1", "base close page", "base open 0", "base render 0", "base close page"), calls)
    calls.clear()
    renderer.render(page = 1)
    assertEquals(listOf("base open 1", "base render 1", "layer open 0", "layer render 0", "layer close page", "base close page"), calls)
  }

  @Test
  fun `a layer that cannot be opened leaves the pages, and is not opened again`() {
    val layer = layer(pages = listOf(0), open = { calls += "layer fails"; throw SecurityException("Not a PDF") })
    val renderer = AnnotatedRenderer(Renderer("base")) { layer }
    renderer.render(page = 0, times = 2)
    assertEquals(listOf("base open 0", "base render 0", "layer fails", "base render 0", "base close page"), calls)
  }

  @Test
  fun `a layer page of another size is not drawn`() {
    val layer = layer(pages = listOf(0), open = { Renderer("layer", pageWidth = 595) })
    AnnotatedRenderer(Renderer("base")) { layer }.render(page = 0)
    assertEquals(listOf("base open 0", "base render 0", "layer open 0", "layer close page", "base close page"), calls)
  }

  @Test
  fun `the page's own failure is reported`() {
    val renderer = AnnotatedRenderer(Renderer("base", renderFails = true)) { layer(pages = listOf(0)) }
    assertThrows(IllegalStateException::class.java) { renderer.render(page = 0) }
  }

  @Test
  fun `a closed layer opens no renderer`() {
    val layer = layer(pages = listOf(0)).also { it.close() }
    AnnotatedRenderer(Renderer("base")) { layer }.render(page = 0)
    assertEquals(listOf("base open 0", "base render 0", "base close page"), calls)
  }

  @Test
  fun `a document's layer is written once, and closed with the document`() {
    val descriptor = Descriptor()
    var writes = 0
    val cache = AnnotationLayerCache { _, _ ->
      writes++
      AnnotationLayer(descriptor, listOf(0))
    }
    assertEquals(null, cache.current)
    assertEquals(cache.get(3), cache.get(3))
    assertEquals(1, writes)
    cache.close()
    assertEquals(null, cache.current)
    assertEquals(true, descriptor.isClosed)
  }

  @Test
  fun `a layer that cannot be written is none, and is not tried again`() {
    var writes = 0
    val cache = AnnotationLayerCache { _, _ ->
      writes++
      throw java.io.IOException("No space left on device")
    }
    repeat(2) { assertEquals(null, cache.get(3)) }
    assertEquals(1, writes)
  }

  @Test
  fun `a layer finished after the document closed is closed`() {
    val descriptor = Descriptor()
    lateinit var cache: AnnotationLayerCache
    cache = AnnotationLayerCache { _, isCancelled ->
      cache.close()
      assertEquals(true, isCancelled())
      AnnotationLayer(descriptor, listOf(0))
    }
    assertEquals(null, cache.get(3))
    assertEquals(true, descriptor.isClosed)
  }

  private class Descriptor : ParcelFileDescriptor(null as ParcelFileDescriptor?) {
    var isClosed = false

    override fun dup(): ParcelFileDescriptor = this

    override fun close() {
      isClosed = true
    }
  }

  /** On the JVM `Bitmap.createBitmap` returns null; the fake pages never read it. */
  private fun bitmap(): Bitmap {
    val unsafe = Class.forName("sun.misc.Unsafe").getDeclaredField("theUnsafe").apply { isAccessible = true }.get(null)
    return unsafe.javaClass.getMethod("allocateInstance", Class::class.java).invoke(unsafe, Bitmap::class.java) as Bitmap
  }

  private inner class Renderer(
    private val name: String,
    private val pageWidth: Int = 612,
    private val renderFails: Boolean = false,
  ) : DocumentRenderer {
    override val pageCount = 5
    override val canFillForm = false

    override fun openPage(index: Int): DocumentPage {
      calls += "$name open $index"
      return Page(index)
    }

    override fun writeUnprotected(destination: ParcelFileDescriptor) = Unit

    override fun writeProtected(destination: ParcelFileDescriptor) = Unit

    override fun close() {
      calls += "$name close"
    }

    private inner class Page(private val index: Int) : DocumentPage {
      override val width = pageWidth
      override val height = 792

      override fun renderForDisplay(target: Bitmap, clip: Rect?, matrix: Matrix) {
        if (renderFails) throw IllegalStateException("Rendering")
        calls += "$name render $index"
      }

      override fun readLinks() = emptyList<PageLink>()

      override fun searchText(query: String): List<List<PageRect>>? = null

      override fun readText(): String? = null

      override fun selectText(query: TextSelectionQuery): PageTextSelection? = null

      override fun formWidgets() = emptyList<FormWidget>()

      override fun applyFormEdit(edit: FormEdit) = Unit

      override fun close() {
        calls += "$name close page"
      }
    }
  }
}
