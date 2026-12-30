package com.margelo.nitro.betterpdf.outline.security

import com.margelo.nitro.betterpdf.outline.ByteArraySource
import com.margelo.nitro.betterpdf.outline.EncryptedPdfException
import com.margelo.nitro.betterpdf.outline.PdfInfoReader
import com.margelo.nitro.betterpdf.outline.PdfObject
import com.margelo.nitro.betterpdf.outline.PdfParser
import com.margelo.nitro.betterpdf.outline.security.EncryptedFixtures.USER
import com.margelo.nitro.betterpdf.outline.security.EncryptedFixtures.bytes
import com.margelo.nitro.betterpdf.outline.security.EncryptedFixtures.contents
import com.margelo.nitro.betterpdf.outline.security.EncryptedFixtures.plainContents
import com.margelo.nitro.betterpdf.outline.security.EncryptedFixtures.reader
import com.margelo.nitro.betterpdf.outline.security.TestEncryption.Companion.hex
import java.util.Locale
import java.util.zip.Deflater
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Test

/** What the qpdf fixtures do not cover: entries as other producers write them, and damaged files. */
class EncryptionDetailsTest {
  private fun String.field(pattern: String): String = Regex(pattern).find(this)!!.groupValues[1]

  private fun hexBytes(text: String) = text.chunked(2).map { it.toInt(16).toByte() }.toByteArray()

  /** r3-rc4-128's encryption entries, and its file key as the tests' own code finds it. */
  private val r3 = bytes("r3-rc4-128").toString(Charsets.ISO_8859_1)
  private val r3Owner = hexBytes(r3.field("/O <([0-9a-f]+)>"))
  private val r3Permissions = r3.field("/P (-?[0-9]+) /R").toInt()
  private val r3Id = hexBytes(r3.field("/ID \\[<([0-9a-f]+)>"))
  private val r3Key = TestEncryption.fileKey(USER, r3Owner, r3Permissions, r3Id)

  @Test
  fun `the tests' own encryption agrees with qpdf`() {
    val info = r3.substring(r3.indexOf("2 0 obj"))
    val title = hexBytes(info.field("/Title <([0-9a-f]+)>"))
    val key = TestEncryption.md5(r3Key, byteArrayOf(2, 0, 0, 0, 0))
    // qpdf wrote it in PDFDocEncoding: "—" is 0x84.
    val decrypted = TestEncryption.rc4(key, title)
    assertEquals("Geheim \u0084 \u00dcbersicht", decrypted.toString(Charsets.ISO_8859_1))
  }

  @Test
  fun `objects of a generation other than 0 have their own key`() {
    val key = TestEncryption.md5(r3Key, byteArrayOf(20, 0, 0, 3, 1))
    val title = TestEncryption.rc4(key, "Generation 259".toByteArray())
    val updated = incrementalUpdate(
      bytes("r3-rc4-128"),
      listOf(20 to "20 259 obj\n<< /Title <${title.hex()}> >>\nendobj"),
      "/Size 21 /Root 1 0 R /Info 20 259 R /Encrypt 15 0 R /ID [<${r3Id.hex()}> <${r3Id.hex()}>]",
    )
    assertEquals("Generation 259", PdfInfoReader(reader(updated, USER)).read().title)
  }

  @Test
  fun `permissions written unsigned`() {
    val original = bytes("r3-no-print").toString(Charsets.ISO_8859_1)
    val start = original.indexOf("<< /Filter /Standard")
    val dictionary = original.substring(start, original.indexOf(">>", start) + 2)
    assertEquals("-3080", dictionary.field("/P (-?[0-9]+)"))
    val compact = dictionary.replace("<< ", "<<").replace(" /", "/").replace(" >>", ">>")
      .replace("/P -3080", "/P ${(1L shl 32) - 3080}")
    val padded = compact.dropLast(2).padEnd(dictionary.length - 2) + ">>"
    assertEquals(dictionary.length, padded.length)
    val unsigned = original.replace(dictionary, padded).toByteArray(Charsets.ISO_8859_1)
    assertEquals(plainContents, contents { reader(unsigned, USER) })
  }

