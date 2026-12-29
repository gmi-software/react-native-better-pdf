package com.margelo.nitro.betterpdf.outline.security

import com.margelo.nitro.betterpdf.outline.CrossReferenceCache
import com.margelo.nitro.betterpdf.outline.EncryptedPdfException
import com.margelo.nitro.betterpdf.outline.PdfByteSource
import com.margelo.nitro.betterpdf.outline.PdfCrossReferences
import com.margelo.nitro.betterpdf.outline.PdfFormatException

/**
 * One document's [PdfDecryption] with [password], for all of its readers:
 * found once, by the first (revision 6 hashes the password a hundred
 * times); when it cannot be, every later reader fails the same way.
 * Thread-safe: a reader on another thread waits for the first.
 */
class DecryptionCache(private val password: String?) {
  private var decryption: Result<PdfDecryption?>? = null

  /** The decryption, null for a document that is not encrypted; every call's [source] must read the same file. */
  @Synchronized
  fun get(source: PdfByteSource, crossReferences: PdfCrossReferences): PdfDecryption? {
    val known = decryption ?: try {
      Result.success(PdfDecryption.open(source, crossReferences, password))
    } catch (error: PdfFormatException) {
      Result.failure(error)
    }
    decryption = known
    return known.getOrThrow()
  }

  /**
   * Whether the document has a user password, which this one opens: a
   * reader that takes no password needs a [DecryptedCopy]. False for a
   * document that is not encrypted, opens without a password, or cannot be
   * parsed: that reader decides then.
   *
   * @throws EncryptedPdfException when the password does not open it, or it
   *   is encrypted in a way this parser does not implement.
   */
  fun needsPassword(source: PdfByteSource, crossReferences: CrossReferenceCache): Boolean {
    val needsPassword = try {
      !PdfCrossReferences.isPlainAtFirstSight(source) && PdfDecryption.needsUserPassword(source, crossReferences.get(source))
    } catch (error: EncryptedPdfException) {
      throw error
    } catch (_: Exception) {
      false
    } catch (_: StackOverflowError) {
      false
    }
    if (!needsPassword) return false
    try {
      get(source, crossReferences.get(source))
    } catch (_: StackOverflowError) {
      throw PdfFormatException("The PDF's structure is nested too deeply")
    }
    return true
  }
}
