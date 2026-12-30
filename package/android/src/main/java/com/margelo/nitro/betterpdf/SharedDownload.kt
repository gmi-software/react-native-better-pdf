package com.margelo.nitro.betterpdf

import java.io.File
import java.io.IOException
import java.net.CookieHandler
import java.net.HttpURLConnection
import java.net.MalformedURLException
import java.net.URI
import java.net.URISyntaxException
import java.net.URL

/**
 * One HTTP request for one cache key, shared by everyone waiting for that
 * copy ([DocumentCache] owns the [subscribers]). With an [existing] copy it is
 * a conditional request: `304` keeps the copy, `200` replaces it.
 *
 * Runs on a [DocumentCache] thread; [cancel] is safe from any thread and ends
 * [run] without an outcome.
 */
internal class SharedDownload(
  val key: String,
  private val url: String,
  private val headers: Map<String, String>,
  private val existing: CachedCopy?,
  /** Where a new copy is stored; joiners that want it persistent promote it. */
  private val mode: PdfCacheMode,
  private val store: DocumentCacheStore,
  private val clock: () -> Long,
  private val cookies: CookieHandler? = null,
  private val onProgress: (download: SharedDownload, loadedBytes: Long, totalBytes: Long?, isComplete: Boolean) -> Unit,
  /**
   * Gets the outcome by calling `settle`, which stores the result unless
   * [isDetached], leaves no partial file, and must be called before
   * `onFinished` returns.
   */
  private val onFinished: (download: SharedDownload, settle: (isDetached: Boolean) -> DownloadOutcome) -> Unit,
) : Runnable {
  /** Guarded by the [DocumentCache]'s lock. */
  val subscribers = mutableListOf<DocumentCache.Subscriber>()

  /**
   * Set by the [DocumentCache] when `clear` or `remove` deleted the copy:
   * new requests no longer join, and the result is not stored. Guarded by
   * the [DocumentCache]'s lock.
   */
  var isDetached = false

  private val shownUrl = url.redactedUri()

  @Volatile private var cancelled = false

  @Volatile private var connection: HttpURLConnection? = null

  private var partial: File? = null

  fun cancel() {
    cancelled = true
    connection?.disconnect()
  }

  override fun run() {
    try {
      finish()
    } finally {
      // For a cancelled download, which is never settled.
      partial?.delete()
    }
  }

  private fun finish() {
    val settle = try {
      download()
    } catch (_: InterruptedException) {
      return
    } catch (e: Throwable) {
      // Anything else must still end the download: [DocumentCache] keeps it
      // in flight until [onFinished], and later requests would join it. The
      // platform rejecting the request (IllegalArgumentException, e.g. for
      // a header) is the source's fault; its message may quote a header
      // value, which may hold a token, so it is not passed on.
      if (cancelled) return
      val failure = if (e is IllegalArgumentException) {
        PdfFailure(PdfErrorCode.INVALID_SOURCE, "Downloading $shownUrl failed: the request was rejected")
      } else {
        PdfFailure.of(e, PdfErrorCode.NETWORK_ERROR, "Downloading $shownUrl failed")
      }
      failed(failure)
    }
    onFinished(this) { isDetached ->
      // Before anyone hears of the outcome; a no-op once committed.
      settle(isDetached).also { partial?.delete() }
    }
  }

  private fun download(): (isDetached: Boolean) -> DownloadOutcome {
    val partial = store.newPartialFile(key).also { this.partial = it }
    try {
      val connection = connect()
      val status = connection.responseCode
      if (status == HttpURLConnection.HTTP_NOT_MODIFIED && existing != null) {
        val validated = CacheMetadata(
          validatedAtMs = clock(),
          etag = connection.getHeaderField("ETag") ?: existing.metadata.etag,
          lastModified = connection.getHeaderField("Last-Modified") ?: existing.metadata.lastModified,
        )
        return { isDetached -> storing(isDownloaded = false) { if (isDetached) null else store.markValidated(existing, validated) } }
      }
      if (status !in 200..299) {
        val reason = if (status in RedirectPolicy.STATUSES) ": the redirect is not followed" else ""
        return failed(
          PdfFailure(PdfErrorCode.HTTP_ERROR, "Downloading $shownUrl failed with HTTP $status$reason", httpStatus = status),
          isServerUnreachable = status >= 500,
        )
      }
      // -1 when unknown; also cleared when the response is transparently
      // decompressed, so the byte count never exceeds a reported total.
      val totalBytes = connection.contentLengthLong.takeIf { it >= 0 }
      partial.parentFile?.createDirectories()
      connection.inputStream.use { input ->
        partial.outputStream().use { output ->
          input.copyWithProgress(output, totalBytes, { cancelled }) { loadedBytes, total, isComplete ->
            onProgress(this, loadedBytes, total, isComplete)
          }
        }
      }
      val metadata = CacheMetadata(clock(), connection.getHeaderField("ETag"), connection.getHeaderField("Last-Modified"))
      if (cancelled) throw InterruptedException()
      if (!partial.hasPdfHeader()) {
        return failed(PdfFailure(PdfErrorCode.INVALID_PDF, "The server did not return a PDF document for $shownUrl"))
      }
      return { isDetached -> storing(isDownloaded = true) { store.commit(key, partial, mode, metadata, isDetached) } }
    } catch (e: PdfFailure) {
      return failed(e)
    } catch (_: MalformedURLException) {
      return failed(PdfFailure(PdfErrorCode.INVALID_SOURCE, "Unsupported PDF source: $shownUrl"))
    } catch (e: IOException) {
      if (cancelled) throw InterruptedException()
      return failed(PdfFailure.of(e, PdfErrorCode.NETWORK_ERROR, "Downloading $shownUrl failed"), isServerUnreachable = true)
    } finally {
      this.connection?.disconnect()
      this.connection = null
    }
  }

  private fun failed(failure: PdfFailure, isServerUnreachable: Boolean = false): (isDetached: Boolean) -> DownloadOutcome =
    { DownloadOutcome.Failed(failure, isServerUnreachable) }

  /**
   * [write] returns null when the copy it would keep is gone. A store write
   * that fails (e.g. a full disk) counts as unreachable, so a view can still
   * show an existing copy.
   */
  private fun storing(isDownloaded: Boolean, write: () -> CachedCopy?): DownloadOutcome = try {
    write()?.let { DownloadOutcome.Stored(it, isDownloaded) } ?: DownloadOutcome.Failed(
      PdfFailure(PdfErrorCode.NETWORK_ERROR, "Downloading $shownUrl failed: the stored copy was removed meanwhile"),
      isServerUnreachable = false,
    )
  } catch (e: IOException) {
    DownloadOutcome.Failed(PdfFailure.of(e, PdfErrorCode.NETWORK_ERROR, "Downloading $shownUrl failed"), isServerUnreachable = true)
  }

  /**
   * Requests [url] and the redirects [RedirectPolicy] follows: the connection
   * with the answer. Throws [PdfFailure] after too many redirects.
   */
  private fun connect(): HttpURLConnection {
    var target = URL(url)
    val redirects = RedirectPolicy(target)
    while (true) {
      val connection = open(target, withHeaders = redirects.sendsHeaders)
      val status = connection.responseCode
      storeCookies(target, connection)
      if (status !in RedirectPolicy.STATUSES) return connection
      when (val next = redirects.next(target, connection.getHeaderField("Location"))) {
        RedirectPolicy.Next.Refuse -> return connection
        RedirectPolicy.Next.TooMany ->
          throw PdfFailure(PdfErrorCode.NETWORK_ERROR, "Downloading $shownUrl failed: more than ${RedirectPolicy.MAX_REDIRECTS} redirects")
        is RedirectPolicy.Next.Follow -> {
          connection.disconnect()
          target = next.url
        }
      }
    }
  }

  private fun open(target: URL, withHeaders: Boolean): HttpURLConnection {
    val connection = (target.openConnection() as HttpURLConnection).apply {
      val timeoutMs = if (existing != null) REVALIDATION_TIMEOUT_MS else TIMEOUT_MS
      connectTimeout = timeoutMs
      readTimeout = timeoutMs
      instanceFollowRedirects = false
      // The copies in the store are the cache; an app-installed
      // HttpResponseCache must not answer instead of the server.
      useCaches = false
      val sent = if (withHeaders) headers else emptyMap()
      sent.forEach { (name, value) -> setRequestProperty(name, value) }
      // As on iOS, the caller's Cookie header replaces the stored cookies.
      if (sent.keys.none { it.equals("Cookie", ignoreCase = true) }) {
        storedCookies(target)?.let { setRequestProperty("Cookie", it) }
      }
      existing?.metadata?.etag?.let { setRequestProperty("If-None-Match", it) }
      existing?.metadata?.lastModified?.let { setRequestProperty("If-Modified-Since", it) }
    }
    this.connection = connection
    if (cancelled) throw InterruptedException()
    return connection
  }

  // A cookie store that fails (no WebView installed) leaves the request without cookies.
  private fun storedCookies(target: URL): String? = try {
    cookies?.get(target.cookieUri(), emptyMap())?.get("Cookie")?.joinToString("; ")?.takeIf { it.isNotEmpty() }
  } catch (_: Exception) {
    null
  }

  private fun storeCookies(target: URL, connection: HttpURLConnection) {
    val setCookies = connection.headerFields.filterKeys {
      it.equals("Set-Cookie", ignoreCase = true) || it.equals("Set-Cookie2", ignoreCase = true)
    }
    if (setCookies.isEmpty()) return
    try {
      cookies?.put(target.cookieUri(), setCookies)
    } catch (_: Exception) {
    }
  }

  // URL accepts characters URI rejects (`|`, a space): quote only those, keeping the escapes already there.
  private fun URL.cookieUri(): URI = try {
    toURI()
  } catch (_: URISyntaxException) {
    URI(quoteForUri(toExternalForm().substringBefore('#')))
  }

  private companion object {
    const val TIMEOUT_MS = 30_000

    /** Shorter, so a dead network shows the existing copy soon. */
    const val REVALIDATION_TIMEOUT_MS = 10_000

    const val URI_CHARACTERS = "-._~:/?[]@!$&'()*+,;="

    fun quoteForUri(text: String): String = buildString {
      var index = 0
      while (index < text.length) {
        val codePoint = text.codePointAt(index)
        val char = text[index]
        val isEscape = char == '%' && index + 2 < text.length &&
          text[index + 1].isHexDigit() && text[index + 2].isHexDigit()
        if (isEscape || (codePoint < 0x80 && (char.isLetterOrDigit() || char in URI_CHARACTERS))) {
          append(char)
        } else {
          String(Character.toChars(codePoint)).toByteArray(Charsets.UTF_8).forEach { append("%%%02X".format(it.toInt() and 0xFF)) }
        }
        index += Character.charCount(codePoint)
      }
    }

    fun Char.isHexDigit() = this in '0'..'9' || this in 'a'..'f' || this in 'A'..'F'
  }
}
