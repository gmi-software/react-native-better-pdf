package com.margelo.nitro.betterpdf

import android.graphics.Bitmap
import android.graphics.Color
import android.graphics.Matrix
import android.os.ParcelFileDescriptor
import com.margelo.nitro.betterpdf.outline.CrossReferenceCache
import com.margelo.nitro.betterpdf.outline.FileChannelByteSource
import com.margelo.nitro.betterpdf.outline.FormFieldEntry
import com.margelo.nitro.betterpdf.outline.OutlineEntry
import com.margelo.nitro.betterpdf.outline.PdfDocumentReader
import com.margelo.nitro.betterpdf.outline.PdfFormReader
import com.margelo.nitro.betterpdf.outline.PdfFormatException
import com.margelo.nitro.betterpdf.outline.PdfInfo
import com.margelo.nitro.betterpdf.outline.PdfInfoReader
import com.margelo.nitro.betterpdf.outline.PdfLinkReader
import com.margelo.nitro.betterpdf.outline.PdfOutlineReader
import com.margelo.nitro.betterpdf.outline.PdfPageSizeReader
import com.margelo.nitro.betterpdf.outline.annotation.AnnotationLayerWriter
import com.margelo.nitro.betterpdf.outline.security.DecryptedCopy
import com.margelo.nitro.betterpdf.outline.security.DecryptionCache
import java.io.FileOutputStream
import java.io.OutputStream
import java.nio.channels.FileChannel
import kotlin.math.max
import kotlin.math.roundToInt

/**
 * Reads of an open document besides displaying it — outline, metadata,
 * page sizes, page images, page text — shared by the view's [PdfDocumentSession] and
 * `PdfDocument`. Each read works on its own duplicate of the document's
 * descriptor ([duplicateDescriptor]), with positional reads or a renderer
 * that is closed afterwards, so it never blocks rendering and PDFium keeps
 * nothing once it returns. Blocking: call off the main thread. The outline,
 * metadata and page sizes are cached, and so are the file's
 * cross-references and decryption: a damaged file is rebuilt by scanning
 * it once, and a password checked once, not on every read. Encrypted
 * documents are decrypted with [password] on every Android version.
 *
 * @param duplicateDescriptor a duplicate of the open document's descriptor,
 *   the caller's to close; throws [IllegalStateException] once the document
 *   is closed.
 * @param duplicateForRenderer the same for renderers: the document's
 *   decrypted copy where the renderer takes no password ([UnlockedCopy]).
 * @param createLayerFile an empty file for the document's [AnnotationLayer],
 *   the caller's to close; null where the renderer draws annotations.
 */