  @Test
  fun `a stream's own crypt filter, Identity, is not decrypted`() {
    val deflater = Deflater()
    deflater.setInput("deflated in the clear".toByteArray())
    deflater.finish()
    val deflated = ByteArray(256).let { it.copyOf(deflater.deflate(it)) }
    deflater.end()
    val id = bytes("r4-aes-128").toString(Charsets.ISO_8859_1).field("/ID \\[<([0-9a-f]+)>")
    val updated = incrementalUpdate(
      bytes("r4-aes-128"),
      listOf(
        30 to "30 0 obj\n<< /Length 12 /Filter /Crypt /DecodeParms << /Name /Identity >> >>\nstream\nin the clear\nendstream\nendobj",
        31 to "31 0 obj\n<< /Length ${deflated.size} /Filter [/Crypt /FlateDecode] /DecodeParms [<< /Name /Identity >> null] >>\nstream\n" +
          deflated.toString(Charsets.ISO_8859_1) + "\nendstream\nendobj",
        32 to "32 0 obj\n<< /Length 12 /Filter /Crypt /DecodeParms << /Name /Undefined >> >>\nstream\nin the clear\nendstream\nendobj",
      ),
      "/Size 33 /Root 1 0 R /Info 2 0 R /Encrypt 15 0 R /ID [<$id> <$id>]",
    )
    val document = reader(updated, USER)
    fun data(number: Int) = document.streamData(document.resolve(PdfObject.Reference(number, 0)) as PdfObject.Stream)
    assertEquals("in the clear", data(30).toString(Charsets.ISO_8859_1))
    assertEquals("deflated in the clear", data(31).toString(Charsets.ISO_8859_1))
    assertThrows(EncryptedPdfException.Unsupported::class.java) { data(32) }
    // The document's own streams are still decrypted.
    assertEquals(plainContents, contents { reader(updated, USER) })
  }

  @Test
  fun `a signature's contents are not decrypted, with or without its type`() {
    val key = TestEncryption.md5(r3Key, byteArrayOf(20, 0, 0, 0, 0))
    fun encrypted(text: String) = TestEncryption.rc4(key, text.toByteArray()).hex()
    val updated = incrementalUpdate(
      bytes("r3-rc4-128"),
      listOf(
        20 to "20 0 obj\n[<< /ByteRange [0 1 2 3] /Filter /Adobe.PPKLite /Contents <c1ea4> /Name <${encrypted("Signer")}> >> " +
          "<< /Type /Sig /Contents <c1ea4> >> << /Type /Annot /Contents <${encrypted("A note")}> >>]\nendobj",
      ),
      "/Size 21 /Root 1 0 R /Encrypt 15 0 R /ID [<${r3Id.hex()}> <${r3Id.hex()}>]",
    )
    val (untyped, typed, note) = (reader(updated, USER).resolve(PdfObject.Reference(20, 0)) as PdfObject.Array).items.map { it as PdfObject.Dictionary }
    fun text(dictionary: PdfObject.Dictionary, key: String) = (dictionary[key] as PdfObject.Str).bytes.toString(Charsets.ISO_8859_1)
    assertEquals("c1ea40", (untyped["Contents"] as PdfObject.Str).bytes.hex())
    assertEquals("c1ea40", (typed["Contents"] as PdfObject.Str).bytes.hex())
    assertEquals("Signer", text(untyped, "Name"))
    assertEquals("A note", text(note, "Contents"))
  }

  @Test
  fun `embedded files have their own crypt filter`() {
    val original = bytes("r4-aes-128").toString(Charsets.ISO_8859_1)
    val id = original.field("/ID \\[<([0-9a-f]+)>")
    val encryption = original.substring(original.indexOf("15 0 obj") + "15 0 obj".length).substringBefore("endobj").trim()
    // A filter not known leaves the file as it is stored, and the document opens.
    for (filter in listOf("Identity", "Missing")) {
      val updated = incrementalUpdate(
        bytes("r4-aes-128"),
        listOf(
          30 to "30 0 obj\n<< /Type /EmbeddedFile /Length 12 >>\nstream\nin the clear\nendstream\nendobj",
          31 to "31 0 obj\n${encryption.dropLast(2)} /EFF /$filter >>\nendobj",
        ),
        "/Size 32 /Root 1 0 R /Info 2 0 R /Encrypt 31 0 R /ID [<$id> <$id>]",
      )
      val document = reader(updated, USER)
      val file = document.resolve(PdfObject.Reference(30, 0)) as PdfObject.Stream
      assertEquals(filter, "in the clear", document.streamData(file).toString(Charsets.ISO_8859_1))
      assertEquals(filter, plainContents, contents { reader(updated, USER) })
    }
  }

  @Test
  fun `data not encrypted counts once against what a read may hold`() {
    val id = bytes("r4-aes-128").toString(Charsets.ISO_8859_1).field("/ID \\[<([0-9a-f]+)>")
    val length = 20 shl 20
    val updated = incrementalUpdate(
      bytes("r4-aes-128"),
      listOf(30 to "30 0 obj\n<< /Length $length /Filter /Crypt >>\nstream\n${" ".repeat(length)}\nendstream\nendobj"),
      "/Size 31 /Root 1 0 R /Info 2 0 R /Encrypt 15 0 R /ID [<$id> <$id>]",
    )
    val document = reader(updated, USER)
    assertEquals(length, document.streamData(document.resolve(PdfObject.Reference(30, 0)) as PdfObject.Stream).size)
  }

