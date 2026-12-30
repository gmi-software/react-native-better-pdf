package com.margelo.nitro.betterpdf.outline.security

import java.io.FilterOutputStream
import java.io.OutputStream

/** [out], buffered by the caller, counting the bytes written: the offsets of a cross-reference table. */
internal class CountingOutputStream(out: OutputStream) : FilterOutputStream(out) {
  var count = 0L
    private set

  override fun write(b: Int) {
    out.write(b)
    count++
  }

  override fun write(b: ByteArray, off: Int, len: Int) {
    out.write(b, off, len)
    count += len
  }
}
