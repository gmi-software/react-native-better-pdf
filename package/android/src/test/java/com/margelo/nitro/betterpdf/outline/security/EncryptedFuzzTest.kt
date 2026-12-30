package com.margelo.nitro.betterpdf.outline.security

import com.margelo.nitro.betterpdf.outline.PdfFormatException
import com.margelo.nitro.betterpdf.outline.READERS
import com.margelo.nitro.betterpdf.outline.security.EncryptedFixtures.USER
import org.junit.Assert.assertTrue
import org.junit.Test
import kotlin.random.Random

/**
 * Damaged encrypted documents, opened with their password: any corruption
 * — of the encryption dictionary, of encrypted strings and streams — ends
 * in a result or a [PdfFormatException], never another exception or a hang.
 */
class EncryptedFuzzTest {
  @Test
  fun `corrupted encrypted files fail cleanly`() {
    val seeds = listOf("r2-rc4-40", "r4-aes-128", "r4-rc4-128-cleartext-metadata-object-streams", "r6-aes-256", "r6-aes-256-object-streams")
      .map(EncryptedFixtures::bytes)
    val random = Random(20261217)
    var parsed = 0
    repeat(600) { iteration ->
      val bytes = seeds[iteration % seeds.size].copyOf()
      val mutated = when (iteration % 4) {
        0 -> bytes.also { repeat(1 + random.nextInt(40)) { _ -> it[random.nextInt(it.size)] = random.nextInt(256).toByte() } }
        1 -> bytes.copyOf(random.nextInt(bytes.size))
        // The encryption dictionary and the trailer's /ID: entries of other lengths and types.
        2 -> {
          val text = bytes.toString(Charsets.ISO_8859_1)
          val start = maxOf(text.lastIndexOf("/Filter /Standard"), 0)
          val at = start + random.nextInt(minOf(400, text.length - start))
          val replacement = listOf("<>", "<00>", "-1", "99999999999", "/Name", "[]", "<<>>", "null", "(x)", "0 0 R").random(random)
          (text.substring(0, at) + replacement + text.substring(minOf(text.length, at + replacement.length))).toByteArray(Charsets.ISO_8859_1)
        }
        else -> bytes.also {
          val start = random.nextInt(it.size)
          val tokens = "<<[(/ 0 R >>]".toByteArray()
          for (i in start until minOf(it.size, start + 64)) it[i] = tokens[random.nextInt(tokens.size)]
        }
      }
      for ((name, read) in READERS) {
        val started = System.nanoTime()
        try {
          read(EncryptedFixtures.reader(mutated, USER))
          parsed++
        } catch (expected: PdfFormatException) {
          // Fine.
        }
        val millis = (System.nanoTime() - started) / 1_000_000
        assertTrue("iteration $iteration, $name took $millis ms", millis < 2_000)
      }
    }
    assertTrue("parsed $parsed of ${600 * READERS.size}", parsed > 300)
  }
}
