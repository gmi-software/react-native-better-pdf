package com.margelo.nitro.betterpdf.outline

import com.margelo.nitro.betterpdf.outline.annotation.AnnotationLayerWriter
import java.io.ByteArrayOutputStream
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import kotlin.random.Random

/**
 * Deterministic mutation fuzzing, and generated deep structures: the
 * readers parse untrusted files, so any corruption must end in a result or
 * a [PdfFormatException] — never another exception, a hang or a stack
 * overflow.
 */
class PdfOutlineFuzzTest {
  private fun load(vararg names: String) = names.map { name ->
    javaClass.getResourceAsStream("/outline/$name")!!.use { it.readBytes() }
  }

  /**
   * Reads 500 corrupted copies of [seeds] with [read]; each must end in a
   * result or a [PdfFormatException] within 2 s. Returns how many parsed.
   */
  private fun fuzz(seeds: List<ByteArray>, read: (PdfDocumentReader) -> Unit): Int {
    val random = Random(20260930)
    var parsed = 0
    repeat(500) { iteration ->
      val bytes = seeds[iteration % seeds.size].copyOf()
      val mutated = when (iteration % 3) {
        0 -> bytes.also { repeat(1 + random.nextInt(40)) { _ -> it[random.nextInt(it.size)] = random.nextInt(256).toByte() } }
        1 -> bytes.copyOf(random.nextInt(bytes.size))
        // Structural damage: overwrite a run with PDF delimiters.
        else -> bytes.also {
          val start = random.nextInt(it.size)
          val tokens = "<<[(/ 0 R >>]".toByteArray()
          for (i in start until minOf(it.size, start + 64)) it[i] = tokens[random.nextInt(tokens.size)]
        }
      }
      val started = System.nanoTime()
      try {
        read(PdfDocumentReader(ByteArraySource(mutated)))
        parsed++
      } catch (expected: PdfFormatException) {
        // Fine.
      }
      val millis = (System.nanoTime() - started) / 1_000_000
      assertTrue("iteration $iteration took $millis ms", millis < 2_000)
    }
    return parsed
  }

  @Test
  fun `corrupted files fail cleanly`() {
    val parsed = fuzz(load("outline.pdf", "outline-compressed.pdf", "outline-pypdf.pdf")) { PdfOutlineReader(it).read() }
    // Most single-byte damage is recoverable, as in real viewers.
    assertTrue("parsed $parsed of 500", parsed > 100)
  }

  @Test
  fun `corrupted information dictionaries fail cleanly`() {
    val parsed = fuzz(load("metadata.pdf", "metadata-compressed.pdf", "outline-pdfkit.pdf")) { PdfInfoReader(it).read() }
    assertTrue("parsed $parsed of 500", parsed > 100)
  }

  /** Links are read from every document the view opens. */
  @Test
  fun `corrupted links fail cleanly`() {
    val parsed = fuzz(load("links.pdf", "links-all.pdf", "outline.pdf")) { PdfLinkReader(it).read() }
    assertTrue("parsed $parsed of 500", parsed > 100)
  }

  @Test
  fun `corrupted annotations fail cleanly`() {
    val parsed = fuzz(load("annotations.pdf", "forms.pdf", "forms-compressed.pdf")) { document ->
      AnnotationLayerWriter(document).write { ByteArrayOutputStream() }
    }
    assertTrue("parsed $parsed of 500", parsed > 100)
  }

  @Test
  fun `corrupted forms fail cleanly`() {
    val parsed = fuzz(load("forms.pdf", "forms-compressed.pdf", "forms-boxes.pdf")) { PdfFormReader(it).read() }
    assertTrue("parsed $parsed of 500", parsed > 100)
  }

  /**
   * What byte flips cannot produce: chains of up to 2,000 objects of mixed
   * kinds, each needed to read the one before ([deepChainDocument]), below
   * up to 80 levels of outline, page tree and field tree, half of them with
   * a broken `startxref` (the rebuild). Every reader runs on a small stack
   * and must end in a result or a [PdfFormatException] within 2 s.
   */
  @Test
  fun `deep object chains fail cleanly`() {
    val readers = listOf<(PdfDocumentReader) -> Unit>(
      { PdfLinkReader(it).read() },
      { PdfOutlineReader(it).read() },
      { PdfFormReader(it).read() },
      { PdfInfoReader(it).read() },
      { PdfPageSizeReader(it).read() },
      { AnnotationLayerWriter(it).write { ByteArrayOutputStream() } },
    )
    val random = Random(20261014)
    var parsed = 0
    repeat(60) { iteration ->
      val chain = List(random.nextInt(2_000)) { ChainStep.entries.random(random) }
      var bytes = deepChainDocument(chain, nesting = 1 + random.nextInt(80))
      if (iteration % 2 == 1) {
        bytes = bytes.toString(Charsets.ISO_8859_1)
          .replace(Regex("startxref\n\\d+"), "startxref\n999999999")
          .toByteArray(Charsets.ISO_8859_1)
      }
      readers.forEachIndexed { index, read ->
        val started = System.nanoTime()
        try {
          onSmallStack { read(PdfDocumentReader(ByteArraySource(bytes))) }
          parsed++
        } catch (expected: PdfFormatException) {
          // Fine.
        }
        val millis = (System.nanoTime() - started) / 1_000_000
        assertTrue("iteration $iteration, reader $index took $millis ms", millis < 2_000)
      }
    }
    // Only a page tree deeper than the readers' limit fails.
    assertTrue("parsed $parsed of 300", parsed > 250)
  }

