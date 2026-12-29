package com.margelo.nitro.betterpdf.outline.security

import com.margelo.nitro.betterpdf.outline.PdfByteSource
import com.margelo.nitro.betterpdf.outline.PdfCrossReferences
import com.margelo.nitro.betterpdf.outline.PdfDocumentReader
import com.margelo.nitro.betterpdf.outline.PdfFormatException
import com.margelo.nitro.betterpdf.outline.PdfObject
import com.margelo.nitro.betterpdf.outline.ScanBudget
import com.margelo.nitro.betterpdf.outline.StoredObject
import com.margelo.nitro.betterpdf.outline.XrefEntry
import com.margelo.nitro.betterpdf.outline.writeTo
import java.io.BufferedOutputStream
import java.io.ByteArrayOutputStream
import java.io.InterruptedIOException
import java.io.OutputStream
import java.util.Locale
import java.util.zip.DeflaterOutputStream
import javax.crypto.Cipher

/**
 * Writes an encrypted document without its encryption, for renderers that
 * cannot open it (`PdfRenderer` before Android 15): every object in the
 * file again, its strings decrypted, and its stream data decrypted block
 * by block with the filters kept, so a file of hundreds of megabytes is
 * never held in memory. Objects in object streams stay there (the stream
 * is decrypted whole); a new cross-reference table — a stream when there
 * are object streams — and trailer without `/Encrypt` follow. Objects the
 * parser cannot read are left out, as they are of every read.
 */
object DecryptedCopy {
  private const val BLOCK_BYTES = 64 * 1024
  private const val OFFSET_BYTES = 8
  /** An object stream can have more than 65,536 objects. */
  private const val INDEX_BYTES = 4

  /**
   * @param isCancelled checked between objects and blocks; the write then
   *   ends with [InterruptedIOException].
   * @throws PdfFormatException when [source] cannot be read.
   * @throws java.io.IOException when [target] cannot be written.
   */
  fun write(
    source: PdfByteSource,
    crossReferences: PdfCrossReferences,
    decryption: PdfDecryption,
    target: OutputStream,
    isCancelled: () -> Boolean = { false },
  ) {
    val reader = PdfDocumentReader(source, crossReferences, ScanBudget(source.size), decryption)
    val out = CountingOutputStream(BufferedOutputStream(target, BLOCK_BYTES))
    fun text(value: String) = out.write(value.toByteArray(Charsets.ISO_8859_1))

    val entries = crossReferences.entries
    val rows = Rows(entries.sortedNumbers())
    val usesObjectStreams = rows.numbers.any { entries[it] is XrefEntry.Compressed }
    text("%PDF-${version(source, usesObjectStreams)}\n%\u00e2\u00e3\u00cf\u00d3\n")

    rows.numbers.forEachIndexed { row, number ->
      if (isCancelled()) throw InterruptedIOException("The copy was cancelled")
      when (val entry = entries[number]) {
        is XrefEntry.Compressed -> rows.set(row, Rows.COMPRESSED, entry.streamNumber.toLong(), entry.index)
        is XrefEntry.InFile -> reader.releasing {
          val stored = reader.readStored(number) ?: return@releasing
          if (!isCopied(stored, decryption)) return@releasing
          rows.set(row, Rows.IN_FILE, out.count, stored.header.generation)
          text("$number ${stored.header.generation} obj\n")
          when (val value = stored.value) {
            is PdfObject.Stream -> writeStream(source, reader, decryption, stored, value, out, isCancelled)
            else -> value.writeTo(out)
          }
          text("\nendobj\n")
        }
        null -> Unit
      }
    }

    val trailer = crossReferences.trailer.entries.filterKeys { it in TRAILER_KEYS }
    val size = rows.highestNumber.toLong() + 1
    // The cross-reference stream takes the next number.
    if (size >= Int.MAX_VALUE) throw PdfFormatException("An object number is too large")
    if (usesObjectStreams) {
      writeCrossReferenceStream(rows, size.toInt(), trailer, out)
    } else {
      val start = out.count
      text("xref\n0 1\n0000000000 65535 f \n")
      rows.forEachRun { run ->
        text("${rows.numbers[run.first]} ${run.last - run.first + 1}\n")
        for (row in run) text("%010d %05d n \n".format(Locale.ROOT, rows.field2[row], rows.field3[row]))
      }
      text("trailer\n")
      PdfObject.Dictionary(trailer + ("Size" to PdfObject.Number(size.toDouble()))).writeTo(out)
      text("\nstartxref\n$start\n%%EOF\n")
    }
    out.flush()
  }

