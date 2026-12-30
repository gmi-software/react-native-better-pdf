package com.margelo.nitro.betterpdf

import android.content.Context
import android.graphics.Bitmap
import com.margelo.nitro.betterpdf.PdfMethodException.Code
import java.io.File
import java.io.FilterOutputStream
import java.io.IOException
import java.io.OutputStream
import java.util.UUID
import kotlin.math.roundToInt

/**
 * Writes this bitmap as a uniquely named PNG or JPEG ([quality] 0–1) into
 * `cacheDir/BetterPdf/renders` and returns the file. Blocking.
 */
internal fun Bitmap.writeToCache(context: Context, format: PdfImageFormat, quality: Double): File {
  val directory = File(context.cacheDir, "BetterPdf/renders").apply { createDirectories() }
  val extension = if (format == PdfImageFormat.JPEG) "jpg" else "png"
  val file = File(directory, "${UUID.randomUUID()}.$extension")
  val compressFormat = if (format == PdfImageFormat.JPEG) Bitmap.CompressFormat.JPEG else Bitmap.CompressFormat.PNG
  try {
    val output = FailureKeepingStream(file.outputStream())
    val written = output.use { compress(compressFormat, (quality * 100).roundToInt(), it) }
    output.failure?.let { throw it }
    if (!written) throw PdfMethodException(Code.IO_ERROR, "The page image could not be encoded")
  } catch (error: Exception) {
    file.delete()
    throw error
  }
  return file
}

/** Keeps the exception of a failed write: [Bitmap.compress] only returns false. */
private class FailureKeepingStream(output: OutputStream) : FilterOutputStream(output) {
  var failure: IOException? = null
    private set

  override fun write(buffer: ByteArray, offset: Int, length: Int) {
    try {
      out.write(buffer, offset, length)
    } catch (error: IOException) {
      failure = error
      throw error
    }
  }
}
