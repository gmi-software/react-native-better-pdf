package com.margelo.nitro.betterpdf

import android.content.ContextWrapper
import android.graphics.Bitmap
import android.graphics.Matrix
import android.graphics.Rect
import android.os.ParcelFileDescriptor
import com.margelo.nitro.betterpdf.PdfMethodException.Code
import com.margelo.nitro.betterpdf.TextSelectionQuery.Boundary
import com.margelo.nitro.betterpdf.outline.FormFieldEntry
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File
import java.io.IOException
import java.nio.file.Files
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.ConcurrentLinkedQueue
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executor
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger

/**
 * The render thread of [PdfDocumentSession] with a fake renderer. The test
 * thread is the main thread: it runs what the session posts, in order, in
 * [runUntil]. On the JVM `Bitmap.createBitmap` returns null, so renders
 * reach the renderer and then fail; a render callback shows the work ran.
 */
class PdfDocumentSessionTest {
  @get:Rule
  val temp = TemporaryFolder()

  private val mainThread = LinkedBlockingQueue<Runnable>()
  private val listener = RecordingListener()
  private val renderer = FakeRenderer()

  @Test
  fun `an Error while selecting text fails only the selection`() {
    val selecting = CountDownLatch(1)
    val queued = CountDownLatch(1)
    renderer.onSelectText = {
      selecting.countDown()
      // The form work and the render below are queued behind the selection.
      queued.await(TIMEOUT_SECONDS, TimeUnit.SECONDS)
      throw OutOfMemoryError("Selecting text")
    }
    val session = start()
    runUntil("the document to open") { listener.opened }

    val query = TextSelectionQuery(generation = 1, page = 1, start = Boundary.Point(10f, 10f), stop = Boundary.Point(50f, 10f))
    session.selectText(query)
    assertTrue(selecting.await(TIMEOUT_SECONDS, TimeUnit.SECONDS))
    var fields: Result<List<FormFieldEntry>>? = null
    session.readFormFields { fields = it }
    var formWorkDone = false
    var formWorkError: Throwable? = null
    session.afterFormWork {
      formWorkDone = true
      formWorkError = it
    }
    val render = RenderRequest.Base(page = 2, bitmapWidth = 100, bitmapHeight = 100, maxPixels = 10_000)
    session.submit(listOf(render))
    queued.countDown()

    runUntil("the form read to settle") { fields != null }
    runUntil("the form work to finish") { formWorkDone }
    runUntil("the render to run") { render in listener.renderResults }
    assertEquals(listOf(query to null), listener.selections)
    assertNull(formWorkError)
    assertTrue(2 in renderer.openedPages)
    assertEquals(emptyList<PdfFailure>(), listener.failures)
    session.close()
  }

  @Test
  fun `an Error while rendering or reading text fails only that work`() {
    renderer.onOpenPage = { if (it == 1) throw StackOverflowError("Opening page 1") }
    val session = start()
    runUntil("the document to open") { listener.opened }

    val failing = RenderRequest.Base(page = 1, bitmapWidth = 100, bitmapHeight = 100, maxPixels = 10_000)
    val next = RenderRequest.Base(page = 2, bitmapWidth = 100, bitmapHeight = 100, maxPixels = 10_000)
    session.submit(listOf(failing, PageTextQuery(page = 1), next))

    runUntil("the next render to run") { next in listener.renderResults }
    val failure = listener.renderFailures.getValue(failing)
    assertEquals(PdfErrorCode.PAGE_RENDER_FAILED, failure.code)
    assertEquals(1, failure.page)
    assertTrue(failure.cause is StackOverflowError)
    assertEquals(listOf(1 to null), listener.pageTexts)
    assertEquals(emptyList<PdfFailure>(), listener.failures)
    session.close()
  }

  @Test
  fun `a render submitted again from its failure report runs again`() {
    val failing = RenderRequest.Base(page = 1, bitmapWidth = 100, bitmapHeight = 100, maxPixels = 10_000)
    val attempts = AtomicInteger()
    val retried = CountDownLatch(1)
    renderer.onOpenPage = { if (it == 1 && attempts.incrementAndGet() == 2) retried.countDown() }
    lateinit var session: PdfDocumentSession
    listener.afterRenderFailed = { request -> if (attempts.get() == 1) session.submit(listOf(request)) }
    // The listener runs before the render thread moves on, as when the main thread is quicker.
    session = start(runOnMain = Executor { it.run() })

    session.submit(listOf(failing))
    assertTrue("The render did not run again", retried.await(TIMEOUT_SECONDS, TimeUnit.SECONDS))
    session.close()
  }

