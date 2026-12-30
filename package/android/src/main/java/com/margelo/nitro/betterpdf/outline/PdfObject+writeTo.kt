package com.margelo.nitro.betterpdf.outline

import java.io.OutputStream
import java.math.BigDecimal

/**
 * Writes this object in PDF syntax (ISO 32000-2 §7.3): strings in hex,
 * names escaped, numbers in plain notation (never `1.0E-6`). A stream's
 * dictionary only; its data is the caller's.
 */
internal fun PdfObject.writeTo(out: OutputStream) {
  fun write(text: String) = out.write(text.toByteArray(Charsets.ISO_8859_1))
  when (this) {
    PdfObject.Null -> write("null")
    is PdfObject.Bool -> write(if (value) "true" else "false")
    is PdfObject.Number -> write(
      when {
        intValue != null -> intValue.toString()
        !value.isFinite() -> "0"
        value == Math.floor(value) && Math.abs(value) < 1e18 -> value.toLong().toString()
        else -> BigDecimal.valueOf(value).stripTrailingZeros().toPlainString()
      },
    )
    is PdfObject.Name -> {
      out.write('/'.code)
      for (char in value) {
        val code = char.code and 0xff
        if (code in 0x21..0x7e && !PdfParser.isDelimiter(code) && code != '#'.code) out.write(code) else write("#%02X".format(code))
      }
    }
    is PdfObject.Str -> {
      out.write('<'.code)
      for (byte in bytes) {
        out.write(HEX[(byte.toInt() shr 4) and 0xf].code)
        out.write(HEX[byte.toInt() and 0xf].code)
      }
      out.write('>'.code)
    }
    is PdfObject.Array -> {
      out.write('['.code)
      items.forEachIndexed { index, item ->
        if (index > 0) out.write(' '.code)
        item.writeTo(out)
      }
      out.write(']'.code)
    }
    is PdfObject.Dictionary -> {
      write("<<")
      for ((key, value) in entries) {
        PdfObject.Name(key).writeTo(out)
        out.write(' '.code)
        value.writeTo(out)
      }
      write(">>")
    }
    is PdfObject.Reference -> write("$number $generation R")
    is PdfObject.Stream -> dictionary.writeTo(out)
  }
}

private const val HEX = "0123456789ABCDEF"
