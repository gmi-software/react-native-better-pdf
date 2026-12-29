package com.margelo.nitro.betterpdf

import android.graphics.pdf.PdfRenderer
import android.os.ParcelFileDescriptor
import androidx.annotation.Keep
import com.facebook.proguard.annotations.DoNotStrip

/** `PdfRenderer(input)` in two steps, for [DetachableOpen]; registered in `JNI_OnLoad`. */
@Keep
@DoNotStrip
internal object NativePdfRenderer {
  /** An instance no constructor has run on. */
  @JvmStatic external fun allocate(): PdfRenderer

  /** Runs the constructor on [renderer]; throws what it throws. */
  @JvmStatic external fun construct(renderer: PdfRenderer, input: ParcelFileDescriptor)
}