  /**
   * The new cross-references' rows, one for each of [numbers], in order,
   * in arrays: a file can have a million objects. Only objects copied are
   * written, in runs of consecutive numbers: the file picks its numbers,
   * and a row for each one up to the highest could fill the storage.
   */
  private class Rows(val numbers: IntArray) {
    /** 0 for an object left out. */
    val types = ByteArray(numbers.size)
    /** [IN_FILE]: its offset; [COMPRESSED]: its object stream. */
    val field2 = LongArray(numbers.size)
    /** [IN_FILE]: its generation; [COMPRESSED]: its index in the stream. */
    val field3 = IntArray(numbers.size)
    var highestNumber = 0
      private set

    /** Object 0 is always free. */
    fun set(row: Int, type: Int, field2: Long, field3: Int) {
      if (numbers[row] == 0) return
      types[row] = type.toByte()
      this.field2[row] = field2
      this.field3[row] = field3
      highestNumber = numbers[row]
    }

    inline fun forEachRun(block: (rows: IntRange) -> Unit) {
      var row = 0
      while (row < numbers.size) {
        val first = row++
        if (types[first].toInt() == 0) continue
        while (row < numbers.size && types[row].toInt() != 0 && numbers[row] == numbers[row - 1] + 1) row++
        block(first until row)
      }
    }

    companion object {
      const val IN_FILE = 1
      const val COMPRESSED = 2
    }
  }

  /** Not the encryption dictionary, cross-reference streams, or a linearization dictionary, whose offsets no longer hold. */
  private fun isCopied(stored: StoredObject, decryption: PdfDecryption): Boolean {
    if (stored.header.number == decryption.encryptionObject && !stored.encrypted) return false
    val dictionary = when (val value = stored.value) {
      is PdfObject.Stream -> value.dictionary
      is PdfObject.Dictionary -> value
      else -> return true
    }
    return dictionary["Type"] != CROSS_REFERENCE && dictionary["Linearized"] == null
  }

  private fun writeStream(
    source: PdfByteSource,
    reader: PdfDocumentReader,
    decryption: PdfDecryption,
    stored: StoredObject,
    stream: PdfObject.Stream,
    out: OutputStream,
    isCancelled: () -> Boolean,
  ) {
    val method = if (stored.encrypted) decryption.streamMethod(stream.dictionary, reader::resolve) else CryptMethod.IDENTITY
    val key = decryption.objectKey(method, stored.header.number, stored.header.generation)
    val length = decryptedLength(source, stream, method, key)
    val dictionary = withoutCryptFilter(stream.dictionary, reader).entries + ("Length" to PdfObject.Number(length.toDouble()))
    PdfObject.Dictionary(dictionary).writeTo(out)
    out.write("\nstream\n".toByteArray(Charsets.ISO_8859_1))
    copyData(source, stream, method, key, length, out, isCancelled)
    out.write("\nendstream".toByteArray(Charsets.ISO_8859_1))
  }

