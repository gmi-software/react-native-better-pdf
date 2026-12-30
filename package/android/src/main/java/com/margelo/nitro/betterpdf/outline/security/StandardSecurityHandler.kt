package com.margelo.nitro.betterpdf.outline.security

import com.margelo.nitro.betterpdf.outline.EncryptedPdfException
import com.margelo.nitro.betterpdf.outline.PdfDocEncoding
import java.security.MessageDigest

/**
 * Finds a document's file key from a password (ISO 32000-2 §7.6.4,
 * Algorithms 2–7 and 2.A): the password given as the user's, then as the
 * owner's, then no password, as viewers open a document whose user
 * password is empty whatever was typed.
 */
internal object StandardSecurityHandler {
  /**
   * @throws EncryptedPdfException.PasswordRequired when [password] is null
   *   or empty and the document needs one.
   * @throws EncryptedPdfException.InvalidPassword when it opens nothing.
   */
  fun fileKey(parameters: EncryptionDictionary, password: String?): ByteArray {
    val attempts = if (password.isNullOrEmpty()) listOf("") else listOf(password, "")
    for (attempt in attempts) {
      for (encoded in encodings(parameters.revision, attempt)) {
        userKey(parameters, encoded)?.let { return it }
      }
      for (encoded in encodings(parameters.revision, attempt)) {
        ownerKey(parameters, encoded)?.let { return it }
      }
    }
    throw if (password.isNullOrEmpty()) EncryptedPdfException.PasswordRequired() else EncryptedPdfException.InvalidPassword()
  }

  /**
   * The byte strings [password] may have been encrypted with. Before
   * revision 5 the standard says PDFDocEncoding, but producers also use
   * UTF-8; from revision 5, UTF-8 after SASLprep, and as typed.
   */
  private fun encodings(revision: Int, password: String): List<ByteArray> {
    if (revision >= 5) {
      return listOf(SaslPrep.prepare(password), password).map { it.toByteArray(Charsets.UTF_8).truncated(MAX_UTF8_PASSWORD) }
        .distinctBy { it.toList() }
    }
    return listOfNotNull(pdfDocEncoded(password), password.toByteArray(Charsets.UTF_8)).distinctBy { it.toList() }
  }

  private fun pdfDocEncoded(password: String): ByteArray? {
    val bytes = ByteArray(password.length)
    password.forEachIndexed { index, char -> bytes[index] = (PDF_DOC_CODES[char] ?: return null).toByte() }
    return bytes
  }

  // region Revisions 2–4

  /** Algorithms 2 and 6: the file key when [password] is the user's. */
  private fun userKey(parameters: EncryptionDictionary, password: ByteArray): ByteArray? {
    if (parameters.revision >= 5) return userKeyV5(parameters, password)
    val key = derivedKey(parameters, padded(password))
    return key.takeIf { MessageDigest.isEqual(userHash(parameters, key), parameters.user.copyOf(if (parameters.revision == 2) 32 else 16)) }
  }

  /** Algorithm 2. */
  private fun derivedKey(parameters: EncryptionDictionary, padded: ByteArray): ByteArray {
    val digest = MessageDigest.getInstance("MD5")
    digest.update(padded)
    digest.update(parameters.owner, 0, 32)
    val p = parameters.permissions
    digest.update(byteArrayOf(p.toByte(), (p shr 8).toByte(), (p shr 16).toByte(), (p shr 24).toByte()))
    digest.update(parameters.documentId)
    if (parameters.revision >= 4 && !parameters.encryptMetadata) digest.update(NO_METADATA_ENCRYPTION)
    var hash = digest.digest()
    if (parameters.revision >= 3) repeat(50) { hash = PasswordHash.md5(hash.copyOf(parameters.keyLength)) }
    return hash.copyOf(parameters.keyLength)
  }

