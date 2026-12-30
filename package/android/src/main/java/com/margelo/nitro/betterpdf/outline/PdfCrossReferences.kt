package com.margelo.nitro.betterpdf.outline

import com.margelo.nitro.betterpdf.outline.security.PdfDecryption

/**
 * Where each object of a PDF file is, and the file's trailer: read from its
 * cross-reference tables and streams (with `/Prev` chains and hybrid
 * `/XRefStm` files), or rebuilt by scanning the file when they are broken —
 * the same recovery viewers perform. The costly part of opening a file:
 * read once per file ([CrossReferenceCache]) and given to each of its
 * [PdfDocumentReader]s.
 */
class PdfCrossReferences internal constructor(
  internal val entries: XrefTable,
  val trailer: PdfObject.Dictionary,
  /** Object streams of an encrypted file found by a rebuild, whose objects are not in [entries] yet. */
  private var encryptedObjectStreams: List<Int> = emptyList(),
) {
  /**
   * Lists the objects in object streams a rebuild could not read: call once
   * there is a [decryption], before reading the document with it.
   */
  @Synchronized
  internal fun listEncryptedObjectStreams(source: PdfByteSource, decryption: PdfDecryption) {
    if (encryptedObjectStreams.isEmpty()) return
    CrossReferenceReader(source).listObjectStreams(encryptedObjectStreams, this, decryption)
    encryptedObjectStreams = emptyList()
  }

  companion object {
    /**
     * Reads [source]'s cross-reference data, or rebuilds it.
     *
     * @throws PdfFormatException when neither finds the document catalog.
     */
    fun read(source: PdfByteSource): PdfCrossReferences = CrossReferenceReader(source).read()

    /**
     * Whether [source]'s newest trailer says it is not encrypted, without
     * reading the cross-references before it: false when it is, and when
     * the trailer is not where a well-formed file has it.
     */
    internal fun isPlainAtFirstSight(source: PdfByteSource): Boolean = CrossReferenceReader(source).isPlainAtFirstSight()
  }
}

private class CrossReferenceReader(private val source: PdfByteSource) {
  private val budget = ScanBudget(source.size)

  fun read(): PdfCrossReferences {
    val parsed = try {
      readCrossReferences().takeIf(::leadToCatalog)
    } catch (error: ScanBudget.Exceeded) {
      throw error
    } catch (error: PdfFormatException) {
      null
    }
    val crossReferences = parsed ?: rebuild()
    // Unlike what a read holds, the trailer stays for as long as the document is open.
    if (crossReferences.trailer.heldBytes() > MAX_TRAILER_BYTES) throw PdfFormatException("The trailer is too large")
    return crossReferences
  }

  fun isPlainAtFirstSight(): Boolean =
    try {
      val trailer = findStartXref()?.let(::newestTrailer)
      trailer?.get("Root") != null && !isEncrypted(trailer)
    } catch (_: PdfFormatException) {
      false
    }

  /** The trailer of the section at [offset], skipping a table's entries by their fixed length. */
  private fun newestTrailer(offset: Long): PdfObject.Dictionary? {
    val parser = parser(offset)
    if (!parser.matchKeyword("xref")) {
      parser.readIndirectHeader() ?: return null
      return (parser.readObject() as? PdfObject.Dictionary)?.takeIf { it["Type"] == PdfObject.Name("XRef") }
    }
    while (!parser.matchKeyword("trailer")) {
      parser.readToken()?.toIntOrNull() ?: return null
      val count = parser.readToken()?.toIntOrNull()?.takeIf { it in 0..MAX_XREF_ENTRIES } ?: return null
      parser.skipWhitespaceAndComments()
      parser.position += count.toLong() * XREF_ENTRY_BYTES
    }
    return parser.readObject() as? PdfObject.Dictionary
  }

  private fun parser(position: Long) = PdfParser(source, position, budget)

  /**
   * Whether [crossReferences] lead to the catalog their trailer names: a
   * table can be readable and still lose or misplace the catalog's entry.
   * In an encrypted document they must also lead to the encryption
   * dictionary, and a catalog in an object stream, which cannot be read
   * before there is a key, counts as found with its stream.
   */
  private fun leadToCatalog(crossReferences: PdfCrossReferences): Boolean {
    val trailer = crossReferences.trailer
    val root = trailer["Root"] ?: return false
    val reader = reader(crossReferences.entries)
    if (isEncrypted(trailer)) {
      if (reader.resolve(trailer["Encrypt"]) !is PdfObject.Dictionary) return false
      val entry = (root as? PdfObject.Reference)?.let { crossReferences.entries[it.number] }
      if (entry is XrefEntry.Compressed) {
        val stream = reader.resolve(PdfObject.Reference(entry.streamNumber, 0)) as? PdfObject.Stream ?: return false
        return stream.dictionary["Type"] == PdfObject.Name("ObjStm")
      }
    }
    val catalog = reader.resolve(root) as? PdfObject.Dictionary ?: return false
    return catalog["Type"] == PdfObject.Name("Catalog") || catalog["Pages"] != null
  }

