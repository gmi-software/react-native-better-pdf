package com.margelo.nitro.betterpdf.outline.security

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Test

class CryptoPrimitivesTest {
  private fun hex(text: String) = text.chunked(2).map { it.toInt(16).toByte() }.toByteArray()

  @Test
  fun `RC4 test vectors`() {
    assertArrayEquals(hex("bbf316e8d940af0ad3"), Rc4.apply("Key".toByteArray(), "Plaintext".toByteArray()))
    assertArrayEquals(hex("1021bf0420"), Rc4.apply("Wiki".toByteArray(), "pedia".toByteArray()))
    assertArrayEquals(hex("45a01f645fc35b383552544b9bf5"), Rc4.apply("Secret".toByteArray(), "Attack at dawn".toByteArray()))
  }

  @Test
  fun `RC4 in blocks equals RC4 at once`() {
    val data = ByteArray(10_000) { (it * 7).toByte() }
    val cipher = Rc4(hex("0102030405"))
    val blocks = data.copyOf()
    var at = 0
    for (size in listOf(1, 15, 4096, 333)) {
      cipher.process(blocks, at, size)
      at += size
    }
    cipher.process(blocks, at, data.size - at)
    assertArrayEquals(Rc4.apply(hex("0102030405"), data), blocks)
  }

  @Test
  fun `AES data shorter than its IV, cut or padded wrongly, decrypts leniently`() {
    val key = ByteArray(16) { it.toByte() }
    assertEquals(0, Aes.decrypt(key, ByteArray(10)).size)
    assertEquals(0, Aes.decrypt(key, ByteArray(16)).size)
    val iv = ByteArray(16) { 9 }
    val plain = "sixteen bytes!!!".toByteArray() + ByteArray(16) { 16 }
    val stored = iv + Aes.encryptBlocks(key, iv, plain)
    assertArrayEquals("sixteen bytes!!!".toByteArray(), Aes.decrypt(key, stored))
    // A partial last block is dropped; the padding of what is left is kept when it is not valid.
    assertArrayEquals("sixteen bytes!!!".toByteArray(), Aes.decrypt(key, stored.copyOf(stored.size - 16) + ByteArray(3)))
    val unpadded = iv + Aes.encryptBlocks(key, iv, "sixteen bytes!!!".toByteArray())
    assertArrayEquals("sixteen bytes!!!".toByteArray(), Aes.decrypt(key, unpadded))
  }

  @Test
  fun `SASLprep maps spaces, drops invisible characters and normalizes NFKC`() {
    assertEquals("Pässwörd file", SaslPrep.prepare("Pa\u0308sswo\u0308rd\u00a0\ufb01le"))
    assertEquals("ab", SaslPrep.prepare("a\u00ad\u200bb\ufeff"))
    assertEquals("a b c", SaslPrep.prepare("a\u3000b\u2003c"))
    assertEquals("IV", SaslPrep.prepare("\u2163"))
    assertEquals("plain ascii", SaslPrep.prepare("plain ascii"))
  }
}
