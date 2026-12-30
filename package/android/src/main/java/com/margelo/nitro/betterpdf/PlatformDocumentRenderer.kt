package com.margelo.nitro.betterpdf

import android.graphics.pdf.LoadParams
import android.graphics.pdf.PdfRenderer
import android.os.Build
import android.os.ParcelFileDescriptor

/** [DocumentRenderer] over the platform `PdfRenderer` (passwords from API 35). */
internal class PlatformDocumentRenderer private constructor(private val renderer: PdfRenderer) : DocumentRenderer {
  override val pageCount: Int get() = renderer.pageCount

  override fun openPage(index: Int): DocumentPage =
    PlatformDocumentPage(StickyOpenFailure.platform.openPage { renderer.openPage(index) })

  override fun writeUnprotected(destination: ParcelFileDescriptor) {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.VANILLA_ICE_CREAM) {
      throw UnsupportedOperationException("Writing a document requires Android 15")
    }
    destination.writeChecked { renderer.write(it, true) }
  }

  override val canFillForm: Boolean
    get() = Build.VERSION.SDK_INT >= Build.VERSION_CODES.VANILLA_ICE_CREAM &&
      renderer.pdfFormType != PdfRenderer.PDF_FORM_TYPE_NONE

  override fun writeProtected(destination: ParcelFileDescriptor) {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.VANILLA_ICE_CREAM) {
      throw UnsupportedOperationException("Writing a document requires Android 15")
    }
    destination.writeChecked { renderer.write(it, false) }
  }

  override fun close() = StickyOpenFailure.platform.close(renderer)

  companion object {
    fun open(descriptor: ParcelFileDescriptor, password: String?): PlatformDocumentRenderer {
      val renderer = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.VANILLA_ICE_CREAM && !password.isNullOrEmpty()) {
        PdfRenderer(descriptor, LoadParams.Builder().setPassword(password).build())
      } else if (DetachableOpen.isNeeded(Build.VERSION.SDK_INT)) {
        // One at a time: under RendererLock on Android 7, StickyOpenFailure's on 8.
        StickyOpenFailure.platform.open(descriptor::hasPdfHeader) {
          DetachableOpen.platform.open { NativePdfRenderer.construct(it, descriptor) }
        }
      } else {
        PdfRenderer(descriptor)
      }
      return PlatformDocumentRenderer(renderer)
    }
  }
}