  @Test
  fun `damaged cross-references are rebuilt, and the document decrypted`() {
    val text = bytes("r6-aes-256").toString(Charsets.ISO_8859_1)
    val damaged = text.substring(0, text.lastIndexOf("startxref")) + "startxref\n7\n%%EOF\n"
    assertEquals(plainContents, contents { reader(damaged.toByteArray(Charsets.ISO_8859_1), USER) })
  }

  /** The rebuild cannot read encrypted object streams; their objects are listed once there is a key. */
  @Test
  fun `damaged cross-references with encrypted object streams are rebuilt too`() {
    for (name in listOf("r6-aes-256-object-streams", "r4-rc4-128-cleartext-metadata-object-streams")) {
      val text = bytes(name).toString(Charsets.ISO_8859_1)
      val damaged = text.substring(0, text.lastIndexOf("startxref")) + "startxref\n7\n%%EOF\n"
      assertEquals(name, plainContents, contents { reader(damaged.toByteArray(Charsets.ISO_8859_1), USER) })
    }
  }

  @Test
  fun `a rebuild takes an object's newest version from encrypted object streams`() {
    fun objectStream(number: Int, title: String): Pair<Int, String> {
      val object20 = "<< /Title ($title) >>"
      val key = TestEncryption.md5(r3Key, byteArrayOf(number.toByte(), 0, 0, 0, 0))
      val data = TestEncryption.rc4(key, "20 0 $object20".toByteArray()).toString(Charsets.ISO_8859_1)
      return number to "$number 0 obj\n<< /Type /ObjStm /N 1 /First 5 /Length ${data.length} >>\nstream\n$data\nendstream\nendobj"
    }
    val trailer = "/Size 42 /Root 1 0 R /Info 20 0 R /Encrypt 15 0 R /ID [<${r3Id.hex()}> <${r3Id.hex()}>]"
    val old = incrementalUpdate(bytes("r3-rc4-128"), listOf(objectStream(40, "Old")), trailer)
    val updated = incrementalUpdate(old, listOf(objectStream(41, "New")), trailer).toString(Charsets.ISO_8859_1)
    val damaged = updated.substring(0, updated.lastIndexOf("startxref")) + "startxref\n7\n%%EOF\n"
    assertEquals("New", PdfInfoReader(reader(damaged.toByteArray(Charsets.ISO_8859_1), USER)).read().title)
  }

  /** As after a line ending conversion: a table that parses, with offsets that lead nowhere. */
  @Test
  fun `a readable cross-reference table with wrong offsets is rebuilt`() {
    val text = bytes("r6-aes-256").toString(Charsets.ISO_8859_1)
    val shifted = Regex("(\\d{10}) (\\d{5}) n").replace(text) { "%010d %s n".format(Locale.ROOT, it.groupValues[1].toLong() + 3, it.groupValues[2]) }
    assertEquals(text.length, shifted.length)
    assertEquals(plainContents, contents { reader(shifted.toByteArray(Charsets.ISO_8859_1), USER) })
  }

  // region Encryption dictionaries

  private fun parse(dictionary: String, trailer: String = "<< /ID [<00112233445566778899aabbccddeeff>] >>"): EncryptionDictionary {
    fun read(text: String) = PdfParser(ByteArraySource(text.toByteArray(Charsets.ISO_8859_1)), 0).readObject() as PdfObject.Dictionary
    return EncryptionDictionary.parse(read(dictionary), read(trailer)) { it }
  }

  private val hash32 = "<${"ab".repeat(32)}>"
  private val hash48 = "<${"ab".repeat(48)}>"

  @Test
  fun `handlers and parameters not implemented are unsupported`() {
    val unsupported = listOf(
      "<< /Filter /Adobe.PubSec /V 4 /R 4 >>",
      "<< /V 2 /R 3 /O $hash32 /U $hash32 /P -4 >>",
      "<< /Filter /Standard /V 3 /R 3 /O $hash32 /U $hash32 /P -4 >>",
      "<< /Filter /Standard /V 2 /R 7 /O $hash32 /U $hash32 /P -4 >>",
      "<< /Filter /Standard /V 2 /O $hash32 /U $hash32 /P -4 >>",
      "<< /Filter /Standard /V 5 /R 4 /O $hash48 /U $hash48 /OE $hash32 /UE $hash32 /P -4 >>",
      "<< /Filter /Standard /V 2 /R 3 /O <abcd> /U $hash32 /P -4 >>",
      "<< /Filter /Standard /V 2 /R 3 /O $hash32 /U <> /P -4 >>",
      "<< /Filter /Standard /V 5 /R 6 /O $hash48 /U $hash48 /UE $hash32 /P -4 >>",
      "<< /Filter /Standard /V 5 /R 6 /O $hash32 /U $hash48 /OE $hash32 /UE $hash32 /P -4 >>",
      "<< /Filter /Standard /V 4 /R 4 /CF << /StdCF << /CFM /Bogus >> >> /StmF /StdCF /O $hash32 /U $hash32 /P -4 >>",
      "<< /Filter /Standard /V 4 /R 4 /StmF /Missing /O $hash32 /U $hash32 /P -4 >>",
      "<< /Filter /Standard /V 4 /R 4 /CF << /StdCF << /CFM /AESV3 >> >> /StmF /StdCF /O $hash32 /U $hash32 /P -4 >>",
      "<< /Filter /Standard /V 5 /R 6 /CF << /StdCF << /CFM /AESV2 >> >> /StmF /StdCF /O $hash48 /U $hash48 /OE $hash32 /UE $hash32 /P -4 >>",
    )
    for (dictionary in unsupported) {
      assertThrows(dictionary, EncryptedPdfException.Unsupported::class.java) { parse(dictionary) }
    }
  }