  private fun isEncrypted(trailer: PdfObject.Dictionary): Boolean = trailer["Encrypt"] != null && trailer["Encrypt"] != PdfObject.Null

  /** A reader of [entries], before a trailer is chosen. */
  private fun reader(entries: XrefTable) =
    PdfDocumentReader(source, PdfCrossReferences(entries, PdfObject.Dictionary(emptyMap())), budget, decryption = null)

  private fun readCrossReferences(): PdfCrossReferences {
    val entries = XrefTable()
    var newestTrailer: PdfObject.Dictionary? = null
    var offset: Long? = findStartXref() ?: throw PdfFormatException("No startxref")
    val visited = HashSet<Long>()
    while (offset != null && visited.add(offset)) {
      if (visited.size > MAX_XREF_SECTIONS) throw PdfFormatException("Too many cross-reference sections")
      val sectionTrailer = readSection(offset, entries)
      if (newestTrailer == null) newestTrailer = sectionTrailer
      // Hybrid files: the classic table is extended by an xref stream.
      (sectionTrailer["XRefStm"] as? PdfObject.Number)?.value?.toLong()?.let { stream ->
        if (visited.add(stream)) readSection(stream, entries)
      }
      offset = (sectionTrailer["Prev"] as? PdfObject.Number)?.value?.toLong()
    }
    return PdfCrossReferences(entries, newestTrailer ?: throw PdfFormatException("No trailer"))
  }

  /** The last `startxref`'s offset, looked for in the last [TAIL_BYTES]: files may end in junk. */
  private fun findStartXref(): Long? {
    val tailStart = maxOf(0L, source.size - TAIL_BYTES)
    val tail = source.read(tailStart, TAIL_BYTES).toString(Charsets.ISO_8859_1)
    val index = tail.lastIndexOf("startxref").takeIf { it >= 0 } ?: return null
    return parser(tailStart + index + "startxref".length).readToken()?.toLongOrNull()?.takeIf { it in 0 until source.size }
  }

  /** Reads one section into [entries] (older sections never override newer ones); returns its trailer. */
  private fun readSection(offset: Long, entries: XrefTable): PdfObject.Dictionary {
    val parser = parser(offset)
    if (parser.matchKeyword("xref")) return readTable(parser, entries)
    parser.readIndirectHeader() ?: throw PdfFormatException("No cross-reference section at $offset")
    val stream = parser.readIndirectBody { (it as? PdfObject.Number)?.intValue } as? PdfObject.Stream
      ?: throw PdfFormatException("Cross-reference stream expected at $offset")
    readXrefStream(stream, entries)
    return stream.dictionary
  }

  private fun readTable(parser: PdfParser, entries: XrefTable): PdfObject.Dictionary {
    while (true) {
      val token = parser.readToken() ?: throw PdfFormatException("Truncated cross-reference table")
      if (token == "trailer") {
        return parser.readObject() as? PdfObject.Dictionary ?: throw PdfFormatException("Invalid trailer")
      }
      val start = token.toIntOrNull() ?: throw PdfFormatException("Invalid subsection \"$token\"")
      val count = parser.readToken()?.toIntOrNull() ?: throw PdfFormatException("Invalid subsection count")
      if (start < 0 || count !in 0..MAX_XREF_ENTRIES) throw PdfFormatException("Invalid subsection $start $count")
      for (index in 0 until count) {
        val offset = parser.readToken()?.toLongOrNull() ?: throw PdfFormatException("Invalid xref entry")
        parser.readToken() // generation
        val type = parser.readToken()
        if (type == "n" && offset > 0) entries.putIfAbsent(start + index, XrefEntry.InFile(offset))
      }
    }
  }