  /**
   * Objects whose parse runs on to the end of the file ([PdfReadTimeTest]),
   * mixed: up to 3,000 streams without `endstream` and unterminated literal
   * and hex strings, in the file or in an object stream, behind up to
   * 20,000 links, form fields, the outline, the crop box and an
   * information entry, half of the files with a broken `startxref` (the
   * rebuild). Every reader must end in a result or a [PdfFormatException]
   * within 2 s.
   */
  @Test
  fun `runaway objects end quickly`() {
    val readers = listOf<(PdfDocumentReader) -> Unit>(
      { PdfLinkReader(it).read() },
      { PdfOutlineReader(it).read() },
      { PdfFormReader(it).read() },
      { PdfInfoReader(it).read() },
      { PdfPageSizeReader(it).read() },
      { AnnotationLayerWriter(it).write { ByteArrayOutputStream() } },
    )
    val random = Random(20261016)
    repeat(40) { iteration ->
      val pdf = TestPdfWriter()
      val catalog = pdf.reserve()
      val pages = pdf.reserve()
      val page = pdf.reserve()
      val info = pdf.reserve()
      val objectStream = pdf.reserve().also { pdf.objectStream(it, "") }
      val runaways = List(1 + random.nextInt(3_000)) { pdf.reserve() }
      for (number in runaways) {
        val body = listOf("(", "<", "<< /Subtype /Link /Contents (", "<< /Subtype /Link >>\nstream\n").random(random)
        if ("stream" !in body && random.nextBoolean()) pdf.addCompressed(number, objectStream, body) else pdf.add(number, body)
      }
      fun reference() = "${runaways.random(random)} 0 R"
      val references = List(random.nextInt(20_000)) { reference() }.joinToString(" ")
      pdf.add(catalog, "<< /Type /Catalog /Pages $pages 0 R /Outlines ${reference()} /AcroForm << /Fields [$references] >> >>")
      pdf.add(pages, "<< /Type /Pages /Kids [$page 0 R] /Count 1 >>")
      pdf.add(page, "<< /Type /Page /Parent $pages 0 R /MediaBox [0 0 200 300] /CropBox ${reference()} /Annots [$references] >>")
      pdf.add(info, "<< /Title ${reference()} >>")
      var bytes = pdf.build("/Root $catalog 0 R /Info $info 0 R")
      if (iteration % 2 == 1) {
        bytes = bytes.toString(Charsets.ISO_8859_1)
          .replace(Regex("startxref\n\\d+"), "startxref\n999999999")
          .toByteArray(Charsets.ISO_8859_1)
      }
      readers.forEachIndexed { index, read ->
        val started = System.nanoTime()
        try {
          read(PdfDocumentReader(ByteArraySource(bytes)))
        } catch (expected: PdfFormatException) {
          // Fine.
        }
        val millis = (System.nanoTime() - started) / 1_000_000
        assertTrue("iteration $iteration, reader $index took $millis ms", millis < 2_000)
      }
    }
  }

  /**
   * Many references into one object: up to 300 links, form fields and
   * outline titles, the crop box and an information entry are one of up to
   * 3 objects, under its own number or another ([aliasedDocument]) — an
   * array or a dictionary of up to 200,000 values, nested up to 40 deep, in
   * the file or in an object stream with up to 4 MB of padding, half of the
   * files with a broken `startxref` (the rebuild). Read in a JVM with a
   * heap of 128 MB ([readManyReferences]): every reader must end in a
   * result or a [PdfFormatException] within 2 s.
   */
  @Test
  fun `many references into one object end in a small heap`() {
    assertEquals(listOf("ok"), runInHeapOf(128, "fuzz"))
  }
}

/** The reads of `many references into one object end in a small heap`, in this JVM: the first that did not end as it must, or null. */
internal fun readManyReferences(): String? {
  val random = Random(20261121)
  repeat(6) { iteration ->
    val value = listOf("[]", "0 ", "/Name ", "() ", "(text) ", "<<>>", "1 0 R ", "[[]]", "<< /K 1 >>").random(random)
    val body = when (random.nextInt(3)) {
      0 -> "[" + value.repeat(random.nextInt(200_000)) + "]"
      1 -> buildString {
        append("<<")
        repeat(random.nextInt(100_000)) { append("/K").append(it).append(' ').append(value) }
        append(">>")
      }
      else -> (1 + random.nextInt(40)).let { depth -> "[".repeat(depth) + value.repeat(random.nextInt(200_000)) + "]".repeat(depth) }
    }
    val compressed = random.nextBoolean()
    val padding = if (compressed) random.nextInt(4 * 1024 * 1024) else 0
    var bytes = aliasedDocument(1 + random.nextInt(300), aliased = { random.nextInt(4) > 0 }) { pdf ->
      val stream = if (compressed) pdf.reserve().also { pdf.objectStream(it, "", padding, deflate = true) } else null
      List(1 + random.nextInt(3)) {
        pdf.reserve().also { number -> if (stream != null) pdf.addCompressed(number, stream, body) else pdf.add(number, body) }
      }
    }
    if (iteration % 2 == 1) {
      bytes = bytes.toString(Charsets.ISO_8859_1)
        .replace(Regex("startxref\n\\d+"), "startxref\n999999999")
        .toByteArray(Charsets.ISO_8859_1)
    }
    for ((name, read) in READERS) {
      val started = System.nanoTime()
      val end = endOf { read(PdfDocumentReader(ByteArraySource(bytes))) }
      val millis = (System.nanoTime() - started) / 1_000_000
      if (end == ReadEnd.OUT_OF_MEMORY) return "iteration $iteration, $name ran out of memory"
      if (millis >= 2_000) return "iteration $iteration, $name took $millis ms"
    }
  }
  return null
}
