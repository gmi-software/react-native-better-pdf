package com.margelo.nitro.betterpdf

import android.os.ParcelFileDescriptor
import java.io.FileOutputStream
import java.io.IOException
import java.io.InputStream
import java.io.OutputStream
import kotlin.concurrent.thread

/**
 * Passes what [write] writes on to this descriptor, and throws when that
 * fails. The platform's renderers only log a failed write, such as on a full
 * disk, and leave a damaged file; so they write into a pipe instead.
 * Blocking. Does not close this descriptor.
 */
internal fun ParcelFileDescriptor.writeChecked(write: (ParcelFileDescriptor) -> Unit) {
  val (source, sink) = ParcelFileDescriptor.createPipe()
  var failure: IOException? = null
  val copying = thread(name = "BetterPdf-write") {
    failure = ParcelFileDescriptor.AutoCloseInputStream(source).use { it.copyToEnd(FileOutputStream(fileDescriptor)) }
  }
  try {
    sink.use(write)
  } finally {
    copying.join()
  }
  failure?.let { throw it }
}

/** Copies the stream to [output] and returns what failed. Reads on after a failed write, so that the stream's writer never blocks. */
internal fun InputStream.copyToEnd(output: OutputStream): IOException? {
  var failure: IOException? = null
  val buffer = ByteArray(BUFFER_BYTES)
  try {
    while (true) {
      val count = read(buffer)
      if (count < 0) return failure
      if (failure != null) continue
      try {
        output.write(buffer, 0, count)
      } catch (error: IOException) {
        failure = error
      }
    }
  } catch (error: IOException) {
    return failure ?: error
  }
}

private const val BUFFER_BYTES = 64 * 1024
