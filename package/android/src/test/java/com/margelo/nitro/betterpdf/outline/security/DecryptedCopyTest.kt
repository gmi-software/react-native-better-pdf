package com.margelo.nitro.betterpdf.outline.security

import com.margelo.nitro.betterpdf.outline.ByteArraySource
import com.margelo.nitro.betterpdf.outline.FileChannelByteSource
import com.margelo.nitro.betterpdf.outline.PdfCrossReferences
import com.margelo.nitro.betterpdf.outline.PdfDocumentReader
import com.margelo.nitro.betterpdf.outline.PdfObject
import com.margelo.nitro.betterpdf.outline.runInHeapOf
import com.margelo.nitro.betterpdf.outline.security.EncryptedFixtures.OWNER
import com.margelo.nitro.betterpdf.outline.security.EncryptedFixtures.PROTECTED
import com.margelo.nitro.betterpdf.outline.security.EncryptedFixtures.USER
import com.margelo.nitro.betterpdf.outline.security.EncryptedFixtures.bytes
import com.margelo.nitro.betterpdf.outline.security.EncryptedFixtures.contents
import com.margelo.nitro.betterpdf.outline.security.EncryptedFixtures.plainContents
import com.margelo.nitro.betterpdf.outline.security.EncryptedFixtures.reader
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.io.IOException
import java.io.InterruptedIOException
import java.io.OutputStream
import java.util.Locale
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

/** The decrypted copy `PdfRenderer` opens before Android 15: the same document, unencrypted. */
class DecryptedCopyTest {
  private fun copy(bytes: ByteArray, password: String?, target: OutputStream = ByteArrayOutputStream(), isCancelled: () -> Boolean = { false }): ByteArray {
    val source = ByteArraySource(bytes)
    val crossReferences = PdfCrossReferences.read(source)
    DecryptedCopy.write(source, crossReferences, checkNotNull(PdfDecryption.open(source, crossReferences, password)), target, isCancelled)
    return (target as? ByteArrayOutputStream)?.toByteArray() ?: ByteArray(0)
  }

  private fun plainReader(bytes: ByteArray): PdfDocumentReader {
    val source = ByteArraySource(bytes)
    val crossReferences = PdfCrossReferences.read(source)
    assertEquals(null, crossReferences.trailer["Encrypt"])
    return PdfDocumentReader(source, crossReferences)
  }

  @Test
  fun `every variant copies to the original, unencrypted`() {
    for (name in PROTECTED + listOf("r4-owner-only", "r6-owner-only", "r4-latin1")) {
      val password = if (name == "r4-latin1") "P\u00e4ssw\u00f6rd" else USER
      val copy = copy(bytes(name), password)
      assertFalse(name, copy.toString(Charsets.ISO_8859_1).contains("/Encrypt"))
      assertEquals(name, plainContents, contents { plainReader(copy) })
    }
  }

  @Test
  fun `the owner password copies the same`() {
    for (name in PROTECTED) assertEquals(name, plainContents, contents { plainReader(copy(bytes(name), OWNER)) })
  }

  @Test
  fun `copies are written with object streams when the original has them`() {
    val text = copy(bytes("r6-aes-256-object-streams"), USER).toString(Charsets.ISO_8859_1)
    assertEquals(true, text.startsWith("%PDF-1."))
    assertEquals(true, text.contains("/Type /XRef"))
    val classic = copy(bytes("r6-aes-256"), USER).toString(Charsets.ISO_8859_1)
    assertEquals(true, classic.contains("\nxref\n0 "))
  }

  @Test
  fun `the device's language does not change the copy`() {
    val expected = copy(bytes("r6-aes-256"), USER)
    val language = Locale.getDefault()
    try {
      Locale.setDefault(Locale.forLanguageTag("ar-EG-u-nu-arab"))
      assertArrayEquals(expected, copy(bytes("r6-aes-256"), USER))
    } finally {
      Locale.setDefault(language)
    }
  }

