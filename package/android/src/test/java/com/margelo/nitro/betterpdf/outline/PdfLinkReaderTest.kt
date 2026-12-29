package com.margelo.nitro.betterpdf.outline

import com.margelo.nitro.betterpdf.PageLink
import com.margelo.nitro.betterpdf.PageRect
import com.margelo.nitro.betterpdf.outline.security.PdfDecryption
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Test

/**
 * Fixtures: benchmarks/generate-fixtures.mjs `links` and `links-all`. Areas
 * are in points from the displayed page's top-left (A4: 842 pt tall).
 */
class PdfLinkReaderTest {
  private fun reader(name: String): PdfLinkReader {
    val bytes = javaClass.getResourceAsStream("/outline/$name")!!.use { it.readBytes() }
    val source = ByteArraySource(bytes)
    val crossReferences = PdfCrossReferences.read(source)
    // The encrypted fixtures' password; the others ignore it.
    val document = PdfDocumentReader(source, crossReferences, PdfDecryption.open(source, crossReferences, "secret"))
    return PdfLinkReader(document)
  }

  private fun read(name: String) = reader(name).read()

  private fun area(left: Int, top: Int, right: Int, bottom: Int) =
    PageRect(left.toFloat(), top.toFloat(), right.toFloat(), bottom.toFloat())

  @Test
  fun `a URL action and a GoTo action with an explicit destination`() {
    assertEquals(
      mapOf(
        0 to listOf(
          PageLink.Url(listOf(area(0, 0, 357, 421)), "https://example.com/better-pdf"),
          // [3 0 R /XYZ 0 842 0]: the top-left corner.
          PageLink.Goto(listOf(area(0, 421, 357, 842)), page = 2, x = 0f, y = 0f),
        ),
      ),
      read("links.pdf"),
    )
  }

  /** Page 1's JavaScript action is left out: taps on it are page taps. */
  @Test
  fun `a destination without an action, and a string of the name tree`() {
    assertEquals(
      listOf(
        PageLink.Goto(listOf(area(0, 0, 357, 421)), page = 2),
        PageLink.Goto(listOf(area(0, 421, 357, 842)), page = 3, x = 0f, y = 0f),
      ),
      read("links-all.pdf")[0],
    )
  }

  @Test
  fun `a link across two lines, named destinations, Named actions and a page number`() {
    assertEquals(
      listOf(
        PageLink.Url(listOf(area(40, 72, 400, 97), area(40, 117, 200, 142)), "https://example.com/two-lines"),
        // The catalog's /Dests, /FitH 842: the page's top.
        PageLink.Goto(listOf(area(40, 182, 300, 222)), page = 1, y = 0f),
        // A dictionary in the name tree.
        PageLink.Goto(listOf(area(40, 242, 300, 282)), page = 2),
        // NextPage, PrevPage, FirstPage, LastPage.
        PageLink.Goto(listOf(area(40, 302, 300, 342)), page = 2),
        PageLink.Goto(listOf(area(40, 362, 300, 402)), page = 0),
        PageLink.Goto(listOf(area(40, 422, 300, 462)), page = 0, end = PageLink.DocumentEnd.FIRST),
        PageLink.Goto(listOf(area(40, 482, 300, 522)), page = 4, end = PageLink.DocumentEnd.LAST),
        // The JavaScript action is left out; [4 /Fit] is the fifth page.
        PageLink.Goto(listOf(area(40, 602, 300, 642)), page = 4),
      ),
      read("links-all.pdf")[1],
    )
  }

  @Test
  fun `a rotated page, an annotation in Annots directly, and pages without links`() {
    val links = read("links-all.pdf")
    // Rotate 90: [100 700 300 730] is displayed 30 pt wide and 200 pt tall.
    assertEquals(listOf(PageLink.Url(listOf(area(700, 100, 730, 300)), "https://example.com/rotated")), links[2])
    assertEquals(listOf(PageLink.Goto(listOf(area(40, 102, 300, 142)), page = 2)), links[3])
    assertEquals(setOf(0, 1, 2, 3), links.keys)
    assertEquals(5, reader("links-all.pdf").pageCount)
  }

  // `link-destinations`: page 4 is rotated 90°, page 5 has the crop box [50 100 545 742].
  @Test
  fun `XYZ, FitH, a name-tree XYZ with null members, and Fit`() {
    assertEquals(
      listOf(
        // A GoTo action: [/XYZ 100 500 0].
        PageLink.Goto(listOf(area(0, 0, 357, 421)), page = 2, x = 100f, y = 342f),
        // [/FitH 300].
        PageLink.Goto(listOf(area(0, 421, 357, 842)), page = 2, y = 542f),
        // (middle) in the name tree: [/XYZ null 600 null].
        PageLink.Goto(listOf(area(357, 0, 595, 421)), page = 2, y = 242f),
        PageLink.Goto(listOf(area(357, 421, 595, 842)), page = 2),
      ),
      read("link-destinations.pdf")[0],
    )
  }

