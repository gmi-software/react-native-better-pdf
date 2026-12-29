package com.margelo.nitro.betterpdf.outline.annotation

import com.margelo.nitro.betterpdf.outline.PdfDocumentReader
import com.margelo.nitro.betterpdf.outline.PdfObject
import com.margelo.nitro.betterpdf.outline.PdfPageTree

/**
 * What an annotation shows: its appearance [stream] (a form XObject), the
 * [matrix] that puts it on the page, and its optional content.
 */
internal class AnnotationAppearance private constructor(
  val stream: PdfObject.Reference,
  val matrix: DoubleArray,
  val optionalContent: PdfObject?,
) {
  companion object {
    private const val FLAG_HIDDEN = 2
    private const val FLAG_NO_VIEW = 32
    private val POPUP = PdfObject.Name("Popup")
    private val IDENTITY = doubleArrayOf(1.0, 0.0, 0.0, 1.0, 0.0, 0.0)

    /** The normal appearance of [annotation] (ISO 32000-2 §12.5.5); null when it shows none on screen. */
    fun of(annotation: PdfObject.Dictionary, document: PdfDocumentReader): AnnotationAppearance? {
      if (document.resolve(annotation["Subtype"]) == POPUP) return null
      val flags = (document.resolve(annotation["F"]) as? PdfObject.Number)?.intValue ?: 0
      if (flags and (FLAG_HIDDEN or FLAG_NO_VIEW) != 0) return null
      val normal = (document.resolve(annotation["AP"]) as? PdfObject.Dictionary)?.get("N")
      val reference = when (val resolved = document.resolve(normal)) {
        is PdfObject.Stream -> normal
        is PdfObject.Dictionary -> resolved[stateOf(annotation, resolved, document)]
        else -> null
      } as? PdfObject.Reference ?: return null
      val stream = document.resolve(reference) as? PdfObject.Stream ?: return null
      val box = PdfPageTree.rectangleOf(document, stream.dictionary["BBox"]) ?: return null
      val rect = PdfPageTree.rectangleOf(document, annotation["Rect"]) ?: return null
      val matrix = placement(box, matrixOf(stream.dictionary["Matrix"], document), rect) ?: return null
      return AnnotationAppearance(reference, matrix, annotation["OC"])
    }

    /** The state shown of [appearances], as PDFium picks it: `/AS`, else the field's value, else off. */
    private fun stateOf(annotation: PdfObject.Dictionary, appearances: PdfObject.Dictionary, document: PdfDocumentReader): String {
      fun name(value: PdfObject?) = (document.resolve(value) as? PdfObject.Name)?.value
      val state = name(annotation["AS"])
        ?: name(annotation["V"])
        ?: name((document.resolve(annotation["Parent"]) as? PdfObject.Dictionary)?.get("V"))
      return state?.takeIf { it in appearances.entries } ?: "Off"
    }

    /** The bounds of [box] as [matrix] turns it, fitted to [rect]; null when either is empty. */
    private fun placement(box: FloatArray, matrix: DoubleArray, rect: FloatArray): DoubleArray? {
      val corners = listOf(box[0] to box[1], box[2] to box[1], box[0] to box[3], box[2] to box[3])
      val xs = corners.map { (x, y) -> matrix[0] * x + matrix[2] * y + matrix[4] }
      val ys = corners.map { (x, y) -> matrix[1] * x + matrix[3] * y + matrix[5] }
      val width = xs.max() - xs.min()
      val height = ys.max() - ys.min()
      if (!(width > 0 && height > 0 && rect[2] > rect[0] && rect[3] > rect[1])) return null
      val scaleX = (rect[2] - rect[0]) / width
      val scaleY = (rect[3] - rect[1]) / height
      return doubleArrayOf(scaleX, 0.0, 0.0, scaleY, rect[0] - xs.min() * scaleX, rect[1] - ys.min() * scaleY)
        .takeIf { numbers -> numbers.all(Double::isFinite) }
    }

    private fun matrixOf(value: PdfObject?, document: PdfDocumentReader): DoubleArray {
      val items = (document.resolve(value) as? PdfObject.Array)?.items ?: return IDENTITY
      val numbers = items.mapNotNull { (document.resolve(it) as? PdfObject.Number)?.value }
      return if (items.size == 6 && numbers.size == 6) numbers.toDoubleArray() else IDENTITY
    }
  }
}
