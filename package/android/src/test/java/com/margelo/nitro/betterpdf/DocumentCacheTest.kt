package com.margelo.nitro.betterpdf

import java.io.File
import java.io.IOException
import java.net.CookieHandler
import java.net.CookieManager
import java.net.InetAddress
import java.net.ServerSocket
import java.net.Socket
import java.net.URI
import java.nio.file.Files
import java.util.concurrent.CompletableFuture
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.ConcurrentLinkedQueue
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicLong
import org.junit.After
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class DocumentCacheTest {
  @get:Rule
  val temp = TemporaryFolder()

  private lateinit var server: TestServer

  /** Another origin, for redirects. */
  private lateinit var other: TestServer
  private lateinit var executor: ExecutorService

  /** Tasks the cache's executor has finished: each request's start, then each download. */
  private val finishedTasks = AtomicInteger()
  private val taskThreads = ConcurrentLinkedQueue<Thread>()

  /** The store of the latest [newCache], once used. */
  private lateinit var store: DocumentCacheStore
  private lateinit var cache: DocumentCache
  private var cookies: CookieHandler = CookieManager()
  private val clock = AtomicLong(1_000_000)

  private val root get() = File(temp.root, "cache/BetterPdf")
  private val sessionDirectory get() = File(root, "session")
  private val partialDirectory get() = File(root, "partial")
  private val detachedDirectory get() = File(root, "detached")
  private val persistentDirectory get() = File(temp.root, "files/BetterPdf/documents")

  @Before
  fun setUp() {
    server = TestServer()
    other = TestServer()
    executor = Executors.newCachedThreadPool()
    cache = newCache()
  }

  @After
  fun tearDown() {
    server.stop()
    other.stop()
    executor.shutdownNow()
  }

  /** A cache over the same directories, as after an app restart. */
  private fun newCache() = DocumentCache(
    createStore = { newStore().also { store = it } },
    executor = { task ->
      executor.execute {
        taskThreads += Thread.currentThread()
        task.run().also { finishedTasks.incrementAndGet() }
      }
    },
    clock = clock::get,
    cookies = cookies,
  )

  private fun newStore() =
    DocumentCacheStore(
      sessionDirectory = sessionDirectory,
      persistentDirectory = persistentDirectory,
      partialDirectory = partialDirectory,
      detachedDirectory = detachedDirectory,
      legacyDirectory = root,
      link = { existing, link -> Files.createLink(link.toPath(), existing.toPath()) },
    )

  private fun source(
    uri: String = server.url(),
    headers: Map<String, String>? = null,
    cache: PdfCacheMode? = null,
    maxAgeMs: Double? = null,
    cacheKey: String? = null,
  ) = NativePdfSource(uri, base64 = null, headers = headers, cache = cache, maxAgeMs = maxAgeMs, cacheKey = cacheKey, password = null)

  private fun fetch(source: NativePdfSource, allowStale: Boolean = false, acceptsDetached: Boolean = true) =
    Recorder().also { it.subscription = cache.fetch(source, allowStale, it, acceptsDetached) }

  // region Reuse and freshness

  @Test
  fun `downloads once, then serves the stored copy`() {
    val first = fetch(source()).ready()
    val second = fetch(source()).ready()
    assertEquals(first.copy.file, second.copy.file)
    assertArrayEquals(pdf("v1"), second.copy.file.readBytes())
    assertEquals(1, server.requests.size)
  }

  @Test
  fun `persistent copies survive a restart, session copies do not`() {
    fetch(source(server.url("/session.pdf"))).ready()
    fetch(source(server.url("/persistent.pdf"), cache = PdfCacheMode.PERSISTENT)).ready()

    val restarted = newCache()
    assertNull(restarted.find(source(server.url("/session.pdf"))))
    val persistent = restarted.find(source(server.url("/persistent.pdf")))
    assertEquals(PdfCacheMode.PERSISTENT, persistent?.mode)
    assertEquals(persistentDirectory, persistent?.file?.parentFile)
  }

  @Test
  fun `a copy younger than maxAgeMs is not revalidated`() {
    fetch(source()).ready()
    clock.addAndGet(999)
    fetch(source(maxAgeMs = 1_000.0)).ready()
    assertEquals(1, server.requests.size)
  }

  @Test
  fun `an older copy is revalidated with its ETag and kept on 304`() {
    val first = fetch(source()).ready()
    clock.addAndGet(5_000)
    val second = fetch(source(maxAgeMs = 0.0)).ready()

    assertEquals(2, server.requests.size)
    assertEquals("\"v1\"", server.requests[1].ifNoneMatch)
    assertEquals(first.copy.file, second.copy.file)
    assertEquals(clock.get(), second.copy.metadata.validatedAtMs)
    assertFalse(second.isStale)
  }

  @Test
  fun `a changed document replaces the copy`() {
    fetch(source()).ready()
    server.body = pdf("v2")
    server.etag = "\"v2\""
    val updated = fetch(source(maxAgeMs = 0.0)).ready()
    assertArrayEquals(pdf("v2"), updated.copy.file.readBytes())
    assertEquals("\"v2\"", updated.copy.metadata.etag)
  }

  // endregion

  // region Failures and offline

  @Test
  fun `an unreachable server falls back to the stored copy only when allowed`() {
    val stored = fetch(source()).ready()
    server.refuseConnections()

    val stale = fetch(source(maxAgeMs = 0.0), allowStale = true).ready()
    assertTrue(stale.isStale)
    assertEquals(stored.copy.file, stale.copy.file)

    val failure = fetch(source(maxAgeMs = 0.0)).failure()
    assertEquals(PdfErrorCode.NETWORK_ERROR, failure.code)
  }

  @Test
  fun `a 5xx falls back to the stored copy, a 4xx does not`() {
    fetch(source()).ready()

    server.status = 503
    assertTrue(fetch(source(maxAgeMs = 0.0), allowStale = true).ready().isStale)

    server.status = 404
    val failure = fetch(source(maxAgeMs = 0.0), allowStale = true).failure()
    assertEquals(PdfErrorCode.HTTP_ERROR, failure.code)
    assertEquals(404, failure.httpStatus)
    assertNotNull("the copy is kept", cache.find(source()))
  }

  @Test
  fun `without a stored copy an unreachable server is an error`() {
    server.refuseConnections()
    assertEquals(PdfErrorCode.NETWORK_ERROR, fetch(source(), allowStale = true).failure().code)
  }

  @Test
  fun `a response that is not a PDF is not stored`() {
    server.body = "<html>Sign in</html>".toByteArray()
    assertEquals(PdfErrorCode.INVALID_PDF, fetch(source()).failure().code)
    assertNull(cache.find(source()))
    assertEquals(0, partialDirectory.listFiles()?.size ?: 0)
  }

  @Test
  fun `a failure is reported once its partial file is gone`() {
    server.body = "<html>Sign in</html>".toByteArray()
    val leftovers = CompletableFuture<List<String>>()
    val listener = object : DocumentCache.Listener {
      override fun onProgress(loadedBytes: Long, totalBytes: Long?, isComplete: Boolean) = Unit
      override fun onReady(copy: CachedCopy, isStale: Boolean, isDownloaded: Boolean) {
        leftovers.completeExceptionally(AssertionError("Expected a failure"))
      }

      override fun onFailed(failure: PdfFailure) {
        leftovers.complete(partialDirectory.list().orEmpty().toList())
      }
    }
    cache.fetch(source(), allowStale = false, listener)
    assertEquals(emptyList<String>(), leftovers.get(5, TimeUnit.SECONDS))
  }

  @Test
  fun `non-http sources are rejected`() {
    assertEquals(PdfErrorCode.INVALID_SOURCE, fetch(source("file:///document.pdf")).failure().code)
    assertEquals(0, server.requests.size)
  }

  @Test
  fun `an invalid header is never sent and does not block the source`() {
    val invalid = source(headers = mapOf("Authorization" to "Bearer a\nb"), cacheKey = "document-1")
    assertEquals(PdfErrorCode.INVALID_SOURCE, fetch(invalid).failure().code)
    assertEquals(0, server.requests.size)

    fetch(source(headers = mapOf("Authorization" to "Bearer a"), cacheKey = "document-1")).ready()
    assertEquals(1, server.requests.size)

    // Checked before the stored copy is looked up, fresh or not: a source
    // that can never be revalidated is not served.
    assertEquals(PdfErrorCode.INVALID_SOURCE, fetch(invalid).failure().code)
    clock.addAndGet(5_000)
    val stale = fetch(source(headers = invalid.headers, maxAgeMs = 0.0, cacheKey = "document-1"), allowStale = true)
    assertEquals(PdfErrorCode.INVALID_SOURCE, stale.failure().code)
    assertEquals(1, server.requests.size)
  }

  @Test
  fun `a request the platform rejects still ends the download`() {
    // DocumentCache checks headers first; this covers whatever it misses.
    var outcome: DownloadOutcome? = null
    SharedDownload(
      key = source().storeKey(),
      url = server.url(),
      // Rejected by HttpURLConnection.setRequestProperty, as on Android.
      headers = mapOf("X-Test" to "a\nb"),
      existing = null,
      mode = PdfCacheMode.SESSION,
      store = newStore(),
      clock = clock::get,
      onProgress = { _, _, _, _ -> },
      onFinished = { _, settle -> outcome = settle(false) },
    ).run()

    val failed = outcome as DownloadOutcome.Failed
    assertEquals(PdfErrorCode.INVALID_SOURCE, failed.failure.code)
    assertFalse(failed.isServerUnreachable)
    assertNull("the platform's message quotes the value", failed.failure.toPdfError().nativeDescription)
    assertEquals(0, server.requests.size)
  }

  // endregion

  // region Messages

  /** [path] on [server], with user-info, a query and a fragment. */
  private fun secretUrl(path: String = "/x.pdf") =
    server.url("$path?sig=s#part").replace("http://", "http://u:p@")

  private fun assertNoSecrets(failure: PdfFailure) {
    val texts = listOfNotNull(failure.message, failure.toPdfError().nativeDescription)
    for (text in texts) {
      assertFalse(text, text.contains("u:p"))
      assertFalse(text, text.contains("sig=s"))
      assertFalse(text, text.contains("part"))
    }
  }

  @Test
  fun `an HTTP error names the URL without its user-info, query and fragment`() {
    server.status = 404
    val failure = fetch(source(secretUrl())).failure()
    assertEquals(PdfErrorCode.HTTP_ERROR, failure.code)
    assertEquals(404, failure.httpStatus)
    assertEquals("Downloading ${server.url("/x.pdf")}?… failed with HTTP 404", failure.message)
    assertNoSecrets(failure)
  }

  @Test
  fun `other download failures name the URL the same way`() {
    server.body = "<html>Sign in</html>".toByteArray()
    val notPdf = fetch(source(secretUrl("/page.pdf"))).failure()
    assertEquals(PdfErrorCode.INVALID_PDF, notPdf.code)
    assertEquals("The server did not return a PDF document for ${server.url("/page.pdf")}?…", notPdf.message)
    assertNoSecrets(notPdf)

    redirectChain(hops = 11)
    server.redirects["/hop0.pdf?sig=s"] = "/hop1.pdf"
    val tooMany = fetch(source(secretUrl("/hop0.pdf"))).failure()
    assertEquals(PdfErrorCode.NETWORK_ERROR, tooMany.code)
    assertEquals("Downloading ${server.url("/hop0.pdf")}?… failed: more than 10 redirects", tooMany.message)
    assertNoSecrets(tooMany)

    server.refuseConnections()
    val unreachable = fetch(source(secretUrl("/gone.pdf"))).failure()
    assertEquals(PdfErrorCode.NETWORK_ERROR, unreachable.code)
    assertEquals("Downloading ${server.url("/gone.pdf")}?… failed", unreachable.message)
    assertNoSecrets(unreachable)
  }

  @Test
  fun `a rejected source is named without its user-info and query`() {
    val failure = fetch(source("ftp://u:p@127.0.0.1/x.pdf?sig=s#part")).failure()
    assertEquals(PdfErrorCode.INVALID_SOURCE, failure.code)
    assertNoSecrets(failure)
  }

  // endregion

  // region Copies that cannot be opened

  @Test
  fun `a copy says whether its request downloaded it`() {
    assertTrue(fetch(source()).ready().isDownloaded)
    assertFalse("a stored copy", fetch(source()).ready().isDownloaded)
    clock.addAndGet(5_000)
    assertFalse("confirmed unchanged", fetch(source(maxAgeMs = 0.0)).ready().isDownloaded)

    server.body = pdf("v2")
    server.etag = "\"v2\""
    assertTrue("replaced", fetch(source(maxAgeMs = 0.0)).ready().isDownloaded)

    server.refuseConnections()
    val stale = fetch(source(maxAgeMs = 0.0), allowStale = true).ready()
    assertTrue(stale.isStale)
    assertFalse(stale.isDownloaded)
  }

  @Test
  fun `a copy that could not be opened is discarded, and the next request downloads it without validators`() {
    server.body = damaged
    val stored = fetch(source()).ready().copy
    val opened = hold(stored.file)
    server.body = pdf("v1")

    assertTrue(cache.discard(stored) { it.isSameFile(opened) })
    assertNull(cache.find(source()))
    assertFalse("nothing is left to discard", cache.discard(stored) { it.isSameFile(opened) })

    val fresh = fetch(source()).ready()
    assertTrue(fresh.isDownloaded)
    assertArrayEquals(pdf("v1"), fresh.copy.file.readBytes())
    assertEquals(2, server.requests.size)
    assertNull(server.requests[1].ifNoneMatch)
  }

  @Test
  fun `discarding a copy kept across launches removes it from both directories`() {
    server.body = damaged
    val session = fetch(source()).ready().copy
    val persistent = fetch(source(cache = PdfCacheMode.PERSISTENT)).ready().copy
    val opened = hold(session.file)

    assertTrue(cache.discard(persistent) { it.isSameFile(opened) })
    assertFalse(session.file.exists())
    assertFalse(persistent.file.exists())
    assertNull(newCache().find(source()))
    assertEquals(0L, cache.byteSize())
  }

  @Test
  fun `a newer copy that replaced the opened one is not discarded`() {
    server.body = damaged
    val stored = fetch(source()).ready().copy
    val opened = hold(stored.file)
    server.body = pdf("v2")
    server.etag = "\"v2\""
    val newer = fetch(source(maxAgeMs = 0.0)).ready().copy
    assertEquals(stored.file, newer.file)

    assertFalse(cache.discard(stored) { it.isSameFile(opened) })
    assertArrayEquals(pdf("v2"), cache.find(source())?.file?.readBytes())
  }

  /** Stands for an open descriptor: keeps the file when the cache deletes it. */
  private fun hold(file: File): File =
    File(temp.root, "opened-${System.nanoTime()}.pdf").also { Files.createLink(it.toPath(), file.toPath()) }

  private fun File.isSameFile(other: File) = Files.isSameFile(toPath(), other.toPath())

  // endregion

  // region Cookies

  @Test
  fun `sends the cookies the app's cookie store holds for the URL`() {
    storeCookie(server.url("/login"), "sid=abc; Path=/")
    fetch(source()).ready()
    assertEquals("sid=abc", server.requests.single().headers["cookie"])
  }

  @Test
  fun `sends the stored cookies to a URL that java_net_URI rejects`() {
    storeCookie(server.url("/login"), "sid=abc; Path=/")
    fetch(source(server.url("/doc.pdf?a=b|c d"))).ready()
    assertEquals("sid=abc", server.requests.single().headers["cookie"])
  }

  @Test
  fun `the URL that java_net_URI rejects keeps its escapes when the store is asked`() {
    val asked = CopyOnWriteArrayList<String>()
    cookies = object : CookieHandler() {
      override fun get(uri: URI, requestHeaders: Map<String, List<String>>): Map<String, List<String>> {
        asked += uri.toString()
        return emptyMap()
      }

      override fun put(uri: URI, responseHeaders: Map<String, List<String>>) = Unit
    }
    cache = newCache()
    fetch(source(server.url("/a%20b/doc.pdf?q=|é"))).ready()
    assertEquals(listOf(server.url("/a%20b/doc.pdf?q=%7C%C3%A9")), asked)
  }

  @Test
  fun `stores the cookies a redirect sets and sends them on the next hop`() {
    server.redirects["/old.pdf"] = "/doc.pdf"
    server.setCookies["/old.pdf"] = "hop=1; Path=/"
    fetch(source(server.url("/old.pdf"))).ready()

    assertNull(server.requests[0].headers["cookie"])
    assertEquals("hop=1", server.requests[1].headers["cookie"])
  }

  @Test
  fun `stores the cookies a failed response sets`() {
    server.status = 401
    server.setCookies["/doc.pdf"] = "seen=1; Path=/"
    assertEquals(PdfErrorCode.HTTP_ERROR, fetch(source()).failure().code)
    assertEquals(listOf("seen=1"), cookies.get(URI(server.url()), emptyMap())["Cookie"])
  }

  @Test
  fun `the caller's Cookie header replaces the stored cookies, as on iOS`() {
    storeCookie(server.url("/login"), "sid=abc; Path=/")
    fetch(source(headers = mapOf("cookie" to "mine=1"))).ready()
    assertEquals("mine=1", server.requests.single().headers["cookie"])
  }

  @Test
  fun `each hop asks the store for its own URL, also after the caller's headers are dropped`() {
    val asked = CopyOnWriteArrayList<String>()
    cookies = object : CookieHandler() {
      override fun get(uri: URI, requestHeaders: Map<String, List<String>>): Map<String, List<String>> {
        asked += uri.toString()
        return mapOf("Cookie" to listOf("jar=1"))
      }

      override fun put(uri: URI, responseHeaders: Map<String, List<String>>) = Unit
    }
    cache = newCache()
    server.redirects["/away.pdf"] = other.url("/doc.pdf")
    fetch(source(server.url("/away.pdf"), headers = mapOf("Cookie" to "mine=1"))).ready()

    assertEquals("mine=1", server.requests.single().headers["cookie"])
    assertEquals("jar=1", other.requests.single().headers["cookie"])
    assertEquals(listOf(other.url("/doc.pdf")), asked)
  }

  @Test
  fun `a failing cookie store does not fail the download`() {
    cookies = object : CookieHandler() {
      override fun get(uri: URI, requestHeaders: Map<String, List<String>>): Map<String, List<String>> =
        throw IllegalStateException("no WebView")

      override fun put(uri: URI, responseHeaders: Map<String, List<String>>): Unit =
        throw IllegalStateException("no WebView")
    }
    cache = newCache()
    server.setCookies["/doc.pdf"] = "sid=abc; Path=/"
    fetch(source()).ready()
    assertNull(server.requests.single().headers["cookie"])
  }

  private fun storeCookie(url: String, setCookie: String) =
    cookies.put(URI(url), mapOf("Set-Cookie" to listOf(setCookie)))

  // endregion

  // region Redirects

  @Test
  fun `a redirect within the origin keeps the caller's headers`() {
    server.redirects["/old.pdf"] = "/doc.pdf"
    fetch(source(server.url("/old.pdf"), headers = credentials)).ready()

    assertEquals(listOf("/old.pdf", "/doc.pdf"), server.requests.map { it.path })
    assertEquals("Bearer t", server.requests[1].headers["authorization"])
    assertEquals("secret", server.requests[1].headers["x-api-key"])
  }

  @Test
  fun `a redirect to another origin drops the caller's headers for the rest of the chain`() {
    server.redirects["/away.pdf"] = other.url("/back.pdf")
    other.redirects["/back.pdf"] = server.url("/doc.pdf")
    fetch(source(server.url("/away.pdf"), headers = credentials)).ready()

    val sent = listOf(other.requests.single(), server.requests[1])
    assertEquals(listOf("/back.pdf", "/doc.pdf"), sent.map { it.path })
    for (request in sent) {
      assertNull(request.headers["authorization"])
      assertNull(request.headers["x-api-key"])
    }
  }

  @Test
  fun `a redirected revalidation still sends the copy's ETag`() {
    server.redirects["/away.pdf"] = other.url("/doc.pdf")
    val first = fetch(source(server.url("/away.pdf"), headers = credentials)).ready()
    clock.addAndGet(5_000)
    val second = fetch(source(server.url("/away.pdf"), headers = credentials, maxAgeMs = 0.0)).ready()

    assertEquals("\"v1\"", other.requests[1].ifNoneMatch)
    assertEquals(first.copy.file, second.copy.file)
    assertEquals(clock.get(), second.copy.metadata.validatedAtMs)
  }

  @Test
  fun `ten redirects are followed, the eleventh fails without falling back to the stored copy`() {
    redirectChain(hops = 10)
    fetch(source(server.url("/hop0.pdf"))).ready()

    redirectChain(hops = 11)
    clock.addAndGet(5_000)
    val failure = fetch(source(server.url("/hop0.pdf"), maxAgeMs = 0.0), allowStale = true).failure()
    assertEquals(PdfErrorCode.NETWORK_ERROR, failure.code)
    assertEquals(11 + 11, server.requests.size)
  }

  @Test
  fun `a redirect that is not followed fails with http-error and its status`() {
    fetch(source()).ready()
    server.redirects["/doc.pdf"] = "ftp://127.0.0.1/doc.pdf"

    val failure = fetch(source(maxAgeMs = 0.0), allowStale = true).failure()
    assertEquals(PdfErrorCode.HTTP_ERROR, failure.code)
    assertEquals(302, failure.httpStatus)
  }

  @Test
  fun `cancelling during a redirect stops the request in progress`() {
    server.redirects["/away.pdf"] = other.url("/doc.pdf")
    val gate = other.hold()
    val recorder = fetch(source(server.url("/away.pdf")))
    other.awaitRequests(1)
    recorder.subscription.cancel()
    gate.countDown()
    awaitIdle()

    assertFalse(recorder.result.isDone)
    assertNull(cache.find(source(server.url("/away.pdf"))))
    assertEquals(0, partialDirectory.listFiles()?.size ?: 0)
  }

  /** `/hop0.pdf` → … → `/hop<hops - 1>.pdf` → `/doc.pdf`. */
  private fun redirectChain(hops: Int) {
    server.redirects.clear()
    for (hop in 0 until hops) server.redirects["/hop$hop.pdf"] = if (hop + 1 < hops) "/hop${hop + 1}.pdf" else "/doc.pdf"
  }

  // endregion

  // region Sharing and cancellation

  @Test
  fun `concurrent requests for one copy share one download`() {
    val gate = server.hold()
    val first = fetch(source())
    val second = fetch(source(cache = PdfCacheMode.PERSISTENT))
    server.awaitRequests(1)
    gate.countDown()

    // Whichever starts first decides where the copy goes; a session request
    // may get the persistent copy, never the other way round.
    assertArrayEquals(pdf("v1"), first.ready().copy.file.readBytes())
    assertEquals(PdfCacheMode.PERSISTENT, second.ready().copy.mode)
    assertArrayEquals(pdf("v1"), second.ready().copy.file.readBytes())
    assertEquals(1, server.requests.size)
  }

  @Test
  fun `cancelling the only subscriber stops the download and stores nothing`() {
    val gate = server.hold()
    val recorder = fetch(source())
    server.awaitRequests(1)
    recorder.subscription.cancel()
    gate.countDown()
    awaitIdle()

    assertFalse(recorder.result.isDone)
    assertNull(cache.find(source()))
    assertEquals(0, partialDirectory.listFiles()?.size ?: 0)
  }

  @Test
  fun `cancelling one subscriber keeps the download for the others`() {
    val gate = server.hold()
    val cancelled = fetch(source())
    val kept = fetch(source())
    server.awaitRequests(1)
    cancelled.subscription.cancel()
    gate.countDown()

    kept.ready()
    awaitIdle()
    assertFalse(cancelled.result.isDone)
    assertEquals(1, server.requests.size)
  }

  // endregion

  // region clear and remove during a download

  @Test
  fun `a request after clear does not join a download that started before it`() {
    val gate = server.hold()
    val before = fetch(source())
    server.awaitRequests(1)
    cache.clear()
    server.body = pdf("v2")
    server.etag = "\"v2\""
    val after = fetch(source())
    server.awaitRequests(2)
    gate.countDown()

    assertArrayEquals(pdf("v1"), before.ready().copy.file.readBytes())
    assertArrayEquals(pdf("v2"), after.ready().copy.file.readBytes())
    assertArrayEquals(pdf("v2"), cache.find(source())!!.file.readBytes())
  }

  @Test
  fun `a download that started before clear is delivered but not stored`() {
    val gate = server.hold()
    val session = fetch(source())
    val persistent = fetch(source(cache = PdfCacheMode.PERSISTENT))
    awaitFinishedTasks(2)
    server.awaitRequests(1)
    cache.clear()
    gate.countDown()

    val delivered = session.ready().copy.file
    assertArrayEquals(pdf("v1"), delivered.readBytes())
    assertArrayEquals(pdf("v1"), persistent.ready().copy.file.readBytes())
    assertNull(cache.find(source()))
    assertEquals(0L, cache.byteSize())
    assertNull(newCache().find(source()))

    cache.clear()
    assertFalse(delivered.exists())
  }

  @Test
  fun `a revalidation that started before remove fails instead of serving the removed copy`() {
    fetch(source()).ready()
    val gate = server.hold()
    val revalidation = fetch(source(maxAgeMs = 0.0), allowStale = true)
    server.awaitRequests(2)
    cache.remove(source())
    gate.countDown()

    assertEquals(PdfErrorCode.NETWORK_ERROR, revalidation.failure().code)
    assertNull(cache.find(source()))
  }

  @Test
  fun `a request that accepts only stored copies fails when clear detaches its download`() {
    val gate = server.hold()
    val viewer = fetch(source(), allowStale = true)
    val download = fetch(source(), acceptsDetached = false)
    awaitFinishedTasks(2)
    server.awaitRequests(1)
    cache.clear()
    gate.countDown()

    assertArrayEquals(pdf("v1"), viewer.ready().copy.file.readBytes())
    val failure = download.failure()
    assertEquals(PdfErrorCode.NETWORK_ERROR, failure.code)
    assertEquals("Downloading ${server.url()} failed: the copy was removed meanwhile", failure.message)
  }

  @Test
  fun `cancelling the last request for a download detached by clear stops it`() {
    val gate = server.hold()
    val recorder = fetch(source())
    server.awaitRequests(1)
    cache.clear()
    recorder.subscription.cancel()
    gate.countDown()
    awaitIdle()

    assertFalse(recorder.result.isDone)
    assertEquals(0, partialDirectory.listFiles()?.size ?: 0)
    assertEquals(0, detachedDirectory.listFiles()?.size ?: 0)
  }

  @Test
  fun `remove detaches the download of its own copy only`() {
    val gate = server.hold()
    val removed = fetch(source(server.url("/a.pdf")))
    val kept = fetch(source(server.url("/b.pdf")))
    server.awaitRequests(2)
    cache.remove(source(server.url("/a.pdf")))
    server.body = pdf("v2")
    val again = fetch(source(server.url("/a.pdf")))
    server.awaitRequests(3)
    gate.countDown()

    assertArrayEquals(pdf("v1"), removed.ready().copy.file.readBytes())
    assertArrayEquals(pdf("v2"), again.ready().copy.file.readBytes())
    kept.ready()
    assertArrayEquals(pdf("v2"), cache.find(source(server.url("/a.pdf")))!!.file.readBytes())
    assertArrayEquals(pdf("v1"), cache.find(source(server.url("/b.pdf")))!!.file.readBytes())
  }

  @Test
  fun `a remove that waits for a download being stored comes after it`() {
    val gate = server.hold()
    val viewer = fetch(source())
    val download = fetch(source(), acceptsDetached = false)
    awaitFinishedTasks(2)
    server.awaitRequests(1)
    val remover: Thread
    // The store's methods hold its monitor: the download blocks in its commit.
    synchronized(store) {
      gate.countDown()
      awaitBlocked { taskThreads }
      remover = Thread { cache.remove(source()) }.apply { start() }
      awaitBlocked { listOf(remover) }
    }
    remover.join(5_000)

    assertFalse(viewer.ready().copy.isDetached)
    assertFalse(download.ready().copy.isDetached)
    assertNull(cache.find(source()))
  }

  @Test
  fun `a revalidation fails when its copy is deleted meanwhile`() {
    val copy = fetch(source()).ready().copy
    val gate = server.hold()
    val revalidation = fetch(source(maxAgeMs = 0.0))
    server.awaitRequests(2)
    assertTrue(cache.discard(copy) { true })
    gate.countDown()

    val failure = revalidation.failure()
    assertEquals(PdfErrorCode.NETWORK_ERROR, failure.code)
    assertEquals("Downloading ${server.url()} failed: the stored copy was removed meanwhile", failure.message)
    assertNull(cache.find(source()))
  }

  // endregion

  // region Keys and storage

  @Test
  fun `a cacheKey identifies the copy whatever the URL`() {
    fetch(source(server.url("/doc.pdf?token=a"), cacheKey = "document-1")).ready()
    fetch(source(server.url("/doc.pdf?token=b"), cacheKey = "document-1")).ready()
    assertEquals(1, server.requests.size)
  }

  @Test
  fun `a persistent request keeps a session copy, whose path stays valid`() {
    val session = fetch(source()).ready().copy
    val persistent = fetch(source(cache = PdfCacheMode.PERSISTENT)).ready().copy

    assertEquals(1, server.requests.size)
    assertEquals(PdfCacheMode.PERSISTENT, persistent.mode)
    assertTrue(session.file.isFile)
    assertArrayEquals(session.file.readBytes(), persistent.file.readBytes())
    assertEquals(pdf("v1").size.toLong(), cache.byteSize())
  }

  @Test
  fun `remove, clear and byteSize`() {
    fetch(source(server.url("/a.pdf"))).ready()
    fetch(source(server.url("/b.pdf"), cache = PdfCacheMode.PERSISTENT)).ready()
    assertEquals(2L * pdf("v1").size, cache.byteSize())

    assertTrue(cache.remove(source(server.url("/a.pdf"))))
    assertFalse(cache.remove(source(server.url("/a.pdf"))))
    assertEquals(pdf("v1").size.toLong(), cache.byteSize())

    cache.clear()
    assertEquals(0L, cache.byteSize())
    assertNull(cache.find(source(server.url("/b.pdf"))))
  }

  @Test
  fun `contains files in the store's directories and below them, wherever the path leads`() {
    sessionDirectory.mkdirs()
    val exports = File(temp.root, "exports").also { it.mkdirs() }
    // As `/data/data` and `/data/user/0`: two paths to the same directory.
    val link = Files.createSymbolicLink(File(temp.root, "link").toPath(), sessionDirectory.toPath()).toFile()

    assertTrue(cache.contains(File(sessionDirectory, "a.pdf")))
    assertTrue(cache.contains(File(persistentDirectory, "a.pdf")))
    assertTrue(cache.contains(File(partialDirectory, "a.1.part")))
    assertTrue(cache.contains(File(detachedDirectory, "a.1.pdf")))
    assertTrue(cache.contains(File(sessionDirectory, "sub/a.pdf")))
    assertTrue(cache.contains(File(link, "a.pdf")))
    assertTrue(cache.contains(File(exports, "../cache/BetterPdf/session/a.pdf")))

    assertFalse(cache.contains(File(exports, "a.pdf")))
    assertFalse(cache.contains(File(sessionDirectory, "../a.pdf")))
    assertFalse(cache.contains(File(root, "session-old/a.pdf")))
    // The app's own files beside the store's directories.
    assertFalse(cache.contains(File(root, "renders/page.png")))
  }

  @Test
  fun `the first use deletes the previous session, unfinished downloads and the old layout`() {
    val hash = "a".repeat(64)
    val oldSession = File(sessionDirectory, "$hash.pdf").also { it.parentFile!!.mkdirs(); it.writeText("x") }
    val oldPartial = File(partialDirectory, "$hash.1.part").also { it.parentFile!!.mkdirs(); it.writeText("x") }
    val legacy = File(root, "$hash.pdf").also { it.writeText("x") }
    val legacyPartial = File(root, "$hash.123.part").also { it.writeText("x") }
    val render = File(root, "renders/page.png").also { it.parentFile!!.mkdirs(); it.writeText("x") }
    val rawCopy = File(root, "raw-sample-1.pdf").also { it.writeText("x") }
    val persistent = File(persistentDirectory, "$hash.pdf").also { it.parentFile!!.mkdirs(); it.writeText("x") }

    cache.byteSize()

    assertFalse(oldSession.exists())
    assertFalse(oldPartial.exists())
    assertFalse(legacy.exists())
    assertFalse(legacyPartial.exists())
    assertTrue(render.exists())
    assertTrue(rawCopy.exists())
    assertTrue(persistent.exists())
  }

  // endregion

  /** Waits until [count] tasks finished, e.g. the starts of [count] requests that join one held download. */
  private fun awaitFinishedTasks(count: Int) {
    val deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(5)
    while (finishedTasks.get() < count) {
      if (System.nanoTime() > deadline) throw AssertionError("Expected $count finished tasks, got ${finishedTasks.get()}")
      Thread.sleep(5)
    }
  }

  private fun awaitBlocked(threads: () -> Collection<Thread>) {
    val deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(5)
    while (threads().none { it.state == Thread.State.BLOCKED }) {
      if (System.nanoTime() > deadline) throw AssertionError("No thread blocked")
      Thread.sleep(5)
    }
  }

  private fun awaitIdle() {
    executor.shutdown()
    assertTrue(executor.awaitTermination(5, TimeUnit.SECONDS))
  }

  private class Ready(val copy: CachedCopy, val isStale: Boolean, val isDownloaded: Boolean)

  /** [headers] by lowercase name. */
  private class Request(val path: String, val headers: Map<String, String>) {
    val ifNoneMatch get() = headers["if-none-match"]
  }

  private class Recorder : DocumentCache.Listener {
    val result = CompletableFuture<Any>()
    lateinit var subscription: DocumentCache.Subscription

    override fun onProgress(loadedBytes: Long, totalBytes: Long?, isComplete: Boolean) = Unit

    override fun onReady(copy: CachedCopy, isStale: Boolean, isDownloaded: Boolean) {
      result.complete(Ready(copy, isStale, isDownloaded))
    }

    override fun onFailed(failure: PdfFailure) {
      result.complete(failure)
    }

    fun ready(): Ready =
      when (val value = result.get(5, TimeUnit.SECONDS)) {
        is Ready -> value
        is PdfFailure -> throw AssertionError("Expected a copy, got ${value.code}: ${value.message}", value)
        else -> throw AssertionError("Unexpected $value")
      }

    fun failure(): PdfFailure =
      result.get(5, TimeUnit.SECONDS) as? PdfFailure ?: throw AssertionError("Expected a failure")
  }

  /**
   * A minimal HTTP/1.1 server (one request per connection) serving `body`
   * with `etag` at every path and answering `If-None-Match` with 304.
   */
  private class TestServer {
    private val socket = ServerSocket(0, 50, InetAddress.getLoopbackAddress())
    private val workers = Executors.newCachedThreadPool()

    @Volatile var body: ByteArray = pdf("v1")

    @Volatile var etag: String? = "\"v1\""

    /** Answer every request with this status and no body. */
    @Volatile var status: Int? = null

    /** Paths answered with `302` and this `Location`. */
    val redirects = ConcurrentHashMap<String, String>()

    /** A `Set-Cookie` header on every answer for the path. */
    val setCookies = ConcurrentHashMap<String, String>()

    @Volatile private var gate: CountDownLatch? = null
    @Volatile private var refusing = false
    val requests = CopyOnWriteArrayList<Request>()

    init {
      workers.execute {
        while (!socket.isClosed) {
          val client = try {
            socket.accept()
          } catch (_: IOException) {
            break
          }
          if (refusing) {
            client.setSoLinger(true, 0)
            client.close()
            continue
          }
          workers.execute { serve(client) }
        }
      }
    }

    private fun serve(client: Socket) = client.use {
      try {
        val reader = client.getInputStream().bufferedReader(Charsets.ISO_8859_1)
        val path = reader.readLine()?.split(' ')?.getOrNull(1) ?: return
        val headers = generateSequence { reader.readLine()?.takeIf { it.isNotEmpty() } }
          .associate { it.substringBefore(':').trim().lowercase() to it.substringAfter(':').trim() }
        val ifNoneMatch = headers["if-none-match"]
        // Read when the request arrives, so a held request keeps its answer.
        val forced = status
        val currentEtag = etag
        val bytes = body
        requests += Request(path, headers)
        gate?.await(5, TimeUnit.SECONDS)
        val location = redirects[path]
        val setCookie = setCookies[path]
        val output = client.getOutputStream()
        when {
          forced != null -> output.write(head(forced, null, 0, setCookie = setCookie))
          location != null -> output.write(head(302, null, 0, location, setCookie))
          currentEtag != null && ifNoneMatch == currentEtag -> output.write(head(304, currentEtag, null, setCookie = setCookie))
          else -> {
            output.write(head(200, currentEtag, bytes.size, setCookie = setCookie))
            output.write(bytes)
          }
        }
        output.flush()
      } catch (_: IOException) {
        // The client went away (a cancelled download).
      }
    }

    private fun head(status: Int, etag: String?, contentLength: Int?, location: String? = null, setCookie: String? = null): ByteArray =
      buildString {
        append("HTTP/1.1 $status Status\r\n")
        etag?.let { append("ETag: $it\r\n") }
        location?.let { append("Location: $it\r\n") }
        setCookie?.let { append("Set-Cookie: $it\r\n") }
        contentLength?.let { append("Content-Length: $it\r\n") }
        append("Connection: close\r\n\r\n")
      }.toByteArray(Charsets.ISO_8859_1)

    fun url(path: String = "/doc.pdf") = "http://127.0.0.1:${socket.localPort}$path"

    /** Holds responses until the returned latch opens. */
    fun hold(): CountDownLatch = CountDownLatch(1).also { gate = it }

    fun awaitRequests(count: Int) {
      val deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(5)
      while (requests.size < count) {
        if (System.nanoTime() > deadline) throw AssertionError("Expected $count requests, got ${requests.size}")
        Thread.sleep(5)
      }
    }

    /**
     * Resets every connection from now on. Unlike [stop], the port stays
     * taken: once freed, another listener (or the client's own ephemeral
     * port) can take it and leave the request hanging until its read timeout.
     */
    fun refuseConnections() {
      refusing = true
    }

    fun stop() {
      socket.close()
      workers.shutdownNow()
    }
  }

  private companion object {
    val credentials = mapOf("Authorization" to "Bearer t", "X-Api-Key" to "secret")

    fun pdf(version: String) = "%PDF-1.4\n% $version\n%%EOF\n".toByteArray()

    val damaged = "%PDF-1.4\n${"x".repeat(5000)}".toByteArray()
  }
}
