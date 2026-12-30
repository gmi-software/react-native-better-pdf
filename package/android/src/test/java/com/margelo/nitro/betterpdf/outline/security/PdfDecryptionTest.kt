package com.margelo.nitro.betterpdf.outline.security

import com.margelo.nitro.betterpdf.outline.ByteArraySource
import com.margelo.nitro.betterpdf.outline.EncryptedPdfException
import com.margelo.nitro.betterpdf.outline.PdfCrossReferences
import com.margelo.nitro.betterpdf.outline.PdfDocumentReader
import com.margelo.nitro.betterpdf.outline.PdfInfoReader
import com.margelo.nitro.betterpdf.outline.PdfOutlineReader
import com.margelo.nitro.betterpdf.outline.security.EncryptedFixtures.OWNER
import com.margelo.nitro.betterpdf.outline.security.EncryptedFixtures.PROTECTED
import com.margelo.nitro.betterpdf.outline.security.EncryptedFixtures.USER
import com.margelo.nitro.betterpdf.outline.security.EncryptedFixtures.bytes
import com.margelo.nitro.betterpdf.outline.security.EncryptedFixtures.contents
import com.margelo.nitro.betterpdf.outline.security.EncryptedFixtures.plainContents
import com.margelo.nitro.betterpdf.outline.security.EncryptedFixtures.reader
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Documents encrypted by qpdf (EncryptedFixtures) read as their
 * unprotected original: outline, metadata, links, form fields, page sizes,
 * page content and XMP metadata.
 */
class PdfDecryptionTest {
  @Test
  fun `the plain document has what the comparisons need`() {
    val (outline, info, links, fields) = plainContents
    assertEquals(2, (outline as List<*>).size)
    assertEquals("Geheim — Übersicht", (info as com.margelo.nitro.betterpdf.outline.PdfInfo).title)
    assertEquals(1, (links as Map<*, *>).size)
    assertEquals(1, (fields as List<*>).size)
    assertTrue((plainContents[5] as String).contains("Hello, encrypted page one"))
    assertTrue((plainContents[6] as String).contains("Geheim"))
  }

  @Test
  fun `every variant reads as the original with the user password`() {
    for (name in PROTECTED) assertEquals(name, plainContents, contents { reader(name, USER) })
  }

  @Test
  fun `every variant reads as the original with the owner password`() {
    for (name in PROTECTED) assertEquals(name, plainContents, contents { reader(name, OWNER) })
  }

  @Test
  fun `a document protected by an owner password only reads without one`() {
    for (name in listOf("r4-owner-only", "r6-owner-only")) {
      assertEquals(name, plainContents, contents { reader(name, null) })
      assertEquals(name, plainContents, contents { reader(name, OWNER) })
      // As viewers do: a password that is neither opens what needs none.
      assertEquals(name, plainContents, contents { reader(name, "wrong") })
      // And a reader given no decryption opens it the same way.
      assertEquals(name, plainContents, contents { PdfDocumentReader(ByteArraySource(EncryptedFixtures.bytes(name))) })
    }
  }

  @Test
  fun `no password is password-required`() {
    for (name in PROTECTED) {
      assertThrows(name, EncryptedPdfException.PasswordRequired::class.java) { reader(name, null) }
      assertThrows(name, EncryptedPdfException.PasswordRequired::class.java) { reader(name, "") }
      assertThrows(name, EncryptedPdfException.PasswordRequired::class.java) {
        PdfDocumentReader(ByteArraySource(EncryptedFixtures.bytes(name)))
      }
    }
  }

  @Test
  fun `a wrong password is invalid-password`() {
    for (name in PROTECTED) {
      for (wrong in listOf("user-pas", "user-pass ", "USER-PASS", "owner-pass-")) {
        assertThrows("$name $wrong", EncryptedPdfException.InvalidPassword::class.java) { reader(name, wrong) }
      }
    }
  }

  @Test
  fun `revision 2 compares 32 bytes of the user password and revision 3 the first 16`() {
    // Beyond 32 bytes a password is cut: "user-pass" padded is the same.
    assertEquals(plainContents, contents { reader("r3-rc4-128", USER) })
    assertThrows(EncryptedPdfException.InvalidPassword::class.java) { reader("r2-rc4-40", USER + "x") }
  }

  @Test
  fun `revision 6 passwords are SASLprep-normalized`() {
    // Stored as "Pässwörd file", which SASLprep leaves as it is.
    assertEquals(plainContents, contents { reader("r6-saslprep", "P\u00e4ssw\u00f6rd file") })
    // A ligature, decomposed umlauts and a no-break space: NFKC and the space mapping.
    assertEquals(plainContents, contents { reader("r6-saslprep", "Pa\u0308sswo\u0308rd\u00a0\ufb01le") })
    // A soft hyphen is mapped to nothing.
    assertEquals(plainContents, contents { reader("r6-saslprep", "P\u00e4ss\u00adw\u00f6rd file") })
    assertEquals(plainContents, contents { reader("r6-saslprep", "\u00d6wner") })
    assertThrows(EncryptedPdfException.InvalidPassword::class.java) { reader("r6-saslprep", "P\u00c4SSW\u00d6RD FILE") }
  }

  @Test
  fun `revision 6 passwords stored without SASLprep open as typed`() {
    // qpdf kept the ligature, which SASLprep would make "fi".
    assertEquals(plainContents, contents { reader("r6-unicode", "P\u00e4ssw\u00f6rd \ufb01le") })
    assertThrows(EncryptedPdfException.InvalidPassword::class.java) { reader("r6-unicode", "P\u00e4ssw\u00f6rd file") }
  }

  @Test
  fun `revision 4 passwords outside ASCII`() {
    assertEquals(plainContents, contents { reader("r4-latin1", "P\u00e4ssw\u00f6rd") })
    assertEquals(plainContents, contents { reader("r4-latin1", "\u00d6wner") })
    assertThrows(EncryptedPdfException.InvalidPassword::class.java) { reader("r4-latin1", "Passwort") }
  }

  @Test
  fun `a reader shares the decryption, the key found once`() {
    val bytes = EncryptedFixtures.bytes("r6-aes-256")
    val source = ByteArraySource(bytes)
    val crossReferences = PdfCrossReferences.read(source)
    val cache = DecryptionCache(USER)
    val decryption = cache.get(source, crossReferences)
    assertTrue(decryption === cache.get(source, crossReferences))
    assertEquals(
      plainContents[0],
      PdfOutlineReader(PdfDocumentReader(source, crossReferences, decryption)).read(),
    )
    val wrong = DecryptionCache("wrong")
    assertThrows(EncryptedPdfException.InvalidPassword::class.java) { wrong.get(source, crossReferences) }
    assertThrows(EncryptedPdfException.InvalidPassword::class.java) { wrong.get(source, crossReferences) }
  }

  @Test
  fun `only a user password that is not empty needs one`() {
    fun needsUserPassword(name: String): Boolean {
      val source = ByteArraySource(bytes(name))
      return PdfDecryption.needsUserPassword(source, PdfCrossReferences.read(source))
    }
    for (name in PROTECTED) assertTrue(name, needsUserPassword(name))
    for (name in listOf("r4-owner-only", "r6-owner-only", "plain")) assertFalse(name, needsUserPassword(name))
  }

  @Test
  fun `the information dictionary of the older fixtures, encrypted by generate-fixtures`() {
    val bytes = javaClass.getResourceAsStream("/outline/metadata-encrypted.pdf")!!.use { it.readBytes() }
    assertEquals("Raport kwartalny — żółć", PdfInfoReader(reader(bytes, "secret")).read().title)
  }
}
