package com.margelo.nitro.betterpdf.outline.security

import com.margelo.nitro.betterpdf.outline.ByteArraySource
import com.margelo.nitro.betterpdf.outline.CountingSource
import com.margelo.nitro.betterpdf.outline.CrossReferenceCache
import com.margelo.nitro.betterpdf.outline.EncryptedPdfException
import com.margelo.nitro.betterpdf.outline.PdfByteSource
import com.margelo.nitro.betterpdf.outline.PdfFormatException
import com.margelo.nitro.betterpdf.outline.security.EncryptedFixtures.USER
import com.margelo.nitro.betterpdf.outline.security.EncryptedFixtures.bytes
import java.io.IOException
import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

/** What renderers that take no password get a decrypted copy of. */
class DecryptionCacheTest {
  private fun needsPassword(bytes: ByteArray, password: String?): Boolean =
    DecryptionCache(password).needsPassword(ByteArraySource(bytes), CrossReferenceCache())

  @Test
  fun `only a document with a user password needs one`() {
    assertFalse(needsPassword(bytes("plain"), null))
    assertFalse(needsPassword(bytes("r6-owner-only"), "anything"))
    assertTrue(needsPassword(bytes("r6-aes-256"), USER))
    assertThrows(EncryptedPdfException.PasswordRequired::class.java) { needsPassword(bytes("r6-aes-256"), null) }
    assertThrows(EncryptedPdfException.InvalidPassword::class.java) { needsPassword(bytes("r6-aes-256"), "wrong") }
  }

  /** Most documents are not encrypted: they must not wait for their object table to be read. */
  @Test
  fun `the newest trailer is enough for a document that is not encrypted`() {
    val rows = StringBuilder("xref\n0 50001\n0000000000 65535 f \n")
    repeat(50_000) { rows.append("0000000015 00000 n \n") }
    val header = "%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\n"
    fun document(trailer: String) = CountingSource("$header${rows}trailer\n<< $trailer >>\nstartxref\n${header.length}\n%%EOF\n".toByteArray())
    val plain = document("/Size 50001 /Root 1 0 R")
    assertFalse(DecryptionCache(null).needsPassword(plain, CrossReferenceCache()))
    assertTrue("${plain.bytesRead} bytes read", plain.bytesRead < 200_000)
    // Not judged by the shortcut.
    val encrypted = document("/Size 50001 /Root 1 0 R /Encrypt << /Filter /Certificates >>")
    assertThrows(EncryptedPdfException.Unsupported::class.java) { DecryptionCache(null).needsPassword(encrypted, CrossReferenceCache()) }
  }

  /** An error would end the app: the threads that open documents catch exceptions. */
  @Test
  fun `running out of stack with the right password is a format error`() {
    val encrypted = ByteArraySource(bytes("r6-aes-256"))
    val reads = CountingSource(bytes("r6-aes-256"))
    val crossReferences = CrossReferenceCache()
    assertTrue(DecryptionCache(USER).needsPassword(reads, crossReferences))
    // Fails on its last read, which is made with the password.
    var left = reads.reads - 1
    val failing = object : PdfByteSource {
      override val size = encrypted.size
      override fun read(position: Long, length: Int): ByteArray = if (left-- > 0) encrypted.read(position, length) else throw StackOverflowError()
    }
    assertThrows(PdfFormatException::class.java) { DecryptionCache(USER).needsPassword(failing, CrossReferenceCache()) }
  }

  @Test
  fun `the renderer decides about files the parser cannot read`() {
    assertFalse(needsPassword("not a PDF".toByteArray(), null))
    val lostDictionary = bytes("r6-aes-256").toString(Charsets.ISO_8859_1).replace("/Encrypt 15 0 R", "/Encrypt 99 0 R")
    assertFalse(needsPassword(lostDictionary.toByteArray(Charsets.ISO_8859_1), USER))
    for (error in listOf(IllegalStateException("Unexpected"), IOException("I/O error"), StackOverflowError())) {
      val failing = object : PdfByteSource {
        override val size = 1000L
        override fun read(offset: Long, length: Int): ByteArray = throw error
      }
      assertFalse(error.toString(), DecryptionCache(null).needsPassword(failing, CrossReferenceCache()))
    }
  }
}