internal class DocumentReads(
  private val password: String?,
  private val duplicateDescriptor: () -> ParcelFileDescriptor,
  private val duplicateForRenderer: () -> ParcelFileDescriptor = duplicateDescriptor,
  private val createLayerFile: (() -> ParcelFileDescriptor)? = null,
  private val openRenderer: (ParcelFileDescriptor, String?) -> DocumentRenderer = DocumentRenderer::open,
) : AutoCloseable {
  @Volatile private var outline: List<OutlineEntry>? = null
  @Volatile private var info: PdfInfo? = null
  @Volatile private var pageSizes: List<PdfDocumentLayout.PageSize>? = null
  private val crossReferences = CrossReferenceCache()
  private val decryption = DecryptionCache(password)

  /** The annotations to draw over the renderer's pages. */
  val annotations = AnnotationLayerCache(::writeAnnotationLayer)

  /**
   * The document outline, parsed from the file.
   *
   * @throws PdfFormatException when the file cannot be parsed, or decrypted.
   */
  fun readOutline(): List<OutlineEntry> {
    outline?.let { return it }
    val entries = parse { PdfOutlineReader(it).read() }
    outline = entries
    return entries
  }

  /**
   * Every page's links, parsed from the file: any Android version and every
   * form of link (the renderer reports links from Android 15 only, and not
   * all forms). Pages without links are absent.
   *
   * @throws PdfFormatException when the file cannot be parsed or
   *   decrypted, or its page tree does not have the renderer's [pageCount]
   *   pages (a damaged file the renderer repaired).
   */
  fun readLinks(pageCount: Int): Map<Int, List<PageLink>> = parse { document ->
    val reader = PdfLinkReader(document)
    requirePageCount(reader.pageCount, pageCount)
    reader.read()
  }

  private fun requirePageCount(inTree: Int, inRenderer: Int) {
    if (inTree != inRenderer) throw PdfFormatException("The page tree has $inTree pages, the renderer $inRenderer")
  }

  /**
   * The information dictionary, parsed from the file.
   *
   * @throws PdfFormatException when the file cannot be parsed, or decrypted.
   */
  fun readInfo(): PdfInfo {
    info?.let { return it }
    val read = parse { PdfInfoReader(it).read() }
    info = read
    return read
  }

  /**
   * The document's form fields with the values the file has.
   *
   * @throws PdfFormatException when the file cannot be parsed, or decrypted.
   */
  fun readFormFields(): List<FormFieldEntry> = parse { PdfFormReader(it).read() }

  /**
   * Every page's displayed size (see [PdfPageSizeReader]), [pageCount] of
   * them. Read from the page tree, so no page is opened and PDFium caches
   * nothing; documents the parser cannot read (a security handler it does
   * not implement, or a page tree that disagrees with the renderer) are
   * measured by opening each page on
   * a separate renderer, recycled like the render thread's.
   */
  fun readPageSizes(pageCount: Int): List<PdfDocumentLayout.PageSize> {
    pageSizes?.let { return it }
    val sizes = readPageSizesFromTree()?.takeIf { it.size == pageCount } ?: measurePageSizes(pageCount)
    pageSizes = sizes
    return sizes
  }

  /**
   * Renders [page] [width] pixels wide, the height following the page's
   * aspect ratio, on white like the view, with a renderer of its own —
   * with the form as filled in ([formEdits]).
   *
   * @throws PdfMethodException when the image would exceed
   *   [MAX_IMAGE_PIXELS] (e.g. a very tall page at a large width).
   */
  fun renderPageImage(page: Int, width: Int, formEdits: List<FormEdit> = emptyList()): Bitmap {
    // The renderer owns (and closes) the duplicate.
    val base = DocumentRenderer.open(duplicateForRenderer(), password)
    AnnotatedRenderer(base) { annotations.get(base.pageCount) }.use { renderer ->
      renderer.applyEdits(formEdits)
      renderer.openPage(page).use { pdfPage ->
        val height = max(1, (width.toDouble() * pdfPage.height / pdfPage.width).roundToInt())
        requireArgument(width.toLong() * height <= MAX_IMAGE_PIXELS) {
          "A ${width}×$height image exceeds the limit of $MAX_IMAGE_PIXELS pixels; use a smaller width"
        }
        val bitmap = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888)
        bitmap.eraseColor(Color.WHITE)
        val matrix = Matrix().apply { setScale(width / pdfPage.width.toFloat(), height / pdfPage.height.toFloat()) }
        pdfPage.renderForDisplay(bitmap, null, matrix)
        return bitmap
      }
    }
  }

  /**
   * Whether renderers that take no password need a decrypted copy
   * ([writeDecryptedCopy]): see [DecryptionCache.needsPassword].
   */
  fun needsPassword(): Boolean =
    ParcelFileDescriptor.AutoCloseInputStream(duplicateDescriptor()).channel.use { channel ->
      decryption.needsPassword(FileChannelByteSource(channel), crossReferences)
    }

  /**
   * Writes the document decrypted with the password to [target]
   * ([DecryptedCopy]), with the cross-references and key the reads use.
   *
   * @throws PdfFormatException when the file cannot be parsed or decrypted,
   *   or is not encrypted.
   * @throws java.io.IOException when [target] cannot be written;
   *   [java.io.InterruptedIOException] when [isCancelled] ends the write.
   */
  fun writeDecryptedCopy(target: OutputStream, isCancelled: () -> Boolean) {
    ParcelFileDescriptor.AutoCloseInputStream(duplicateDescriptor()).channel.use { channel ->
      try {
        val source = FileChannelByteSource(channel)
        val crossReferences = crossReferences.get(source)
        val decryption = decryption.get(source, crossReferences) ?: throw PdfFormatException("The PDF is not encrypted")
        DecryptedCopy.write(source, crossReferences, decryption, target, isCancelled)
      } catch (_: StackOverflowError) {
        throw PdfFormatException("The PDF's structure is nested too deeply")
      }
    }
  }

  private fun writeAnnotationLayer(pageCount: Int, isCancelled: () -> Boolean): AnnotationLayer? {
    val createFile = createLayerFile ?: return null
    var file: ParcelFileDescriptor? = null
    try {
      val pages = parse { document ->
        val writer = AnnotationLayerWriter(document, isCancelled)
        requirePageCount(writer.pageCount, pageCount)
        // Not closed: that would close the file's descriptor.
        writer.write { FileOutputStream(createFile().also { file = it }.fileDescriptor) }
      }
      return file?.let { AnnotationLayer(it, pages) }
    } catch (error: Throwable) {
      file?.closeQuietly()
      throw error
    }
  }

  /** Lets go of what the reads keep open; reads in progress finish. */
  override fun close() = annotations.close()

  /**
   * [page]'s text in reading order (see [joinPageText]), with a renderer of
   * its own like [renderPageImage]: on the render thread it would wait
   * behind the visible pages' renders, and be dropped with them on a scroll.
   *
   * @throws PdfMethodException (`not-supported`) where the renderer exposes
   *   no text.
   */
  fun readPageText(page: Int): String =
    openRenderer(duplicateForRenderer(), password).use { renderer -> renderer.openPage(page).use { it.readText() } }
      ?: throw pageTextNotSupported()

  private fun <T> parse(read: (PdfDocumentReader) -> T): T =
    ParcelFileDescriptor.AutoCloseInputStream(duplicateDescriptor()).channel.use { parse(it, read) }

  /**
   * Reads [channel]'s file with [read]. The readers bound their recursion,
   * but not the stack of the thread they run on: a file that still
   * exhausts it fails like any unreadable file instead of crashing the app
   * (the links thread and the render thread catch exceptions, not errors).
   */
  private fun <T> parse(channel: FileChannel, read: (PdfDocumentReader) -> T): T =
    try {
      val source = FileChannelByteSource(channel)
      val crossReferences = crossReferences.get(source)
      read(PdfDocumentReader(source, crossReferences, decryption.get(source, crossReferences)))
    } catch (_: StackOverflowError) {
      throw PdfFormatException("The PDF's structure is nested too deeply")
    }

  private fun readPageSizesFromTree(): List<PdfDocumentLayout.PageSize>? =
    try {
      parse { PdfPageSizeReader(it).read() }
    } catch (_: PdfFormatException) {
      // Not readable as PDF syntax, or not decryptable.
      null
    } catch (_: RuntimeException) {
      // A structure the parser does not expect; the renderer decides.
      null
    }

  private fun measurePageSizes(pageCount: Int): List<PdfDocumentLayout.PageSize> {
    val descriptor = duplicateForRenderer()
    try {
      // Renderers own (and close) the descriptor they get; keep ours for recycling.
      var renderer: DocumentRenderer? = DocumentRenderer.open(descriptor.dup(), password)
      try {
        return List(pageCount) { index ->
          if (index > 0 && index % PdfDocumentSession.RECYCLE_AFTER_PAGES == 0) {
            renderer?.close()
            // A failed reopen must not close the closed renderer again in
            // `finally`: "Document already closed" would hide its error.
            renderer = null
            renderer = DocumentRenderer.open(descriptor.dup(), password)
          }
          renderer!!.openPage(index).use { PdfDocumentLayout.PageSize(it.width.toFloat(), it.height.toFloat()) }
        }
      } finally {
        renderer?.close()
      }
    } finally {
      descriptor.closeQuietly()
    }
  }

  companion object {
    /** 4096 × 4096: 64 MB as ARGB, the most [renderPageImage] allocates. */
    const val MAX_IMAGE_PIXELS = 4096L * 4096L
  }
}