  @Test
  fun `a document that could not be opened settles form work`() {
    val session = start(openRenderer = { _, _ -> throw PdfFailure(PdfErrorCode.INVALID_PDF, "Not a PDF") })

    runUntil("the failure") { listener.failures.isNotEmpty() }
    assertEquals(PdfErrorCode.INVALID_PDF, listener.failures.single().code)
    var fields: Result<List<FormFieldEntry>>? = null
    session.readFormFields { fields = it }
    runUntil("the form read to settle") { fields != null }
    assertEquals(Code.CLOSED, (fields!!.exceptionOrNull() as PdfMethodException).code)
  }

  @Test
  fun `reads run one at a time on one thread, in call order`() {
    val session = start()
    runUntil("the document to open") { listener.opened }

    val running = AtomicInteger()
    val mostAtOnce = AtomicInteger()
    val threads = ConcurrentHashMap.newKeySet<Thread>()
    val results = LinkedBlockingQueue<Result<Int>>()
    repeat(READS) { index ->
      session.read({
        mostAtOnce.accumulateAndGet(running.incrementAndGet()) { most, now -> maxOf(most, now) }
        threads += Thread.currentThread()
        Thread.sleep(2)
        running.decrementAndGet()
        index
      }) { results.add(it) }
    }

    val settled = List(READS) { results.poll(TIMEOUT_SECONDS, TimeUnit.SECONDS) ?: throw AssertionError("Timed out waiting for read $it") }
    assertEquals(List(READS) { Result.success(it) }, settled)
    assertEquals(1, mostAtOnce.get())
    assertEquals(listOf("BetterPdf-read"), threads.map { it.name })
    session.close()
  }

  @Test
  fun `reads queued when the document closes fail without running`() {
    val session = start()
    runUntil("the document to open") { listener.opened }

    val reading = CountDownLatch(1)
    val release = CountDownLatch(1)
    val ran = ConcurrentLinkedQueue<Int>()
    val results = LinkedBlockingQueue<Pair<Int, Result<Int>>>()
    session.read({
      reading.countDown()
      release.await(TIMEOUT_SECONDS, TimeUnit.SECONDS)
      ran += 0
      0
    }) { results.add(0 to it) }
    assertTrue(reading.await(TIMEOUT_SECONDS, TimeUnit.SECONDS))
    for (index in 1..3) session.read({ ran += index; index }) { results.add(index to it) }
    session.close()
    session.read({ ran += 4; 4 }) { results.add(4 to it) }
    release.countDown()

    val settled = List(5) { results.poll(TIMEOUT_SECONDS, TimeUnit.SECONDS) ?: throw AssertionError("Timed out waiting for a read") }.toMap()
    // The read in progress finishes.
    assertEquals(Result.success(0), settled[0])
    for (index in 1..4) assertEquals(Code.CLOSED, (settled.getValue(index).exceptionOrNull() as PdfMethodException).code)
    assertEquals(listOf(0), ran.toList())
  }

  @Test
  fun `a write does not wait for reads`() {
    val session = start()
    runUntil("the document to open") { listener.opened }

    val reading = CountDownLatch(1)
    val release = CountDownLatch(1)
    session.read({
      reading.countDown()
      release.await(TIMEOUT_SECONDS, TimeUnit.SECONDS)
    }) {}
    assertTrue(reading.await(TIMEOUT_SECONDS, TimeUnit.SECONDS))
    val written = LinkedBlockingQueue<Result<String>>()
    session.write({ Thread.currentThread().name }) { written.add(it) }

    assertEquals(Result.success("BetterPdf-write"), written.poll(TIMEOUT_SECONDS, TimeUnit.SECONDS))
    release.countDown()
    session.close()
  }

  @Test
  fun `pages of several sources open on their source's renderer at its own page`() {
    val renderers = listOf(FakeRenderer(pageCount = 3), FakeRenderer(pageCount = 12), FakeRenderer(pageCount = 5))
    val session = start(sources = 3, openRenderer = { _, password -> renderers[password!!.toInt()] })
    runUntil("the document to open") { listener.opened }

    val requests = listOf(4, 15).map { RenderRequest.Base(page = it, bitmapWidth = 100, bitmapHeight = 100, maxPixels = 10_000) }
    session.submit(requests)

    runUntil("the renders to run") { listener.renderResults.containsAll(requests) }
    assertTrue(1 in renderers[1].openedPages)
    assertTrue(0 in renderers[2].openedPages)
    assertEquals(listOf(0), renderers[0].openedPages.toList())
    session.close()
  }

