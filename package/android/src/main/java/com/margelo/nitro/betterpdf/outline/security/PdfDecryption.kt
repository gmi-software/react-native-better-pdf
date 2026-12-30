package com.margelo.nitro.betterpdf.outline.security

import com.margelo.nitro.betterpdf.outline.EncryptedPdfException
import com.margelo.nitro.betterpdf.outline.PdfByteSource
import com.margelo.nitro.betterpdf.outline.PdfCrossReferences
import com.margelo.nitro.betterpdf.outline.PdfDocumentReader
import com.margelo.nitro.betterpdf.outline.PdfFormatException
import com.margelo.nitro.betterpdf.outline.PdfObject
import java.security.MessageDigest

/**
 * The keys of an encrypted document, opened with a password: decrypts the
 * strings and streams of its objects (ISO 32000-2 §7.6). Immutable, so the
 * readers of one document on several threads share it; finding the key is
 * the costly part (revision 6 hashes the password a hundred times).
 */
class PdfDecryption internal constructor(
  private val parameters: EncryptionDictionary,
  private val fileKey: ByteArray,
  /** The encryption dictionary's object number: its strings are not encrypted. */
  internal val encryptionObject: Int?,
) {
  /** Whether strings are encrypted at all (`/StrF /Identity`). */
  internal val encryptsStrings: Boolean get() = parameters.strings != CryptMethod.IDENTITY

  /** [bytes], a string of object [number] [generation] as stored, decrypted. */
  fun decryptString(bytes: ByteArray, number: Int, generation: Int): ByteArray =
    decrypt(parameters.strings, bytes, number, generation)

  /**
   * The crypt filter of a stream with [dictionary] (§7.6.5): the default
   * one, the one for embedded files, the one its `/Crypt` filter names, or
   * none for an XMP metadata stream kept in the clear (`/EncryptMetadata
   * false`).
   */
  internal fun streamMethod(dictionary: PdfObject.Dictionary, resolve: (PdfObject?) -> PdfObject?): CryptMethod {
    if (!parameters.encryptMetadata && resolve(dictionary["Type"]) == METADATA) return CryptMethod.IDENTITY
    val filters = when (val filter = resolve(dictionary["Filter"])) {
      is PdfObject.Name -> listOf(filter)
      is PdfObject.Array -> filter.items.map(resolve)
      else -> emptyList()
    }
    if (filters.firstOrNull() != CRYPT) return if (resolve(dictionary["Type"]) == EMBEDDED_FILE) parameters.embeddedFiles else parameters.streams
    val parameters = when (val decodeParameters = resolve(dictionary["DecodeParms"])) {
      is PdfObject.Array -> resolve(decodeParameters.items.firstOrNull())
      else -> decodeParameters
    } as? PdfObject.Dictionary
    val name = (resolve(parameters?.get("Name")) as? PdfObject.Name)?.value ?: "Identity"
    return this.parameters.filters[name] ?: throw EncryptedPdfException.Unsupported("The crypt filter /$name is not defined or supported")
  }

  /** [data], the stream data of object [number] [generation] as stored, decrypted with [method] ([streamMethod]). */
  internal fun decryptStream(method: CryptMethod, data: ByteArray, number: Int, generation: Int): ByteArray =
    decrypt(method, data, number, generation)

  private fun decrypt(method: CryptMethod, data: ByteArray, number: Int, generation: Int): ByteArray = when (method) {
    CryptMethod.IDENTITY -> data
    CryptMethod.RC4 -> Rc4.apply(objectKey(method, number, generation), data)
    CryptMethod.AES_128, CryptMethod.AES_256 -> Aes.decrypt(objectKey(method, number, generation), data)
  }

  /** Algorithm 1: the key of object [number] [generation]; from revision 5, the file key. */
  internal fun objectKey(method: CryptMethod, number: Int, generation: Int): ByteArray {
    if (method == CryptMethod.AES_256) return fileKey
    val digest = MessageDigest.getInstance("MD5")
    digest.update(fileKey)
    digest.update(byteArrayOf(number.toByte(), (number shr 8).toByte(), (number shr 16).toByte(), generation.toByte(), (generation shr 8).toByte()))
    if (method == CryptMethod.AES_128) digest.update(SALT)
    return digest.digest().copyOf(minOf(fileKey.size + 5, 16))
  }

  companion object {
    /**
     * The decryption of [source]'s document with [password] (null for
     * none); null when it is not encrypted.
     *
     * @throws EncryptedPdfException when the password opens nothing, or
     *   the document uses a security handler not implemented here.
     * @throws PdfFormatException when the encryption dictionary cannot be read.
     */
    fun open(source: PdfByteSource, crossReferences: PdfCrossReferences, password: String?): PdfDecryption? {
      val trailer = crossReferences.trailer
      val reference = trailer["Encrypt"]?.takeIf { it != PdfObject.Null } ?: return null
      // Its strings are stored in the clear: read without decryption.
      val reader = PdfDocumentReader.encryptionReader(source, crossReferences)
      val dictionary = reader.releasing { reader.resolve(reference) } as? PdfObject.Dictionary
        ?: throw PdfFormatException("The encryption dictionary cannot be read")
      val parameters = reader.releasing { EncryptionDictionary.parse(dictionary, trailer, reader::resolve) }
      return PdfDecryption(parameters, StandardSecurityHandler.fileKey(parameters, password), (reference as? PdfObject.Reference)?.number)
        .also { crossReferences.listEncryptedObjectStreams(source, it) }
    }

    /**
     * Whether the document is encrypted with a user password that is not
     * empty: what a reader that takes no password cannot open.
     *
     * @throws EncryptedPdfException.Unsupported for encryption this reader
     *   does not implement.
     */
    fun needsUserPassword(source: PdfByteSource, crossReferences: PdfCrossReferences): Boolean =
      try {
        open(source, crossReferences, password = null)
        false
      } catch (_: EncryptedPdfException.PasswordRequired) {
        true
      }

    private val METADATA = PdfObject.Name("Metadata")
    private val EMBEDDED_FILE = PdfObject.Name("EmbeddedFile")
    private val CRYPT = PdfObject.Name("Crypt")
    private val SALT = byteArrayOf(0x73, 0x41, 0x6C, 0x54)
  }
}
