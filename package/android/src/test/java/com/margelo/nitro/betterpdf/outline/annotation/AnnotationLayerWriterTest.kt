package com.margelo.nitro.betterpdf.outline.annotation

import com.margelo.nitro.betterpdf.outline.ByteArraySource
import com.margelo.nitro.betterpdf.outline.PdfCrossReferences
import com.margelo.nitro.betterpdf.outline.PdfDocumentReader
import com.margelo.nitro.betterpdf.outline.PdfObject
import com.margelo.nitro.betterpdf.outline.PdfPageGeometry
import com.margelo.nitro.betterpdf.outline.PdfPageTree
import com.margelo.nitro.betterpdf.outline.security.PdfDecryption
import java.io.ByteArrayOutputStream
import java.io.InterruptedIOException
import java.util.Locale
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

/** Fixtures: benchmarks/generate-fixtures.mjs `annotations` and `forms*`. */
class AnnotationLayerWriterTest {
  private class Layer(val bytes: ByteArray?, val pages: List<Int>)

  private fun fixture(name: String): ByteArray = checkNotNull(javaClass.getResourceAsStream("/outline/$name.pdf")).readBytes()

  private fun reader(bytes: ByteArray, password: String? = null): PdfDocumentReader {
    val source = ByteArraySource(bytes)
    val crossReferences = PdfCrossReferences.read(source)
    return PdfDocumentReader(source, crossReferences, PdfDecryption.open(source, crossReferences, password))
  }

  private fun pagesOf(reader: PdfDocumentReader): List<PdfPageGeometry> =
    PdfPageTree(reader, reader.resolve(reader.trailer["Root"]) as PdfObject.Dictionary).pages

  private fun layerOf(bytes: ByteArray, password: String? = null, isCancelled: () -> Boolean = { false }): Layer {
    var out: ByteArrayOutputStream? = null
    val pages = AnnotationLayerWriter(reader(bytes, password), isCancelled).write { ByteArrayOutputStream().also { out = it } }
    return Layer(out?.toByteArray(), pages)
  }

  /** What [layer]'s page draws: each appearance's matrix and data. */
  private fun drawings(layer: PdfDocumentReader, page: Int): List<Pair<List<Double>, String>> {
    val dictionary = layer.resolve(PdfObject.Reference(pagesOf(layer)[page].number, 0)) as PdfObject.Dictionary
    val resources = dictionary["Resources"] as PdfObject.Dictionary
    val xObjects = resources["XObject"] as PdfObject.Dictionary
    val content = layer.streamData(layer.resolve(dictionary["Contents"]) as PdfObject.Stream).toString(Charsets.ISO_8859_1)
    return DRAWING.findAll(content).map { match ->
      val stream = layer.resolve(xObjects[match.groupValues[2]]) as PdfObject.Stream
      assertEquals(PdfObject.Name("Form"), stream.dictionary["Subtype"])
      match.groupValues[1].split(" ").map(String::toDouble) to layer.streamData(stream).toString(Charsets.ISO_8859_1)
    }.toList()
  }

  private fun drawings(bytes: ByteArray, password: String? = null): List<List<Pair<List<Double>, String>>> {
    val layer = layerOf(bytes, password)
    val reader = reader(checkNotNull(layer.bytes))
    return layer.pages.indices.map { drawings(reader, it) }
  }

  @Test
  fun `every kind of annotation is drawn from its appearance, where it is on the page`() {
    val drawn = drawings(fixture("annotations")).single()
    assertEquals(12, drawn.size)
    assertEquals(listOf(1.0, 0.0, 0.0, 1.0, 300.0, 760.0), drawn[0].first)
    assertTrue(drawn[0].second.startsWith("1 0 0 RG 3 w 2 2"))
    assertTrue(drawn[10].second.contains("(APPROVED) Tj"))
    assertTrue(drawn[11].second.contains("(Jan Kowalski) Tj"))
  }

  @Test
  fun `the fonts appearances use come along`() {
    val layer = reader(checkNotNull(layerOf(fixture("annotations")).bytes))
    val page = layer.resolve(PdfObject.Reference(pagesOf(layer).single().number, 0)) as PdfObject.Dictionary
    val xObjects = (page["Resources"] as PdfObject.Dictionary)["XObject"] as PdfObject.Dictionary
    val stamp = layer.resolve(xObjects["A10"]) as PdfObject.Stream
    val fonts = (stamp.dictionary["Resources"] as PdfObject.Dictionary)["Font"] as PdfObject.Dictionary
    assertEquals(PdfObject.Name("Helvetica"), (layer.resolve(fonts["F1"]) as PdfObject.Dictionary)["BaseFont"])
  }