  @Test
  fun `at most three sources keep a renderer open`() {
    val open = AtomicInteger()
    val mostOpen = AtomicInteger()
    val session = start(sources = 5, openRenderer = { _, _ ->
      mostOpen.accumulateAndGet(open.incrementAndGet()) { most, now -> maxOf(most, now) }
      FakeRenderer(pageCount = 1, onClose = { open.decrementAndGet() })
    })
    runUntil("the document to open") { listener.opened }

    val requests = (0 until 5).map { RenderRequest.Base(page = it, bitmapWidth = 100, bitmapHeight = 100, maxPixels = 10_000) }
    session.submit(requests)

    runUntil("the renders to run") { listener.renderResults.containsAll(requests) }
    assertEquals(DocumentSources.MAX_OPEN_RENDERERS, mostOpen.get())
    session.close()
  }

  @Test
  fun `a renderer that fails for one of several sources reports that source`() {
    start(sources = 3, openRenderer = { _, password ->
      if (password == "2") throw PdfFailure(PdfErrorCode.PASSWORD_REQUIRED, "Locked") else FakeRenderer()
    })

    runUntil("the failure") { listener.failures.isNotEmpty() }
    assertEquals(PdfErrorCode.PASSWORD_REQUIRED, listener.failures.single().code)
    assertEquals(2, listener.failures.single().sourceIndex)
  }

  @Test
  fun `a source that cannot be resolved reports its index`() {
    start(sources = 3, openSource = { source -> if (source.uri == "/1.pdf") throw PdfFailure(PdfErrorCode.FILE_NOT_FOUND, "Missing") else null })

    runUntil("the failure") { listener.failures.isNotEmpty() }
    assertEquals(PdfErrorCode.FILE_NOT_FOUND, listener.failures.single().code)
    assertEquals(1, listener.failures.single().sourceIndex)
  }

  @Test
  fun `running out of memory resolving one of several sources reports that source`() {
    start(sources = 3, openSource = { source -> if (source.uri == "/1.pdf") throw OutOfMemoryError("Resolving") else null })

    runUntil("the failure") { listener.failures.isNotEmpty() }
    assertEquals(PdfErrorCode.OUT_OF_MEMORY, listener.failures.single().code)
    assertEquals(1, listener.failures.single().sourceIndex)
  }

  @Test
  fun `sources resolve a few at a time`() {
    val resolving = AtomicInteger()
    val mostResolving = AtomicInteger()
    start(sources = 20, openRenderer = { _, _ -> FakeRenderer(pageCount = 1) }, openSource = {
      mostResolving.accumulateAndGet(resolving.incrementAndGet()) { most, now -> maxOf(most, now) }
      Thread.sleep(20)
      resolving.decrementAndGet()
      null
    })
    runUntil("the document to open") { listener.opened }

    // The first on the session's thread, the others on the pool.
    assertTrue(mostResolving.get() in 2..DocumentSources.MAX_PARALLEL_OPENS + 1)
  }

  @Test
  fun `running out of memory over the whole document names a source only when there is one`() {
    // Too many pages for the document's page arrays, though each source opens.
    start(sources = 1, openRenderer = { _, _ -> FakeRenderer(pageCount = 2_000_000_000) })
    runUntil("the failure") { listener.failures.size == 1 }
    assertEquals(PdfErrorCode.OUT_OF_MEMORY, listener.failures.last().code)
    assertEquals(0, listener.failures.last().sourceIndex)

    start(sources = 2, openRenderer = { _, _ -> FakeRenderer(pageCount = 1_000_000_000) })
    runUntil("the failure") { listener.failures.size == 2 }
    assertEquals(PdfErrorCode.OUT_OF_MEMORY, listener.failures.last().code)
    assertNull(listener.failures.last().sourceIndex)
  }

  // region Password-protected documents on renderers that take no password

