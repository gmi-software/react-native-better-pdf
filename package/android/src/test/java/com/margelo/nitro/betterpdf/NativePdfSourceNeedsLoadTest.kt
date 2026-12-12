package com.margelo.nitro.betterpdf

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class NativePdfSourceNeedsLoadTest {
  private fun source(
    uri: String = "https://x.test/a.pdf",
    headers: Map<String, String>? = null,
    cache: PdfCacheMode? = null,
    maxAgeMs: Double? = null,
    cacheKey: String? = null,
    password: String? = null,
  ) = NativePdfSource(uri, base64 = null, headers, cache, maxAgeMs, cacheKey, password)

  private val oldToken = source(headers = mapOf("Authorization" to "old"), cacheKey = "doc")
  private val newToken = source(headers = mapOf("Authorization" to "new"), cacheKey = "doc")

  @Test
  fun `a new token under the same cacheKey loads after a failed load`() {
    assertTrue(arrayOf(newToken).needsLoad(arrayOf(oldToken), lastLoadFailed = true))
  }

  @Test
  fun `a new token under the same cacheKey does not reload a loaded document`() {
    assertFalse(arrayOf(newToken).needsLoad(arrayOf(oldToken), lastLoadFailed = false))
  }

  @Test
  fun `an equal source does not load again after a failed load`() {
    assertFalse(arrayOf(oldToken.copy()).needsLoad(arrayOf(oldToken), lastLoadFailed = true))
    assertFalse(arrayOf(source(password = "")).needsLoad(arrayOf(source()), lastLoadFailed = true))
  }

  @Test
  fun `any changed field loads again after a failed load`() {
    val base = source(cacheKey = "doc")
    for (changed in listOf(
      base.copy(uri = "https://x.test/a.pdf?sig=2"),
      base.copy(headers = mapOf("A" to "1")),
      base.copy(cache = PdfCacheMode.PERSISTENT),
      base.copy(maxAgeMs = 0.0),
    )) {
      assertTrue("$changed", arrayOf(changed).needsLoad(arrayOf(base), lastLoadFailed = true))
      assertFalse("$changed", arrayOf(changed).needsLoad(arrayOf(base), lastLoadFailed = false))
    }
  }

  @Test
  fun `one changed source of several loads the set again after a failed load`() {
    val other = source(uri = "https://x.test/b.pdf")
    assertTrue(arrayOf(other, newToken).needsLoad(arrayOf(other, oldToken), lastLoadFailed = true))
    assertFalse(arrayOf(other, newToken).needsLoad(arrayOf(other, oldToken), lastLoadFailed = false))
  }

  @Test
  fun `another document loads whether or not the last load failed`() {
    for (failed in listOf(true, false)) {
      assertTrue(arrayOf(source(cacheKey = "other")).needsLoad(arrayOf(oldToken), failed))
      assertTrue(arrayOf(oldToken).needsLoad(null, failed))
      assertFalse(null.needsLoad(null, failed))
    }
  }
}