  @Test
  fun `a form draws the same compressed and password-protected, unencrypted`() {
    val expected = drawings(fixture("forms"))
    assertTrue(expected.sumOf { it.size } > 5)
    assertEquals(expected, drawings(fixture("forms-compressed")))
    assertEquals(expected, drawings(fixture("forms-encrypted"), "secret"))
    val layer = checkNotNull(layerOf(fixture("forms-encrypted"), "secret").bytes)
    assertFalse(layer.toString(Charsets.ISO_8859_1).contains("/Encrypt"))
  }

  @Test
  fun `pages keep their displayed box and rotation, and only pages with annotations are there`() {
    val appearance = stream("/BBox [0 0 10 10]", "0 0 10 10 re f")
    val bytes = document(
      pages = listOf(
        "/MediaBox [0 0 300 400]",
        "/MediaBox [0 0 300 400] /CropBox [20.5 30 280 500] /Rotate -90 /Annots [<</Subtype /Ink /Rect [30 40 50 60] /AP <</N 100 0 R>>>>]",
        "/MediaBox [0 0 300 400] /Annots []",
      ),
      objects = mapOf(100 to appearance),
    )
    val layer = layerOf(bytes)
    assertEquals(listOf(1), layer.pages)
    val original = pagesOf(reader(bytes))[1]
    val drawn = pagesOf(reader(checkNotNull(layer.bytes))).single()
    assertArrayEquals(original.box, drawn.box, 0f)
    assertArrayEquals(floatArrayOf(20.5f, 30f, 280f, 400f), drawn.box, 0f)
    assertEquals(3, drawn.quarterTurns)
  }

  @Test
  fun `a document without anything to draw writes nothing`() {
    for (annotations in listOf("", "/Annots [<</Subtype /Link /Rect [0 0 10 10]>>]", "/Annots 99 0 R")) {
      val layer = layerOf(document(listOf("/MediaBox [0 0 300 400] $annotations")))
      assertEquals(emptyList<Int>(), layer.pages)
      assertNull(layer.bytes)
    }
  }

  @Test
  fun `hidden annotations, pop-ups and ones without a usable appearance are not drawn`() {
    val rect = "/Rect [10 10 20 20]"
    val ap = "/AP <</N 100 0 R>>"
    val left = listOf(
      "/Subtype /Ink /F 2 $rect $ap",
      "/Subtype /Ink /F 32 $rect $ap",
      "/Subtype /Popup $rect $ap",
      "/Subtype /Ink $rect",
      "/Subtype /Ink /Rect [10 10 10 20] $ap",
      "/Subtype /Ink $rect /AP <</N 101 0 R>>",
      "/Subtype /Ink $rect /AP <</N 99 0 R>>",
    )
    val kept = "/Subtype /Ink /F 4 $rect $ap"
    val bytes = document(
      listOf("/MediaBox [0 0 300 400] /Annots [${(left + kept).joinToString(" ") { "<<$it>>" }}]"),
      mapOf(100 to stream("/BBox [0 0 10 10]", "kept"), 101 to stream("/BBox [0 0 0 10]", "empty")),
    )
    assertEquals(listOf("kept"), drawings(bytes).single().map { it.second })
  }

  @Test
  fun `the state shown is the annotation's, its field's, or off`() {
    val ap = "/Subtype /Widget /Rect [0 0 10 10] /AP <</N <</On 100 0 R /Off 101 0 R>>>>"
    val states = listOf("/AS /On", "/AS /Off", "/AS /Unknown", "", "/V /On", "/Parent 102 0 R")
    val bytes = document(
      listOf("/MediaBox [0 0 300 400] /Annots [${states.joinToString(" ") { "<<$ap $it>>" }}]"),
      mapOf(100 to stream("/BBox [0 0 10 10]", "on"), 101 to stream("/BBox [0 0 10 10]", "off"), 102 to "<</V /On>>"),
    )
    assertEquals(listOf("on", "off", "off", "off", "on", "on"), drawings(bytes).single().map { it.second })
  }