  @Test
  fun `a document that needs a password opens from one decrypted copy only`() {
    val copy = FakeDescriptor()
    val unlocks = AtomicInteger()
    val openedWith = ConcurrentLinkedQueue<ParcelFileDescriptor>()
    val session = start(
      openRenderer = { descriptor, _ ->
        openedWith += descriptor
        FakeRenderer(pageCount = 2)
      },
      unlock = { _, _ ->
        unlocks.incrementAndGet()
        copy
      },
    )
    runUntil("the document to open") { listener.opened }

    // Enough page opens to re-create the renderer.
    val requests = (0 until PdfDocumentSession.RECYCLE_AFTER_PAGES + 1).map {
      RenderRequest.Base(page = it % 2, bitmapWidth = 100 + it, bitmapHeight = 100, maxPixels = 1_000_000)
    }
    requests.forEach { request ->
      session.submit(listOf(request))
      runUntil("the render") { request in listener.renderResults || request in listener.renderFailures }
    }
    assertEquals(1, unlocks.get())
    assertTrue(session.rendererRecycles.get() >= 1)
    // Before Android 9 a renderer that fails to open the original breaks the next one.
    assertEquals(listOf(copy), openedWith.distinct())
    session.close()
    runUntil("the copy to close") { copy.isClosed }
  }

  @Test
  fun `a copy that cannot be made keeps the stored download`() {
    val errors = mapOf(
      IOException("write failed: ENOSPC (No space left on device)") to PdfErrorCode.STORAGE_FULL,
      IOException("write failed: EIO (I/O error)") to PdfErrorCode.INVALID_PDF,
      PdfFailure(PdfErrorCode.INVALID_PASSWORD, "Not unlocked") to PdfErrorCode.INVALID_PASSWORD,
      PdfFailure(PdfErrorCode.UNSUPPORTED_PDF, "Not unlocked") to PdfErrorCode.UNSUPPORTED_PDF,
    )
    for ((error, code) in errors) {
      val remote = RemoteDocument(downloads = emptyList())
      remote.store(READABLE)
      val failures = listener.failures.size
      start(
        openRenderer = { _, _ -> throw AssertionError("The renderer must not see the original") },
        openSource = { remote.open() },
        unlock = { _, _ -> throw error },
      )

      runUntil("the failure") { listener.failures.size > failures }
      assertEquals(code, listener.failures.last().code)
      assertEquals(1, remote.resolves.get())
      assertEquals(emptyList<String>(), remote.events.filter { it == "discard" })
    }
  }

  @Test
  fun `a stored copy too damaged to decrypt is downloaded once more, and opens`() {
    val remote = RemoteDocument(downloads = listOf(READABLE))
    remote.store(DAMAGED)
    val unlocks = AtomicInteger()
    val copy = FakeDescriptor()
    start(
      openRenderer = { descriptor, _ ->
        assertSame(copy, descriptor)
        FakeRenderer()
      },
      openSource = { remote.open() },
      unlock = { _, _ ->
        if (unlocks.incrementAndGet() == 1) throw PdfFailure(PdfErrorCode.INVALID_PDF, "Damaged")
        copy
      },
    )

    runUntil("the load to end") { listener.opened || listener.failures.isNotEmpty() }
    assertEquals(emptyList<PdfFailure>(), listener.failures)
    assertEquals(2, remote.resolves.get())
    assertEquals(READABLE, remote.stored()?.file?.readText())
  }

  @Test
  fun `closing while the copy is written reports nothing`() {
    val writing = CountDownLatch(1)
    val session = start(
      openRenderer = { _, _ -> throw AssertionError("The renderer must not see the original") },
      unlock = { _, isCancelled ->
        writing.countDown()
        while (!isCancelled()) Thread.sleep(1)
        throw InterruptedException()
      },
    )
    assertTrue(writing.await(TIMEOUT_SECONDS, TimeUnit.SECONDS))
    session.close()
    Thread.sleep(100)
    while (true) mainThread.poll()?.run() ?: break
    assertEquals(emptyList<PdfFailure>(), listener.failures)
  }

  // endregion

  // region Remote copies the renderer cannot open

  @Test
  fun `a stored copy the renderer rejects is removed and downloaded once more`() {
    val remote = RemoteDocument(downloads = listOf(READABLE))
    remote.store(DAMAGED)
    start(openRenderer = remote::openRenderer, openSource = { remote.open() })

    runUntil("the load to end") { listener.opened || listener.failures.isNotEmpty() }
    assertEquals(emptyList<PdfFailure>(), listener.failures)
    assertEquals(2, remote.resolves.get())
    assertEquals(READABLE, remote.stored()?.file?.readText())
    assertEquals(listOf("discard", "close"), remote.events.take(2))
  }

