package com.margelo.nitro.betterpdf.outline.security

import com.margelo.nitro.betterpdf.outline.ByteArraySource
import com.margelo.nitro.betterpdf.outline.PdfCrossReferences
import com.margelo.nitro.betterpdf.outline.PdfDocumentReader
import com.margelo.nitro.betterpdf.outline.PdfFormReader
import com.margelo.nitro.betterpdf.outline.PdfInfoReader
import com.margelo.nitro.betterpdf.outline.PdfLinkReader
import com.margelo.nitro.betterpdf.outline.PdfObject
import com.margelo.nitro.betterpdf.outline.PdfOutlineReader
import com.margelo.nitro.betterpdf.outline.PdfPageSizeReader

/**
 * The fixtures of benchmarks/encrypted-fixtures/qpdf-encrypted.py: one
 * document, encrypted by qpdf in every variant, and unprotected.
 */
internal object EncryptedFixtures {
  const val USER = "user-pass"
  const val OWNER = "owner-pass"

  /** Every variant protected by [USER] and [OWNER]. */
  val PROTECTED = listOf(
    "r2-rc4-40",
    "r3-rc4-128",
    "r3-no-print",
    "r4-rc4-128-cleartext-metadata",
    "r4-rc4-128-cleartext-metadata-object-streams",
    "r4-aes-128",
    "r4-aes-128-cleartext-metadata",
    "r5-aes-256",
    "r6-aes-256",
    "r6-aes-256-cleartext-metadata",
    "r6-aes-256-object-streams",
  )

  fun bytes(name: String): ByteArray =
    EncryptedFixtures::class.java.getResourceAsStream("/outline/security/$name.pdf")!!.use { it.readBytes() }

  /** A reader of [bytes], opened with [password]. */
  fun reader(bytes: ByteArray, password: String?): PdfDocumentReader {
    val source = ByteArraySource(bytes)
    val crossReferences = PdfCrossReferences.read(source)
    return PdfDocumentReader(source, crossReferences, PdfDecryption.open(source, crossReferences, password))
  }

  fun reader(name: String, password: String?): PdfDocumentReader = reader(bytes(name), password)

  /** Everything the readers make of a document, and its first page's content and its XMP metadata as decoded. */
  fun contents(open: () -> PdfDocumentReader): List<Any?> {
    val document = open()
    val catalog = document.resolve(document.trailer["Root"]) as PdfObject.Dictionary
    val pages = document.resolve(catalog["Pages"]) as PdfObject.Dictionary
    val firstPage = document.resolve((document.resolve(pages["Kids"]) as PdfObject.Array).items.first()) as PdfObject.Dictionary
    val content = document.streamData(document.resolve(firstPage["Contents"]) as PdfObject.Stream)
    val metadata = document.streamData(document.resolve(catalog["Metadata"]) as PdfObject.Stream)
    return listOf(
      PdfOutlineReader(open()).read(),
      PdfInfoReader(open()).read(),
      PdfLinkReader(open()).read(),
      PdfFormReader(open()).read(),
      PdfPageSizeReader(open()).read(),
      content.toString(Charsets.ISO_8859_1),
      metadata.toString(Charsets.UTF_8),
    )
  }

  val plainContents: List<Any?> by lazy { contents { PdfDocumentReader(ByteArraySource(bytes("plain"))) } }
}