  @Test
  fun `streams longer than a block copy whole`() {
    for (name in listOf("r4-aes-128-large-stream", "r3-rc4-128-large-stream")) {
      val encrypted = reader(name, USER)
      fun noise(document: PdfDocumentReader): ByteArray {
        val catalog = document.resolve(document.trailer["Root"]) as PdfObject.Dictionary
        return document.streamData(document.resolve(catalog["Noise"]) as PdfObject.Stream)
      }
      val expected = noise(encrypted)
      assertEquals(name, 100_000, expected.size)
      assertArrayEquals(name, expected, noise(plainReader(copy(bytes(name), USER))))
    }
  }

  @Test
  fun `a stream's own crypt filter is dropped from the copy`() {
    val id = bytes("r4-aes-128").toString(Charsets.ISO_8859_1).let { Regex("/ID \\[<([0-9a-f]+)>").find(it)!!.groupValues[1] }
    val updated = incrementalUpdate(
      bytes("r4-aes-128"),
      listOf(30 to "30 0 obj\n<< /Length 12 /Filter [/Crypt] /DecodeParms [<< /Name /Identity >>] >>\nstream\nin the clear\nendstream\nendobj"),
      "/Size 31 /Root 1 0 R /Info 2 0 R /Encrypt 15 0 R /ID [<$id> <$id>]",
    )
    val copy = plainReader(copy(updated, USER))
    val stream = copy.resolve(PdfObject.Reference(30, 0)) as PdfObject.Stream
    assertEquals(PdfObject.Array(emptyList()), stream.dictionary["Filter"])
    assertEquals("in the clear", copy.streamData(stream).toString(Charsets.ISO_8859_1))
  }

  /** Numbers come from the file: a row for each up to the highest would fill the storage. */
  @Test
  fun `only objects there are take room in the cross-references`() {
    val id = Regex("/ID \\[<([0-9a-f]+)>")
    for ((name, encryption) in listOf("r4-aes-128" to 15, "r6-aes-256-object-streams" to null)) {
      val original = bytes(name).toString(Charsets.ISO_8859_1)
      val encrypt = encryption?.let { "$it 0 R" } ?: Regex("/Encrypt (\\d+ 0 R)").find(original)!!.groupValues[1]
      val root = Regex("/Root (\\d+ 0 R)").find(original)!!.groupValues[1]
      val info = Regex("/Info (\\d+ 0 R)").find(original)!!.groupValues[1]
      val hex = id.find(original)!!.groupValues[1]
      val updated = incrementalUpdate(
        bytes(name),
        listOf(5_000_000 to "5000000 0 obj\n<< /Far true >>\nendobj"),
        "/Size 5000001 /Root $root /Info $info /Encrypt $encrypt /ID [<$hex> <$hex>]",
      )
      val copy = copy(updated, USER)
      assertTrue("$name: ${copy.size}", copy.size < 2 * updated.size)
      assertEquals(name, plainContents, contents { plainReader(copy) })
      val far = plainReader(copy).resolve(PdfObject.Reference(5_000_000, 0)) as PdfObject.Dictionary
      assertEquals(PdfObject.Bool(true), far["Far"])
    }
  }