  @Test
  fun `a persistent copy downloaded again stays persistent`() {
    val remote = RemoteDocument(downloads = listOf(READABLE))
    remote.store(DAMAGED, PdfCacheMode.PERSISTENT)
    start(openRenderer = remote::openRenderer, openSource = { remote.open(it) })

    runUntil("the load to end") { listener.opened || listener.failures.isNotEmpty() }
    assertEquals(emptyList<PdfFailure>(), listener.failures)
    assertEquals(PdfCacheMode.PERSISTENT, remote.stored()?.mode)
  }

  @Test
  fun `a copy downloaded again and still rejected fails with invalid-pdf and is not kept`() {
    val remote = RemoteDocument(downloads = listOf(DAMAGED, READABLE))
    remote.store(DAMAGED)
    start(openRenderer = remote::openRenderer, openSource = { remote.open() })

    runUntil("the failure") { listener.opened || listener.failures.isNotEmpty() }
    assertEquals(PdfErrorCode.INVALID_PDF, listener.failures.single().code)
    assertEquals(2, remote.resolves.get())
    assertNull(remote.stored())
  }

  @Test
  fun `a copy just downloaded and rejected is removed without another download`() {
    val remote = RemoteDocument(downloads = listOf(DAMAGED, READABLE))
    start(openRenderer = remote::openRenderer, openSource = { remote.open() })

    runUntil("the failure") { listener.opened || listener.failures.isNotEmpty() }
    assertEquals(PdfErrorCode.INVALID_PDF, listener.failures.single().code)
    assertEquals(1, remote.resolves.get())
    assertNull(remote.stored())
  }

  @Test
  fun `a copy without pages is treated like one the renderer rejects`() {
    val remote = RemoteDocument(downloads = listOf(READABLE))
    remote.store(READABLE)
    start(openRenderer = { _, _ -> FakeRenderer(pageCount = 0) }, openSource = { remote.open() })

    runUntil("the failure") { listener.opened || listener.failures.isNotEmpty() }
    assertEquals(PdfErrorCode.INVALID_PDF, listener.failures.single().code)
    assertEquals(2, remote.resolves.get())
    assertNull(remote.stored())
  }

  @Test
  fun `a stored copy that needs a password or cannot be opened on this device stays`() {
    for (code in listOf(PdfErrorCode.PASSWORD_REQUIRED, PdfErrorCode.INVALID_PASSWORD, PdfErrorCode.UNSUPPORTED_PDF)) {
      val remote = RemoteDocument(downloads = emptyList())
      remote.store(READABLE)
      val failures = listener.failures.size
      start(openRenderer = { _, _ -> throw PdfFailure(code, "Locked") }, openSource = { remote.open() })

      runUntil("the failure") { listener.failures.size > failures }
      assertEquals(code, listener.failures.last().code)
      assertEquals(1, remote.resolves.get())
      assertNotNull(remote.stored())
      assertEquals(emptyList<String>(), remote.events.filter { it == "discard" })
    }
  }

  @Test
  fun `a failure that is not the renderer's verdict on the file leaves the copy`() {
    val remote = RemoteDocument(downloads = emptyList())
    remote.store(READABLE)
    start(openRenderer = { _, _ -> throw IllegalStateException("Out of descriptors") }, openSource = { remote.open() })

    runUntil("the failure") { listener.failures.isNotEmpty() }
    assertEquals(PdfErrorCode.INVALID_PDF, listener.failures.single().code)
    assertEquals(1, remote.resolves.get())
    assertNotNull(remote.stored())
  }

  @Test
  fun `among several sources only the rejected copy is resolved again`() {
    val remote = RemoteDocument(downloads = listOf(READABLE))
    remote.store(DAMAGED)
    val resolves = ConcurrentHashMap<String, AtomicInteger>()
    start(
      sources = 3,
      openRenderer = { descriptor, password -> if (password == "1") remote.openRenderer(descriptor, password) else FakeRenderer() },
      openSource = { source ->
        resolves.getOrPut(source.uri) { AtomicInteger() }.incrementAndGet()
        if (source.uri == "/1.pdf") remote.open() else null
      },
    )

    runUntil("the load to end") { listener.opened || listener.failures.isNotEmpty() }
    assertEquals(emptyList<PdfFailure>(), listener.failures)
    assertEquals(mapOf("/0.pdf" to 1, "/1.pdf" to 2, "/2.pdf" to 1), resolves.mapValues { it.value.get() })
  }