  private fun readXrefStream(stream: PdfObject.Stream, entries: XrefTable) {
    val dictionary = stream.dictionary
    val widths = (dictionary["W"] as? PdfObject.Array)?.items?.map { (it as? PdfObject.Number)?.intValue ?: -1 }
    if (widths == null || widths.size < 3 || widths.any { it !in 0..8 }) throw PdfFormatException("Invalid /W")
    val size = (dictionary["Size"] as? PdfObject.Number)?.intValue ?: 0
    val index = (dictionary["Index"] as? PdfObject.Array)?.items?.map { (it as? PdfObject.Number)?.intValue ?: 0 }
      ?: listOf(0, size)
    val rowLength = widths.sum()
    if (rowLength == 0) return
    // The data is let go once its entries are listed: a file can have 64 sections.
    budget.releasing {
      val data = StreamDecoder.read(source, stream, budget) { it }
      var row = 0
      for (pair in 0 until index.size / 2) {
        val start = index[2 * pair]
        val count = index[2 * pair + 1]
        if (start < 0 || count !in 0..MAX_XREF_ENTRIES) throw PdfFormatException("Invalid /Index")
        for (number in start until start + count) {
          val at = row * rowLength
          if (at + rowLength > data.size) return
          row++
          fun field(which: Int, default: Long): Long {
            if (widths[which] == 0) return default
            var value = 0L
            val begin = at + widths.take(which).sum()
            for (i in 0 until widths[which]) value = (value shl 8) or (data[begin + i].toLong() and 0xff)
            return value
          }
          when (field(0, 1)) {
            1L -> field(1, 0).takeIf { it > 0 }?.let { entries.putIfAbsent(number, XrefEntry.InFile(it)) }
            2L -> entries.putIfAbsent(number, XrefEntry.Compressed(field(1, 0).toInt(), field(2, 0).toInt()))
          }
        }
      }
    }
  }

  // region Rebuild

  /**
   * Rebuilds the cross-reference data from the `n g obj` headers in the
   * file ([scan]). Later definitions win, as in incremental updates.
   * Bounded by file size, and to [XrefTable.MAX_OBJECTS] objects.
   */
  private fun rebuild(): PdfCrossReferences {
    if (source.size > MAX_REBUILD_BYTES) throw PdfFormatException("Cross-reference data is broken")
    val entries = XrefTable()
    val trailers = ArrayDeque<Long>()
    scan(
      onObject = { number, offset -> entries[number] = XrefEntry.InFile(offset) },
      onTrailer = { offset ->
        if (trailers.size == MAX_TRAILERS) trailers.removeFirst()
        trailers.addLast(offset)
      },
    )
    val found = readFoundObjects(entries)
    // The newest trailer naming a catalog — a `trailer` dictionary or a
    // cross-reference stream's — or the newest catalog found among the objects.
    val trailer = trailers.asReversed().firstNotNullOfOrNull { offset -> readTrailer(offset)?.let { offset to it } }
    val newest = listOfNotNull(trailer, found.newestXrefStream).maxByOrNull { (offset) -> offset }?.second
    val root = newest?.get("Root") ?: found.catalog ?: findCompressedCatalog(entries)
      ?: throw PdfFormatException("No document catalog")
    val rebuilt = newest ?: PdfObject.Dictionary(mapOf("Root" to root))
    return PdfCrossReferences(entries, rebuilt, if (isEncrypted(rebuilt)) found.objectStreams else emptyList())
  }

