package com.margelo.nitro.betterpdf

import android.os.ParcelFileDescriptor
import com.margelo.nitro.betterpdf.outline.annotation.AnnotationLayerWriter

/**
 * What a document's annotations show, as a PDF drawn over its pages
 * ([AnnotationLayerWriter]) where the renderer draws none
 * ([DocumentRenderer.drawsAnnotations]). Closed with the document;
 * renderers opened before keep a descriptor of their own.
 */
internal class AnnotationLayer(
  private val descriptor: ParcelFileDescriptor,
  pages: List<Int>,
  private val open: (ParcelFileDescriptor) -> DocumentRenderer = { DocumentRenderer.open(it, password = null) },
) : AutoCloseable {
  /** The layer's page to draw over each of the document's pages that has annotations. */
  private val layerPages: Map<Int, Int> = pages.withIndex().associate { (layerPage, page) -> page to layerPage }
  private var isClosed = false

  /** The document's pages that have annotations. */
  val pages: Set<Int> get() = layerPages.keys

  fun layerPage(page: Int): Int? = layerPages[page]

  /** A renderer of the layer; null once closed. */
  fun openRenderer(): DocumentRenderer? {
    val duplicate = synchronized(this) { if (isClosed) null else descriptor.dup() } ?: return null
    return open(duplicate)
  }

  override fun close() = synchronized(this) {
    isClosed = true
    descriptor.closeQuietly()
  }
}
