package com.margelo.nitro.betterpdf

import com.margelo.nitro.betterpdf.outline.EncryptedPdfException
import com.margelo.nitro.betterpdf.outline.PdfFormatException
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertSame
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.IOException
import java.io.InterruptedIOException

class UnlockedCopyTest {
  @Test
  fun `the handler's verdicts are the codes the platform reports where it takes passwords`() {
    val cases = mapOf(
      EncryptedPdfException.PasswordRequired() to PdfErrorCode.PASSWORD_REQUIRED,
      EncryptedPdfException.InvalidPassword() to PdfErrorCode.INVALID_PASSWORD,
      EncryptedPdfException.Unsupported("certificates") to PdfErrorCode.UNSUPPORTED_PDF,
      PdfFormatException("Damaged") to PdfErrorCode.INVALID_PDF,
    )
    for ((error, code) in cases) {
      assertEquals(error.toString(), code, (UnlockedCopy.failureOf(error) as PdfFailure).code)
    }
  }

  @Test
  fun `a full disk is no verdict on the document`() {
    val full = IOException("No space left on device")
    assertSame(full, UnlockedCopy.failureOf(full))
  }

  @Test
  fun `encryption the parser does not implement is the renderer's to judge, where its failure is harmless`() {
    val unsupported = { throw EncryptedPdfException.Unsupported("certificates") }
    assertFalse(UnlockedCopy.needsCopy(rendererFailsSafely = true, unsupported))
    val failure = assertThrows(PdfFailure::class.java) { UnlockedCopy.needsCopy(rendererFailsSafely = false, unsupported) }
    assertEquals(PdfErrorCode.UNSUPPORTED_PDF, failure.code)
  }

  @Test
  fun `a cancelled copy ends the open as closed`() {
    assertTrue(UnlockedCopy.failureOf(InterruptedIOException("The copy was cancelled")) is InterruptedException)
  }
}