  @Test
  fun `every other destination form, on a rotated page and on a cropped page`() {
    val row = { index: Int -> listOf(area(40, 22 + 55 * index, 400, 62 + 55 * index)) }
    assertEquals(
      listOf(
        PageLink.Goto(row(0), page = 2, x = 100f), // XYZ 100 null 0
        PageLink.Goto(row(1), page = 2), // FitB
        PageLink.Goto(row(2), page = 2, y = 442f), // FitBH 400
        PageLink.Goto(row(3), page = 2, x = 200f), // FitV 200
        PageLink.Goto(row(4), page = 2, x = 200f), // FitBV 200
        PageLink.Goto(row(5), page = 2, x = 150f, y = 242f), // FitR 150 300 450 600, its top-left
        // GoTo actions. Rotated: user-space x runs down the displayed page, y across it.
        PageLink.Goto(row(6), page = 3, x = 500f, y = 100f), // XYZ 100 500
        PageLink.Goto(row(7), page = 3, x = 400f), // FitH 400
        PageLink.Goto(row(8), page = 4, x = 50f, y = 242f), // XYZ 100 500, from the crop box
        PageLink.Goto(row(9), page = 2, x = 0f, y = -1158f), // XYZ 0 2000: above the page
        PageLink.Goto(row(10), page = 2, x = 150f, y = 242f), // the catalog's /Dests, FitR 450 600 150 300
        PageLink.Goto(row(11), page = 2), // [/XYZ] without numbers
        PageLink.Goto(row(12), page = 2, x = 100f, y = 342f), // XYZ 100 500 2: the zoom is not kept
      ),
      read("link-destinations.pdf")[1],
    )
  }

  @Test
  fun `NextPage and PrevPage at the file's ends lead just past them`() {
    val pdf = TestPdfWriter()
    val (catalog, pages, page, previous, next) = List(5) { pdf.reserve() }
    pdf.add(catalog, "<< /Type /Catalog /Pages $pages 0 R >>")
    pdf.add(pages, "<< /Type /Pages /Kids [$page 0 R] /Count 1 >>")
    pdf.add(page, "<< /Type /Page /Parent $pages 0 R /MediaBox [0 0 595 842] /Annots [$previous 0 R $next 0 R] >>")
    pdf.add(previous, "<< /Type /Annot /Subtype /Link /Rect [0 0 595 421] /A << /S /Named /N /PrevPage >> >>")
    pdf.add(next, "<< /Type /Annot /Subtype /Link /Rect [0 421 595 842] /A << /S /Named /N /NextPage >> >>")
    val links = PdfLinkReader(PdfDocumentReader(ByteArraySource(pdf.build("/Root $catalog 0 R")))).read()
    assertEquals(
      mapOf(0 to listOf(PageLink.Goto(listOf(area(0, 421, 595, 842)), -1), PageLink.Goto(listOf(area(0, 0, 595, 421)), 1))),
      links,
    )
  }

  @Test
  fun `a document without links`() {
    assertEquals(emptyMap<Int, List<PageLink>>(), read("forms.pdf"))
  }

  @Test
  fun `encrypted documents are decrypted`() = assertEquals(emptyMap<Int, List<PageLink>>(), read("encrypted.pdf"))

  /** A link's areas are its quadrilaterals, up to 256 of them; with more, its rectangle. */
  @Test
  fun `a link of 256 quadrilaterals, and one of 257`() {
    fun links(quads: Int): List<PageLink> {
      val pdf = TestPdfWriter()
      repeat(4) { pdf.reserve() }
      pdf.add(1, "<< /Type /Catalog /Pages 2 0 R >>")
      pdf.add(2, "<< /Type /Pages /Kids [3 0 R] /Count 1 >>")
      pdf.add(3, "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 300] /Annots [4 0 R] >>")
      val points = (0 until quads).joinToString(" ") { "0 $it 10 $it 0 ${it + 1} 10 ${it + 1}" }
      pdf.add(4, "<< /Type /Annot /Subtype /Link /Rect [0 0 50 50] /QuadPoints [$points] /A << /S /URI /URI (https://example.com) >> >>")
      return PdfLinkReader(PdfDocumentReader(ByteArraySource(pdf.build("/Root 1 0 R")))).read().getValue(0)
    }
    assertEquals(List(256) { area(0, 299 - it, 10, 300 - it) }, links(256).single().bounds)
    assertEquals(listOf(area(0, 250, 50, 300)), links(257).single().bounds)
  }
}