  /** A descriptor the fake renderers take; it records being closed. */
  private class FakeDescriptor : ParcelFileDescriptor(null as ParcelFileDescriptor?) {
    @Volatile var isClosed = false

    override fun dup(): ParcelFileDescriptor = this

    override fun close() {
      isClosed = true
    }
  }

  /** A remote source over a real store: the stored copy, else the next of [downloads]. */
  private inner class RemoteDocument(downloads: List<String>) {
    private val downloads = ConcurrentLinkedQueue(downloads)
    private val store = DocumentCacheStore(
      sessionDirectory = temp.newFolder(),
      persistentDirectory = temp.newFolder(),
      partialDirectory = temp.newFolder(),
      detachedDirectory = temp.newFolder(),
      legacyDirectory = null,
      link = { existing, link -> Files.createLink(link.toPath(), existing.toPath()) },
    )
    private val cache = DocumentCache(createStore = { store }, executor = Executor { it.run() })
    private val source = NativePdfSource("https://example.com/doc.pdf", base64 = null, headers = null, cache = null, maxAgeMs = null, cacheKey = null, password = null)
    private val damaged = ConcurrentHashMap.newKeySet<ParcelFileDescriptor>()
    val resolves = AtomicInteger()

    val events = ConcurrentLinkedQueue<String>()

    fun store(content: String, mode: PdfCacheMode = PdfCacheMode.SESSION): CachedCopy {
      val partial = store.newPartialFile(source.storeKey()).also { it.writeText(content) }
      return store.commit(source.storeKey(), partial, mode, CacheMetadata(0, null, null), isDetached = false)
    }

    fun stored(): CachedCopy? = cache.find(source)

    /** Stores a download as the cache would for [requested]: persistent only when asked. */
    fun open(requested: NativePdfSource? = null): ResolvedSource {
      resolves.incrementAndGet()
      val stored = stored()
      val copy = stored ?: store(downloads.remove(), requested?.cache ?: PdfCacheMode.SESSION)
      val opened = File(temp.root, "opened-${System.nanoTime()}").also { Files.createLink(it.toPath(), copy.file.toPath()) }
      val descriptor = object : ParcelFileDescriptor(null as ParcelFileDescriptor?) {
        override fun dup(): ParcelFileDescriptor = this

        override fun close() {
          events += "close"
        }
      }
      if (copy.file.readText() == DAMAGED) damaged += descriptor
      val remote = RemoteCopy(isDownloaded = stored == null, copy.mode) {
        events += "discard"
        cache.discard(copy) { Files.isSameFile(it.toPath(), opened.toPath()) }
      }
      return ResolvedSource(descriptor, copy.file, remote = remote)
    }

    fun openRenderer(descriptor: ParcelFileDescriptor, @Suppress("UNUSED_PARAMETER") password: String?): DocumentRenderer {
      if (descriptor in damaged) throw PdfFailure(PdfErrorCode.INVALID_PDF, "The file is not a readable PDF document")
      return FakeRenderer()
    }
  }

  // endregion

  /**
   * A session of [sources] files, `/0.pdf`, `/1.pdf` …, each with its index
   * as password. [openSource] may throw for a source; it returns null to
   * resolve it.
   */
  private fun start(
    sources: Int = 1,
    openRenderer: (ParcelFileDescriptor, String?) -> DocumentRenderer = { _, _ -> renderer },
    openSource: (NativePdfSource) -> ResolvedSource? = { null },
    runOnMain: Executor = Executor { mainThread.add(it) },
    // On the JVM the device has no renderer that takes a password.
    unlock: (DocumentReads, () -> Boolean) -> ParcelFileDescriptor? = { _, _ -> null },
  ): PdfDocumentSession {
    val context = object : ContextWrapper(null) {
      override fun getApplicationContext() = this

      override fun getCacheDir() = File(System.getProperty("java.io.tmpdir")!!)
    }
    // Stands for the document's descriptor; the fake renderer never reads it.
    val descriptor = object : ParcelFileDescriptor(null as ParcelFileDescriptor?) {
      override fun dup(): ParcelFileDescriptor = this

      override fun close() = Unit
    }
    return PdfDocumentSession(
      context,
      List(sources) { NativePdfSource("/$it.pdf", base64 = null, headers = null, cache = null, maxAgeMs = null, cacheKey = null, password = "$it") },
      bitmapPool = BitmapPool(maxBytes = 0),
      listener = listener,
      mainThread = runOnMain,
      openSource = { source, _ -> openSource(source) ?: ResolvedSource(descriptor, file = null) },
      openRenderer = openRenderer,
      unlock = unlock,
    ).also { it.start() }
  }

