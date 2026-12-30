package com.margelo.nitro.betterpdf.outline.security

import java.io.ByteArrayOutputStream
import java.util.Locale

/**
 * [original] with objects appended as an incremental update (ISO 32000-2
 * §7.5.6): a cross-reference section for them and a trailer of [trailer]
 * entries with `/Prev`. [objects] are written as given, `n g obj` included.
 */
internal fun incrementalUpdate(original: ByteArray, objects: List<Pair<Int, String>>, trailer: String): ByteArray {
  val text = original.toString(Charsets.ISO_8859_1)
  val previous = text.substring(text.lastIndexOf("startxref") + "startxref".length).trim().lineSequence().first().trim()
  val out = ByteArrayOutputStream()
  out.write(original)
  out.write("\n".toByteArray())
  val offsets = objects.map { (number, body) ->
    val offset = out.size()
    out.write(body.toByteArray(Charsets.ISO_8859_1))
    out.write("\n".toByteArray())
    number to offset
  }
  val xref = out.size()
  val table = StringBuilder("xref\n")
  for ((number, offset) in offsets) {
    val generation = objects.first { it.first == number }.second.trim().split(Regex("\\s+"))[1].toInt()
    table.append("$number 1\n%010d %05d n \n".format(Locale.ROOT, offset, generation))
  }
  table.append("trailer\n<< $trailer /Prev $previous >>\nstartxref\n$xref\n%%EOF\n")
  out.write(table.toString().toByteArray(Charsets.ISO_8859_1))
  return out.toByteArray()
}