  @Test
  fun `an appearance is turned by its matrix, then fitted to the rectangle`() {
    // A quarter turn: the 100 x 20 box covers x -20…0 and y 0…100.
    val bytes = document(
      listOf("/MediaBox [0 0 300 400] /Annots [<</Subtype /Stamp /Rect [50 60 90 260] /AP <</N 100 0 R>>>>]"),
      mapOf(100 to stream("/BBox [0 0 100 20] /Matrix [0 1 -1 0 0 0]", "turned")),
    )
    assertEquals(listOf(2.0, 0.0, 0.0, 2.0, 90.0, 60.0), drawings(bytes).single().single().first)
  }

  @Test
  fun `an appearance that refers to a page does not bring the document along`() {
    val bytes = document(
      listOf("/MediaBox [0 0 300 400] /Annots [<</Subtype /Ink /Rect [0 0 10 10] /AP <</N 100 0 R>>>>]"),
      mapOf(100 to stream("/BBox [0 0 10 10] /StructParent 4 /Metadata 101 0 R /Page 3 0 R", "x"), 101 to stream("", "SECRET")),
    )
    val layer = checkNotNull(layerOf(bytes).bytes)
    assertFalse(layer.toString(Charsets.ISO_8859_1).contains("SECRET"))
    assertEquals(1, pagesOf(reader(layer)).size)
  }

  @Test
  fun `annotations of a layer that is off stay off`() {
    val bytes = document(
      listOf("/MediaBox [0 0 300 400] /Annots [<</Subtype /Ink /Rect [0 0 10 10] /OC 101 0 R /AP <</N 100 0 R>>>>]"),
      mapOf(100 to stream("/BBox [0 0 10 10]", "x"), 101 to "<</Type /OCG /Name (Notes)>>"),
      catalog = "/OCProperties <</OCGs [101 0 R] /D <</OFF [101 0 R]>>>>",
    )
    val layer = reader(checkNotNull(layerOf(bytes).bytes))
    val page = layer.resolve(PdfObject.Reference(pagesOf(layer).single().number, 0)) as PdfObject.Dictionary
    val group = ((page["Resources"] as PdfObject.Dictionary)["Properties"] as PdfObject.Dictionary)["O0"]
    val properties = (layer.resolve(layer.trailer["Root"]) as PdfObject.Dictionary)["OCProperties"] as PdfObject.Dictionary
    assertEquals(PdfObject.Array(listOf(checkNotNull(group))), (properties["D"] as PdfObject.Dictionary)["OFF"])
    val content = layer.streamData(layer.resolve(page["Contents"]) as PdfObject.Stream).toString(Charsets.ISO_8859_1)
    assertTrue(content, content.matches(Regex("""/OC /O0 BDC q .* cm /A0 Do Q EMC\s*""")))
  }

  @Test
  fun `a cancelled write ends`() {
    assertThrows(InterruptedIOException::class.java) { layerOf(fixture("forms"), isCancelled = { true }) }
  }

  private fun stream(entries: String, data: String): String = "<<$entries /Length ${data.length}>>\nstream\n$data\nendstream"

  private fun document(pages: List<String>, objects: Map<Int, String> = emptyMap(), catalog: String = ""): ByteArray {
    val all = sortedMapOf(
      1 to "<</Type /Catalog /Pages 2 0 R $catalog>>",
      2 to "<</Type /Pages /Count ${pages.size} /Kids [${pages.indices.joinToString(" ") { "${3 + it} 0 R" }}]>>",
    )
    pages.forEachIndexed { index, entries -> all[3 + index] = "<</Type /Page /Parent 2 0 R $entries>>" }
    all.putAll(objects)
    val text = StringBuilder("%PDF-1.7\n")
    val rows = StringBuilder()
    for ((number, value) in all) {
      rows.append("$number 1\n%010d 00000 n \n".format(Locale.ROOT, text.length))
      text.append("$number 0 obj\n$value\nendobj\n")
    }
    val start = text.length
    text.append("xref\n0 1\n0000000000 65535 f \n${rows}trailer\n<</Size 200 /Root 1 0 R>>\nstartxref\n$start\n%%EOF\n")
    return text.toString().toByteArray(Charsets.ISO_8859_1)
  }

  private companion object {
    val DRAWING = Regex("""q ([-\d. ]+) cm /(A\d+) Do Q""")
  }
}