  /** The data's length once decrypted: AES's IV and padding come off; the last block tells the padding. */
  private fun decryptedLength(source: PdfByteSource, stream: PdfObject.Stream, method: CryptMethod, key: ByteArray): Long {
    if (method != CryptMethod.AES_128 && method != CryptMethod.AES_256) return stream.dataLength.toLong()
    val blocks = (stream.dataLength - Aes.BLOCK).coerceAtLeast(0) / Aes.BLOCK * Aes.BLOCK
    if (blocks == 0) return 0
    val lastTwo = source.read(stream.dataOffset + blocks - Aes.BLOCK, 2 * Aes.BLOCK)
    if (lastTwo.size < 2 * Aes.BLOCK) throw PdfFormatException("Stream data ends early")
    val last = Aes.cbc(Cipher.DECRYPT_MODE, key, lastTwo.copyOf(Aes.BLOCK)).doFinal(lastTwo, Aes.BLOCK, Aes.BLOCK)
    return (blocks - Aes.padding(last, Aes.BLOCK)).toLong()
  }

  private fun copyData(
    source: PdfByteSource,
    stream: PdfObject.Stream,
    method: CryptMethod,
    key: ByteArray,
    length: Long,
    out: OutputStream,
    isCancelled: () -> Boolean,
  ) {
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
  private fun withoutCryptFilter(dictionary: PdfObject.Dictionary, reader: PdfDocumentReader): PdfObject.Dictionary {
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

  /** Written as object [number], the highest one plus one. */
  private fun writeCrossReferenceStream(rows: Rows, number: Int, trailer: Map<String, PdfObject>, out: CountingOutputStream) {
    val start = out.count
    val data = ByteArrayOutputStream()
    DeflaterOutputStream(data).use { deflated ->
      fun row(type: Int, field2: Long, field3: Int) {
        deflated.write(type)
        for (shift in (OFFSET_BYTES - 1) downTo 0) deflated.write((field2 shr (8 * shift)).toInt())
        for (shift in (INDEX_BYTES - 1) downTo 0) deflated.write(field3 shr (8 * shift))
      }
      row(0, 0, 0xffff)
      rows.forEachRun { run -> for (row in run) row(rows.types[row].toInt(), rows.field2[row], rows.field3[row]) }
      row(Rows.IN_FILE, start, 0)
    }
    val dictionary = trailer + mapOf(
      "Type" to CROSS_REFERENCE,
      "Size" to PdfObject.Number(number + 1.0),
      "W" to PdfObject.Array(listOf(1, OFFSET_BYTES, INDEX_BYTES).map { PdfObject.Number(it.toDouble()) }),
      "Filter" to PdfObject.Name("FlateDecode"),
      "Length" to PdfObject.Number(data.size().toDouble()),
    )
    fun text(value: String) = out.write(value.toByteArray(Charsets.ISO_8859_1))
    text("$number 0 obj\n<</Index [0 1")
    rows.forEachRun { run -> text(" ${rows.numbers[run.first]} ${run.last - run.first + 1}") }
    text(" $number 1]")
    for ((key, value) in dictionary) {
      PdfObject.Name(key).writeTo(out)
      text(" ")
      value.writeTo(out)
    }
    text(">>\nstream\n")
    data.writeTo(out)
    text("\nendstream\nendobj\nstartxref\n$start\n%%EOF\n")
  }

  /** The source's version, at least 1.5 with object streams. */
  private fun version(source: PdfByteSource, usesObjectStreams: Boolean): String {
    val head = source.read(0, 1024).toString(Charsets.ISO_8859_1)
    val declared = Regex("%PDF-(\\d)\\.(\\d)").find(head)?.let { it.groupValues[1].toInt() to it.groupValues[2].toInt() } ?: (1 to 7)
    val version = if (usesObjectStreams && declared.first == 1 && declared.second < 5) 1 to 5 else declared
    return "${version.first}.${version.second}"
  }

  private val CROSS_REFERENCE = PdfObject.Name("XRef")
  private val CRYPT = PdfObject.Name("Crypt")
  private val TRAILER_KEYS = setOf("Root", "Info", "ID")
}
