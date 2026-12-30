package com.margelo.nitro.betterpdf

import android.os.Build
import android.os.ParcelFileDescriptor
import android.os.ext.SdkExtensions
import androidx.annotation.ChecksSdkIntAtLeast
import java.io.IOException

/**
 * An open document: `PdfRenderer`, or on Android 12–14 with the updated PDF
 * module (SDK extension 13) `PdfRendererPreV` — the same renderer offered
 * as an update for older releases, which adds passwords, links, text and
 * annotation flags there.
 */
internal interface DocumentRenderer : AutoCloseable {
  val pageCount: Int

  fun openPage(index: Int): DocumentPage

  /**
   * Writes the document to [destination] without its password protection,
   * e.g. for the print spooler, which opens documents without a password.
   * Only renderers that take a password can (see [takesPasswords]). Does
   * not close [destination].
   */
  fun writeUnprotected(destination: ParcelFileDescriptor)

  /**
   * Whether the document has a form this renderer can fill in (Android 15+,
   * or 12–14 with SDK extension 13).
   */
  val canFillForm: Boolean

  /**
   * Writes the document, with the form as filled in on this renderer and
   * its password protection kept, to [destination]. Same renderers as
   * [writeUnprotected]. Does not close [destination].
   */
  fun writeProtected(destination: ParcelFileDescriptor)

  companion object {
    /**
     * Whether this device's renderer takes a password: Android 15+, or
     * 12–14 with SDK extension 13. Others open a password-protected
     * document from a decrypted copy ([UnlockedCopy]).
     */
    val takesPasswords: Boolean get() = hasNewerRendererApi(Build.VERSION.SDK_INT, sExtensionVersion)

    /** Whether this device can fill forms in and write documents: the renderers that take passwords. */
    val supportsForms: Boolean get() = takesPasswords

    /** Whether a long press can select text: the same renderers. */
    val supportsTextSelection: Boolean get() = takesPasswords

    /** Whether `search()` can find text and `getPageText` read it: the same renderers. */
    val supportsSearch: Boolean get() = takesPasswords

    /** Whether the renderer draws annotations, form fields included: the same renderers. Others get an [AnnotationLayer]. */
    val drawsAnnotations: Boolean get() = takesPasswords

    /** Android 12–14 with SDK extension 13; API 35+ uses `PdfRenderer` itself. */
    @get:ChecksSdkIntAtLeast(api = PRE_V_EXTENSION_VERSION, extension = Build.VERSION_CODES.S)
    private val hasPreV: Boolean get() = usesPreV(Build.VERSION.SDK_INT, sExtensionVersion)

    private val sExtensionVersion: Int
      get() = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) SdkExtensions.getExtensionVersion(Build.VERSION_CODES.S) else 0

    /** Android 15+, or Android 12–14 with SDK extension 13 ([usesPreV]). */
    internal fun hasNewerRendererApi(sdk: Int, sExtension: Int): Boolean =
      sdk >= Build.VERSION_CODES.VANILLA_ICE_CREAM || usesPreV(sdk, sExtension)

    private fun usesPreV(sdk: Int, sExtension: Int): Boolean =
      sdk in Build.VERSION_CODES.S until Build.VERSION_CODES.VANILLA_ICE_CREAM && sExtension >= PRE_V_EXTENSION_VERSION

    /**
     * Opens [descriptor] (taking ownership) with the best renderer available.
     *
     * @throws SecurityException when a password is required or wrong (or
     *   the document is encrypted and passwords are unsupported here).
     * @throws java.io.IOException when the file is not a PDF.
     */
    fun open(descriptor: ParcelFileDescriptor, password: String?): DocumentRenderer =
      try {
        RendererLock.platform.open {
          if (hasPreV) PreVDocumentRenderer.open(descriptor, password) else PlatformDocumentRenderer.open(descriptor, password)
        }
      } catch (error: Throwable) {
        // API 35+ renderers close it themselves when they fail; older ones
        // keep it open, one descriptor leaked per failure.
        descriptor.closeQuietly()
        throw error
      }

    /**
     * Opens a document as the view and `PdfDocument` report it: like [open],
     * but failures are [PdfFailure]s with the codes apps match on, and
     * [descriptor] is closed on failure. A renderer that takes no password
     * gets a password-protected document only when the parser could not
     * decide it needs one ([UnlockedCopy.write]): it is unsupported then.
     */
    fun openOrFail(descriptor: ParcelFileDescriptor, password: String?): DocumentRenderer {
      try {
        return open(descriptor, password)
      } catch (error: SecurityException) {
        descriptor.closeQuietly()
        throw when {
          !takesPasswords ->
            PdfFailure(PdfErrorCode.UNSUPPORTED_PDF, "This password-protected PDF cannot be opened on this device", cause = error)
          password.isNullOrEmpty() ->
            PdfFailure(PdfErrorCode.PASSWORD_REQUIRED, "This PDF is password protected", cause = error)
          else ->
            PdfFailure(PdfErrorCode.INVALID_PASSWORD, "The password is incorrect", cause = error)
        }
      } catch (error: IOException) {
        descriptor.closeQuietly()
        throw PdfFailure(PdfErrorCode.INVALID_PDF, "The file is not a readable PDF document", cause = error)
      } catch (error: IllegalArgumentException) {
        descriptor.closeQuietly()
        throw PdfFailure(PdfErrorCode.INVALID_SOURCE, "The PDF source is not seekable", cause = error)
      }
    }

    private const val PRE_V_EXTENSION_VERSION = 13
  }
}
