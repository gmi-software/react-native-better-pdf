package com.margelo.nitro.betterpdf.outline

import com.margelo.nitro.betterpdf.outline.security.PdfDecryption
import com.margelo.nitro.betterpdf.outline.security.StreamCopy

/**
 * Random access to the objects of a PDF file, objects in object streams
 * included, through its [crossReferences] (read from the file unless
 * given). Not thread-safe; the readers of one file on several threads each
 * use their own, with the same cross-references. One reader's parsing, and
 * what it holds at once, is bounded by a [ScanBudget]: every object
 * [resolve] returns counts as held by the caller until the [releasing]
 * block around the call ends.
 *
 * An encrypted document is read through its [PdfDecryption]: the strings
 * of objects in the file and the data of their streams are decrypted as
 * they are read. Without one, it is opened without a password, which
 * documents protected by an owner password only allow.
 *
 * @throws EncryptedPdfException when the document is encrypted, and needs
 *   a password or a security handler not implemented here.
 */
class PdfDocumentReader internal constructor(
  private val source: PdfByteSource,
  crossReferences: PdfCrossReferences,
  private val budget: ScanBudget,
  decryption: PdfDecryption?,
  /** Reads the encryption dictionary, before there is a [PdfDecryption]: nothing is decrypted. */
  forEncryption: Boolean = false,
) {
  constructor(
    source: PdfByteSource,
    crossReferences: PdfCrossReferences = PdfCrossReferences.read(source),
    decryption: PdfDecryption? = null,
  ) : this(source, crossReferences, ScanBudget(source.size), decryption)

  val trailer: PdfObject.Dictionary = crossReferences.trailer
  private val xref: XrefTable = crossReferences.entries
  /** Objects read, the most recently used last, [cachedBytes] in all: [remember]. */
  private val cache = LinkedHashMap<Int, CachedObject>(16, 0.75f, true)
  private var cachedBytes = 0L
  /** Object streams read, the most recently used last, with [keptStreamBytes] of data: [keep]. */
  private val objectStreams = LinkedHashMap<Int, ObjectStreamIndex>(16, 0.75f, true)
  private var keptStreamBytes = 0L
  private val invalidObjectStreams = HashSet<Int>()
  /** The objects being read, each needed to read the one before (an indirect `/Length`, an object stream). */
  private val resolving = HashSet<Int>()
  /** Reads cut short by the nesting limit, or by a reference back to an object being read. */
  private var truncatedReads = 0

  private val decryption: PdfDecryption? = when {
    forEncryption -> null
    decryption != null -> decryption
    else -> PdfDecryption.open(source, crossReferences, password = null)
  }

  /** The object number and generation of each stream read from the file, by where its data is: its key. */
  private val streamOwners = HashMap<Long, Long>()

  /** Follows references (bounded) and returns the direct object; null when missing. */
  fun resolve(value: PdfObject?): PdfObject? {
    var current = value
    repeat(MAX_REFERENCE_HOPS) {
      val reference = current as? PdfObject.Reference ?: return current
      current = objectAt(reference.number)
    }
    return null
  }

  /**
   * Decoded data of [stream], an object this reader returned; decrypted
   * when the document is encrypted.
   *
   * @throws PdfFormatException when it cannot be decoded, or this read's
   *   budget for streams is spent.
   */
  fun streamData(stream: PdfObject.Stream): ByteArray {
    val decryption = decryption
    val owner = streamOwners[stream.dataOffset]
    if (decryption == null || owner == null) return StreamDecoder.read(source, stream, budget, resolve = ::resolve)
    val method = decryption.streamMethod(stream.dictionary, ::resolve)
    val number = (owner shr 16).toInt()
    val generation = (owner and 0xffff).toInt()
    return StreamDecoder.read(source, stream, budget, decrypt = { decryption.decryptStream(method, it, number, generation) }, resolve = ::resolve)
  }

  /** Copies the streams this reader returns ([readStored]) into another file. */
  internal fun streamCopy(isCancelled: () -> Boolean) = StreamCopy(source, this, decryption, isCancelled)

  /** [ScanBudget.releasing]. */
  internal inline fun <T> releasing(block: () -> T): T = budget.releasing(block)

  /** [ScanBudget.keeping]. */
  internal inline fun <T> keeping(block: () -> T): T = budget.keeping(block)

  /** [ScanBudget.hold]: something a reader makes of the objects it reads. */
  internal fun hold(bytes: Long) = budget.hold(bytes)

  /** [ScanBudget.spend]: a unit for each byte of a string a reader decodes. */
  internal fun spend(bytes: Int) = budget.spend(bytes.toLong())

  /** [ScanBudget.keep]. */
  internal fun keep(bytes: Long) = budget.keep(bytes)

  private fun objectAt(number: Int): PdfObject? {
    cache[number]?.let { cached ->
      // Not parsed again, but gone through again by the caller, who holds it
      // from now on whether or not the cache still does.
      budget.spend(cached.bytes / CACHED_BYTES_PER_UNIT)
      budget.hold(cached.bytes)
      return cached.value
    }
    val entry = xref[number] ?: return null
    // Each object of a chain recurses: a crafted chain of thousands would
    // overflow the stack. The read that needed this one fails instead.
    if (resolving.size >= MAX_NESTED_READS) {
      truncatedReads++
      throw PdfFormatException("Objects nested too deeply at object $number")
    }
    // A /Length that refers back to the object being read would recurse.
    if (!resolving.add(number)) {
      truncatedReads++
      return null
    }
    try {
      val heldBefore = budget.held
      val value = when (entry) {
        is XrefEntry.InFile -> readInFile(entry.offset)
        is XrefEntry.Compressed -> readCompressed(entry)
      } ?: return null
      remember(number, value, budget.held - heldBefore)
      return value
    } catch (error: ScanBudget.Exceeded) {
      throw error
    } catch (error: PdfFormatException) {
      return null
    } finally {
      resolving.remove(number)
    }
  }

  /**
   * Keeps [value], which took [bytes] to read, for the next reference to
   * [number], and as many of the most recently used objects as fit
   * [MAX_CACHED_BYTES]. The others are read again when needed.
   */
  private fun remember(number: Int, value: PdfObject, bytes: Long) {
    if (bytes > MAX_CACHED_OBJECT_BYTES) return
    cachedBytes += CACHED_ENTRY_BYTES + bytes - (cache.put(number, CachedObject(value, bytes))?.let { CACHED_ENTRY_BYTES + it.bytes } ?: 0)
    val eldest = cache.values.iterator()
    while (cachedBytes > MAX_CACHED_BYTES) {
      cachedBytes -= CACHED_ENTRY_BYTES + eldest.next().bytes
      eldest.remove()
    }
  }

  private fun readInFile(offset: Long): PdfObject? = readStoredAt(offset)?.value

  /**
   * Object [number] as the file stores it, for a copy of the file: the
   * numbers of its header and its value, strings decrypted; null when it is
   * not in the file itself (in an object stream, missing) or cannot be read.
   */
  internal fun readStored(number: Int): StoredObject? {
    val offset = (xref[number] as? XrefEntry.InFile)?.offset ?: return null
    return try {
      readStoredAt(offset)
    } catch (error: ScanBudget.Exceeded) {
      throw error
    } catch (error: PdfFormatException) {
      null
    }
  }

  private fun readStoredAt(offset: Long): StoredObject? {
    val parser = PdfParser(source, offset, budget)
    val header = parser.readIndirectHeader() ?: return null
    val value = parser.readIndirectBody(::lengthOf)
    val decryption = decryption ?: return StoredObject(header, value, encrypted = false)
    // The header's numbers made the key, whatever the cross-references say.
    if (header.number == decryption.encryptionObject || isCrossReferenceStream(value)) return StoredObject(header, value, encrypted = false)
    if (value is PdfObject.Stream && streamOwners.put(value.dataOffset, (header.number.toLong() shl 16) or (header.generation.toLong() and 0xffff)) == null) {
      budget.keep(STREAM_OWNER_BYTES)
    }
    if (!decryption.encryptsStrings) return StoredObject(header, value, encrypted = true)
    return StoredObject(header, decrypted(value, header, decryption), encrypted = true)
  }

  /** [value] with its strings decrypted; the same object when it has none. */
  private fun decrypted(value: PdfObject, owner: PdfObject.Reference, decryption: PdfDecryption): PdfObject = when (value) {
    is PdfObject.Str -> {
      budget.spend(value.bytes.size.toLong())
      PdfObject.Str(decryption.decryptString(value.bytes, owner.number, owner.generation)).also { budget.hold(it.heldBytes()) }
    }
    is PdfObject.Array -> {
      val items = value.items.map { decrypted(it, owner, decryption) }
      if (items.indices.all { items[it] === value.items[it] }) {
        value
      } else {
        budget.hold(HeldBytes.ARRAY + HeldBytes.ITEM.toLong() * items.size)
        PdfObject.Array(items)
      }
    }
    is PdfObject.Dictionary -> {
      // Signatures sign the file's bytes: their /Contents is not encrypted.
      // Their /Type is optional.
      val signature = value["Type"] == SIGNATURE || value["Type"] == TIMESTAMP || value["ByteRange"] != null
      var changed = false
      val entries = value.entries.mapValuesTo(LinkedHashMap(value.entries.size)) { (key, item) ->
        val decrypted = if (signature && key == "Contents") item else decrypted(item, owner, decryption)
        if (decrypted !== item) changed = true
        decrypted
      }
      if (!changed) {
        value
      } else {
        budget.hold(HeldBytes.DICTIONARY + HeldBytes.ENTRY.toLong() * entries.size)
        PdfObject.Dictionary(entries)
      }
    }
    is PdfObject.Stream -> {
      val dictionary = decrypted(value.dictionary, owner, decryption) as PdfObject.Dictionary
      if (dictionary === value.dictionary) value else value.copy(dictionary = dictionary)
    }
    else -> value
  }

  /** Cross-reference streams are not encrypted (§7.6.2). */
  private fun isCrossReferenceStream(value: PdfObject?): Boolean =
    value is PdfObject.Stream && value.dictionary["Type"] == CROSS_REFERENCE

  private fun lengthOf(value: PdfObject): Int? = (resolve(value) as? PdfObject.Number)?.intValue

  private fun readCompressed(entry: XrefEntry.Compressed): PdfObject? {
    val stream = objectStream(entry.streamNumber) ?: return null
    val offset = stream.offsets.getOrNull(entry.index) ?: return null
    val parser = PdfParser(ByteArraySource(stream.data), (stream.first + offset).toLong(), budget)
    return parser.readObject()
  }

  private fun objectStream(number: Int): ObjectStreamIndex? {
    objectStreams[number]?.let { return it }
    if (number in invalidObjectStreams) return null
    val truncated = truncatedReads
    val index = try {
      (resolve(PdfObject.Reference(number, 0)) as? PdfObject.Stream)?.let(::indexObjectStream)
    } catch (error: ScanBudget.Exceeded) {
      throw error
    } catch (error: PdfFormatException) {
      // Not decodable: an unsupported filter, data expanding beyond the limit.
      null
    }
    // A read cut short by the nesting limit can make this one differ from a
    // shallower one: read it again next time.
    if (truncatedReads == truncated) {
      if (index == null) {
        if (invalidObjectStreams.add(number)) budget.keep(INVALID_STREAM_BYTES)
      } else {
        keep(number, index)
      }
    }
    return index
  }

  /**
   * Keeps [index] for the next object needed from it, and as many of the
   * most recently used object streams as fit [MAX_KEPT_STREAM_BYTES]: a
   * file can have many that expand to 32 MB. The others are decoded again
   * when needed.
   */
  private fun keep(number: Int, index: ObjectStreamIndex) {
    if (index.bytes > MAX_KEPT_STREAM_BYTES) return
    objectStreams[number] = index
    keptStreamBytes += index.bytes
    val eldest = objectStreams.entries.iterator()
    while (keptStreamBytes > MAX_KEPT_STREAM_BYTES) {
      val (kept, stream) = eldest.next()
      if (kept == number) break
      keptStreamBytes -= stream.bytes
      eldest.remove()
    }
  }

  /** null when [stream] is not a valid object stream; throws when it cannot be decoded. */
  private fun indexObjectStream(stream: PdfObject.Stream): ObjectStreamIndex? {
    val count = (stream.dictionary["N"] as? PdfObject.Number)?.intValue ?: return null
    val first = (stream.dictionary["First"] as? PdfObject.Number)?.intValue ?: return null
    if (count !in 0..ObjectStreamIndex.MAX_OBJECTS || first < 0) return null
    val data = streamData(stream)
    // Decoded once per reader: room to parse its objects.
    budget.extend(data.size)
    budget.hold(Int.SIZE_BYTES.toLong() * count)
    val header = PdfParser(ByteArraySource(data), 0, budget)
    val offsets = try {
      IntArray(count) {
        header.readToken() // object number; the xref entry already names it
        header.readToken()?.toIntOrNull() ?: return null
      }
    } catch (error: ScanBudget.Exceeded) {
      throw error
    } catch (error: PdfFormatException) {
      return null
    }
    return ObjectStreamIndex(data, first, offsets)
  }

  internal companion object {
    /** A reader of the encryption dictionary: the cross-references' objects, nothing decrypted. */
    fun encryptionReader(source: PdfByteSource, crossReferences: PdfCrossReferences) =
      PdfDocumentReader(source, crossReferences, ScanBudget(source.size), decryption = null, forEncryption = true)

    private val SIGNATURE = PdfObject.Name("Sig")
    private val TIMESTAMP = PdfObject.Name("DocTimeStamp")
    private val CROSS_REFERENCE = PdfObject.Name("XRef")
    /** What [streamOwners] takes for a stream. */
    private const val STREAM_OWNER_BYTES = 64L
    private const val MAX_REFERENCE_HOPS = 16
    private const val MAX_NESTED_READS = 32
    private const val MAX_CACHED_BYTES = 4L shl 20
    private const val MAX_CACHED_OBJECT_BYTES = MAX_CACHED_BYTES / 2
    /** What the cache takes for an object besides the object: a null takes nothing itself. */
    private const val CACHED_ENTRY_BYTES = 96L
    /** A unit of work for as many bytes of an object taken from the cache: a fifth or less of what parsing them took. */
    private const val CACHED_BYTES_PER_UNIT = 8
    private const val MAX_KEPT_STREAM_BYTES = 16L shl 20
    /** What remembering that an object stream cannot be read takes ([ScanBudget.keep]). */
    private const val INVALID_STREAM_BYTES = 64L
  }
}

/** An object in the reader's cache, and what it took to read ([ScanBudget.hold]). */
private class CachedObject(val value: PdfObject, val bytes: Long)
