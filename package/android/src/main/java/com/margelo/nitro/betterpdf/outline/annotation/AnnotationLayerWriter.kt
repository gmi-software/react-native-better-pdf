package com.margelo.nitro.betterpdf.outline.annotation

import com.margelo.nitro.betterpdf.outline.HeldBytes
import com.margelo.nitro.betterpdf.outline.PdfDocumentReader
import com.margelo.nitro.betterpdf.outline.PdfFormatException
import com.margelo.nitro.betterpdf.outline.PdfObject
import com.margelo.nitro.betterpdf.outline.PdfPageGeometry
import com.margelo.nitro.betterpdf.outline.PdfPageTree
import com.margelo.nitro.betterpdf.outline.security.CountingOutputStream
import com.margelo.nitro.betterpdf.outline.security.StreamCopy
import com.margelo.nitro.betterpdf.outline.writeTo
import java.io.BufferedOutputStream
import java.io.InterruptedIOException
import java.io.OutputStream
import java.util.Locale

/**
 * Writes what a document's annotations show, form fields included, as a
 * PDF of its own, for renderers that draw none (`PdfRenderer` before
 * Android 15): a page for each page that has any, of the same size and
 * rotation, to be drawn over it. The document itself is not changed, so
 * its pages open and draw as without annotations whatever becomes of this.
 *
 * Only annotations with an appearance stream are drawn, from that stream,
 * copied with the objects it refers to (fonts, images).
 */
internal class AnnotationLayerWriter(private val document: PdfDocumentReader, private val isCancelled: () -> Boolean = { false }) {
  private val catalog = document.resolve(document.trailer["Root"]) as? PdfObject.Dictionary
    ?: throw PdfFormatException("No document catalog")
  private val pages = PdfPageTree(document, catalog).pages
  val pageCount: Int get() = pages.size

  private val streams = document.streamCopy(isCancelled)
  private lateinit var out: CountingOutputStream

  /** The new numbers of the document's objects copied, by their numbers there. */
  private val numbers = HashMap<Int, Int>()
  /** The document's objects still to be written. */
  private val pending = ArrayDeque<Int>()
  /** The appearances among [numbers]: drawn as XObjects, whatever they say they are. */
  private val appearances = HashSet<Int>()
  /** Where each object is, by its number less one. */
  private val offsets = ArrayList<Long>()
  private var hasOptionalContent = false

  /**
   * Writes the layer to what [open] returns, called only when there is
   * something to draw, and not closed. Returns the document's page of each
   * page written; empty when nothing was.
   *
   * @throws PdfFormatException when the document cannot be read, or the
   *   layer would be longer than [MAX_BYTES].
   * @throws InterruptedIOException when [isCancelled] ends the write.
   */
  fun write(open: () -> OutputStream): List<Int> {
    val drawn = ArrayList<Int>()
    val written = ArrayList<PdfObject>()
    for ((index, page) in pages.withIndex()) {
      if (page.annotationItems.isEmpty()) continue
      if (isCancelled()) throw InterruptedIOException("The layer was cancelled")
      document.releasing {
        val shown = page.annotationItems.mapNotNull { item ->
          document.releasing { (document.resolve(item) as? PdfObject.Dictionary)?.let { AnnotationAppearance.of(it, document) } }
            ?.also { document.hold(SHOWN_BYTES) }
        }
        if (shown.isNotEmpty()) {
          if (drawn.isEmpty()) {
            out = CountingOutputStream(BufferedOutputStream(open(), StreamCopy.BLOCK_BYTES))
            text("%PDF-1.7\n%\u00e2\u00e3\u00cf\u00d3\n")
            // The catalog and the page tree, written last.
            repeat(2) { offsets += 0L }
          }
          document.keep(PAGE_BYTES)
          drawn += index
          written += writePage(page, shown)
        }
      }
      writePending()
    }
    if (drawn.isEmpty()) return drawn
    writeCatalog(written)
    writeCrossReferences()
    out.flush()
    return drawn
  }

  private fun writePage(page: PdfPageGeometry, shown: List<AnnotationAppearance>): PdfObject.Reference {
    val xObjects = LinkedHashMap<String, PdfObject>()
    val properties = LinkedHashMap<String, PdfObject>()
    val content = StringBuilder()
    shown.forEachIndexed { index, appearance ->
      appearances += appearance.stream.number
      xObjects["A$index"] = copied(appearance.stream)
      appearance.optionalContent?.let {
        hasOptionalContent = true
        properties["O$index"] = copied(it)
        content.append("/OC /O$index BDC ")
      }
      content.append("q ${appearance.matrix.joinToString(" ", transform = ::number)} cm /A$index Do Q")
      content.append(if (appearance.optionalContent != null) " EMC\n" else "\n")
    }
    val stream = newNumber()
    begin(stream)
    text("<</Length ${content.length}>>\nstream\n$content\nendstream")
    end()
    val dictionary = PdfObject.Dictionary(
      mapOf(
        "Type" to PdfObject.Name("Page"),
        "Parent" to PdfObject.Reference(PAGES, 0),
        "MediaBox" to PdfObject.Array(page.box.map { PdfObject.Number(it.toDouble()) }),
        "Rotate" to PdfObject.Number(90.0 * page.quarterTurns),
        "Resources" to PdfObject.Dictionary(mapOf("XObject" to PdfObject.Dictionary(xObjects), "Properties" to PdfObject.Dictionary(properties))),
        "Contents" to PdfObject.Reference(stream, 0),
      ),
    )
    val number = newNumber()
    writeObject(number, dictionary)
    return PdfObject.Reference(number, 0)
  }

