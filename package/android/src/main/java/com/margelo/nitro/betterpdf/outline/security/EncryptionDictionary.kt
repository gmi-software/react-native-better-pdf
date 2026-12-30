package com.margelo.nitro.betterpdf.outline.security

import com.margelo.nitro.betterpdf.outline.EncryptedPdfException
import com.margelo.nitro.betterpdf.outline.PdfObject

/**
 * The parameters of a standard security handler (ISO 32000-2 §7.6.4),
 * checked: what the file declares is untrusted, so sizes and ranges are
 * validated here and nothing later indexes beyond them.
 */
internal class EncryptionDictionary private constructor(
  val revision: Int,
  /** The file key's length in bytes: 5–16, or 32 from revision 5. */
  val keyLength: Int,
  val owner: ByteArray,
  val user: ByteArray,
  val ownerKey: ByteArray?,
  val userKey: ByteArray?,
  val permissions: Int,
  val encryptMetadata: Boolean,
  val strings: CryptMethod,
  val streams: CryptMethod,
  /** Embedded files, when `/EFF` gives them a filter of their own. */
  val embeddedFiles: CryptMethod,
  /** The named crypt filters, for streams that name one (`/Crypt` filter). */
  val filters: Map<String, CryptMethod>,
  /** The first element of the trailer's `/ID`; empty when it has none. */
  val documentId: ByteArray,
) {
  companion object {
    /**
     * @param resolve follows references in [dictionary].
     * @throws EncryptedPdfException.Unsupported for other handlers and
     *   parameters out of range.
     */
    fun parse(dictionary: PdfObject.Dictionary, trailer: PdfObject.Dictionary, resolve: (PdfObject?) -> PdfObject?): EncryptionDictionary {
      fun int(key: String): Int? = (resolve(dictionary[key]) as? PdfObject.Number)?.intValue
      fun bytes(key: String): ByteArray? = (resolve(dictionary[key]) as? PdfObject.Str)?.bytes
      fun unsupported(message: String): Nothing = throw EncryptedPdfException.Unsupported(message)

      val filter = (resolve(dictionary["Filter"]) as? PdfObject.Name)?.value
      if (filter != "Standard") unsupported("The /${filter ?: "?"} security handler is not supported")
      val version = int("V") ?: 0
      val revision = int("R") ?: unsupported("The encryption revision is missing")
      if (version !in SUPPORTED_VERSIONS) unsupported("Encryption version $version is not supported")
      if (revision !in 2..6 || (version == 5) != (revision >= 5)) unsupported("Encryption revision $revision is not supported")
      val encryptMetadata = (resolve(dictionary["EncryptMetadata"]) as? PdfObject.Bool)?.value ?: true

      val filters = HashMap<String, CryptMethod>()
      val filterLengths = HashMap<String, Int>()
      (resolve(dictionary["CF"]) as? PdfObject.Dictionary)?.entries?.forEach { (name, value) ->
        val filterDictionary = resolve(value) as? PdfObject.Dictionary
        val method = when ((resolve(filterDictionary?.get("CFM")) as? PdfObject.Name)?.value) {
          null, "None" -> CryptMethod.IDENTITY
          "V2" -> CryptMethod.RC4
          "AESV2" -> CryptMethod.AES_128
          "AESV3" -> CryptMethod.AES_256
          // Not supported, which matters only if something uses it.
          else -> return@forEach
        }
        filters[name] = method
        (resolve(filterDictionary?.get("Length")) as? PdfObject.Number)?.intValue?.let { filterLengths[name] = it }
      }
      filters["Identity"] = CryptMethod.IDENTITY
      fun filterName(key: String): String = (resolve(dictionary[key]) as? PdfObject.Name)?.value ?: "Identity"
      fun method(key: String): CryptMethod {
        if (version < 4) return CryptMethod.RC4
        val name = filterName(key)
        val method = filters[name] ?: unsupported("The crypt filter /$name is not defined or supported")
        if ((method == CryptMethod.AES_256) != (version == 5) && method != CryptMethod.IDENTITY) {
          unsupported("The crypt filter /$name does not fit encryption version $version")
        }
        return method
      }
      val strings = method("StrF")
      val streams = method("StmF")
      // A filter not supported leaves them as stored: the document itself is readable.
      val embeddedFiles = if (version < 4 || resolve(dictionary["EFF"]) !is PdfObject.Name) streams else filters[filterName("EFF")] ?: CryptMethod.IDENTITY

      val keyLength = when {
        version == 5 -> 32
        version == 1 || revision == 2 -> 5
        strings == CryptMethod.AES_128 || streams == CryptMethod.AES_128 -> 16
        else -> rc4KeyLength(int("Length"), filterLengths[filterName("StmF")] ?: filterLengths[filterName("StrF")], version)
      }

      val hashLength = if (revision >= 5) 48 else 32
      val owner = bytes("O")?.takeIf { it.size >= hashLength } ?: unsupported("The /O entry is not valid")
      val user = bytes("U")?.takeIf { it.size >= hashLength } ?: unsupported("The /U entry is not valid")
      val ownerKey = if (revision >= 5) bytes("OE")?.takeIf { it.size >= 32 } ?: unsupported("The /OE entry is not valid") else null
      val userKey = if (revision >= 5) bytes("UE")?.takeIf { it.size >= 32 } ?: unsupported("The /UE entry is not valid") else null
      // Producers write /P signed or unsigned: only its 32 bits count. Missing, it is -1, as in PDFium.
      val permissions = (resolve(dictionary["P"]) as? PdfObject.Number)?.value?.toLong()?.toInt() ?: -1
      val documentId = ((resolve(trailer["ID"]) as? PdfObject.Array)?.items?.firstOrNull()?.let(resolve) as? PdfObject.Str)?.bytes
        ?: ByteArray(0)

      return EncryptionDictionary(
        revision = revision,
        keyLength = keyLength,
        owner = owner.copyOf(hashLength),
        user = user.copyOf(hashLength),
        ownerKey = ownerKey?.copyOf(32),
        userKey = userKey?.copyOf(32),
        permissions = permissions,
        encryptMetadata = encryptMetadata,
        strings = strings,
        streams = streams,
        embeddedFiles = embeddedFiles,
        filters = filters,
        documentId = documentId,
      )
    }

    /**
     * An RC4 key's length in bytes: `/Length` in bits (40–128, a multiple
     * of 8). Version 4 has it in the crypt filter, which producers write in
     * bits or bytes; `/Length` is for the versions before.
     */
    private fun rc4KeyLength(length: Int?, filterLength: Int?, version: Int): Int {
      if (version == 4 && filterLength != null) {
        if (filterLength in 5..16) return filterLength
        if (filterLength in 40..128 && filterLength % 8 == 0) return filterLength / 8
      }
      if (length != null && length in 40..128 && length % 8 == 0) return length / 8
      return if (version == 4) 16 else 5
    }

    private val SUPPORTED_VERSIONS = setOf(1, 2, 4, 5)
  }
}
