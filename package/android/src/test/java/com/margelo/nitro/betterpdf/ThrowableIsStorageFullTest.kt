package com.margelo.nitro.betterpdf

import java.io.FileNotFoundException
import java.io.IOException
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class ThrowableIsStorageFullTest {
  @Test
  fun `the platform's and the native code's texts`() {
    assertTrue(IOException("write failed: ENOSPC (No space left on device)").isStorageFull())
    assertTrue(IOException("write failed: EDQUOT (Quota exceeded)").isStorageFull())
    assertTrue(FileNotFoundException("/cache/a.pdf: open failed: ENOSPC (No space left on device)").isStorageFull())
    assertTrue(IOException("Could not write the decoded document: No space left on device").isStorageFull())
    assertTrue(RuntimeException("failed", IOException("write failed: ENOSPC (No space left on device)")).isStorageFull())
  }

  @Test
  fun `other failures, also in a cycle of causes`() {
    assertFalse(IOException().isStorageFull())
    assertFalse(IOException("write failed: EIO (I/O error)").isStorageFull())
    val first = IOException("first")
    first.initCause(IOException("second", first))
    assertFalse(first.isStorageFull())
  }

  @Test
  fun `a failure's code and message say so`() {
    val full = PdfFailure.of(IOException("write failed: ENOSPC (No space left on device)"), PdfErrorCode.NETWORK_ERROR, "Downloading x failed", 2)
    assertEquals(PdfErrorCode.STORAGE_FULL, full.code)
    assertEquals("Downloading x failed: no space is left on the device", full.message)
    assertEquals("IOException: write failed: ENOSPC (No space left on device)", full.toPdfError().nativeDescription)
    assertEquals(2, full.sourceIndex)

    val offline = PdfFailure.of(IOException("reset"), PdfErrorCode.NETWORK_ERROR, "Downloading x failed")
    assertEquals(PdfErrorCode.NETWORK_ERROR, offline.code)
    assertEquals("Downloading x failed", offline.message)
  }
}