  /** Runs what the session posts to the main thread until [condition] holds. */
  private fun runUntil(what: String, condition: () -> Boolean) {
    val deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(TIMEOUT_SECONDS)
    while (!condition()) {
      val posted = mainThread.poll(deadline - System.nanoTime(), TimeUnit.NANOSECONDS)
        ?: throw AssertionError("Timed out waiting for $what")
      posted.run()
    }
  }

  /** Listener calls, on the test thread. */
  private class RecordingListener : PdfDocumentSession.Listener {
    var opened = false
    val failures = mutableListOf<PdfFailure>()
    val renderResults = mutableListOf<RenderRequest>()
    val renderFailures = mutableMapOf<RenderRequest, PdfFailure>()
    val selections = mutableListOf<Pair<TextSelectionQuery, PageTextSelection?>>()
    val pageTexts = mutableListOf<Pair<Int, String?>>()
    var afterRenderFailed: (RenderRequest) -> Unit = {}

    override fun onOpened(pageSizes: List<PdfDocumentLayout.PageSize>, sources: List<PdfDocumentSession.OpenedSource>) {
      opened = true
    }

    override fun onFailed(failure: PdfFailure) {
      failures += failure
    }

    override fun onRendered(request: RenderRequest, bitmap: Bitmap) {
      renderResults += request
    }

    override fun onRenderFailed(request: RenderRequest, failure: PdfFailure) {
      renderResults += request
      renderFailures[request] = failure
      afterRenderFailed(request)
    }

    override fun onTextSelected(query: TextSelectionQuery, selection: PageTextSelection?) {
      selections += query to selection
    }

    override fun onPageText(page: Int, text: String?) {
      pageTexts += page to text
    }

    override fun onPageMeasured(page: Int, size: PdfDocumentLayout.PageSize) = Unit

    override fun onPageLinks(page: Int, links: List<PageLink>) = Unit

    override fun onDocumentLinks(pages: IntRange, links: Map<Int, List<PageLink>>) = Unit

    override fun onLoadProgress(loadedBytes: Long, totalBytes: Long?) = Unit

    override fun onPageFormWidgets(page: Int, widgets: List<FormWidget>) = Unit

    override fun onFormPageChanged(page: Int) = Unit

    override fun onAnnotationsReady(pages: Set<Int>) = Unit

    override fun onFormFieldChanged(field: FormFieldEntry) = Unit
  }

  /** US Letter pages; set its hooks before [start]. They run on the render thread. */
  private class FakeRenderer(override val pageCount: Int = 3, private val onClose: () -> Unit = {}) : DocumentRenderer {
    var onOpenPage: (Int) -> Unit = {}
    var onSelectText: (TextSelectionQuery) -> PageTextSelection? = { null }
    val openedPages = ConcurrentLinkedQueue<Int>()

    override val canFillForm = false

    override fun openPage(index: Int): DocumentPage {
      onOpenPage(index)
      openedPages += index
      return FakePage(index)
    }

    override fun writeUnprotected(destination: ParcelFileDescriptor) = Unit

    override fun writeProtected(destination: ParcelFileDescriptor) = Unit

    override fun close() = onClose()

    private inner class FakePage(private val index: Int) : DocumentPage {
      override val width = 612
      override val height = 792

      override fun renderForDisplay(target: Bitmap, clip: Rect?, matrix: Matrix) = Unit

      override fun readLinks() = emptyList<PageLink>()

      override fun searchText(query: String): List<List<PageRect>>? = null

      override fun readText() = "Page $index"

      override fun selectText(query: TextSelectionQuery) = onSelectText(query)

      override fun formWidgets() = emptyList<FormWidget>()

      override fun applyFormEdit(edit: FormEdit) = Unit

      override fun close() = Unit
    }
  }

  private companion object {
    const val TIMEOUT_SECONDS = 5L
    const val READS = 20
    const val READABLE = "readable"
    const val DAMAGED = "damaged"
  }
}