  /**
   * Calls [onObject] for every `n g obj` header — `n` of up to 10 digits and
   * not preceded by one, `g` of up to 5, separated by whitespace, `obj` as a
   * keyword — and [onTrailer] for every `trailer`, in one pass over the file
   * without holding it in memory.
   */
  private fun scan(onObject: (number: Int, offset: Long) -> Unit, onTrailer: (offset: Long) -> Unit) {
    var phase = Phase.NONE
    var numberStart = 0L
    var number = 0L
    var numberDigits = 0
    var generationStart = 0L
    var generation = 0L
    var generationDigits = 0
    var trailerMatched = 0
    fun found() {
      if (number <= Int.MAX_VALUE) onObject(number.toInt(), numberStart)
    }
    var at = 0L
    while (at < source.size) {
      val window = source.read(at, SCAN_WINDOW_BYTES)
      if (window.isEmpty()) break
      for (byte in window) {
        val c = byte.toInt() and 0xff
        // `trailer` has no prefix that is also its suffix: a mismatch restarts the match.
        trailerMatched = if (c == TRAILER[trailerMatched]) trailerMatched + 1 else if (c == TRAILER[0]) 1 else 0
        if (trailerMatched == TRAILER.size) {
          onTrailer(at + 1 - TRAILER.size)
          trailerMatched = 0
        }
        val digit = c - '0'.code
        phase = when {
          digit in 0..9 -> when (phase) {
            Phase.NUMBER -> {
              if (++numberDigits <= MAX_NUMBER_DIGITS) number = number * 10 + digit
              Phase.NUMBER
            }
            Phase.AFTER_NUMBER -> {
              generationStart = at
              generation = digit.toLong()
              generationDigits = 1
              Phase.GENERATION
            }
            Phase.GENERATION -> {
              if (++generationDigits <= MAX_NUMBER_DIGITS) generation = generation * 10 + digit
              Phase.GENERATION
            }
            // `a b c`: b may be the number, c its generation.
            Phase.AFTER_GENERATION -> {
              numberStart = generationStart
              number = generation
              numberDigits = generationDigits
              generationStart = at
              generation = digit.toLong()
              generationDigits = 1
              Phase.GENERATION
            }
            else -> {
              numberStart = at
              number = digit.toLong()
              numberDigits = 1
              Phase.NUMBER
            }
          }
          PdfParser.isWhitespace(c) -> when (phase) {
            Phase.NUMBER -> if (numberDigits <= MAX_NUMBER_DIGITS) Phase.AFTER_NUMBER else Phase.NONE
            Phase.GENERATION -> when {
              generationDigits <= MAX_GENERATION_DIGITS -> Phase.AFTER_GENERATION
              // Too long for a generation: perhaps the number.
              generationDigits <= MAX_NUMBER_DIGITS -> {
                numberStart = generationStart
                number = generation
                numberDigits = generationDigits
                Phase.AFTER_NUMBER
              }
              else -> Phase.NONE
            }
            Phase.AFTER_NUMBER, Phase.AFTER_GENERATION -> phase
            Phase.OBJ -> {
              found()
              Phase.NONE
            }
            else -> Phase.NONE
          }
          phase == Phase.AFTER_GENERATION && c == 'o'.code -> Phase.O
          phase == Phase.O && c == 'b'.code -> Phase.OB
          phase == Phase.OB && c == 'j'.code -> Phase.OBJ
          else -> {
            if (phase == Phase.OBJ && PdfParser.isDelimiter(c)) found()
            Phase.NONE
          }
        }
        at++
      }
    }
    if (phase == Phase.OBJ) found()
  }

  private enum class Phase { NONE, NUMBER, AFTER_NUMBER, GENERATION, AFTER_GENERATION, O, OB, OBJ }

  private fun readTrailer(offset: Long): PdfObject.Dictionary? =
    try {
      (parser(offset + "trailer".length).readObject() as? PdfObject.Dictionary)?.takeIf { it["Root"] != null }
    } catch (error: ScanBudget.Exceeded) {
      throw error
    } catch (error: PdfFormatException) {
      null
    }

  /** The newest catalog in the file, the newest cross-reference stream's dictionary naming one, with its offset, and the object streams' numbers. */
  private class FoundObjects(
    val catalog: PdfObject.Reference?,
    val newestXrefStream: Pair<Long, PdfObject.Dictionary>?,
    val objectStreams: List<Int>,
  )

  /**
   * Reads every object found once: for the newest catalog (used when no
   * trailer names one), for cross-reference streams (their dictionaries are
   * trailers) and for object streams, whose objects are invisible to the
   * scan, so they are listed too. Each is let go once it is read, apart
   * from the newest cross-reference stream's dictionary.
   */
  private fun readFoundObjects(entries: XrefTable): FoundObjects {
    var catalog: PdfObject.Reference? = null
    var catalogOffset = -1L
    var newestXrefStream: Pair<Long, PdfObject.Dictionary>? = null
    val objectStreams = ArrayList<Int>()
    for (number in entries.sortedNumbers()) {
      val offset = (entries[number] as? XrefEntry.InFile)?.offset ?: continue
      budget.releasing {
        val parser = parser(offset)
        val dictionary = try {
          parser.readIndirectHeader() ?: return@releasing
          parser.readObject() as? PdfObject.Dictionary ?: return@releasing
        } catch (error: ScanBudget.Exceeded) {
          throw error
        } catch (error: PdfFormatException) {
          return@releasing
        }
        when (dictionary["Type"]) {
          PdfObject.Name("Catalog") -> if (offset > catalogOffset) {
            catalog = PdfObject.Reference(number, 0)
            catalogOffset = offset
          }
          PdfObject.Name("XRef") -> if (dictionary["Root"] != null && offset > (newestXrefStream?.first ?: -1)) {
            budget.keep(dictionary.heldBytes())
            newestXrefStream = offset to dictionary
          }
          PdfObject.Name("ObjStm") -> {
            objectStreams += number
            indexObjectStream(number, parser, dictionary, entries)
          }
          else -> Unit
        }
      }
    }
    return FoundObjects(catalog, newestXrefStream, objectStreams)
  }