  @Test
  fun `entries PDFium does not need are not required`() {
    assertEquals(-1, parse("<< /Filter /Standard /V 2 /R 3 /O $hash32 /U $hash32 >>").permissions)
    val unused = parse(
      "<< /Filter /Standard /V 4 /R 4 /CF << /StdCF << /CFM /AESV2 >> /Other << /CFM /Bogus >> >> /StmF /StdCF /StrF /StdCF " +
        "/O $hash32 /U $hash32 /P -4 >>",
    )
    assertEquals(CryptMethod.AES_128, unused.streams)
  }

  @Test
  fun `key lengths out of range fall back to the defaults`() {
    fun keyLength(entries: String) = parse("<< /Filter /Standard /O $hash32 /U $hash32 /P -4 $entries >>").keyLength
    assertEquals(5, keyLength("/V 1 /R 2 /Length 128"))
    assertEquals(16, keyLength("/V 2 /R 3 /Length 128"))
    assertEquals(5, keyLength("/V 2 /R 3"))
    assertEquals(5, keyLength("/V 2 /R 3 /Length -8"))
    assertEquals(5, keyLength("/V 2 /R 3 /Length 1e12"))
    assertEquals(5, keyLength("/V 2 /R 3 /Length 129"))
    assertEquals(10, keyLength("/V 4 /R 4 /CF << /StdCF << /CFM /V2 /Length 10 >> >> /StmF /StdCF /StrF /StdCF"))
    assertEquals(10, keyLength("/V 4 /R 4 /CF << /StdCF << /CFM /V2 /Length 80 >> >> /StmF /StdCF /StrF /StdCF"))
    // Version 4: the crypt filter's own length goes first.
    assertEquals(16, keyLength("/V 4 /R 4 /Length 40 /CF << /StdCF << /CFM /V2 /Length 16 >> >> /StmF /StdCF /StrF /StdCF"))
    assertEquals(10, keyLength("/V 4 /R 4 /Length 80 /CF << /StdCF << /CFM /V2 >> >> /StmF /StdCF /StrF /StdCF"))
    assertEquals(16, keyLength("/V 4 /R 4 /CF << /StdCF << /CFM /V2 /Length 999 >> >> /StmF /StdCF /StrF /StdCF"))
    assertEquals(16, keyLength("/V 4 /R 4 /CF << /StdCF << /CFM /AESV2 /Length 5 >> >> /StmF /StdCF /StrF /StdCF"))
  }

  @Test
  fun `entries longer than their hash are cut, and a missing ID is empty`() {
    val parameters = parse("<< /Filter /Standard /V 2 /R 3 /O <${"ab".repeat(40)}> /U <${"cd".repeat(127)}> /P 4294967292 >>", "<< >>")
    assertEquals(32, parameters.owner.size)
    assertEquals(32, parameters.user.size)
    assertEquals(-4, parameters.permissions)
    assertArrayEquals(ByteArray(0), parameters.documentId)
    assertThrows(EncryptedPdfException.PasswordRequired::class.java) { StandardSecurityHandler.fileKey(parameters, null) }
    assertThrows(EncryptedPdfException.InvalidPassword::class.java) { StandardSecurityHandler.fileKey(parameters, "x".repeat(10_000)) }
  }

  @Test
  fun `long revision 6 passwords are cut at 127 bytes`() {
    val parameters = parse("<< /Filter /Standard /V 5 /R 6 /O $hash48 /U $hash48 /OE $hash32 /UE $hash32 /P -4 >>")
    assertThrows(EncryptedPdfException.InvalidPassword::class.java) { StandardSecurityHandler.fileKey(parameters, "ü".repeat(100_000)) }
  }

  // endregion
}
