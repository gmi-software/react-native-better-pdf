package com.margelo.nitro.betterpdf

import android.os.Build
import java.io.IOException

/**
 * What a document that fails to open does on Android 8.0 and 8.1 (fixed in 9):
 * `PdfRenderer` checks PDFium's last error after most calls, and nothing
 * resets it after a failed open. From then on no document or page opens in
 * this process, and closing throws halfway, which the finalizer must not
 * repeat. So a file without a PDF header never reaches the renderer, and
 * after a failure nothing is opened or closed any more. A failure of the
 * app's own `PdfRenderer` shows only when one of ours fails.
 */
internal class StickyOpenFailure(private val isEnabled: Boolean) {
  private var hasFailed = false

  // Referenced, so that no finalizer closes them.
  private val kept = mutableListOf<AutoCloseable>()

  val keptCount: Int get() = kept.size

  fun <T> open(hasPdfHeader: () -> Boolean, factory: () -> T): T {
    if (!isEnabled) return factory()
    if (!hasPdfHeader()) throw IOException("The file has no PDF header")
    return synchronized(this) { unlessFailed(factory) }
  }

  fun <T> openPage(factory: () -> T): T = if (isEnabled) synchronized(this) { unlessFailed(factory) } else factory()

  /** Closes a renderer or a page of one, unless a failure made that unsafe. */
  fun close(target: AutoCloseable) {
    if (!isEnabled) return target.close()
    synchronized(this) {
      try {
        unlessFailed(target::close)
      } catch (error: IllegalStateException) {
        // Closed already, or a page of it is still open.
        throw error
      } catch (error: Exception) {
        // Another PdfRenderer in the app may have failed.
        kept += target
      }
    }
  }

  private fun <T> unlessFailed(call: () -> T): T {
    if (hasFailed) {
      throw PdfFailure(
        PdfErrorCode.UNSUPPORTED_PDF,
        "Android 8 opens no more PDFs after one it could not open, until the app restarts",
      )
    }
    try {
      return call()
    } catch (error: Exception) {
      // Those two are the platform's own checks, or a page that does not
      // load: neither changes PDFium's last error.
      hasFailed = error !is IllegalArgumentException && error !is IllegalStateException
      throw error
    }
  }

  companion object {
    fun isNeeded(sdk: Int): Boolean = sdk in Build.VERSION_CODES.O until Build.VERSION_CODES.P

    val platform = StickyOpenFailure(isNeeded(Build.VERSION.SDK_INT))
  }
}