  /**
   * The newest catalog among the objects in object streams — the last in
   * the newest stream — read through the rebuilt [entries]: for files whose
   * trailers are all lost.
   */
  private fun findCompressedCatalog(entries: XrefTable): PdfObject.Reference? {
    val document = reader(entries)
    var newest: Int? = null
    var newestPosition = -1L
    var newestIndex = -1
    for (number in entries.sortedNumbers()) {
      val entry = entries[number] as? XrefEntry.Compressed ?: continue
      val isCatalog = budget.releasing {
        (document.resolve(PdfObject.Reference(number, 0)) as? PdfObject.Dictionary)?.get("Type") == PdfObject.Name("Catalog")
      }
      if (!isCatalog) continue
      val position = (entries[entry.streamNumber] as? XrefEntry.InFile)?.offset ?: -1L
      if (newest == null || position > newestPosition || (position == newestPosition && entry.index > newestIndex)) {
        newest = number
        newestPosition = position
        newestIndex = entry.index
      }
    }
    return newest?.let { PdfObject.Reference(it, 0) }
  }

  /** Lists the objects of object stream [number], whose [dictionary] [parser] just read. */
  private fun indexObjectStream(
    number: Int,
    parser: PdfParser,
    dictionary: PdfObject.Dictionary,
    entries: XrefTable,
  ) {
    if (objectCount(dictionary) == null) return
    val data = try {
      // The length cannot be resolved before the cross-references exist.
      val stream = parser.readStream(dictionary) { (it as? PdfObject.Number)?.intValue } ?: return
      StreamDecoder.read(source, stream, budget) { it }
    } catch (error: ScanBudget.Exceeded) {
      throw error
    } catch (error: PdfFormatException) {
      return
    }
    listObjects(number, dictionary, data, entries)
  }

  /** Lists in [crossReferences] the objects of the object streams [numbers], read with [decryption]. */
  fun listObjectStreams(numbers: List<Int>, crossReferences: PdfCrossReferences, decryption: PdfDecryption) {
    val reader = PdfDocumentReader(source, crossReferences, budget, decryption)
    // An object is listed once: from the newest stream that has it.
    for (number in numbers.sortedByDescending { (crossReferences.entries[it] as? XrefEntry.InFile)?.offset }) {
      budget.releasing {
        val stream = reader.resolve(PdfObject.Reference(number, 0)) as? PdfObject.Stream ?: return@releasing
        if (objectCount(stream.dictionary) == null) return@releasing
        val data = try {
          reader.streamData(stream)
        } catch (error: ScanBudget.Exceeded) {
          throw error
        } catch (error: PdfFormatException) {
          return@releasing
        }
        listObjects(number, stream.dictionary, data, crossReferences.entries)
      }
    }
  }

  /** How many objects an object stream has; null when it is not a valid one. */
  private fun objectCount(dictionary: PdfObject.Dictionary): Int? =
    (dictionary["N"] as? PdfObject.Number)?.intValue?.takeIf { it in 0..ObjectStreamIndex.MAX_OBJECTS }

  /** Lists the objects of object stream [number], from its [dictionary] and decoded [data]. */
  private fun listObjects(number: Int, dictionary: PdfObject.Dictionary, data: ByteArray, entries: XrefTable) {
    val count = objectCount(dictionary) ?: return
    budget.extend(data.size)
    val header = PdfParser(ByteArraySource(data), 0, budget)
    for (index in 0 until count) {
      val objectNumber = try {
        header.readToken()?.toIntOrNull()?.also { header.readToken() } // and its offset
      } catch (error: ScanBudget.Exceeded) {
        throw error
      } catch (error: PdfFormatException) {
        // A token too long: the objects listed before it stay.
        null
      } ?: break
      entries.putIfAbsent(objectNumber, XrefEntry.Compressed(number, index))
    }
  }

  // endregion

  private companion object {
    /** `startxref` is due in the last 1 KB; producers and downloads append junk after `%%EOF`. */
    const val TAIL_BYTES = 64 * 1024
    const val MAX_XREF_SECTIONS = 64
    const val MAX_XREF_ENTRIES = 10_000_000
    const val XREF_ENTRY_BYTES = 20
    const val MAX_REBUILD_BYTES = 64L * 1024 * 1024
    const val MAX_TRAILER_BYTES = 2L * 1024 * 1024
    const val SCAN_WINDOW_BYTES = 64 * 1024
    const val MAX_NUMBER_DIGITS = 10
    const val MAX_GENERATION_DIGITS = 5
    /** The newest trailers tried: one per incremental update. */
    const val MAX_TRAILERS = 64
    val TRAILER = "trailer".toByteArray(Charsets.ISO_8859_1).map { it.toInt() }.toIntArray()
  }
}
