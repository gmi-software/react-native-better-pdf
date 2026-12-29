package com.margelo.nitro.betterpdf

import android.content.Context
import android.os.Build
import android.os.ParcelFileDescriptor
import com.margelo.nitro.betterpdf.outline.EncryptedPdfException
import com.margelo.nitro.betterpdf.outline.PdfFormatException
import java.io.FileOutputStream
import java.io.IOException
import java.io.InterruptedIOException

/**
 * Decrypted copies of password-protected documents, for renderers that take
 * no password ([DocumentRenderer.takesPasswords]). The parser decides
 * before the renderer sees the file: a failed open can end every later one
 * ([StickyOpenFailure]). A copy is a [NamelessFile]. One serves a document's
 * renderers, page images and printing; exports copy the original.
 */
internal object UnlockedCopy {
  /**
   * Writes [reads]' document decrypted with its password when its user
   * password is not empty, and returns the copy's descriptor, the caller's
   * to close; null for a document the renderer opens, or rejects, itself.
   *
   * @throws PdfFailure password-required, invalid-password or
   *   unsupported-pdf, as the platform reports them where it takes
   *   passwords; invalid-pdf when the document is damaged.
   * @throws IOException when the copy cannot be written, which says nothing
   *   about the document.
   * @throws InterruptedException when [isCancelled] ends the write.
   */
  fun write(reads: DocumentReads, context: Context, isCancelled: () -> Boolean): ParcelFileDescriptor? {
    if (!needsCopy(!DetachableOpen.isNeeded(Build.VERSION.SDK_INT), reads::needsPassword)) return null
    val copy = NamelessFile.create(context)
    try {
      // Not closed: that would close the copy's descriptor.
      val output = FileOutputStream(copy.fileDescriptor)
      try {
        reads.writeDecryptedCopy(output, isCancelled)
      } catch (error: Exception) {
        throw failureOf(error)
      }
      return copy
    } catch (error: Throwable) {
      copy.closeQuietly()
      throw error
    }
  }

  /**
   * What [needsPassword] says; encryption the parser does not implement is
   * the renderer's to judge where its failure is harmless.
   */
  internal fun needsCopy(rendererFailsSafely: Boolean, needsPassword: () -> Boolean): Boolean =
    try {
      needsPassword()
    } catch (error: Exception) {
      if (error is EncryptedPdfException.Unsupported && rendererFailsSafely) false else throw failureOf(error)
    }

  /** What [write] throws for [error]: a verdict on the document is a [PdfFailure], a cancelled write an [InterruptedException]. */
  internal fun failureOf(error: Exception): Exception =
    when (error) {
      is EncryptedPdfException.PasswordRequired -> PdfFailure(PdfErrorCode.PASSWORD_REQUIRED, "This PDF is password protected", cause = error)
      is EncryptedPdfException.InvalidPassword -> PdfFailure(PdfErrorCode.INVALID_PASSWORD, "The password is incorrect", cause = error)
      is EncryptedPdfException.Unsupported -> PdfFailure(PdfErrorCode.UNSUPPORTED_PDF, "This password-protected PDF cannot be decrypted on this device", cause = error)
      is PdfFormatException -> PdfFailure(PdfErrorCode.INVALID_PDF, "This password-protected PDF is damaged", cause = error)
      is InterruptedIOException -> InterruptedException()
      else -> error
    }
}
