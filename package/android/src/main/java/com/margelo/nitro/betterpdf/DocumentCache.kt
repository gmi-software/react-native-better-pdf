package com.margelo.nitro.betterpdf

import android.content.Context
import android.system.Os
import com.facebook.react.modules.network.ForwardingCookieHandler
import java.io.File
import java.io.IOException
import java.net.CookieHandler
import java.util.concurrent.Executor
import java.util.concurrent.Executors

/**
 * Downloaded copies of remote documents, shared by every view and every
 * `PdfCache` call in the process: serves a copy that is fresh enough
 * ([CacheMetadata.isFresh]), else downloads or revalidates it. Concurrent
 * requests for the same copy share one [SharedDownload], which stops once
 * nobody waits for it any more.
 *
 * [fetch] returns at once; all disk and network work runs on [executor], and
 * listeners are called there.
 */
internal class DocumentCache(
  createStore: () -> DocumentCacheStore,
  private val executor: Executor,
  private val clock: () -> Long = System::currentTimeMillis,
  private val cookies: CookieHandler? = null,
) {
  interface Listener {
    /** Download progress, unthrottled: once per received chunk. */
    fun onProgress(loadedBytes: Long, totalBytes: Long?, isComplete: Boolean)

    /**
     * The copy to open. [isStale]: older than the source's `maxAgeMs`, shown
     * because the server could not be reached (only with `allowStale`).
     */
    fun onReady(copy: CachedCopy, isStale: Boolean, isDownloaded: Boolean)

    fun onFailed(failure: PdfFailure)
  }

  /** Stops listening; the download stops once nobody else waits for it. Idempotent. */
  fun interface Subscription {
    fun cancel()
  }

  class Subscriber internal constructor(
    val source: NativePdfSource,
    val allowStale: Boolean,
    val acceptsDetached: Boolean,
    val listener: Listener,
  ) {
    // Guarded by the cache's lock.
    internal var isCancelled = false
    internal var download: SharedDownload? = null
  }

  /** Created on first use, which is always on [executor], a promise thread or a document's write thread: it touches the disk. */
  private val store by lazy(createStore)
  private val lock = Any()
  private val inFlight = HashMap<String, SharedDownload>()

  /**
   * Delivers the copy of the `http(s)://` [source] to [listener]. With
   * [allowStale], an existing copy is delivered (as stale) when the server
   * cannot be reached to revalidate it. Without [acceptsDetached], a copy
   * that `clear` or `remove` kept out of the store fails instead.
   */
  fun fetch(source: NativePdfSource, allowStale: Boolean, listener: Listener, acceptsDetached: Boolean = true): Subscription {
    val subscriber = Subscriber(source, allowStale, acceptsDetached, listener)
    executor.execute { start(subscriber) }
    return Subscription { cancel(subscriber) }
  }

  /** The stored copy of [source], without network access. Blocking. */
  fun find(source: NativePdfSource): CachedCopy? = store.find(source.storeKey())

  /**
   * Blocking; see [DocumentCacheStore.remove]. A download of the copy in
   * progress is detached: later requests start a new one, and its result
   * goes only to the requests already waiting for it.
   */
  fun remove(source: NativePdfSource): Boolean {
    val key = source.storeKey()
    synchronized(lock) { inFlight.remove(key)?.isDetached = true }
    return store.remove(key)
  }

  /** Removes [copy] unless a newer copy has replaced it. Blocking. */
  fun discard(copy: CachedCopy, isOpened: (File) -> Boolean): Boolean =
    store.remove(copy.file.nameWithoutExtension, isOpened)

  /** Blocking; see [DocumentCacheStore.clear]. Detaches every download in progress, as [remove] does. */
  fun clear() {
    // First, so the results of the downloads detached below survive it.
    store.clearDetached()
    synchronized(lock) {
      inFlight.values.forEach { it.isDetached = true }
      inFlight.clear()
    }
    store.clear()
  }

  /** Blocking; see [DocumentCacheStore.byteSize]. */
  fun byteSize(): Long = store.byteSize()

  /** Blocking; see [DocumentCacheStore.contains]. */
  fun contains(file: File): Boolean = store.contains(file)

  private fun start(subscriber: Subscriber) {
    val source = subscriber.source
    val scheme = source.uri.substringBefore(':', "").lowercase()
    if (scheme != "http" && scheme != "https") {
      return deliverFailure(subscriber, PdfFailure(PdfErrorCode.INVALID_SOURCE, "Not an http(s) URL: ${source.uri.redactedUri()}"))
    }
    source.invalidHeaderFailure()?.let { return deliverFailure(subscriber, it) }
    val key = source.storeKey()
    val copy = store.find(key)
    if (copy != null && copy.metadata.isFresh(source.maxAgeMs, clock())) {
      return deliverReady(subscriber, copy, isStale = false, isDownloaded = false)
    }
    synchronized(lock) {
      if (subscriber.isCancelled) return
      val download = inFlight[key] ?: SharedDownload(
        key = key,
        url = source.uri,
        headers = source.headers.orEmpty(),
        existing = copy,
        mode = if (source.cache == PdfCacheMode.PERSISTENT || copy?.mode == PdfCacheMode.PERSISTENT) {
          PdfCacheMode.PERSISTENT
        } else {
          PdfCacheMode.SESSION
        },
        store = store,
        clock = clock,
        cookies = cookies,
        onProgress = ::onProgress,
        onFinished = ::onFinished,
      ).also {
        inFlight[key] = it
        executor.execute(it)
      }
      download.subscribers += subscriber
      subscriber.download = download
    }
  }

  private fun cancel(subscriber: Subscriber) {
    synchronized(lock) {
      subscriber.isCancelled = true
      val download = subscriber.download ?: return
      subscriber.download = null
      download.subscribers -= subscriber
      if (download.subscribers.isEmpty()) {
        inFlight.remove(download.key, download)
        download.cancel()
      }
    }
  }

  private fun onProgress(download: SharedDownload, loadedBytes: Long, totalBytes: Long?, isComplete: Boolean) {
    val subscribers = synchronized(lock) { download.subscribers.toList() }
    for (subscriber in subscribers) subscriber.listener.onProgress(loadedBytes, totalBytes, isComplete)
  }

  private fun onFinished(download: SharedDownload, settle: (isDetached: Boolean) -> DownloadOutcome) {
    // Stored as the download leaves inFlight: clear() and remove() either detach it first or run after it.
    val (subscribers, outcome, isDetached) = synchronized(lock) {
      inFlight.remove(download.key, download)
      val waiting = download.subscribers.toList()
      // Cancelled by its last waiter.
      if (waiting.isEmpty()) return
      waiting.forEach { it.download = null }
      download.subscribers.clear()
      Triple(waiting, settle(download.isDetached), download.isDetached)
    }
    for (subscriber in subscribers) {
      when (outcome) {
        is DownloadOutcome.Stored -> {
          if (outcome.copy.isDetached && !subscriber.acceptsDetached) {
            deliverFailure(
              subscriber,
              PdfFailure(PdfErrorCode.NETWORK_ERROR, "Downloading ${subscriber.source.uri.redactedUri()} failed: the copy was removed meanwhile"),
            )
          } else {
            deliverReady(subscriber, outcome.copy, isStale = false, isDownloaded = outcome.isDownloaded)
          }
        }
        is DownloadOutcome.Failed -> {
          // A detached download's key may already hold a newer request's copy.
          val stale = if (subscriber.allowStale && outcome.isServerUnreachable && !isDetached) store.find(download.key) else null
          if (stale != null) {
            deliverReady(subscriber, stale, isStale = true, isDownloaded = false)
          } else {
            deliverFailure(subscriber, outcome.failure)
          }
        }
      }
    }
  }

  private fun deliverReady(subscriber: Subscriber, copy: CachedCopy, isStale: Boolean, isDownloaded: Boolean) {
    val delivered = if (subscriber.source.cache == PdfCacheMode.PERSISTENT) {
      try {
        store.promote(copy)
      } catch (e: IOException) {
        return deliverFailure(subscriber, PdfFailure(PdfErrorCode.NETWORK_ERROR, "Could not store the downloaded PDF", cause = e))
      }
    } else {
      copy
    }
    if (!isCancelled(subscriber)) subscriber.listener.onReady(delivered, isStale, isDownloaded)
  }

  private fun deliverFailure(subscriber: Subscriber, failure: PdfFailure) {
    if (!isCancelled(subscriber)) subscriber.listener.onFailed(failure)
  }

  private fun isCancelled(subscriber: Subscriber) = synchronized(lock) { subscriber.isCancelled }

  companion object {
    @Volatile private var shared: DocumentCache? = null

    /** The process-wide cache. Cheap: touches no disk until first used. */
    fun shared(context: Context): DocumentCache =
      shared ?: synchronized(this) { shared ?: create(context.applicationContext).also { shared = it } }

    private fun create(context: Context): DocumentCache =
      DocumentCache(
        createStore = {
          val root = File(context.cacheDir, "BetterPdf")
          DocumentCacheStore(
            sessionDirectory = File(root, "session"),
            // Not purged by the OS, and excluded from Auto Backup: the copies
            // can be downloaded again.
            persistentDirectory = File(context.noBackupFilesDir, "BetterPdf/documents"),
            partialDirectory = File(root, "partial"),
            detachedDirectory = File(root, "detached"),
            legacyDirectory = root,
            link = { existing, link -> Os.link(existing.path, link.path) },
          )
        },
        executor = Executors.newCachedThreadPool { runnable ->
          Thread(runnable, "BetterPdf-download").apply { isDaemon = true }
        },
        // The store React Native's fetch uses, so a session it signed in to is sent too.
        cookies = ForwardingCookieHandler(),
      )
  }
}