  /** Algorithms 4 and 5: `/U` as [key] makes it (its first 16 bytes from revision 3). */
  private fun userHash(parameters: EncryptionDictionary, key: ByteArray): ByteArray {
    if (parameters.revision == 2) return Rc4.apply(key, PADDING)
    return rc4Rounds(key, PasswordHash.md5(PADDING, parameters.documentId), 1..19)
  }

  /** Algorithm 7: the owner's password decrypts `/O` to the user's. */
  private fun ownerKey(parameters: EncryptionDictionary, password: ByteArray): ByteArray? {
    if (parameters.revision >= 5) return ownerKeyV5(parameters, password)
    var hash = PasswordHash.md5(padded(password))
    if (parameters.revision >= 3) repeat(50) { hash = PasswordHash.md5(hash) }
    val key = hash.copyOf(parameters.keyLength)
    val owner = parameters.owner.copyOf(32)
    val userPassword = if (parameters.revision == 2) Rc4.apply(key, owner) else rc4Rounds(key, owner, 19 downTo 0)
    return userKey(parameters, userPassword)
  }

  /** RC4 of [data] with [key] XORed with each of [rounds]. */
  private fun rc4Rounds(key: ByteArray, data: ByteArray, rounds: IntProgression): ByteArray {
    var result = if (rounds.first == 1) Rc4.apply(key, data) else data
    for (round in rounds) result = Rc4.apply(ByteArray(key.size) { (key[it].toInt() xor round).toByte() }, result)
    return result
  }

  private fun padded(password: ByteArray): ByteArray = password.truncated(32) + PADDING.copyOf(32 - minOf(32, password.size))

  // endregion

  // region Revisions 5 and 6

  /** Algorithm 2.A for the user's password. */
  private fun userKeyV5(parameters: EncryptionDictionary, password: ByteArray): ByteArray? {
    val user = parameters.user
    val hash = PasswordHash.compute(parameters.revision, password, user.copyOfRange(32, 40), ByteArray(0))
    if (!MessageDigest.isEqual(hash, user.copyOf(32))) return null
    val key = PasswordHash.compute(parameters.revision, password, user.copyOfRange(40, 48), ByteArray(0))
    return Aes.decryptBlocks(key, checkNotNull(parameters.userKey))
  }

  /** Algorithm 2.A for the owner's password. */
  private fun ownerKeyV5(parameters: EncryptionDictionary, password: ByteArray): ByteArray? {
    val owner = parameters.owner
    val hash = PasswordHash.compute(parameters.revision, password, owner.copyOfRange(32, 40), parameters.user)
    if (!MessageDigest.isEqual(hash, owner.copyOf(32))) return null
    val key = PasswordHash.compute(parameters.revision, password, owner.copyOfRange(40, 48), parameters.user)
    return Aes.decryptBlocks(key, checkNotNull(parameters.ownerKey))
  }

  // endregion

  private fun ByteArray.truncated(size: Int): ByteArray = if (this.size > size) copyOf(size) else this

  /** Revision 5 and 6 passwords: their first 127 bytes count. */
  private const val MAX_UTF8_PASSWORD = 127

  private val PADDING = byteArrayOf(
    0x28, 0xBF.toByte(), 0x4E, 0x5E, 0x4E, 0x75, 0x8A.toByte(), 0x41, 0x64, 0x00, 0x4E, 0x56, 0xFF.toByte(), 0xFA.toByte(), 0x01, 0x08,
    0x2E, 0x2E, 0x00, 0xB6.toByte(), 0xD0.toByte(), 0x68, 0x3E, 0x80.toByte(), 0x2F, 0x0C, 0xA9.toByte(), 0xFE.toByte(), 0x64, 0x53, 0x69, 0x7A,
  )

  private val NO_METADATA_ENCRYPTION = byteArrayOf(-1, -1, -1, -1)

  private val PDF_DOC_CODES: Map<Char, Int> = (0..255).associateBy { PdfDocEncoding.toChar(it) }
}
