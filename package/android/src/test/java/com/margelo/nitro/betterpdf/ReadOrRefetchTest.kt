package com.margelo.nitro.betterpdf

import android.os.ParcelFileDescriptor
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Test

class ReadOrRefetchTest {
  private val discarded = mutableListOf<String>()

  @Test
  fun `a new copy that Android 8 could not check after a damaged one is not kept`() {
    val stored = source("stored", isDownloaded = false)
    val fresh = source("fresh", isDownloaded = true)

    val failure = assertThrows(PdfFailure::class.java) {
      stored.readOrRefetch(reopen = { fresh }) {
        throw PdfFailure(if (it === stored) PdfErrorCode.INVALID_PDF else PdfErrorCode.UNSUPPORTED_PDF, "")
      }
    }
    assertEquals(PdfErrorCode.UNSUPPORTED_PDF, failure.code)
    assertEquals(listOf("stored", "fresh"), discarded)
  }

  @Test
  fun `a stored copy this device cannot open is kept`() {
    assertThrows(PdfFailure::class.java) {
      source("stored", isDownloaded = false).readOrRefetch(reopen = { error("downloaded again") }) {
        throw PdfFailure(PdfErrorCode.UNSUPPORTED_PDF, "")
      }
    }
    assertEquals(emptyList<String>(), discarded)
  }

  private fun source(name: String, isDownloaded: Boolean) = ResolvedSource(
    ParcelFileDescriptor(null),
    file = null,
    remote = RemoteCopy(isDownloaded, PdfCacheMode.SESSION) { discarded += name },
  )
}
