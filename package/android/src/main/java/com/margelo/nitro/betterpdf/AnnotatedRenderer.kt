package com.margelo.nitro.betterpdf

import android.graphics.Bitmap
import android.graphics.Matrix
import android.graphics.Rect

/**
 * [base] with the annotations of its document drawn over its pages, from
 * the layer [annotations] returns once there is one. `PdfRenderer` draws
 * onto what a bitmap already shows, blend modes included. A layer that
 * cannot be drawn leaves the pages as [base] draws them.
 */
internal class AnnotatedRenderer(
  private val base: DocumentRenderer,
  private val annotations: () -> AnnotationLayer?,
) : DocumentRenderer by base {
  private var layerRenderer: DocumentRenderer? = null
  private var hasFailed = false

  override fun openPage(index: Int): DocumentPage = AnnotatedPage(index, base.openPage(index))

  override fun close() {
    try {
      closeLayer()
    } finally {
      base.close()
    }
  }

  private fun closeLayer() {
    val renderer = layerRenderer ?: return
    layerRenderer = null
    try {
      renderer.close()
    } catch (_: RuntimeException) {
    }
  }

  private inline fun <T> orNothing(block: () -> T?): T? =
    try {
      if (hasFailed) null else block()
    } catch (_: Exception) {
      hasFailed = true
      null
    }

  private inner class AnnotatedPage(private val index: Int, private val page: DocumentPage) : DocumentPage by page {
    private var layerPage: DocumentPage? = null

    override fun renderForDisplay(target: Bitmap, clip: Rect?, matrix: Matrix) {
      page.renderForDisplay(target, clip, matrix)
      orNothing { openLayerPage()?.renderForDisplay(target, clip, matrix) }
    }

    /** The layer's page, open until this one closes; null when it has none of the same size. */
    private fun openLayerPage(): DocumentPage? {
      layerPage?.let { return it }
      val layer = annotations() ?: return null
      val number = layer.layerPage(index) ?: return null
      val renderer = layerRenderer ?: layer.openRenderer()?.also { layerRenderer = it } ?: return null
      val opened = renderer.openPage(number)
      if (opened.width != page.width || opened.height != page.height) {
        opened.close()
        return null
      }
      layerPage = opened
      return opened
    }

    override fun close() {
      try {
        layerPage?.close()
      } catch (_: RuntimeException) {
      } finally {
        layerPage = null
        page.close()
      }
    }
  }
}
