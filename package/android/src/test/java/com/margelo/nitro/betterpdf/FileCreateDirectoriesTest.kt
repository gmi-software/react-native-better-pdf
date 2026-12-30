package com.margelo.nitro.betterpdf

import java.io.File
import java.io.IOException
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class FileCreateDirectoriesTest {
  @get:Rule
  val folder = TemporaryFolder()

  @Test
  fun `creates every missing directory, also when they exist already`() {
    val directory = File(folder.root, "a/b/c")
    repeat(2) {
      directory.createDirectories()
      assertTrue(directory.isDirectory)
    }
  }

  @Test
  fun `throws where a file is in the way`() {
    val file = folder.newFile()
    assertThrows(IOException::class.java) { file.createDirectories() }
    assertThrows(IOException::class.java) { File(file, "a/b").createDirectories() }
  }
}
