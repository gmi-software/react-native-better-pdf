package com.margelo.nitro.betterpdf.outline.security

import com.margelo.nitro.betterpdf.outline.PdfByteSource
import com.margelo.nitro.betterpdf.outline.PdfDocumentReader
import com.margelo.nitro.betterpdf.outline.PdfFormatException
import com.margelo.nitro.betterpdf.outline.PdfObject
import com.margelo.nitro.betterpdf.outline.StoredObject
import com.margelo.nitro.betterpdf.outline.writeTo
import java.io.InterruptedIOException
import java.io.OutputStream
import javax.crypto.Cipher

/**
 * Writes [source]'s streams into another file: their data as stored,
 * filters kept, decrypted when the document is encrypted ([decryption]),
 * block by block, so a large image is never held in memory.
 */
internal class StreamCopy(
  private val source: PdfByteSource,
  private val reader: PdfDocumentReader,
  private val decryption: PdfDecryption?,
  private val isCancelled: () -> Boolean,
) {
  /**
   * Writes [stream], which is [stored], with its dictionary as [rewrite]
   * changes it and the length it has here.
   *
   * @throws PdfFormatException when its data ends early.
   * @throws InterruptedIOException when [isCancelled] ends the write.
   */
  fun write(
    stored: StoredObject,
    stream: PdfObject.Stream,
    out: OutputStream,
    rewrite: (PdfObject.Dictionary) -> PdfObject.Dictionary = { it },
  ) {
    val method = if (stored.encrypted && decryption != null) decryption.streamMethod(stream.dictionary, reader::resolve) else CryptMethod.IDENTITY
    val key = decryption?.objectKey(method, stored.header.number, stored.header.generation) ?: ByteArray(0)
    val length = decryptedLength(stream, method, key)
    val entries = rewrite(withoutCryptFilter(stream.dictionary)).entries + ("Length" to PdfObject.Number(length.toDouble()))
    PdfObject.Dictionary(entries).writeTo(out)
    out.write("\nstream\n".toByteArray(Charsets.ISO_8859_1))
    copyData(stream, method, key, length, out)
    out.write("\nendstream".toByteArray(Charsets.ISO_8859_1))
  }

  /** The data's length once decrypted: AES's IV and padding come off; the last block tells the padding. */
  private fun decryptedLength(stream: PdfObject.Stream, method: CryptMethod, key: ByteArray): Long {
    if (method != CryptMethod.AES_128 && method != CryptMethod.AES_256) return stream.dataLength.toLong()
    val blocks = (stream.dataLength - Aes.BLOCK).coerceAtLeast(0) / Aes.BLOCK * Aes.BLOCK
    if (blocks == 0) return 0
    val lastTwo = source.read(stream.dataOffset + blocks - Aes.BLOCK, 2 * Aes.BLOCK)
    if (lastTwo.size < 2 * Aes.BLOCK) throw PdfFormatException("Stream data ends early")
    val last = Aes.cbc(Cipher.DECRYPT_MODE, key, lastTwo.copyOf(Aes.BLOCK)).doFinal(lastTwo, Aes.BLOCK, Aes.BLOCK)
    return (blocks - Aes.padding(last, Aes.BLOCK)).toLong()
  }

  private fun copyData(stream: PdfObject.Stream, method: CryptMethod, key: ByteArray, length: Long, out: OutputStream) {
    val aes = method == CryptMethod.AES_128 || method == CryptMethod.AES_256
    var at = stream.dataOffset
    val end = if (aes) stream.dataOffset + Aes.BLOCK + (stream.dataLength - Aes.BLOCK).coerceAtLeast(0) / Aes.BLOCK * Aes.BLOCK else stream.dataOffset + length
    val rc4 = if (method == CryptMethod.RC4) Rc4(key) else null
    val cipher = if (aes && length > 0) {
      Aes.cbc(Cipher.DECRYPT_MODE, key, source.read(at, Aes.BLOCK)).also { at += Aes.BLOCK }
    } else {
      null
    }
    var remaining = length
    while (at < end && remaining > 0) {
      if (isCancelled()) throw InterruptedIOException("The copy was cancelled")
      val block = source.read(at, minOf(BLOCK_BYTES.toLong(), end - at).toInt())
      if (block.isEmpty()) throw PdfFormatException("Stream data ends early")
      at += block.size
      val plain = when {
        cipher != null -> cipher.update(block) ?: ByteArray(0)
        rc4 != null -> block.also { rc4.process(it) }
        else -> block
      }
      val count = minOf(plain.size.toLong(), remaining).toInt()
      out.write(plain, 0, count)
      remaining -= count
    }
    if (remaining > 0) throw PdfFormatException("Stream data ends early")
  }

  /** [dictionary] without a `/Crypt` filter: the copy is not encrypted. */
  private fun withoutCryptFilter(dictionary: PdfObject.Dictionary): PdfObject.Dictionary {
    val filters = reader.resolve(dictionary["Filter"])
    val entries = LinkedHashMap(dictionary.entries)
    entries.remove("Length")
    when {
      filters == CRYPT -> {
        entries.remove("Filter")
        entries.remove("DecodeParms")
      }
      filters is PdfObject.Array && filters.items.firstOrNull()?.let(reader::resolve) == CRYPT -> {
        entries["Filter"] = PdfObject.Array(filters.items.drop(1))
        (reader.resolve(dictionary["DecodeParms"]) as? PdfObject.Array)?.let { entries["DecodeParms"] = PdfObject.Array(it.items.drop(1)) }
      }
    }
    return PdfObject.Dictionary(entries)
  }

  companion object {
    const val BLOCK_BYTES = 64 * 1024
    private val CRYPT = PdfObject.Name("Crypt")
  }
}
