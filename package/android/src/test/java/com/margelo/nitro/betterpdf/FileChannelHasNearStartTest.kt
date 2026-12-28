package com.margelo.nitro.betterpdf

import java.io.File
import java.io.RandomAccessFile
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class FileChannelHasNearStartTest {
  @get:Rule val folder = TemporaryFolder()

  @Test
  fun `a header is found up to the offset the renderer accepts`() {
    assertTrue(file(" ".repeat(1024) + "%PDF 1.4").hasRendererHeader())
    assertFalse(file(" ".repeat(1025) + "%PDF 1.4").hasRendererHeader())
    assertFalse(file("").hasRendererHeader())
    assertFalse(file("<html>").hasRendererHeader())
  }

  @Test
  fun `the position stays where it is`() {
    RandomAccessFile(file("%PDF-1.4"), "r").use {
      it.seek(3)
      assertTrue(it.channel.hasRendererHeader())
      assertEquals(3, it.filePointer)
    }
  }

  private fun File.hasRendererHeader() = inputStream().use { it.channel.hasRendererHeader() }

  private fun file(text: String): File = folder.newFile().apply { writeText(text) }
}
