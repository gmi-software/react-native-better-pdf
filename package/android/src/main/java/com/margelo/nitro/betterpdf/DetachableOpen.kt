package com.margelo.nitro.betterpdf

import android.os.Build
import java.lang.reflect.Field

/**
 * Opens a `PdfRenderer` before Android 9, where the finalizer of one that
 * failed to open must find nothing to close. The constructor runs on an
 * instance that is [allocate]d first, so that there is one to detach after a
 * failure. [closesItself]: whether a constructor that fails with an open
 * document has closed it (Android 8), or leaves that to the finalizer.
 */
internal class DetachableOpen<R : Any>(private val closesItself: Boolean, private val allocate: () -> R) {
  /** Only without the platform's fields: referenced, they are not finalized. */
  private val kept = mutableListOf<R>()

  val keptCount: Int get() = kept.size

  /** One call at a time. */
  fun open(construct: (R) -> Unit): R {
    val renderer = allocate()
    val document = renderer.field("mNativeDocument")
    val input = renderer.field("mInput")
    try {
      construct(renderer)
      return renderer
    } catch (error: Throwable) {
      if (document == null || input == null) {
        kept += renderer
      } else if (closesItself || document.getLong(renderer) == 0L) {
        // The finalizer closes a renderer that has its input.
        input.set(renderer, null)
      }
      throw error
    }
  }

  private fun R.field(name: String): Field? = try {
    javaClass.getDeclaredField(name).apply { isAccessible = true }
  } catch (missing: NoSuchFieldException) {
    null
  }

  companion object {
    fun isNeeded(sdk: Int): Boolean = sdk < Build.VERSION_CODES.P

    val platform = DetachableOpen(Build.VERSION.SDK_INT >= Build.VERSION_CODES.O, NativePdfRenderer::allocate)
  }
}
