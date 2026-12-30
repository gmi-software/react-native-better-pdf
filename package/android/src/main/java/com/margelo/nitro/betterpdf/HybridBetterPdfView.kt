package com.margelo.nitro.betterpdf

import android.graphics.Bitmap
import android.os.Handler
import android.os.Looper
import android.os.ParcelFileDescriptor
import android.os.SystemClock
import android.view.View
import androidx.annotation.Keep
import com.facebook.proguard.annotations.DoNotStrip
import com.facebook.react.uimanager.ThemedReactContext
import com.margelo.nitro.betterpdf.PdfMethodException.Code
import com.margelo.nitro.betterpdf.outline.FormFieldEntry
import com.margelo.nitro.core.Promise
import com.margelo.nitro.core.resolve
import java.io.File
import java.io.IOException
import java.util.UUID
import kotlin.concurrent.thread

/**
 * Android implementation of `BetterPdfView`.
 *
 * Threading: props, `afterUpdate` and `onDropView` arrive on the UI thread.
 * Methods called through `hybridRef` arrive on the JS thread and are posted to
 * the UI thread. Nitro dispatches callback invocations to the JS thread.
 */
@Keep
@DoNotStrip
class HybridBetterPdfView(
  val context: ThemedReactContext,
) : HybridBetterPdfViewSpec(),
  PdfDocumentSession.Listener,
  PdfDocumentView.Listener {
  private val documentView = PdfDocumentView(context).also { it.listener = this }
  private val container = DocumentContainer(context, documentView)
  private val formFiller = FormFiller(container, documentView)
  private val pageOverlays = PageOverlays(documentView, host = container).also { overlays ->
    documentView.onPagesMoved = {
      overlays.layout()
      formFiller.place()
    }
    container.onLaidOut = formFiller::place
  }
  private val searchController = SearchController(documentView) { event -> onSearchChange?.invoke(event) }.also { search ->
    documentView.addOnAttachStateChangeListener(object : View.OnAttachStateChangeListener {
      override fun onViewAttachedToWindow(view: View) = search.onViewAttached()

      override fun onViewDetachedFromWindow(view: View) = search.onViewDetached()
    })
  }
  override val view: View = container

  private val mainHandler = Handler(Looper.getMainLooper())
  private var session: PdfDocumentSession? = null
  /**
   * The session once its document has loaded, with what JS-thread methods
   * need of it — together, so a document swapped in meanwhile cannot mix
   * one session with another's page count.
   */
  private class LoadedDocument(val session: PdfDocumentSession, val pageCount: Int, val file: File?) {
    /** The displayed file's name without extension, for exported copies. */
    val name: String get() = file?.nameWithoutExtension?.takeIf { it.isNotEmpty() } ?: "document"
  }

  @Volatile private var loaded: LoadedDocument? = null
  private var needsReload = false
  private var lastLoadFailed = false
  private var loadingSources: Array<NativePdfSource>? = null
  private var isDropped = false
  private var needsScaleUpdate = false
  private var needsLayoutModeUpdate = false

  // region Props

  override var sources: Array<NativePdfSource>? = null
    set(value) {
      if (value.needsLoad(field, lastLoadFailed)) needsReload = true
      field = value
    }
  override var initialPosition: PdfInitialPosition? = null
  override var minScale: Double? = null
    set(value) {
      field = value
      needsScaleUpdate = true
    }
  override var maxScale: Double? = null
    set(value) {
      field = value
      needsScaleUpdate = true
    }
  override var pageSpacing: Double? = null
    set(value) {
      field = value
      documentView.setPageSpacing(value)
    }
  override var horizontal: Boolean? = null
    set(value) {
      field = value
      needsLayoutModeUpdate = true
    }
  override var enablePaging: Boolean? = null
    set(value) {
      field = value
      needsLayoutModeUpdate = true
    }
  override var enableRTL: Boolean? = null
    set(value) {
      field = value
      needsLayoutModeUpdate = true
    }
  override var singlePage: Boolean? = null
    set(value) {
      field = value
      needsLayoutModeUpdate = true
    }
  override var fitPolicy: PdfFitPolicy? = null
    set(value) {
      field = value
      needsLayoutModeUpdate = true
    }
  override var spreadMode: PdfSpreadMode? = null
    set(value) {
      field = value
      needsLayoutModeUpdate = true
    }
  override var colorScheme: PdfColorScheme? = null
    set(value) {
      field = value
      documentView.isDark = value == PdfColorScheme.DARK
    }
  override var overlayLayerId: String? = null
    set(value) {
      field = value
      pageOverlays.layerId = value
      layoutOverlaysSoon()
    }
  override var overlays: Array<PdfOverlayPlacement>? = null
    set(value) {
      field = value
      pageOverlays.placements = value ?: emptyArray()
      layoutOverlaysSoon()
    }
  override var contentInset: NativeContentInset? = null
    set(value) {
      field = value
      val density = context.resources.displayMetrics.density
      documentView.setContentInset(
        ((value?.top ?: 0.0).coerceAtLeast(0.0) * density).toFloat(),
        ((value?.bottom ?: 0.0).coerceAtLeast(0.0) * density).toFloat(),
      )
    }
  override var enableFormFilling: Boolean? = null
    set(value) {
      field = value
      documentView.isFormFillingEnabled = value ?: true
      if (value == false) formFiller.commit()
    }
  override var enableDoubleTapZoom: Boolean? = null
    set(value) {
      field = value
      documentView.isDoubleTapZoomEnabled = value ?: true
    }
  override var scrollEnabled: Boolean? = null
    set(value) {
      field = value
      documentView.isUserScrollEnabled = value ?: true
    }
  override var autoScrollSpeed: Double? = null
    set(value) {
      field = value
      documentView.autoScrollSpeed = value ?: 0.0
    }
  override var autoScrollScalesWithZoom: Boolean? = null
    set(value) {
      field = value
      documentView.autoScrollScalesWithZoom = value ?: true
    }
  override var pageAccessibilityLabel: String? = null
    set(value) {
      field = value
      documentView.pageAccessibilityLabel = value ?: "Page {page} of {pageCount}"
    }
  // processColor output: signed on Android, unsigned on iOS; either way the
  // low 32 bits are the ARGB value (Double.toInt() would clamp instead).
  override var searchHighlightColor: Double? = null
    set(value) {
      field = value
      documentView.searchMatchColor = value?.toLong()?.toInt()
    }
  override var searchCurrentHighlightColor: Double? = null
    set(value) {
      field = value
      documentView.searchCurrentColor = value?.toLong()?.toInt()
    }
  override var showsVerticalScrollIndicator: Boolean? = null
    set(value) {
      field = value
      documentView.isVerticalScrollBarEnabled = value ?: true
    }
  override var showsHorizontalScrollIndicator: Boolean? = null
    set(value) {
      field = value
      documentView.isHorizontalScrollBarEnabled = value ?: true
    }
  override var enableTextSelection: Boolean? = null
    set(value) {
      field = value
      documentView.isTextSelectionEnabled = value ?: true
    }
  override var onLoadStart: (() -> Unit)? = null
  override var onLoad: ((event: PdfLoadEvent) -> Unit)? = null
  override var onLoadProgress: ((event: PdfLoadProgressEvent) -> Unit)? = null
  override var onError: ((error: PdfError) -> Unit)? = null
  override var onPageChange: ((event: PdfPageChangeEvent) -> Unit)? = null
  override var onLinkPress: ((event: PdfLinkPressEvent) -> Unit)? = null
  override var onPageTap: ((event: PdfPageTapEvent) -> Unit)? = null
  override var onScaleChange: ((event: PdfScaleChangeEvent) -> Unit)? = null
  override var onViewportChange: ((event: PdfViewportChangeEvent) -> Unit)? = null
  override var onSearchChange: ((event: PdfSearchChangeEvent) -> Unit)? = null
  override var onTextSelectionChange: ((event: PdfTextSelectionChangeEvent) -> Unit)? = null
  override var onFormChange: ((event: NativePdfFormChangeEvent) -> Unit)? = null

  // endregion

  override fun afterUpdate() {
    // Reloading first leaves no document to relayout, so the outgoing one
    // reports no page; setDocument lays out the incoming one in the new mode.
    if (needsReload) {
      needsReload = false
      load()
    }
    if (needsLayoutModeUpdate) {
      needsLayoutModeUpdate = false
      val horizontal = horizontal ?: false
      val paged = enablePaging ?: false
      val singlePage = singlePage ?: false
      // Default: fit width when scrolling vertically through pages, else whole pages.
      val fit = fitPolicy?.toLayoutFit()
        ?: if (horizontal || paged || singlePage) PdfDocumentLayout.Fit.PAGE else PdfDocumentLayout.Fit.WIDTH
      documentView.setLayoutMode(
        LayoutMode(
          horizontal,
          paged,
          fit,
          singlePage,
          isRightToLeft = enableRTL ?: false,
          spread = spreadMode?.toLayoutSpread() ?: PdfDocumentLayout.Spread.NONE,
        ),
      )
    }
    if (needsScaleUpdate) {
      needsScaleUpdate = false
      documentView.setScaleLimits(minScale, maxScale)
    }
  }

  override fun onDropView() {
    isDropped = true
    // No events into JS for a dropped view (clearing the document would
    // report a cleared text selection), as on iOS.
    documentView.listener = null
    documentView.onPagesMoved = null
    // They can outlive this view: it goes when the source becomes null.
    pageOverlays.release()
    releaseCallbacks()
    closeSession()
    // JS may keep this hybrid object alive (through `hybridRef`) until its GC
    // runs; hold no pixels in the meantime. (Measured on iOS: ~7.5 MB per
    // closed viewer when only the document was released.)
    documentView.bitmapPool.clear()
  }

  /**
   * The callbacks hold JS functions, which hold the JS wrapper's state and
   * with it this hybrid object (`hybridRef`): a cycle through a JS GC root
   * that kept every closed viewer alive (measured, see
   * docs/performance/results.md), and with it the context of the Activity
   * it was created in.
   */
  private fun releaseCallbacks() {
    onLoadStart = null
    onLoad = null
    onLoadProgress = null
    onError = null
    onPageChange = null
    onLinkPress = null
    onPageTap = null
    onScaleChange = null
    onViewportChange = null
    onSearchChange = null
    onTextSelectionChange = null
    onFormChange = null
  }

  /**
   * Overlay views mount before the props that place them, but may get laid
   * out in the same frame: place them once React Native is done.
   */
  private fun layoutOverlaysSoon() {
    mainHandler.post { if (documentView.onPagesMoved != null) pageOverlays.layout() }
  }

  // region Methods (JS thread)

  override fun goToPage(page: Double, animated: Boolean) {
    val index = page.toPageIndex() ?: return
    val jump = documentView.placeholderStats.beginJump(SystemClock.uptimeMillis())
    mainHandler.post {
      documentView.goToPage(index, animated)
      documentView.timePageJump(jump, index)
    }
  }

  override fun zoomTo(scale: Double, animated: Boolean) {
    if (!scale.isFinite()) return
    mainHandler.post { documentView.zoomTo(scale.toFloat(), animated) }
  }

  override fun goToViewport(viewport: PdfViewport) {
    val page = viewport.page.toPageIndex() ?: return
    val values = listOf(viewport.x, viewport.y, viewport.scale)
    if (!values.all { it.isFinite() } || viewport.scale <= 0) return
    val point = PagePoint(page, viewport.x.toFloat(), viewport.y.toFloat())
    mainHandler.post { documentView.goToViewport(point, viewport.scale.toFloat()) }
  }

  override fun getViewport(): Promise<PdfViewportChangeEvent> {
    val promise = Promise<PdfViewportChangeEvent>()
    mainHandler.post {
      val viewport = if (loaded == null) null else documentView.currentViewport()
      if (viewport == null) promise.fail(PdfMethodException.notLoaded()) else promise.resolve(viewport.toPdfViewportChangeEvent())
    }
    return promise
  }

  override fun search(query: String) {
    mainHandler.post { searchController.search(query) }
  }

  override fun searchNext() {
    mainHandler.post { searchController.next() }
  }

  override fun searchPrevious() {
    mainHandler.post { searchController.previous() }
  }

  override fun goToSearchResult(index: Double) {
    mainHandler.post { searchController.goTo(index.toInt()) }
  }

  override fun getSearchResults(offset: Double, limit: Double): Promise<Array<PdfSearchResult>> {
    val promise = Promise<Array<PdfSearchResult>>()
    mainHandler.post {
      if (loaded == null) return@post promise.fail(PdfMethodException.notLoaded())
      if (!DocumentRenderer.supportsSearch) return@post promise.fail(searchNotSupported())
      val matches = searchController.results(offset.toInt(), limit.toInt())
      // Nitro converts the array on the thread that resolves the promise.
      thread(name = "BetterPdf-search-results") {
        promise.resolve(matches.map { it.toPdfSearchResult() }.toTypedArray())
      }
    }
    return promise
  }

  override fun clearSearch() {
    mainHandler.post { searchController.clear() }
  }

  override fun reload() {
    mainHandler.post {
      // A session would keep the document and the view's context open after onDropView.
      if (!isDropped && !sources.isNullOrEmpty()) load()
    }
  }

  /**
   * Runs [block] with the loaded document unless there is none, or it is made
   * of several sources: those have no one file, so no form, print or export.
   */
  private inline fun <T> withOneSource(feature: String, block: (LoadedDocument) -> Promise<T>): Promise<T> {
    val document = loaded ?: return Promise.rejected(PdfMethodException.notLoaded())
    if (document.session.isSet) {
      return Promise.rejected(PdfMethodException(Code.NOT_SUPPORTED, "$feature is not available with several sources"))
    }
    return block(document)
  }

  override fun getFormFields(): Promise<Array<NativePdfFormField>> = withOneSource("The form") { document ->
    val promise = Promise<Array<NativePdfFormField>>()
    mainHandler.post {
      // Text being typed is read too.
      formFiller.commit()
      document.session.readFormFields { result ->
        result.fold({ fields -> promise.resolve(fields.map { it.toNative() }.toTypedArray()) }, promise::fail)
      }
    }
    promise
  }

  override fun setFormFieldValues(values: Array<NativePdfFormValue>): Promise<Unit> = withOneSource("The form") { document ->
    val promise = Promise<Unit>()
    mainHandler.post {
      // Text being typed goes first, so it does not overwrite these values.
      formFiller.commit()
      document.session.setFormValues(values.toList()) { error -> if (error == null) promise.resolve() else promise.fail(error) }
    }
    promise
  }

  override fun exportDocument(filePath: String): Promise<PdfExportResult> = withOneSource("Exporting") export@{ document ->
    val session = document.session
    val target = if (filePath.isEmpty()) null else File(filePath)
    // As on iOS, where replacing a directory would delete everything in it.
    if (target != null && (filePath.endsWith("/") || target.isDirectory)) {
      return@export Promise.rejected(PdfMethodException(Code.INVALID_ARGUMENT, "The export path is a directory, not a file: $filePath"))
    }
    // The displayed file is read while the copy is written, and is never changed.
    if (target != null && document.file != null && target.canonicalFile == document.file.canonicalFile) {
      return@export Promise.rejected(PdfMethodException(Code.INVALID_ARGUMENT, "The export cannot replace the displayed document's file"))
    }
    afterFormSettles(session, session::write, commitTyping = true) {
      // Nor any downloaded copy: the cache would serve the export as the
      // server's document, with the server's ETag.
      if (target != null && DocumentCache.shared(context).contains(target)) {
        throw PdfMethodException(Code.INVALID_ARGUMENT, "The export path is in the cache of downloaded documents")
      }
      val file = target ?: newExportFile(document.name)
      // Written beside the target and renamed over it: a failed write
      // leaves an existing file as it was. The copy's name does not repeat
      // the target's, which may already be close to the 255-byte limit.
      val partial = File(file.absoluteFile.parentFile, ".${UUID.randomUUID()}.partial")
      try {
        ParcelFileDescriptor.open(
          partial,
          ParcelFileDescriptor.MODE_READ_WRITE or ParcelFileDescriptor.MODE_CREATE or ParcelFileDescriptor.MODE_TRUNCATE,
        ).use(session::writeDocument)
        if (!partial.renameTo(file)) throw IOException("Could not write $file")
      } finally {
        partial.delete()
      }
      PdfExportResult(file.absolutePath)
    }
  }

  /** A new file in the cache directory with the document's file name. */
  private fun newExportFile(name: String): File {
    val directory = File(context.cacheDir, "BetterPdfExports/${UUID.randomUUID()}")
    if (!directory.mkdirs() && !directory.isDirectory) throw IOException("Could not create $directory")
    return File(directory, "$name.pdf")
  }

  /**
   * Runs [work] with [schedule] (the session's reads or writes) once earlier
   * form work is done, so it sees the form as it is and comes after the
   * work asked for before it. [commitTyping]: text being typed is applied
   * first, for work that shows the form (page images, exports).
   */
  private fun <T> afterFormSettles(
    session: PdfDocumentSession,
    schedule: (work: () -> T, done: (Result<T>) -> Unit) -> Unit,
    commitTyping: Boolean,
    work: () -> T,
  ): Promise<T> {
    val promise = Promise<T>()
    mainHandler.post {
      if (commitTyping) formFiller.commit()
      session.afterFormWork { error ->
        if (error != null) promise.fail(error) else schedule(work, promise::settle)
      }
    }
    return promise
  }

  override fun getOutline(): Promise<Array<PdfOutlineEntry>> {
    val session = loaded?.session ?: return Promise.rejected(PdfMethodException.notLoaded())
    return afterFormSettles(session, session::read, commitTyping = false) { session.readOutlineEntries() }
  }

  override fun getPageSizes(): Promise<Array<PdfPageSize>> {
    val session = loaded?.session ?: return Promise.rejected(PdfMethodException.notLoaded())
    return afterFormSettles(session, session::read, commitTyping = false) { session.readPageSizes() }
  }

  override fun renderPage(page: Double, options: PdfRenderPageOptions): Promise<PdfPageImage> {
    val document = loaded ?: return Promise.rejected(PdfMethodException.notLoaded())
    val session = document.session
    val request = try {
      PageImageRequest.of(page, document.pageCount, options)
    } catch (error: PdfMethodException) {
      return Promise.rejected(error)
    }
    return afterFormSettles(session, session::read, commitTyping = true) { session.renderPageImage(request, context) }
  }

  override fun getPageText(page: Double): Promise<String> {
    val document = loaded ?: return Promise.rejected(PdfMethodException.notLoaded())
    if (!DocumentRenderer.supportsSearch) return Promise.rejected(pageTextNotSupported())
    val index = try {
      requirePage(page, document.pageCount)
    } catch (error: PdfMethodException) {
      return Promise.rejected(error)
    }
    val session = document.session
    return afterFormSettles(session, session::read, commitTyping = false) { session.readPageText(index) }
  }

  override fun print(jobName: String): Promise<PdfPrintResult> = withOneSource("Printing") { document ->
    val promise = Promise<PdfPrintResult>()
    mainHandler.post {
      // A form prints as filled in, text being typed included.
      formFiller.commit()
      document.session.afterFormWork { error ->
        when {
          error != null -> promise.fail(error)
          // Closed or replaced meanwhile: no dialog over another screen.
          loaded !== document -> promise.reject(PdfMethodException.closed())
          else ->
            printDialog.open(ReactPrintHost(context), jobName, document.pageCount, document.session::writeForPrinting, promise::settle)
        }
      }
    }
    promise
  }

  private val printDialog = PrintDialog { delayMs, task -> mainHandler.postDelayed(task, delayMs) }

  override fun getStats(): PdfViewStats {
    val session = session
    val placeholders = documentView.placeholderStats.read(SystemClock::uptimeMillis)
    return PdfViewStats(
      pageCount = documentView.pageCount.toDouble(),
      residentPages = documentView.statResidentPages.toDouble(),
      cacheBytes = documentView.statCacheBytes.toDouble(),
      cacheBudgetBytes = documentView.cacheBudgetBytes.toDouble(),
      cacheHits = documentView.statHits.toDouble(),
      cacheMisses = documentView.statMisses.toDouble(),
      bitmapAllocations = documentView.bitmapPool.allocations.toDouble(),
      pagesRendered = (session?.pagesRendered?.get() ?: 0L).toDouble(),
      rendersCancelled = (session?.rendersCancelled ?: 0L).toDouble(),
      meanRenderMs = session?.meanRenderMs ?: -1.0,
      placeholderPages = placeholders.pages.toDouble(),
      placeholderMs = placeholders.totalMs.toDouble(),
      pageJumps = placeholders.jumps.toDouble(),
      lastPageJumpMs = placeholders.lastJumpMs.toDouble(),
    )
  }

  // endregion

  // region Loading

  private var isOpening = false
  private var heldPageChange: PdfPageChangeEvent? = null

  private fun load() {
    lastLoadFailed = false
    loadingSources = sources
    closeSession()
    val sources = sources ?: return
    // An empty list fails with invalid-source, which the wrapper also
    // reports without a load start.
    if (sources.isNotEmpty()) onLoadStart?.invoke()
    session = PdfDocumentSession(context, sources.toList(), documentView.bitmapPool, this).also { it.start() }
  }

  private fun closeSession() {
    formFiller.cancel()
    searchController.onDocumentChanged(null)
    loaded = null
    session?.close()
    session = null
    documentView.clearDocument()
  }

  // endregion

  // region PdfDocumentSession.Listener (UI thread)

  override fun onOpened(pageSizes: List<PdfDocumentLayout.PageSize>, sources: List<PdfDocumentSession.OpenedSource>) {
    val session = session ?: return
    val initial = ResolvedInitialPosition.of(initialPosition, pageSizes.size)
    // The first page is reported after onLoad; a view not laid out yet reports it later.
    heldPageChange = null
    isOpening = true
    try {
      documentView.setDocument(session, pageSizes, initial.page, initial.scale, initial.point)
    } finally {
      isOpening = false
    }
    // No one file holds a document of several sources.
    val filePath = sources.singleOrNull()?.filePath
    loaded = LoadedDocument(session, pageSizes.size, filePath?.let(::File))
    searchController.onDocumentChanged(session::startSearch)
    val first = pageSizes.first()
    onLoad?.invoke(
      PdfLoadEvent(
        pageCount = pageSizes.size.toDouble(),
        firstPageWidth = first.widthPoints.toDouble(),
        firstPageHeight = first.heightPoints.toDouble(),
        filePath = filePath,
        isStale = sources.any { it.isStale },
        sources = sources.map {
          PdfLoadedSource(it.pageCount.toDouble(), it.firstPage.toDouble(), it.filePath, it.isStale)
        }.toTypedArray(),
      ),
    )
    heldPageChange?.let { onPageChange?.invoke(it) }
    heldPageChange = null
  }

  override fun onLoadProgress(loadedBytes: Long, totalBytes: Long?) {
    onLoadProgress?.invoke(PdfLoadProgressEvent(loadedBytes.toDouble(), totalBytes?.toDouble()))
  }

  override fun onFailed(failure: PdfFailure) {
    if (loaded == null) {
      // The sources changed while this load ran (a new token): its error is stale.
      if (sources.needsLoad(loadingSources, lastLoadFailed = true)) return load()
      lastLoadFailed = true
    }
    onError?.invoke(failure.toPdfError())
  }

  override fun onPageMeasured(page: Int, size: PdfDocumentLayout.PageSize) {
    documentView.onPageMeasured(page, size)
  }

  override fun onPageText(page: Int, text: String?) {
    documentView.onPageText(page, text)
  }

  override fun onDocumentLinks(pages: IntRange, links: Map<Int, List<PageLink>>) {
    documentView.onDocumentLinks(pages, links)
  }

  override fun onPageFormWidgets(page: Int, widgets: List<FormWidget>) {
    documentView.onPageFormWidgets(page, widgets)
  }

  override fun onFormPageChanged(page: Int) {
    documentView.onFormPageChanged(page)
  }

  override fun onAnnotationsReady(pages: Set<Int>) {
    documentView.onPagesChanged(pages)
  }

  override fun onFormFieldChanged(field: FormFieldEntry) {
    onFormChange?.invoke(NativePdfFormChangeEvent(field.toNative()))
  }

  override fun onFormWidgetTapped(page: Int, widget: FormWidget) {
    formFiller.onWidgetTapped(page, widget)
  }

  override fun onPageLinks(page: Int, links: List<PageLink>) {
    documentView.onPageLinks(page, links)
  }

  override fun onRendered(request: RenderRequest, bitmap: Bitmap) {
    documentView.onRendered(request, bitmap)
  }

  override fun onRenderFailed(request: RenderRequest, failure: PdfFailure) {
    documentView.onRenderFailed(request, failure)
  }

  override fun onTextSelected(query: TextSelectionQuery, selection: PageTextSelection?) {
    documentView.onTextSelected(query, selection)
  }

  // endregion

  // region PdfDocumentView.Listener (UI thread)

  override fun onPageChanged(page: Int, pageCount: Int) {
    val event = PdfPageChangeEvent(page.toDouble(), pageCount.toDouble())
    if (isOpening) heldPageChange = event else onPageChange?.invoke(event)
  }

  override fun onRenderFailed(failure: PdfFailure) {
    onError?.invoke(failure.toPdfError())
  }

  override fun onLinkPressed(url: String) {
    onLinkPress?.invoke(PdfLinkPressEvent(url))
  }

  override fun onScaleSettled(scale: Float) {
    onScaleChange?.invoke(PdfScaleChangeEvent(scale.toDouble()))
  }

  override fun onViewportChanged(viewport: DocumentViewport) {
    onViewportChange?.invoke(viewport.toPdfViewportChangeEvent())
  }

  override fun onTextSelectionChanged(text: String) {
    onTextSelectionChange?.invoke(PdfTextSelectionChangeEvent(text))
  }

  override fun onPageTapped(point: PagePoint) {
    // A tap beside the field being edited ends editing.
    formFiller.commit()
    onPageTap?.invoke(PdfPageTapEvent(point.page.toDouble(), point.x.toDouble(), point.y.toDouble()))
  }

  // endregion
}

/** Resolves with [result]'s value, or rejects with its error. */
private fun <T> Promise<T>.settle(result: Result<T>) = result.fold({ resolve(it) }, { fail(it) })
