package com.margelo.nitro.betterpdf

import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.io.IOException
import java.io.InputStream
import java.io.OutputStream
import kotlin.random.Random
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Test

class InputStreamCopyToEndTest {
  private val bytes = Random(1).nextBytes(300_000)

  @Test
  fun `copies everything`() {
    val output = ByteArrayOutputStream()
    assertNull(ByteArrayInputStream(bytes).copyToEnd(output))
    assertArrayEquals(bytes, output.toByteArray())
  }

  @Test
  fun `returns the first failed write, writes no more, and still reads to the end`() {
    val input = ByteArrayInputStream(bytes)
    var writes = 0
    val full = IOException("write failed: ENOSPC (No space left on device)")
    val output = object : OutputStream() {
      override fun write(byte: Int) = error("not used")

      override fun write(buffer: ByteArray, offset: Int, length: Int) {
        if (++writes == 2) throw full
      }
    }
    assertSame(full, input.copyToEnd(output))
    assertEquals(2, writes)
    assertEquals(0, input.available())
  }

  @Test
  fun `returns a failed read`() {
    val broken = IOException("read failed")
    val input = object : InputStream() {
      override fun read(): Int = throw broken

      override fun read(buffer: ByteArray, offset: Int, length: Int): Int = throw broken
    }
    assertSame(broken, input.copyToEnd(ByteArrayOutputStream()))
  }
}