  @Test
  fun `objects far into a large object stream keep their index`() {
    val count = 70_000
    val header = (0 until count).joinToString(" ") { "${1000 + it} ${it * 6}" } + " "
    val data = header + (0 until count).joinToString("") { "%05d ".format(Locale.ROOT, it) }
    val id = Regex("/ID \\[<([0-9a-f]+)>").find(bytes("r4-aes-128").toString(Charsets.ISO_8859_1))!!.groupValues[1]
    val updated = incrementalUpdate(
      bytes("r4-aes-128"),
      listOf(
        40 to "40 0 obj\n<< /Type /ObjStm /N $count /First ${header.length} /Length ${data.length} /Filter /Crypt /DecodeParms << /Name /Identity >> >>\n" +
          "stream\n$data\nendstream\nendobj",
      ),
      "/Size 80000 /Root 1 0 R /Info 2 0 R /Encrypt 15 0 R /ID [<$id> <$id>]",
    ).toString(Charsets.ISO_8859_1)
    // A rebuild lists the stream's objects.
    val damaged = updated.substring(0, updated.lastIndexOf("startxref")) + "startxref\n7\n%%EOF\n"
    val copy = plainReader(copy(damaged.toByteArray(Charsets.ISO_8859_1), USER))
    for (index in listOf(0, 65_535, 65_536, count - 1)) {
      assertEquals(PdfObject.Number(index.toDouble()), copy.resolve(PdfObject.Reference(1000 + index, 0)))
    }
  }

  @Test
  fun `a cancelled copy ends`() {
    var checks = 0
    assertThrows(InterruptedIOException::class.java) { copy(bytes("r6-aes-256"), USER) { ++checks > 3 } }
  }

  @Test
  fun `a target that cannot be written fails with its IOException`() {
    val full = object : OutputStream() {
      override fun write(b: Int) = throw IOException("No space left on device")
    }
    assertThrows(IOException::class.java) { copy(bytes("r4-aes-128-large-stream"), USER, full) }
  }

  /** A stream of 80 MB copies in a heap of 24 MB: the data is never held whole. */
  @Test
  fun `large files copy in a small heap`() {
    val security = TestEncryption(userPassword = "u", ownerPassword = "o")
    val file = File.createTempFile("large", ".pdf")
    val target = File.createTempFile("large-copy", ".pdf")
    try {
      val streamBytes = 80 shl 20
      FileOutputStream(file).buffered().use { out ->
        var offset = 0L
        val offsets = LongArray(6)
        fun write(text: String) {
          val bytes = text.toByteArray(Charsets.ISO_8859_1)
          out.write(bytes)
          offset += bytes.size
        }
        write("%PDF-1.7\n")
        fun obj(number: Int, body: String) {
          offsets[number] = offset
          write("$number 0 obj\n$body\nendobj\n")
        }
        obj(1, "<< /Type /Catalog /Pages 2 0 R >>")
        obj(2, "<< /Type /Pages /Kids [3 0 R] /Count 1 >>")
        obj(3, "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 300] /Contents 4 0 R >>")
        offsets[4] = offset
        write("4 0 obj\n<< /Length $streamBytes >>\nstream\n")
        val cipher = Rc4(security.objectKey(4, 0))
        val block = ByteArray(1 shl 16)
        repeat(streamBytes / block.size) {
          block.fill('%'.code.toByte())
          cipher.process(block)
          out.write(block)
        }
        offset += streamBytes
        write("\nendstream\nendobj\n")
        obj(5, security.dictionary)
        val xref = offset
        write("xref\n0 6\n0000000000 65535 f \n")
        for (number in 1..5) write("%010d 00000 n \n".format(Locale.ROOT, offsets[number]))
        write("trailer\n<< /Size 6 /Root 1 0 R /Encrypt 5 0 R ${security.trailerId} >>\nstartxref\n$xref\n%%EOF\n")
      }
      assertEquals(listOf("copied"), runInHeapOf(24, "copy", file.path, "u", target.path))
      FileInputStream(target).channel.use { channel ->
        val source = FileChannelByteSource(channel)
        val copy = PdfDocumentReader(source, PdfCrossReferences.read(source))
        val content = copy.resolve(PdfObject.Reference(4, 0)) as PdfObject.Stream
        assertEquals(streamBytes, content.dataLength)
        assertArrayEquals(ByteArray(1024) { '%'.code.toByte() }, source.read(content.dataOffset + streamBytes - 1024, 1024))
      }
    } finally {
      file.delete()
      target.delete()
    }
  }
}