  /** Writes every object still referred to and not written, and those they refer to. */
  private fun writePending() {
    while (true) {
      val number = pending.removeFirstOrNull() ?: return
      if (isCancelled()) throw InterruptedIOException("The layer was cancelled")
      document.releasing {
        val stored = document.readStored(number)
        val value = stored?.value ?: document.resolve(PdfObject.Reference(number, 0)) ?: PdfObject.Null
        if (out.count + ((value as? PdfObject.Stream)?.dataLength ?: 0) > MAX_BYTES) {
          throw PdfFormatException("The annotations take more than $MAX_BYTES bytes")
        }
        begin(numbers.getValue(number))
        when {
          value is PdfObject.Stream && stored != null -> streams.write(stored, value, out) { dictionary ->
            val entries = (copied(dictionary) as PdfObject.Dictionary).entries
            PdfObject.Dictionary(if (number in appearances) entries + FORM_ENTRIES else entries)
          }
          isOfDocument(value) -> text("null")
          else -> copied(value).writeTo(out)
        }
        end()
      }
    }
  }

  /** A page, or what holds pages: a reference to one would copy the document. */
  private fun isOfDocument(value: PdfObject): Boolean = (value as? PdfObject.Dictionary)?.get("Type") in DOCUMENT_TYPES

  /** [value] with its references numbered as here; the objects they name are written later. */
  private fun copied(value: PdfObject): PdfObject = when (value) {
    is PdfObject.Reference -> PdfObject.Reference(
      numbers.getOrPut(value.number) {
        document.keep(OBJECT_BYTES)
        pending += value.number
        newNumber()
      },
      0,
    )
    is PdfObject.Array -> {
      document.hold(HeldBytes.ARRAY + HeldBytes.ITEM.toLong() * value.items.size)
      PdfObject.Array(value.items.map(::copied))
    }
    is PdfObject.Dictionary -> {
      document.hold(HeldBytes.DICTIONARY + HeldBytes.ENTRY.toLong() * value.entries.size)
      if ("OC" in value.entries || "Properties" in value.entries) hasOptionalContent = true
      PdfObject.Dictionary(value.entries.filterKeys { it !in LEFT_OUT }.mapValues { (_, item) -> copied(item) })
    }
    else -> value
  }

  private fun writeCatalog(pages: List<PdfObject>) {
    val entries = LinkedHashMap<String, PdfObject>()
    entries["Type"] = PdfObject.Name("Catalog")
    entries["Pages"] = PdfObject.Reference(PAGES, 0)
    // Which optional content is off.
    if (hasOptionalContent) catalog["OCProperties"]?.let { entries["OCProperties"] = copied(it) }
    writeObject(CATALOG, PdfObject.Dictionary(entries))
    writePending()
    writeObject(
      PAGES,
      PdfObject.Dictionary(
        mapOf("Type" to PdfObject.Name("Pages"), "Kids" to PdfObject.Array(pages), "Count" to PdfObject.Number(pages.size.toDouble())),
      ),
    )
  }

  private fun writeCrossReferences() {
    val start = out.count
    text("xref\n0 ${offsets.size + 1}\n0000000000 65535 f \n")
    for (offset in offsets) text("%010d 00000 n \n".format(Locale.ROOT, offset))
    text("trailer\n<</Size ${offsets.size + 1} /Root $CATALOG 0 R>>\nstartxref\n$start\n%%EOF\n")
  }

  private fun newNumber(): Int {
    offsets += 0L
    return offsets.size
  }

  private fun writeObject(number: Int, value: PdfObject) {
    begin(number)
    value.writeTo(out)
    end()
  }

  private fun begin(number: Int) {
    offsets[number - 1] = out.count
    text("$number 0 obj\n")
  }

  private fun end() = text("\nendobj\n")

  private fun text(value: String) = out.write(value.toByteArray(Charsets.ISO_8859_1))

  /** Readers take about five decimal places. */
  private fun number(value: Double): String = "%.6f".format(Locale.ROOT, value)

  companion object {
    /** The most a layer may take on disk. */
    const val MAX_BYTES = 64L shl 20

    private const val CATALOG = 1
    private const val PAGES = 2
    /** What an annotation takes until its page is written: its place, name and part of the content. */
    private const val SHOWN_BYTES = 640L
    /** What a layer keeps for a page, and for an object copied. */
    private const val PAGE_BYTES = 128L
    private const val OBJECT_BYTES = 160L
    private val DOCUMENT_TYPES = listOf("Page", "Pages", "Catalog", "StructElem", "StructTreeRoot").map(PdfObject::Name)
    /** Entries that draw nothing and can lead to the rest of the document. */
    private val LEFT_OUT = setOf("StructParent", "StructParents", "Metadata", "PieceInfo")
    private val FORM_ENTRIES = mapOf("Type" to PdfObject.Name("XObject"), "Subtype" to PdfObject.Name("Form"))
  }
}
