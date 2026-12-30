package com.margelo.nitro.betterpdf

import android.animation.ValueAnimator
import android.annotation.SuppressLint
import android.content.ComponentCallbacks2
import android.content.Context
import android.content.res.Configuration
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.ColorMatrix
import android.graphics.ColorMatrixColorFilter
import android.graphics.Paint
import android.graphics.Rect
import android.graphics.RectF
import android.os.Build
import android.os.Bundle
import android.os.SystemClock
import android.os.Trace
import android.view.Choreographer
import android.view.GestureDetector
import android.view.MotionEvent
import android.view.ScaleGestureDetector
import android.view.ViewConfiguration
import android.view.ViewTreeObserver
import android.view.View
import android.view.accessibility.AccessibilityManager
import android.view.accessibility.AccessibilityNodeInfo
import android.view.animation.DecelerateInterpolator
import androidx.core.view.ViewCompat
import com.facebook.react.uimanager.ReactOverflowView
import android.widget.OverScroller
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.roundToInt

/**
 * The Android PDF viewer: one `View` that draws the visible pages of a
 * document directly onto its canvas.
 *
 * - **Virtualization**: there are no child views. Each frame draws only the
 *   pages intersecting the viewport ([PdfDocumentLayout.visibleRange]).
 * - **Base layer**: every page is rendered once at fit-width resolution (half
 *   or a quarter of it zoomed out, see [BaseResolution]) and kept in a
 *   byte-budgeted LRU ([LruByteCache]); evicted bitmaps go back to a
 *   [BitmapPool] for reuse. Grey pages take one byte per pixel ([renderPixels]).
 * - **Low-res copies**: a base bitmap the cache evicts leaves a quarter-scale
 *   copy in [LowResCopies], scaled from its pixels (no PDFium work) and
 *   drawn in place of a blank page until the page renders again.
 * - **Zoom tiles**: when zoomed beyond the base resolution, each visible page
 *   gets one viewport-sized, full-resolution crop rendered after the gesture
 *   settles. Memory stays O(viewport) no matter the zoom level.
 * - **Placeholders**: a visible page with no bitmap or copy is drawn blank;
 *   [PlaceholderStats] times how long.
 * - **Prefetch**: [PrefetchPlanner] orders visible pages, then pages ahead in
 *   the scroll direction, then behind. The queue is replaced on every change.
 * - **Gestures**: scroll, fling, pinch and double-tap are handled here, on the
 *   UI thread, with no JS involvement. Long press and selection handles
 *   belong to [TextSelectionController]. Drags the document can't scroll go
 *   to the parents ([isDocumentDrag]).
 * - **Auto-scroll**: starts from the settle and moves whole pixels once per
 *   frame ([AutoScroller]) until anything else moves the viewport.
 * - **Scroll indicators**: the platform's own fading scroll bars, fed from the
 *   viewport state via `computeVertical/HorizontalScroll*`. The ScrollView
 *   style is the only public way to have `View` initialize its scroll bar
 *   drawables for a view created in code (`initializeScrollbars` was removed
 *   from the SDK).
 *
 * Threading: everything in this class runs on the UI thread except the
 * `@Volatile` stats fields, which the JS thread reads.
 */
@SuppressLint("ViewConstructor")
class PdfDocumentView(context: Context) :
  View(context, null, android.R.attr.scrollViewStyle),
  PdfAccessibilityHost,
  SearchController.Host {
  interface Listener {
    fun onPageChanged(page: Int, pageCount: Int)
    fun onRenderFailed(failure: PdfFailure)
    fun onLinkPressed(url: String)
    fun onPageTapped(point: PagePoint)

    /** The zoom settled at a new [scale] (relative to the fitted page). */
    fun onScaleSettled(scale: Float)

    /** The viewport settled at a new position, or auto-scroll reached another page; also once per document after its first layout. */
    fun onViewportChanged(viewport: DocumentViewport)

    /** The text selection settled at new [text]; empty when cleared. */
    fun onTextSelectionChanged(text: String)

    /** The reader tapped a form widget they can fill in. */
    fun onFormWidgetTapped(page: Int, widget: FormWidget)
  }

  var listener: Listener? = null

  /**
   * Called whenever pages move on screen — every scroll and zoom frame,
   * relayouts, and when the document is cleared. Read positions with
   * [pageRectInView].
   */
  var onPagesMoved: (() -> Unit)? = null

  // region Document state

  private var session: PdfDocumentSession? = null
  private var pageSizes: MutableList<PdfDocumentLayout.PageSize> = ArrayList()
  /** A measured page size arrived while the viewport was moving. */
  private var relayoutPending = false
  private var layout: PdfDocumentLayout? = null
  private var pendingInitialPage: Int? = null
  /** With [pendingInitialPage]: the page point to put at the top-left corner, instead of the page's top. */
  private var pendingInitialPoint: PagePoint? = null
  private val renderFailures = RenderFailures()
  /**
   * Pages whose links [onDocumentLinks] read from the file: a source's
   * pages each, so a source the parser cannot read keeps the renderer's.
   */
  private val fileLinkPages = ArrayList<IntRange>()

  /** Form widgets of pages rendered so far that have any. */
  private val pageWidgets = HashMap<Int, List<FormWidget>>()
  /** Pages that show something else than when their bitmap was rendered. */
  private val stalePages = HashSet<Int>()

  /** Taps on form widgets fill them in (else they are page taps). */
  var isFormFillingEnabled = true

  /** Links of pages rendered so far that have any (see [PdfDocumentSession.Listener.onPageLinks]). */
  private val pageLinks = HashMap<Int, List<PageLink>>()
  private var reportedOutOfMemory = false

  override val pageCount: Int get() = pageSizes.size

  /** The reported current page, 0 before a document is shown. */
  override val currentPageIndex: Int get() = currentPage.coerceAtLeast(0)

  /** Matches of the active search, highlighted on screen; null when none. */
  override var searchResults: SearchResults? = null
    set(value) {
      field = value
      invalidate()
    }
  private val searchMatchPaint = Paint().apply { color = SEARCH_MATCH_COLOR }
  private val searchCurrentPaint = Paint().apply { color = SEARCH_CURRENT_COLOR }

  /** ARGB highlight of search matches; null restores the default. */
  var searchMatchColor: Int? = null
    set(value) {
      field = value
      searchMatchPaint.color = value ?: SEARCH_MATCH_COLOR
      invalidate()
    }

  /** ARGB highlight of the current search match; null restores the default. */
  var searchCurrentColor: Int? = null
    set(value) {
      field = value
      searchCurrentPaint.color = value ?: SEARCH_CURRENT_COLOR
      invalidate()
    }

  /**
   * Pages drawn dark: lightness inverted, hues kept ([DARK_PAGES]). A colour
   * filter on drawing only — rendered bitmaps, the cache and page images
   * keep the document's colours; highlights and the selection are drawn
   * unfiltered.
   */
  var isDark = false
    set(value) {
      if (field == value) return
      field = value
      bitmapPaint.colorFilter = if (value) DARK_PAGES else null
      coveragePaint.colorFilter = if (value) DARK_COVERAGE else COVERAGE
      placeholderPaint.color = if (value) Color.BLACK else Color.WHITE
      invalidate()
    }

  // endregion

  // region Viewport state (zoomed content pixels)

  private var scale = 1f
  private var offsetX = 0f
  private var offsetY = 0f
  /** `contentInset` in view pixels, as set; applied through [clearTop] / [clearBottom]. */
  private var contentInsetTop = 0f
  private var contentInsetBottom = 0f
  private var minScale = 1f
  private var maxScale = 4f
  private var spacingPx = 8f * resources.displayMetrics.density
  private var direction = PrefetchPlanner.Direction.FORWARD
  private var axis = PdfDocumentLayout.Axis.VERTICAL
  private var isPaged = false
  private var fit = PdfDocumentLayout.Fit.WIDTH
  /** Single-page mode: only [shownPage] is laid out for scrolling and rendered; touches pass through. */
  private var isSinglePage = false
  private var isRightToLeft = false
  /** Facing pages requested; the layout applies them to vertical continuous layouts only. */
  private var spread = PdfDocumentLayout.Spread.NONE
  /** Last zoom sent through [Listener.onScaleSettled]. */
  private var lastReportedScale = 1f
  /** Last position sent through [Listener.onViewportChanged]; null until the document's first. */
  private var lastReportedViewport: DocumentViewport? = null

  /**
   * Whether dragging and flinging scroll the document. When false the drag
   * is left to the parents (a surrounding ScrollView scrolls instead); pinch,
   * double-tap, taps and programmatic navigation keep working.
   */
  var isUserScrollEnabled = true

  /**
   * Whether a double tap toggles zoom. When false, double taps are not
   * detected at all: every tap is handled on finger up, without waiting for
   * the double-tap timeout.
   */
  var isDoubleTapZoomEnabled = true
    set(value) {
      field = value
      gestureDetector.setOnDoubleTapListener(if (value) gestureListener else null)
    }

  /**
   * Whether a long press selects text. Devices without
   * [DocumentRenderer.supportsTextSelection] keep long presses inert. The
   * detector's long press stays on either way: turning it off would make a
   * long press end as a tap.
   */
  var isTextSelectionEnabled = true
    set(value) {
      field = value
      textSelection.isEnabled = value && DocumentRenderer.supportsTextSelection
    }
  /** Auto-scroll in dp per second at zoom 1, towards the document's end; 0 is off. */
  var autoScrollSpeed = 0.0
    set(value) {
      field = value
      resumeAutoScroll()
    }

  /** When false, [autoScrollSpeed] is the speed at every zoom. */
  var autoScrollScalesWithZoom = true

  /** A form field is being edited or picked; auto-scroll waits. */
  var isFillingForm = false
    set(value) {
      field = value
      if (!value) resumeAutoScroll()
    }
  private val autoScroller = AutoScroller()
  private val autoScrollFrame = Choreographer.FrameCallback(::stepAutoScroll)
  private var isShownToReader = false
  /**
   * Whether part of the view is on screen. One that is not (an inactive tab,
   * a pager page out of view) renders nothing, holds next to no bitmaps
   * ([releaseWhileNotShown]) and is left out of the budget the shown viewers
   * share ([ShownViewers]). Unchanged while the window is hidden.
   */
  private var isOnScreen = false
  private val visibleArea = Rect()
  private val ancestorArea = Rect()
  // Before each draw: a transform alone moves the view without a scroll or layout callback.
  private val onScreenCheck = ViewTreeObserver.OnPreDrawListener {
    updateOnScreen()
    true
  }
  /** What auto-scroll renders zoom tiles for: ahead of the viewport, and the next once it gets there. */
  private var autoScrollTiles: TileViewport? = null

  private var shownPage = 0
  /** Set when a fling in paged mode was turned into a page snap. */
  private var pagingFlingHandled = false
  /** Set once the gesture's first scroll decided who takes the drag ([isDocumentDrag]). */
  private var isDragDecided = false
  private var currentPage = -1
  /**
   * The page a layout switch keeps: [currentPage], except that with facing
   * pages a page the reader was on stays while it is on screen — spreads
   * report the first page of the row under the centre, which on a tall view
   * can be the row below the one navigated to. Switching to spreads and
   * back returns to the reader's page.
   */
  private var readingPage = -1
  private var previousVisible: IntRange = IntRange.EMPTY

  // region Accessibility

  /**
   * Page label for screen readers; `{page}` (1-based) and `{pageCount}` are
   * replaced.
   */
  var pageAccessibilityLabel = DEFAULT_PAGE_ACCESSIBILITY_LABEL
    set(value) {
      field = value
      accessibilityHelper.invalidateRoot()
    }
  /** Text of pages read for screen readers (null: none available); bounded by [MAX_PAGE_TEXTS]. */
  private val pageTexts = HashMap<Int, String?>()
  private val pagesAwaitingText = HashSet<Int>()
  private val accessibilityManager = context.getSystemService(Context.ACCESSIBILITY_SERVICE) as AccessibilityManager
  private val accessibilityHelper = PdfAccessibilityHelper(this, this)
  private val accessibilityStateListener = AccessibilityManager.AccessibilityStateChangeListener { isEnabled ->
    if (!isEnabled) pagesAwaitingText.clear()
    accessibilityHelper.invalidateRoot()
  }
  private val touchExplorationListener = AccessibilityManager.TouchExplorationStateChangeListener { isEnabled ->
    // A screen reader just turned on: read the visible pages' text.
    if (isEnabled) requestRenders(force = true)
  }

  /** Any accessibility service (TalkBack, Switch Access, UI automation) is on. */
  private val isAccessibilityActive: Boolean get() = accessibilityManager.isEnabled

  private val isScreenReaderActive: Boolean get() = accessibilityManager.isTouchExplorationEnabled

  init {
    ViewCompat.setAccessibilityDelegate(this, accessibilityHelper)
    importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_YES
  }

  // endregion
  private var lastSubmitted: List<DocumentWork> = emptyList()

  // endregion

  // region Memory

  /** Sized by each render plan ([requestRenders]); empty while the view is not shown. */
  val bitmapPool = BitmapPool(maxBytes = 0)
  /**
   * Counts pages at 4 bytes per pixel, as the render plan does, so grey
   * pages keep the same pages in less memory. Before API 26 it counts the
   * bytes pages take: those are on the Java heap ([javaHeapCaps]).
   */
  private val cache = LruByteCache<Int, Bitmap>(
    budgetBytes = cacheBudget().baseBytes,
    sizeOf = { if (BITMAPS_ON_JAVA_HEAP) it.allocationByteCount.toLong() else it.width.toLong() * it.height * ARGB_BYTES_PER_PIXEL },
    onEvict = { page, bitmap ->
      keepLowResCopy(page, bitmap)
      releaseAfterFrame(bitmap)
    },
  )

  /** Never holds a page that is in [cache]. */
  private val lowResCopies = LowResCopies<Bitmap>(
    capBytes = MemoryBudgets.lowResCopies(cache.budgetBytes, BITMAPS_ON_JAVA_HEAP),
    sizeOf = { it.allocationByteCount.toLong() },
    onDrop = ::recycleAfterFrame,
  )
  /** False while the cache is emptied or trimmed in bulk: those pixels go. */
  private var keepsLowResCopies = true
  private var storingPage = -1

  private class Tile(val bitmap: Bitmap, val contentRect: RectF, val request: RenderRequest.Tile)

  private val tiles = HashMap<Int, Tile>()
  /** During auto-scroll, the tiles before [tiles]: together they cover the viewport. */
  private val passedTiles = HashMap<Int, Tile>()
  /** After memory pressure, render only visible pages until this uptime. */
  private var constrainedUntilMs = 0L
  /** The largest base bitmap of the last render plan, in bytes. */
  private var plannedBaseBytes = 0L
  /** Whether the last plan's base layer is below screen resolution, so tiles are drawn at zoom 1. */
  private var plannedTilesAtFit = false
  private val pageFormats = PageFormats()
  /** Whether every page of the last plan is grey coverage, or expected to be ([pageFormats]). */
  private var plannedGrey = false
  private var tileGeneration = 0
  /** The viewport of the last settle; the tile generation changes when it moves. */
  private var settledTileViewport: TileViewport? = null

  // endregion

  // region Stats (written on UI thread, read from JS thread)

  @Volatile var statResidentPages = 0
    private set
  @Volatile var statCacheBytes = 0L
    private set
  @Volatile var statHits = 0L
    private set
  @Volatile var statMisses = 0L
    private set
  val cacheBudgetBytes: Long get() = cache.budgetBytes
  val placeholderStats = PlaceholderStats()

  // endregion

  private val bitmapPaint = Paint(Paint.FILTER_BITMAP_FLAG or Paint.ANTI_ALIAS_FLAG)
  private val coveragePaint = Paint(Paint.FILTER_BITMAP_FLAG or Paint.ANTI_ALIAS_FLAG).apply { colorFilter = COVERAGE }
  private val placeholderPaint = Paint().apply { color = Color.WHITE }
  private val drawRect = RectF()
  private val tileSource = Rect()

  private val scroller = OverScroller(context)
  private var zoomAnimator: ValueAnimator? = null
  private val settleRunnable = Runnable { onSettled() }
  /** Until then the last tap may become a double tap, and is not confirmed. */
  private var doubleTapDeadlineMs = 0L
  private val retryAfterOutOfMemory = Runnable {
    requestRenders(force = true)
    renderFailures.onOutOfMemoryRetryDone()
  }

  /** Nothing else ends the scroller or the zoom animation, or schedules the settle. */
  private val motion = ViewportMotion(object : ViewportMotion.Host {
    override fun stopScroll() = scroller.forceFinished(true)

    override fun finishScroll() {
      scroller.abortAnimation()
      setOffsets(scroller.currX.toFloat(), scroller.currY.toFloat())
    }

    override fun cancelZoom() {
      zoomAnimator?.cancel()
    }

    override fun finishZoom() {
      zoomAnimator?.end()
    }

    override fun scheduleSettle() {
      removeCallbacks(settleRunnable)
      postDelayed(settleRunnable, SETTLE_DELAY_MS)
    }
  })

  init {
    // Set by the ScrollView style; a PDF surface never takes key focus from touch.
    isFocusableInTouchMode = false
    isVerticalScrollBarEnabled = true
    isHorizontalScrollBarEnabled = true
  }

  private val gestureListener = object : GestureDetector.SimpleOnGestureListener() {
    override fun onDown(e: MotionEvent): Boolean = true

    override fun onScroll(e1: MotionEvent?, e2: MotionEvent, distanceX: Float, distanceY: Float): Boolean {
      if (scaleDetector.isInProgress) return true
      if (!isUserScrollEnabled) return false
      if (!isDragDecided) {
        isDragDecided = true
        val bounds = scrollBounds()
        // A pinch may move before it is detected as one; it stays ours.
        if (e2.pointerCount == 1 &&
          !isDocumentDrag(distanceX, distanceY, offsetX, offsetY, bounds.left, bounds.top, bounds.right, bounds.bottom)
        ) {
          // A pager parent intercepts on the next move and we get
          // ACTION_CANCEL; without one, the drag goes on scrolling here.
          parent?.requestDisallowInterceptTouchEvent(false)
          return false
        }
      }
      scrollByContent(distanceX, distanceY)
      return true
    }

    override fun onFling(e1: MotionEvent?, e2: MotionEvent, velocityX: Float, velocityY: Float): Boolean {
      if (scaleDetector.isInProgress) return true
      if (!isUserScrollEnabled) return false
      motion.beforeScroll()
      val mainVelocity = if (isHorizontal) velocityX else velocityY
      val bounds = scrollBounds()
      if (isPaged && !isZoomedIn) {
        pagingFlingHandled = true
        val page = nearestPage()
        val position = mainOffset / scale
        val scrollsWithinPage = if (mainVelocity < 0) {
          position < pageScrollEnd(page) - 1f
        } else {
          position > pageScrollStart(page) + 1f
        }
        if (!scrollsWithinPage) {
          val target = pageForFling(mainVelocity)
          // Going back in scroll order lands on the end of the previous page.
          snapToPage(target, atEnd = layout?.let { it.slotStart(target) < it.slotStart(page) } ?: false)
          return true
        }
        // A page longer than the view scrolls freely up to its edges first.
        val start = pageScrollStart(page) * scale
        val end = pageScrollEnd(page) * scale
        if (isHorizontal) bounds.set(start, bounds.top, end, bounds.bottom) else bounds.set(bounds.left, start, bounds.right, end)
      }
      scroller.fling(
        offsetX.roundToInt(), offsetY.roundToInt(),
        -velocityX.roundToInt(), -velocityY.roundToInt(),
        bounds.left.roundToInt(), bounds.right.roundToInt(),
        bounds.top.roundToInt(), bounds.bottom.roundToInt(),
      )
      motion.scrollStarted(isFling = true)
      if (mainVelocity != 0f) {
        direction = directionForOffsetChange(-mainVelocity)
      }
      postInvalidateOnAnimation()
      return true
    }

    // Confirmed only after the double-tap window, so a double tap zooms
    // without also reporting a page tap.
    override fun onSingleTapConfirmed(e: MotionEvent): Boolean {
      if (isDoubleTapZoomEnabled) handleTap(e.x, e.y)
      return true
    }

    // Nothing to wait for without double-tap zoom.
    override fun onSingleTapUp(e: MotionEvent): Boolean {
      if (!isDoubleTapZoomEnabled) handleTap(e.x, e.y)
      return true
    }

    override fun onLongPress(e: MotionEvent) {
      longPressRearm.longPressed()
      if (!scaleDetector.isInProgress) textSelection.onLongPress(e.x, e.y)
    }

    override fun onDoubleTap(e: MotionEvent): Boolean {
      val target = FitZoom.doubleTapTarget(scale, minScale, maxScale)
      animateZoom(target, e.x, e.y)
      return true
    }
  }

  private val gestureDetector = GestureDetector(context, gestureListener)
  private val longPressRearm = LongPressRearm(ViewConfiguration.get(context).scaledTouchSlop)

  private val scaleDetector = ScaleGestureDetector(context, object : ScaleGestureDetector.SimpleOnScaleGestureListener() {
    override fun onScaleBegin(detector: ScaleGestureDetector): Boolean {
      // Pinches are ours even when drags go to the parents.
      parent?.requestDisallowInterceptTouchEvent(true)
      isDragDecided = true
      return true
    }

    override fun onScale(detector: ScaleGestureDetector): Boolean {
      zoomAround(scale * detector.scaleFactor, detector.focusX, detector.focusY)
      return true
    }
  }).apply {
    // Double-tap-and-drag would conflict with double-tap zoom.
    isQuickScaleEnabled = false
  }

  private val textSelection = TextSelectionController(
    this,
    object : TextSelectionController.Host {
      override fun mapToView(page: Int, left: Float, top: Float, right: Float, bottom: Float, out: RectF): Boolean {
        val layout = layout ?: return false
        if (page >= layout.pageCount) return false
        val pixels = layout.pointsToPixels(page)
        val pageLeft = layout.pageLeft(page)
        val pageTop = layout.pageTop(page)
        out.set(
          (pageLeft + left * pixels) * scale - offsetX,
          (pageTop + top * pixels) * scale - offsetY,
          (pageLeft + right * pixels) * scale - offsetX,
          (pageTop + bottom * pixels) * scale - offsetY,
        )
        return true
      }

      override fun pagePointAt(viewX: Float, viewY: Float): PagePoint? =
        layout?.pagePointAt((offsetX + viewX) / scale, (offsetY + viewY) / scale)

      override fun pagePointOn(page: Int, viewX: Float, viewY: Float): PagePoint? {
        val layout = layout ?: return null
        if (page >= layout.pageCount) return null
        val pixels = layout.pointsToPixels(page)
        val x = ((offsetX + viewX) / scale - layout.pageLeft(page)) / pixels
        val y = ((offsetY + viewY) / scale - layout.pageTop(page)) / pixels
        return PagePoint(page, x.coerceIn(0f, layout.pageWidth(page) / pixels), y.coerceIn(0f, layout.pageHeight(page) / pixels))
      }

      override fun pageSize(page: Int): PdfDocumentLayout.PageSize? = pageSizes.getOrNull(page)

      override fun submit(query: TextSelectionQuery) {
        session?.selectText(query)
      }

      override fun onSelectionSettled(text: String) {
        listener?.onTextSelectionChanged(text)
      }

      override fun onSelectionCleared() = resumeAutoScroll()
    },
  )

  init {
    // Applies the platform check.
    isTextSelectionEnabled = true
  }

  private val memoryCallbacks = object : ComponentCallbacks2 {
    override fun onTrimMemory(level: Int) {
      when (TrimPolicy.of(level)) {
        TrimPolicy.Response.NONE -> Unit
        TrimPolicy.Response.RELEASE -> releaseWhileHidden()
        TrimPolicy.Response.RELEASE_AND_BACK_OFF -> trimToVisible()
      }
    }

    override fun onConfigurationChanged(newConfig: Configuration) = Unit

    @Deprecated("Deprecated in Java")
    override fun onLowMemory() = trimToVisible()
  }

  // region Public API (UI thread)

  /** Starts showing [session]'s document; called once its page sizes are known. */
  fun setDocument(
    session: PdfDocumentSession,
    pageSizes: List<PdfDocumentLayout.PageSize>,
    initialPage: Int,
    initialScale: Float,
    initialPoint: PagePoint?,
  ) {
    clearDocument()
    this.session = session
    this.pageSizes = pageSizes.toMutableList()
    val page = initialPage.coerceIn(0, pageSizes.size - 1)
    pendingInitialPage = page
    // A point on a page outside the document is dropped, as in goToViewport.
    pendingInitialPoint = initialPoint?.takeIf { it.page == page }
    // Applied by rebuildLayout's initial-page branch (cross-axis centred). Clamped
    // here: without a size there is no layout yet, and the clamp would count as a change.
    scale = initialScale.coerceIn(minScale, maxScale)
    rebuildLayout()
    // The initial zoom is not a change.
    lastReportedScale = scale
    // Hint at the document's length, as scrolling containers do on first show.
    awakenScrollBars()
  }

  /** Drops the document and every bitmap it produced. Does not close the session. */
  fun clearDocument() {
    textSelection.clear()
    motion.end(atTarget = false)
    // A finger still down holds the document that is gone.
    motion.touchUp()
    removeCallbacks(settleRunnable)
    session = null
    pageSizes = ArrayList()
    relayoutPending = false
    layout = null
    pendingInitialPage = null
    pendingInitialPoint = null
    lastReportedViewport = null
    renderFailures.clear()
    pageFormats.clear()
    plannedGrey = false
    pageLinks.clear()
    fileLinkPages.clear()
    pageWidgets.clear()
    stalePages.clear()
    pageTexts.clear()
    pagesAwaitingText.clear()
    reportedOutOfMemory = false
    withoutLowResCopies { cache.clear() }
    lowResCopies.clear()
    clearTiles()
    scale = minScale
    offsetX = 0f
    offsetY = 0f
    currentPage = -1
    readingPage = -1
    previousVisible = IntRange.EMPTY
    lastSubmitted = emptyList()
    statHits = 0
    statMisses = 0
    placeholderStats.reset()
    updateCacheStats()
    invalidate()
    onPagesMoved?.invoke()
  }

  /**
   * Space in view pixels (not zoomed) pages scroll under, top and bottom —
   * e.g. a translucent header. Positions, the current page and the end
   * refer to the area between; vertical continuous layouts only.
   */
  fun setContentInset(topPx: Float, bottomPx: Float) {
    if (topPx == contentInsetTop && bottomPx == contentInsetBottom) return
    val oldClearTop = clearTop
    contentInsetTop = topPx
    contentInsetBottom = bottomPx
    // Keeps the reader's place at the top of the area, and fits pages into it.
    rebuildLayout(anchorClearTop = oldClearTop)
  }

  /** The space kept clear at the bottom now, in view pixels. */
  val bottomClearance: Float get() = clearBottom

  fun setScaleLimits(min: Double?, max: Double?) {
    val newMin = min?.toFloat()?.takeIf { it.isFinite() && it > 0f } ?: 1f
    val newMax = (max?.toFloat()?.takeIf { it.isFinite() } ?: 4f).coerceAtLeast(newMin)
    if (newMin == minScale && newMax == maxScale) return
    minScale = newMin
    maxScale = newMax
    // A zoom animation is clamped frame by frame; ending it would stop it short.
    if (zoomAnimator == null && scale !in newMin..newMax) motion.beforeZoom()
    zoomAround(scale, width / 2f, areaCenterY)
  }

  fun setPageSpacing(spacingDp: Double?) {
    val px = (spacingDp?.toFloat()?.takeIf { it.isFinite() && it >= 0f } ?: 8f) * resources.displayMetrics.density
    if (px == spacingPx) return
    spacingPx = px
    rebuildLayout()
  }

  /** Content-space (unzoomed) rectangles of [page]'s search matches. */
  private fun drawSearchMatches(canvas: Canvas, layout: PdfDocumentLayout, page: Int) {
    val results = searchResults ?: return
    val matches = results.matchesOn(page)
    if (matches.isEmpty()) return
    val current = results.currentMatch
    val pointsToPixels = layout.pointsToPixels(page)
    val left = layout.pageLeft(page)
    val top = layout.pageTop(page)
    matches.forEachIndexed { index, rects ->
      val paint = if (current?.page == page && current.indexOnPage == index) searchCurrentPaint else searchMatchPaint
      for (rect in rects) {
        drawRect.set(
          left + rect.left * pointsToPixels,
          top + rect.top * pointsToPixels,
          left + rect.right * pointsToPixels,
          top + rect.bottom * pointsToPixels,
        )
        canvas.drawRect(drawRect, paint)
      }
    }
  }

  /**
   * Scrolls [match] into view: nothing when it is already fully visible
   * along the scroll axis, else it lands a third down the view; when zoomed
   * wider than the view it is also centred across.
   */
  override fun revealSearchMatch(match: SearchMatch) {
    val layout = layout ?: return
    if (match.page >= layout.pageCount || match.rects.isEmpty()) return
    invalidate()
    if (isSinglePage) {
      goToPage(match.page, animated = false)
      return
    }
    val pointsToPixels = layout.pointsToPixels(match.page)
    val left = layout.pageLeft(match.page) + match.rects.minOf { it.left } * pointsToPixels
    val top = layout.pageTop(match.page) + match.rects.minOf { it.top } * pointsToPixels
    val right = layout.pageLeft(match.page) + match.rects.maxOf { it.right } * pointsToPixels
    val bottom = layout.pageTop(match.page) + match.rects.maxOf { it.bottom } * pointsToPixels
    motion.beforeScroll()
    // Across the scroll axis (only moves when the content is wider than the view).
    if (isHorizontal) {
      setOffsets(offsetX, (top + bottom) / 2f * scale - height / 2f)
    } else {
      setOffsets((left + right) / 2f * scale - width / 2f, offsetY)
    }
    val mainStart = if (isHorizontal) left else top
    val mainEnd = if (isHorizontal) right else bottom
    val visibleStart = areaStart / scale
    val visibleEnd = (areaStart + areaLength) / scale
    if (mainStart >= visibleStart && mainEnd <= visibleEnd) return
    var target = mainStart - areaLength / scale * SEARCH_REVEAL_FRACTION
    if (isPaged && !isZoomedIn) target = target.coerceIn(pageScrollStart(match.page), pageScrollEnd(match.page))
    scrollToMain(target, animated = true)
  }

  /**
   * Jumps so [point] (a page point in PDF points) is at the top-left corner,
   * at [scale]; see [DocumentViewport]. A page outside the document is
   * clamped and shown from its top.
   */
  fun goToViewport(point: PagePoint, scale: Float) {
    if (pageSizes.isEmpty()) return
    val page = point.page.coerceIn(0, pageSizes.size - 1)
    motion.end(atTarget = false)
    this.scale = scale.coerceIn(minScale, maxScale)
    val layout = layout
    if (layout == null) {
      pendingInitialPage = page
      pendingInitialPoint = point.takeIf { it.page == page }
      return
    }
    if (isSinglePage) shownPage = page
    readingPage = page
    val target = if (point.page == page) point else PagePoint(page, 0f, 0f)
    setOffsets(layout.contentX(target) * this.scale, layout.contentY(target) * this.scale - clearTop)
  }

  fun timePageJump(id: Long, page: Int) {
    val target = if (pageCount > 0) page.coerceIn(0, pageCount - 1) else page
    placeholderStats.setJumpTarget(id, target)
    // A jump to where the viewport already is draws no frame of its own.
    invalidate()
  }

  fun goToPage(page: Int, animated: Boolean) {
    val layout = layout ?: run {
      pendingInitialPage = page
      pendingInitialPoint = null
      return
    }
    val target = page.coerceIn(0, layout.pageCount - 1)
    // Navigation names the reader's page, also within a spread whose first
    // page is reported (see readingPage).
    readingPage = target
    if (isSinglePage) {
      // Nothing to animate through: the other pages are not shown.
      motion.beforeScroll()
      shownPage = target
      setMainOffset(layout.slotStart(target) * scale)
      return
    }
    scrollToMain(layout.slotStart(target), animated)
  }

  /**
   * Switches between vertical and horizontal layout, continuous or paged
   * scrolling, a single static page, and how pages fit the view. Keeps the
   * current page and resets zoom. A single page uses the paged layout (page
   * centred in a viewport-sized slot) restricted to that slot.
   */
  fun setLayoutMode(mode: LayoutMode) {
    val newAxis = if (mode.isHorizontal && !mode.isSinglePage) PdfDocumentLayout.Axis.HORIZONTAL else PdfDocumentLayout.Axis.VERTICAL
    val newPaged = mode.isPaged || mode.isSinglePage
    if (
      newAxis == axis && newPaged == isPaged && mode.fit == fit &&
      mode.isSinglePage == isSinglePage && mode.isRightToLeft == isRightToLeft && mode.spread == spread
    ) {
      return
    }
    axis = newAxis
    isPaged = newPaged
    isSinglePage = mode.isSinglePage
    isRightToLeft = mode.isRightToLeft
    spread = mode.spread
    fit = mode.fit
    motion.end(atTarget = false)
    textSelection.clear()
    if (layout != null) pendingInitialPage = (if (readingPage >= 0) readingPage else currentPage).coerceAtLeast(0)
    scale = minScale
    offsetX = 0f
    offsetY = 0f
    rebuildLayout()
  }

  fun onPageLinks(page: Int, links: List<PageLink>) {
    if (fileLinkPages.none { page in it }) pageLinks[page] = links
  }

  /**
   * Links of [pages] read from the file replace the renderer's, which miss
   * some forms and need Android 15.
   */
  fun onDocumentLinks(pages: IntRange, links: Map<Int, List<PageLink>>) {
    pageLinks.keys.removeAll { it in pages }
    pageLinks.putAll(links)
    fileLinkPages.add(pages)
  }

  fun onPageFormWidgets(page: Int, widgets: List<FormWidget>) {
    pageWidgets[page] = widgets
  }

  /** The form changed on [page]: see [onPagesChanged]. */
  fun onFormPageChanged(page: Int) = onPagesChanged(setOf(page))

  /**
   * [pages] show something else now: render them again. Their bitmaps stay
   * on screen until then. Results of renders that ran before the change have
   * arrived already (the render thread posts in order), so the next one is
   * current.
   */
  fun onPagesChanged(pages: Set<Int>) {
    for (page in pages) {
      stalePages += page
      releaseTiles(page)
      lowResCopies.remove(page)
    }
    requestRenders(force = true)
  }

  /** Applies the reader's change to the form (see [PdfDocumentSession.editForm]). */
  fun editForm(edit: FormEdit) {
    session?.editForm(edit)
  }

  /** Moves the content by ([dx], [dy]) view pixels, within the scrollable area, and reports where it settles. */
  fun panBy(dx: Float, dy: Float) {
    scrollByContent(dx, dy)
  }

  fun onPageText(page: Int, text: String?) {
    val layout = layout ?: return
    if (page >= layout.pageCount) return
    pageTexts[page] = text
    pagesAwaitingText -= page
    if (pageTexts.size > MAX_PAGE_TEXTS) {
      // Keep the pages nearest to the reader.
      pageTexts.keys.sortedByDescending { kotlin.math.abs(it - currentPage) }
        .take(pageTexts.size - MAX_PAGE_TEXTS)
        .forEach { pageTexts.remove(it) }
    }
    accessibilityHelper.invalidateVirtualView(page)
  }

  // region PdfAccessibilityHost

  override val accessibilityPageCount: Int get() = layout?.pageCount ?: 0

  override fun accessibilityVisiblePages(): IntRange = visiblePages()

  override fun accessibilityPageBounds(page: Int, out: RectF) {
    val layout = layout
    if (layout == null || page >= layout.pageCount) {
      out.setEmpty()
      return
    }
    out.set(
      layout.pageLeft(page) * scale - offsetX,
      layout.pageTop(page) * scale - offsetY,
      layout.pageRight(page) * scale - offsetX,
      layout.pageBottom(page) * scale - offsetY,
    )
    if (!out.intersect(0f, 0f, width.toFloat(), height.toFloat())) out.setEmpty()
  }

  override fun accessibilityPageAt(x: Float, y: Float): Int =
    layout?.pagePointAt((offsetX + x) / scale, (offsetY + y) / scale)?.page ?: -1

  override fun accessibilityPageLabel(page: Int): String = pageAccessibilityLabel
    .replace("{page}", (page + 1).toString())
    .replace("{pageCount}", accessibilityPageCount.toString())

  override fun accessibilityPageText(page: Int): String? {
    if (page !in pageTexts && pagesAwaitingText.add(page)) requestRenders()
    return pageTexts[page]
  }

  override fun dispatchHoverEvent(event: MotionEvent): Boolean =
    accessibilityHelper.dispatchHoverEvent(event) || super.dispatchHoverEvent(event)

  /** TalkBack's scroll gestures: a page in paged layouts, else most of a screen. */
  override fun performAccessibilityAction(action: Int, arguments: Bundle?): Boolean {
    val layout = layout
    val forward = action == AccessibilityNodeInfo.ACTION_SCROLL_FORWARD
    if (layout == null || isSinglePage || (!forward && action != AccessibilityNodeInfo.ACTION_SCROLL_BACKWARD)) {
      return super.performAccessibilityAction(action, arguments)
    }
    if (isPaged) {
      val target = if (forward) layout.nextInScrollOrder(currentPage) else layout.previousInScrollOrder(currentPage)
      if (target !in 0 until layout.pageCount) return false
      snapToPage(target)
    } else {
      val delta = areaLength * ACCESSIBILITY_SCROLL_FRACTION * if (forward) 1 else -1
      scrollToMain((areaStart + delta) / scale, animated = true)
    }
    return true
  }

  // endregion

  fun onTextSelected(query: TextSelectionQuery, selection: PageTextSelection?) {
    textSelection.onResolved(query, selection)
  }

  /**
   * A confirmed single tap: follow an internal link natively, report a URL
   * link, or report a page tap. Taps in gaps between pages are ignored.
   */
  private fun handleTap(viewX: Float, viewY: Float) {
    // As on iOS, a tap drops the selection and still counts as a tap.
    textSelection.clear()
    val layout = layout ?: return
    val point = layout.pagePointAt((offsetX + viewX) / scale, (offsetY + viewY) / scale) ?: return
    val link = pageLinks[point.page]?.firstOrNull { it.contains(point.x, point.y) }
    val widget = if (link == null && isFormFillingEnabled) {
      pageWidgets[point.page]?.firstOrNull { it.isFillable && it.rect.contains(point.x, point.y) }
    } else {
      null
    }
    when {
      link is PageLink.Goto -> followLink(link)
      link is PageLink.Url -> listener?.onLinkPressed(link.url)
      widget != null -> listener?.onFormWidgetTapped(point.page, widget)
      else -> listener?.onPageTapped(point)
    }
  }

  /** Like [goToViewport] at the current zoom, animated; a missing coordinate keeps the offset across, or starts the page along. */
  private fun followLink(link: PageLink.Goto) {
    val layout = layout ?: return
    val page = link.page
    if (link.x == null && link.y == null || page !in 0 until layout.pageCount) return goToPage(page, animated = true)
    val point = layout.clampToPage(PagePoint(page, link.x ?: 0f, link.y ?: 0f))
    readingPage = page
    motion.beforeScroll()
    if (isSinglePage) shownPage = page
    if (isHorizontal) {
      setOffsets(offsetX, link.y?.let { layout.contentY(point) * scale } ?: offsetY)
    } else {
      setOffsets(link.x?.let { layout.contentX(point) * scale } ?: offsetX, offsetY)
    }
    var target = when {
      (if (isHorizontal) link.x else link.y) == null -> layout.slotStart(page)
      isHorizontal -> layout.contentX(point)
      else -> layout.contentY(point)
    }
    if (isPaged && !isZoomedIn) target = target.coerceIn(pageScrollStart(page), pageScrollEnd(page))
    scrollToMain(target, animated = !isSinglePage)
  }

  /** Scrolls so unzoomed main-axis [contentPosition] starts the area between the clearances. */
  private fun scrollToMain(contentPosition: Float, animated: Boolean, durationMs: Int = 300) {
    // The target is in zoomed pixels: a zoom animation jumps to its end first.
    motion.beforeScroll()
    val target = clampMain(contentPosition * scale - clearTop)
    if (!animated) {
      setMainOffset(target)
      return
    }
    // Animating across hundreds of pages would render every page on the way.
    // Jump to one viewport before the target and animate the rest.
    val distance = target - mainOffset
    if (abs(distance) > mainViewportLength * 3) {
      setMainOffset(target - mainViewportLength * Math.signum(distance))
    }
    val delta = (target - mainOffset).roundToInt()
    if (delta == 0) return
    direction = directionForOffsetChange(delta.toFloat())
    scroller.startScroll(
      offsetX.roundToInt(), offsetY.roundToInt(),
      if (isHorizontal) delta else 0, if (isHorizontal) 0 else delta,
      durationMs,
    )
    motion.scrollStarted(isFling = false)
    postInvalidateOnAnimation()
  }

  /** Paged mode: the page the viewport should settle on after a fling. */
  private fun pageForFling(mainVelocity: Float): Int {
    val layout = layout ?: return 0
    val position = mainOffset / scale
    val start = layout.slotAt(position)
    val alignedWithStart = abs(position - layout.slotStart(start)) < 1f
    val target = when {
      abs(mainVelocity) < minimumPagingFlingVelocity -> layout.slotAt(position + mainViewportLength / scale / 2f)
      mainVelocity < 0 -> layout.nextInScrollOrder(start)
      alignedWithStart -> layout.previousInScrollOrder(start)
      else -> start
    }
    return target.coerceIn(0, layout.pageCount - 1)
  }

  /** Paged mode: scrolls to the start (or, going back, the end) of [page]. */
  private fun snapToPage(page: Int, atEnd: Boolean = false) {
    val target = if (atEnd) pageScrollEnd(page) else pageScrollStart(page)
    scrollToMain(target, animated = true, durationMs = PAGE_SNAP_DURATION_MS)
  }

  /**
   * Paged mode: scrolls back inside the nearest page's scroll range when
   * outside it. Returns whether it started scrolling.
   */
  private fun settleOnPage(): Boolean {
    if (layout == null) return false
    val page = nearestPage()
    val position = mainOffset / scale
    val target = position.coerceIn(pageScrollStart(page), pageScrollEnd(page))
    if (abs(target - position) * scale <= 1f) return false
    scrollToMain(target, animated = true, durationMs = PAGE_SNAP_DURATION_MS)
    return true
  }

  /** Paged mode: first main-axis content position showing [page]. */
  private fun pageScrollStart(page: Int): Float = layout?.slotStart(page) ?: 0f

  /** Paged mode: last main-axis content position still showing only [page]. */
  private fun pageScrollEnd(page: Int): Float {
    val layout = layout ?: return 0f
    return max(layout.slotStart(page), layout.slotEnd(page) - mainViewportLength / scale)
  }

  /** Paged mode: the page whose slot holds the viewport centre. */
  private fun nearestPage(): Int {
    val layout = layout ?: return 0
    return layout.slotAt((mainOffset + mainViewportLength / 2f) / scale)
  }

  fun zoomTo(target: Float, animated: Boolean) {
    if (animated) {
      animateZoom(target, width / 2f, areaCenterY)
    } else {
      motion.beforeZoom()
      zoomAround(target, width / 2f, areaCenterY)
    }
  }

  // endregion

  // region Session callbacks (UI thread)

  fun onRendered(request: RenderRequest, bitmap: Bitmap) {
    val layout = layout
    if (layout == null || request.page >= layout.pageCount) {
      bitmapPool.release(bitmap)
      return
    }
    renderFailures.onRendered(request)
    // Finished after the view left the screen: the queue was dropped then.
    if (!isAttachedToWindow || !isOnScreen) {
      bitmapPool.release(bitmap)
      return
    }
    when (request) {
      is RenderRequest.Base -> {
        // Finished after the window hid (the queue was dropped then); renders again on return.
        if (windowVisibility != VISIBLE && request.page !in visiblePages()) {
          bitmapPool.release(bitmap)
          return
        }
        storingPage = request.page
        cache.put(request.page, bitmap, protectedKeys = visiblePages().toSet())
        storingPage = -1
        lowResCopies.remove(request.page)
        pageFormats.onRendered(request.page, bitmap.isCoverage)
        stalePages -= request.page
        updateCacheStats()
      }
      is RenderRequest.Tile -> {
        if (request.generation != tileGeneration || request.page !in visiblePages()) {
          bitmapPool.release(bitmap)
          return
        }
        val contentRect = RectF(
          request.contentLeft,
          request.contentTop,
          request.contentLeft + request.usedWidth / request.viewScale,
          request.contentTop + request.usedHeight / request.viewScale,
        )
        val passed = tiles.put(request.page, Tile(bitmap, contentRect, request))
        passedTiles.remove(request.page)?.let { releaseAfterFrame(it.bitmap) }
        if (passed != null) {
          if (motion.isAutoScrolling) passedTiles[request.page] = passed else releaseAfterFrame(passed.bitmap)
        }
      }
    }
    invalidate()
    requestRenders()
  }

  fun onRenderFailed(request: RenderRequest, failure: PdfFailure) {
    if (failure.code == PdfErrorCode.OUT_OF_MEMORY) {
      trimToVisible()
      if (!reportedOutOfMemory) {
        reportedOutOfMemory = true
        listener?.onRenderFailed(failure)
      }
      if (renderFailures.onOutOfMemory(request)) {
        // After the frame that releases the trimmed bitmaps.
        removeCallbacks(retryAfterOutOfMemory)
        postDelayed(retryAfterOutOfMemory, OUT_OF_MEMORY_RETRY_DELAY_MS)
      }
      return
    }
    if (renderFailures.onFailed(request)) {
      listener?.onRenderFailed(failure)
    } else {
      requestRenders(force = true)
    }
  }

  /**
   * Page sizes start as estimates (page 0's size) and are corrected as pages
   * are first rendered. Relayout keeps the top-most visible page anchored;
   * while a fling or zoom animation runs it waits for the viewport to settle
   * so the scroller's coordinates are not moved underneath it.
   */
  fun onPageMeasured(page: Int, size: PdfDocumentLayout.PageSize) {
    if (page >= pageSizes.size) return
    pageSizes[page] = size
    if (motion.isMoving) {
      relayoutPending = true
    } else {
      rebuildLayout()
    }
  }

  // endregion

  // region View lifecycle

  override fun onAttachedToWindow() {
    super.onAttachedToWindow()
    accessibilityManager.addAccessibilityStateChangeListener(accessibilityStateListener)
    accessibilityManager.addTouchExplorationStateChangeListener(touchExplorationListener)
    context.applicationContext.registerComponentCallbacks(memoryCallbacks)
    viewTreeObserver.addOnPreDrawListener(onScreenCheck)
    requestRenders(force = true)
    // The settle the detach dropped.
    motion.viewportChanged()
  }

  override fun onDetachedFromWindow() {
    // Hidden screens (e.g. under a native stack) are detached; hold no pixels
    // while invisible. The document stays open and re-renders on attach.
    context.applicationContext.unregisterComponentCallbacks(memoryCallbacks)
    viewTreeObserver.removeOnPreDrawListener(onScreenCheck)
    accessibilityManager.removeAccessibilityStateChangeListener(accessibilityStateListener)
    accessibilityManager.removeTouchExplorationStateChangeListener(touchExplorationListener)
    isShownToReader = false
    pauseAutoScroll()
    // Also ends the selection toolbar, which must not outlive the window.
    textSelection.clear()
    // Nothing animates off screen: a scroll or zoom on its way lands now.
    motion.end(atTarget = true)
    motion.touchUp()
    // Only now: landing moves the viewport, which finds this view on screen again.
    if (isOnScreen) {
      isOnScreen = false
      shownViewers.update(this, shown = false)
    }
    removeCallbacks(settleRunnable)
    placeholderStats.onHidden(SystemClock.uptimeMillis())
    session?.submit(emptyList())
    lastSubmitted = emptyList()
    // Pool budget 0 first: evicted bitmaps (including releases still queued
    // for the next frame) are dropped instead of being pooled while hidden.
    bitmapPool.clear()
    withoutLowResCopies { cache.clear() }
    lowResCopies.clear()
    clearTiles()
    updateCacheStats()
    super.onDetachedFromWindow()
  }

  override fun onWindowVisibilityChanged(visibility: Int) {
    super.onWindowVisibilityChanged(visibility)
    if (visibility == VISIBLE) {
      requestRenders()
    } else {
      session?.submit(emptyList())
      lastSubmitted = emptyList()
    }
  }

  override fun onVisibilityAggregated(isVisible: Boolean) {
    super.onVisibilityAggregated(isVisible)
    isShownToReader = isVisible
    if (isVisible) {
      resumeAutoScroll()
    } else {
      placeholderStats.onHidden(SystemClock.uptimeMillis())
      pauseAutoScroll()
    }
  }

  override fun onSizeChanged(w: Int, h: Int, oldw: Int, oldh: Int) {
    super.onSizeChanged(w, h, oldw, oldh)
    cache.updateBudget(cacheBudget().baseBytes, visiblePages().toSet())
    lowResCopies.setCap(MemoryBudgets.lowResCopies(cache.budgetBytes, BITMAPS_ON_JAVA_HEAP))
    if (isOnScreen) bitmapPool.setMaxBytes(poolBudget())
    if (w != oldw || (layoutDependsOnHeight && h != oldh)) {
      // A fling or zoom animation would go on in the old layout's coordinates (rotation).
      motion.end(atTarget = false)
      rebuildLayout()
    } else {
      clampAndRefresh()
    }
  }

  override fun computeVerticalScrollRange(): Int =
    if (isSinglePage) height else max(height, ((layout?.contentHeight ?: 0f) * scale + clearTop + clearBottom).roundToInt())

  override fun computeVerticalScrollOffset(): Int = if (isSinglePage) 0 else (offsetY + clearTop).roundToInt()

  override fun computeVerticalScrollExtent(): Int = height

  override fun computeHorizontalScrollRange(): Int =
    max(width, ((layout?.contentWidth ?: 0f) * scale).roundToInt())

  /** Negative while a zoomed-out page is centred; the bar is hidden then anyway. */
  override fun computeHorizontalScrollOffset(): Int = max(0, offsetX.roundToInt())

  override fun computeHorizontalScrollExtent(): Int = width

  override fun onDraw(canvas: Canvas) {
    val now = SystemClock.uptimeMillis()
    val layout = layout
    val visible = visiblePages()
    if (layout == null || visible.isEmpty()) {
      placeholderStats.onFrameDrawn(now)
      return
    }
    canvas.save()
    // React Native parents disable clipChildren; never paint outside our bounds.
    canvas.clipRect(0, 0, width, height)
    canvas.save()
    canvas.translate(-offsetX, -offsetY)
    canvas.scale(scale, scale)
    for (page in visible) {
      drawRect.set(layout.pageLeft(page), layout.pageTop(page), layout.pageRight(page), layout.pageBottom(page))
      val bitmap = cache.get(page) ?: lowResCopies.get(page)
      val tile = tiles[page]
      if (bitmap != null) {
        canvas.drawBitmap(bitmap, null, drawRect, paintFor(bitmap))
      } else {
        canvas.drawRect(drawRect, placeholderPaint)
      }
      if (isOnScreen) {
        if (bitmap != null || tile != null) placeholderStats.onPixels(page, now) else placeholderStats.onPlaceholder(page, now)
      }
      passedTiles[page]?.let { drawTile(canvas, it) }
      if (tile != null) drawTile(canvas, tile)
      drawSearchMatches(canvas, layout, page)
    }
    canvas.restore()
    textSelection.draw(canvas)
    canvas.restore()
    placeholderStats.onFrameDrawn(now)
  }

  private fun drawTile(canvas: Canvas, tile: Tile) {
    tileSource.set(0, 0, tile.request.usedWidth, tile.request.usedHeight)
    canvas.drawBitmap(tile.bitmap, tileSource, tile.contentRect, paintFor(tile.bitmap))
  }

  override fun computeScroll() {
    if (scroller.computeScrollOffset()) {
      setOffsets(scroller.currX.toFloat(), scroller.currY.toFloat())
      if (scroller.isFinished) motion.scrollEnded() else postInvalidateOnAnimation()
    }
  }

  @SuppressLint("ClickableViewAccessibility") // No click semantics; this is a scroll surface.
  override fun onTouchEvent(event: MotionEvent): Boolean {
    // Before the return below: the document may have gone away, or become a
    // single page, with the finger down.
    if (event.actionMasked == MotionEvent.ACTION_UP || event.actionMasked == MotionEvent.ACTION_CANCEL) motion.touchUp()
    if (event.actionMasked == MotionEvent.ACTION_UP && isDoubleTapZoomEnabled) {
      doubleTapDeadlineMs = event.eventTime + ViewConfiguration.getDoubleTapTimeout()
    }
    // A single page is static (a thumbnail): touches go to the parents.
    if (layout == null || isSinglePage) return false
    when (event.actionMasked) {
      MotionEvent.ACTION_DOWN -> {
        // Keep drags from scrolling parents — unless drags are theirs. The
        // first scroll gives back the drags the document can't use.
        if (isUserScrollEnabled) parent?.requestDisallowInterceptTouchEvent(true)
        pagingFlingHandled = false
        isDragDecided = false
        longPressRearm.down(event.x, event.y)
        gestureDetector.setIsLongpressEnabled(true)
        motion.touchDown()
      }
      MotionEvent.ACTION_POINTER_DOWN, MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> longPressRearm.end()
    }
    // A gesture that starts on a selection handle is a handle drag throughout.
    if (textSelection.onTouchEvent(event)) return true
    scaleDetector.onTouchEvent(event)
    if (event.actionMasked == MotionEvent.ACTION_MOVE && longPressRearm.shouldRearm(event.x, event.y)) {
      // No second long press in this gesture: a pending one would fire on a
      // deep-press move, and would raise the slop on an ambiguous one.
      gestureDetector.setIsLongpressEnabled(false)
      val down = MotionEvent.obtain(event.eventTime, event.eventTime, MotionEvent.ACTION_DOWN, longPressRearm.downX, longPressRearm.downY, event.metaState)
      down.source = event.source
      gestureDetector.onTouchEvent(down)
      down.recycle()
    }
    gestureDetector.onTouchEvent(event)
    if (event.actionMasked == MotionEvent.ACTION_UP && isPaged && !isZoomedIn && !pagingFlingHandled) {
      settleOnPage()
    }
    return true
  }

  // endregion

  // region Geometry

  /** [anchorClearTop]: the top clearance the current offset was laid out with. */
  private fun rebuildLayout(anchorClearTop: Float = clearTop) {
    if (width <= 0 || (layoutDependsOnHeight && height <= 0) || pageSizes.isEmpty()) {
      layout = null
      invalidate()
      onPagesMoved?.invoke()
      return
    }
    // Keep the same point of the same page at the viewport start across relayouts.
    val old = layout
    var anchorPage = -1
    var anchorFraction = 0f
    val sameMode = old != null && old.axis == axis && old.isPaged == isPaged && old.fit == fit &&
      old.isReversed == (isRightToLeft && isHorizontal) &&
      old.spread == (if (axis == PdfDocumentLayout.Axis.VERTICAL && !isPaged) spread else PdfDocumentLayout.Spread.NONE)
    if (old != null && sameMode && old.pageCount == pageSizes.size) {
      val position = (mainOffset + anchorClearTop) / scale
      anchorPage = old.slotAt(position)
      anchorFraction = (position - old.slotStart(anchorPage)) / (old.slotEnd(anchorPage) - old.slotStart(anchorPage))
    }
    // Pages fitting the height fit between the clearances.
    val fitHeight = height - clearTop - clearBottom
    val newLayout = PdfDocumentLayout(pageSizes, width.toFloat(), spacingPx, fitHeight, axis, isPaged, fit, isRightToLeft, spread)
    layout = newLayout
    if (old == null) {
      lowResCopies.clear()
    } else {
      lowResCopies.removeIf { page ->
        page >= newLayout.pageCount || old.pageWidth(page) != newLayout.pageWidth(page) || old.pageHeight(page) != newLayout.pageHeight(page)
      }
    }
    // Tiles are positioned in the old layout's coordinates.
    clearTiles()
    lastSubmitted = emptyList()

    val initial = pendingInitialPage
    val initialPoint = pendingInitialPoint
    if (initial != null && initialPoint != null && initialPoint.page in 0 until newLayout.pageCount) {
      pendingInitialPage = null
      pendingInitialPoint = null
      shownPage = initialPoint.page
      readingPage = initialPoint.page
      scale = scale.coerceIn(minScale, maxScale)
      // Clamped by clampAndRefresh below.
      offsetX = newLayout.contentX(initialPoint) * scale
      offsetY = newLayout.contentY(initialPoint) * scale - clearTop
    } else if (initial != null) {
      pendingInitialPage = null
      pendingInitialPoint = null
      shownPage = initial.coerceIn(0, newLayout.pageCount - 1)
      readingPage = shownPage
      scale = scale.coerceIn(minScale, maxScale)
      setMainOffsetRaw(clampMain(newLayout.slotStart(initial.coerceIn(0, newLayout.pageCount - 1)) * scale - clearTop))
      // Content wider than the view (pages of different widths) starts centred.
      val crossContent = (if (isHorizontal) newLayout.contentHeight else newLayout.contentWidth) * scale
      val crossViewport = (if (isHorizontal) height else width).toFloat()
      val crossOffset = max(0f, (crossContent - crossViewport) / 2f)
      if (isHorizontal) offsetY = crossOffset else offsetX = crossOffset
    } else if (anchorPage >= 0) {
      val slotLength = newLayout.slotEnd(anchorPage) - newLayout.slotStart(anchorPage)
      setMainOffsetRaw(clampMain((newLayout.slotStart(anchorPage) + anchorFraction * slotLength) * scale - clearTop))
    }
    clampAndRefresh()
  }

  private val isHorizontal: Boolean get() = axis == PdfDocumentLayout.Axis.HORIZONTAL

  /** Prefetch direction for a main-axis offset change; RTL runs against the offset. */
  private fun directionForOffsetChange(delta: Float): PrefetchPlanner.Direction {
    val forward = (delta > 0) != (layout?.isReversed == true)
    return if (forward) PrefetchPlanner.Direction.FORWARD else PrefetchPlanner.Direction.BACKWARD
  }

  /** Whether page geometry depends on the view height, not only its width. */
  private val layoutDependsOnHeight: Boolean
    get() = isHorizontal || isPaged || fit != PdfDocumentLayout.Fit.WIDTH

  /** Scroll offset along the main axis, in zoomed pixels. */
  private val mainOffset: Float get() = if (isHorizontal) offsetX else offsetY

  private val mainViewportLength: Float get() = (if (isHorizontal) width else height).toFloat()

  /** `contentInset` applies to vertical continuous layouts only. */
  private val hasClearance: Boolean get() = !isHorizontal && !isPaged && !isSinglePage

  /** Space at the top pages scroll under, in view pixels (not zoomed). */
  private val clearTop: Float get() = if (hasClearance) contentInsetTop else 0f

  private val clearBottom: Float get() = if (hasClearance) contentInsetBottom else 0f

  /** Main-axis start of the area between the clearances, in zoomed content pixels. */
  private val areaStart: Float get() = mainOffset + clearTop

  private val areaLength: Float get() = max(1f, mainViewportLength - clearTop - clearBottom)

  /** The vertical centre of the area between the clearances, in view pixels. */
  private val areaCenterY: Float get() = clearTop + (height - clearTop - clearBottom) / 2f

  private val isZoomedIn: Boolean get() = FitZoom.isZoomedIn(scale, minScale, maxScale)

  private val minimumPagingFlingVelocity: Float = ViewConfiguration.get(context).scaledMinimumFlingVelocity * 4f

  private fun scrollBounds(): RectF {
    val layout = layout ?: return RectF()
    val contentWidth = layout.contentWidth * scale
    val contentHeight = layout.contentHeight * scale
    // Content smaller than the view is centred, except a short vertical
    // document, which starts at the top.
    val minX = if (contentWidth < width) -(width - contentWidth) / 2f else 0f
    val maxX = if (contentWidth < width) minX else contentWidth - width
    // A vertical document may scroll its clearances' height past each end.
    val minY = if (contentHeight < height && isHorizontal) -(height - contentHeight) / 2f else -clearTop
    val maxY = if (contentHeight + clearTop + clearBottom < height) minY else contentHeight - height + clearBottom
    if (isSinglePage && shownPage < layout.pageCount) {
      // Vertical, paged layout: scrolling is confined to the shown page's slot.
      val start = layout.slotStart(shownPage) * scale
      val end = max(start, layout.slotEnd(shownPage) * scale - height)
      return RectF(minX, start, maxX, end)
    }
    return RectF(minX, minY, maxX, maxY)
  }

  private fun clampMain(position: Float): Float {
    val bounds = scrollBounds()
    return if (isHorizontal) position.coerceIn(bounds.left, bounds.right) else position.coerceIn(bounds.top, bounds.bottom)
  }

  private fun setMainOffset(position: Float) {
    if (isHorizontal) setOffsets(position, offsetY) else setOffsets(offsetX, position)
  }

  /** Sets the main offset without the viewport-change side effects (layout rebuild). */
  private fun setMainOffsetRaw(position: Float) {
    if (isHorizontal) offsetX = position else offsetY = position
  }

  private fun scrollByContent(dx: Float, dy: Float) {
    val mainDelta = if (isHorizontal) dx else dy
    if (mainDelta != 0f) {
      direction = directionForOffsetChange(mainDelta)
    }
    setOffsets(offsetX + dx, offsetY + dy)
  }

  private fun setOffsets(x: Float, y: Float, showsScrollBars: Boolean = true) {
    val bounds = scrollBounds()
    offsetX = x.coerceIn(bounds.left, bounds.right)
    offsetY = y.coerceIn(bounds.top, bounds.bottom)
    onViewportChanged()
    if (showsScrollBars) awakenScrollBars()
    motion.viewportChanged()
  }

  private fun clampAndRefresh() = setOffsets(offsetX, offsetY)

  /** Zooms to [target] keeping the content under ([focusX], [focusY]) fixed. */
  private fun zoomAround(target: Float, focusX: Float, focusY: Float) {
    val newScale = target.coerceIn(minScale, maxScale)
    if (layout == null) {
      scale = newScale
      return
    }
    val contentX = (offsetX + focusX) / scale
    val contentY = (offsetY + focusY) / scale
    scale = newScale
    setOffsets(contentX * newScale - focusX, contentY * newScale - focusY)
  }

  private fun animateZoom(target: Float, focusX: Float, focusY: Float) {
    motion.beforeZoom()
    val clamped = target.coerceIn(minScale, maxScale)
    motion.zoomStarted()
    zoomAnimator = ValueAnimator.ofFloat(scale, clamped).apply {
      duration = 250
      interpolator = DecelerateInterpolator()
      addUpdateListener { zoomAround(it.animatedValue as Float, focusX, focusY) }
      addListener(object : android.animation.AnimatorListenerAdapter() {
        override fun onAnimationEnd(animation: android.animation.Animator) {
          if (zoomAnimator === animation) zoomAnimator = null
          motion.zoomEnded()
        }
      })
      start()
    }
  }

  private fun canAutoScroll(): Boolean {
    val layout = layout ?: return false
    if (!(autoScrollSpeed > 0) || isPaged || !isShownToReader || !isOnScreen || isFillingForm || textSelection.selection != null) return false
    val bounds = scrollBounds()
    return when {
      layout.isReversed -> offsetX > bounds.left
      isHorizontal -> offsetX < bounds.right
      else -> offsetY < bounds.bottom
    }
  }

  /** The settle starts it. */
  private fun resumeAutoScroll() {
    if (autoScrollSpeed > 0) motion.viewportChanged()
  }

  /** Reports where the reader is at once: JS may not run by the time the viewport settles. */
  private fun pauseAutoScroll() {
    if (!motion.isAutoScrolling) return
    motion.end(atTarget = false)
    reportViewport()
  }

  private fun startAutoScroll() {
    motion.autoScrollStarted()
    autoScroller.start()
    autoScrollTiles = null
    postAutoScrollFrame()
  }

  private fun postAutoScrollFrame() {
    val choreographer = Choreographer.getInstance()
    choreographer.removeFrameCallback(autoScrollFrame)
    choreographer.postFrameCallback(autoScrollFrame)
  }

  private fun stepAutoScroll(frameNanos: Long) {
    if (!motion.isAutoScrolling) return
    if (!canAutoScroll()) {
      motion.end(atTarget = false)
      return
    }
    val zoom = if (autoScrollScalesWithZoom) scale else 1f
    val pixels = autoScroller.pixelsDue(frameNanos, autoScrollSpeed * resources.displayMetrics.density * zoom)
    if (pixels > 0) {
      val before = mainOffset
      val position = if (layout?.isReversed == true) before - pixels else before + pixels
      direction = PrefetchPlanner.Direction.FORWARD
      if (isHorizontal) setOffsets(position, offsetY, showsScrollBars = false) else setOffsets(offsetX, position, showsScrollBars = false)
      autoScroller.moved(abs(mainOffset - before).toDouble())
    }
    postAutoScrollFrame()
  }

  /**
   * Where the rectangle [x], [y], [width] × [height] — PDF points from the
   * top-left corner of [page], as [Listener.onPageTapped] reports them — is
   * on screen now, in this view's pixels, into [out]. False when the page is
   * not on screen.
   */
  fun pageRectInView(page: Int, x: Float, y: Float, width: Float, height: Float, out: RectF): Boolean {
    val layout = layout ?: return false
    if (page !in visiblePages()) return false
    val pixels = layout.pointsToPixels(page) * scale
    val left = layout.pageLeft(page) * scale - offsetX + x * pixels
    val top = layout.pageTop(page) * scale - offsetY + y * pixels
    out.set(left, top, left + width * pixels, top + height * pixels)
    return true
  }

  private fun visiblePages(): IntRange {
    val layout = layout ?: return IntRange.EMPTY
    if (width <= 0 || height <= 0) return IntRange.EMPTY
    if (isSinglePage) return if (shownPage < layout.pageCount) shownPage..shownPage else IntRange.EMPTY
    return layout.visibleRange(mainOffset / scale, (mainOffset + mainViewportLength) / scale)
  }

  // endregion

  // region Viewport → rendering

  private fun onViewportChanged() {
    val layout = layout ?: return
    val visible = visiblePages()
    if (visible != previousVisible) {
      for (page in visible) {
        if (page in previousVisible) continue
        if (cache.contains(page)) statHits++ else statMisses++
      }
      previousVisible = visible
      if (isAccessibilityActive) accessibilityHelper.invalidateRoot()
    }
    val bounds = scrollBounds()
    val mainStart = if (isHorizontal) bounds.left else bounds.top
    val mainEnd = if (isHorizontal) bounds.right else bounds.bottom
    // Scrolled to the far end: the last page, even when it is too short to
    // reach the viewport centre. In RTL the last page is at the start.
    val lastPageEdgeReached = if (layout.isReversed) {
      mainOffset <= mainStart + 1f && mainEnd > mainStart
    } else {
      mainOffset >= mainEnd - 1f && mainOffset > mainStart
    }
    val page = when {
      isSinglePage -> shownPage
      lastPageEdgeReached -> layout.pageCount - 1
      else -> layout.pageAt((areaStart + areaLength / 2f) / scale)
    }
    val keepsReadingPage = layout.spread != PdfDocumentLayout.Spread.NONE &&
      readingPage in layout.visibleRange(areaStart / scale, (areaStart + areaLength) / scale)
    if (page >= 0 && !keepsReadingPage) readingPage = page
    if (page >= 0 && page != currentPage) {
      currentPage = page
      listener?.onPageChanged(page, layout.pageCount)
      if (motion.isAutoScrolling) reportViewport()
      // Read by TalkBack for the focused document, like a list's position.
      ViewCompat.setStateDescription(this, accessibilityPageLabel(page))
    }
    textSelection.onViewportMoved()
    requestRenders()
    invalidate()
    onPagesMoved?.invoke()
  }

  /** The viewport stopped moving: render zoom tiles for what is on screen. */
  private fun onSettled() {
    if (motion.isMoving) return
    if (relayoutPending) {
      relayoutPending = false
      rebuildLayout()
    }
    // Paged mode: after zooming back out, settle on a page again.
    if (isPaged && !isZoomedIn && settleOnPage()) return
    if (layout != null && abs(scale - lastReportedScale) > SCALE_EPSILON) {
      lastReportedScale = scale
      listener?.onScaleSettled(scale)
    }
    reportViewport()
    val tileViewport = TileViewport(offsetX, offsetY, scale, width, height)
    if (tileViewport != settledTileViewport) {
      settledTileViewport = tileViewport
      tileGeneration++
    }
    releaseOffscreenTiles()
    requestRenders(force = true)
    textSelection.onViewportSettled()
    if (!canAutoScroll()) return
    // The page must not move away under a tap that is not confirmed yet.
    val tapWait = doubleTapDeadlineMs - SystemClock.uptimeMillis()
    if (tapWait > 0) postDelayed(settleRunnable, tapWait) else startAutoScroll()
  }

  private fun reportViewport() {
    val viewport = currentViewport() ?: return
    val last = lastReportedViewport
    if (last != null && last.isCloseTo(viewport)) return
    lastReportedViewport = viewport
    listener?.onViewportChanged(viewport)
  }

  /** Null until a document is laid out. */
  fun currentViewport(): DocumentViewport? {
    val layout = layout ?: return null
    if (width <= 0 || height <= 0) return null
    val anchor = layout.pagePointNear(offsetX / scale, (offsetY + clearTop) / scale) ?: return null
    val visible = visiblePages()
    if (visible.isEmpty()) return null
    val isAtEnd = if (isSinglePage) {
      shownPage == layout.pageCount - 1
    } else {
      layout.isEndVisible(areaStart / scale, (areaStart + areaLength) / scale)
    }
    return DocumentViewport(anchor, scale, visible, isAtEnd)
  }

  private fun requestRenders(force: Boolean = false) {
    val session = session ?: return
    val layout = layout ?: return
    // Nothing renders while the app's UI is hidden; onWindowVisibilityChanged resumes.
    if (!isAttachedToWindow || windowVisibility != VISIBLE || width <= 0 || height <= 0) return
    updateOnScreen()
    if (!isOnScreen) return
    val visible = visiblePages()
    val center = layout.pageAt((areaStart + areaLength / 2f) / scale)
    // A single page never shows its neighbours; don't spend memory on them.
    val planned = if (isSinglePage) visible.toList() else PrefetchPlanner.plan(visible, center, layout.pageCount, direction)

    val bases = planned.filter(renderFailures::allowsBase).map { baseRequest(layout, it) }
    val argbBytes = bases.map { it.bitmapWidth.toLong() * it.bitmapHeight * ARGB_BYTES_PER_PIXEL }
    val plannedPages = bases.map { it.page }
    plannedGrey = plannedPages.all(pageFormats::isGrey)
    val pageBytes = if (BITMAPS_ON_JAVA_HEAP) pageFormats.cacheBytes(plannedPages, argbBytes) else argbBytes
    val constrained = SystemClock.uptimeMillis() < constrainedUntilMs
    val budget = cacheBudget()
    val fit = PrefetchPlanner.fitToBudget(
      pageBytes = pageBytes,
      minKeep = bases.count { it.page in visible },
      baseBudget = if (constrained) 0L else budget.baseBytes,
      maxBudget = if (constrained) 0L else budget.maxBytes,
    )
    if (fit.budgetBytes != cache.budgetBytes) {
      cache.updateBudget(fit.budgetBytes, visible.toSet())
      lowResCopies.setCap(MemoryBudgets.lowResCopies(fit.budgetBytes, BITMAPS_ON_JAVA_HEAP))
      updateCacheStats()
    }
    plannedBaseBytes = argbBytes.take(fit.keep).maxOrNull() ?: 0L
    plannedTilesAtFit = bases.take(fit.keep).any {
      baseRequest(layout, it.page, scale = 1f).bitmapWidth * TILE_THRESHOLD < layout.pageWidth(it.page)
    }
    val poolBudget = if (constrained) 0L else poolBudget()
    if (poolBudget != bitmapPool.budgetBytes) bitmapPool.setMaxBytes(poolBudget)

    val requests = ArrayList<DocumentWork>(fit.keep + visible.count() * 2)
    val settled = !motion.isMoving
    for (index in 0 until fit.keep) {
      val base = bases[index]
      val page = base.page
      val cached = cache.get(page)
      // Height follows the page's real aspect ratio (decided on the render
      // thread), so only the width identifies a stale resolution.
      if (cached == null || cached.width != base.bitmapWidth || page in stalePages) {
        requests += base
      }
    }
    if (settled) {
      // Tiles go after visible base pages but before prefetch.
      val viewport = tileViewport()
      val tileRequests = visible.mapNotNull { page -> tileRequest(layout, page, viewport) }
      val insertAt = requests.indexOfFirst { (it as? RenderRequest)?.page !in visible }.let { if (it < 0) requests.size else it }
      requests.addAll(insertAt, tileRequests)
    }
    if (isScreenReaderActive) {
      // Visible pages' text for screen readers, after their pixels but
      // before prefetch; dropped with the rest when they scroll away.
      val textQueries = visible.filter { it !in pageTexts }.map { PageTextQuery(it) }
      val insertAt = requests.indexOfFirst { (it as? RenderRequest)?.page !in visible }.let { if (it < 0) requests.size else it }
      requests.addAll(insertAt, textQueries)
    } else if (pagesAwaitingText.isNotEmpty()) {
      requests += visible.filter { it in pagesAwaitingText && it !in pageTexts }.map { PageTextQuery(it) }
    }
    if (!force && requests == lastSubmitted) return
    lastSubmitted = requests
    session.submit(requests)
    renderFailures.onSubmitted(requests)
  }

  private fun baseRequest(layout: PdfDocumentLayout, page: Int, scale: Float = this.scale): RenderRequest.Base {
    val size = BaseResolution.size(layout.pageWidth(page), layout.pageHeight(page), width, height, scale)
    return RenderRequest.Base(page, size.width, size.height, size.maxPixels)
  }

  private fun tileViewport(): TileViewport {
    val current = TileViewport(offsetX, offsetY, scale, width, height)
    if (!motion.isAutoScrolling) return current
    val isReversed = layout?.isReversed == true
    val last = autoScrollTiles
    if (last != null) {
      val reached = if (isHorizontal) last.offsetX else last.offsetY
      if (if (isReversed) mainOffset > reached else mainOffset < reached) return last
    }
    releaseOffscreenTiles()
    val step = mainViewportLength * AUTO_SCROLL_TILE_STEP
    val ahead = clampMain(if (isReversed) mainOffset - step else mainOffset + step)
    return (if (isHorizontal) current.copy(offsetX = ahead) else current.copy(offsetY = ahead)).also { autoScrollTiles = it }
  }

  private fun tileRequest(layout: PdfDocumentLayout, page: Int, viewport: TileViewport): RenderRequest.Tile? {
    if (!renderFailures.allowsTile(page)) return null
    val plan = TilePlanner.plan(layout, page, cache.get(page)?.width, viewport, tileGeneration, tiles[page]?.request, TILE_THRESHOLD)
    return when (plan) {
      TilePlanner.Plan.None -> null
      TilePlanner.Plan.Drop -> {
        releaseTiles(page)
        null
      }
      is TilePlanner.Plan.Render -> plan.request
    }
  }

  // endregion

  // region Memory management

  /**
   * Not while the window is hidden: that keeps the visible pages
   * ([releaseWhileHidden]), and the parents' visibility changes on the way
   * out and back.
   */
  private fun updateOnScreen() {
    if (!isAttachedToWindow || windowVisibility != VISIBLE) return
    val onScreen = width > 0 && height > 0 && isShown && hasVisibleArea()
    if (onScreen == isOnScreen) return
    isOnScreen = onScreen
    shownViewers.update(this, onScreen)
    if (onScreen) {
      bitmapPool.setMaxBytes(poolBudget())
      requestRenders(force = true)
      // Resumes auto-scroll too.
      motion.viewportChanged()
    } else {
      releaseWhileNotShown()
    }
  }

  /**
   * Whether any of the view shows. `getGlobalVisibleRect` clips only to
   * parents whose own parent has `clipChildren`, which React Native turns
   * off (it clips while drawing), so ancestors that clip are added here.
   */
  private fun hasVisibleArea(): Boolean {
    if (!getGlobalVisibleRect(visibleArea)) return false
    var ancestor = parent
    while (ancestor is View) {
      if (clipsContent(ancestor) && !(ancestor.getGlobalVisibleRect(ancestorArea) && visibleArea.intersect(ancestorArea))) return false
      ancestor = ancestor.parent
    }
    return true
  }

  private fun clipsContent(ancestor: View): Boolean =
    if (ancestor is ReactOverflowView) {
      ancestor.overflow == "hidden" || ancestor.overflow == "scroll"
    } else {
      ancestor.canScrollVertically(1) || ancestor.canScrollVertically(-1) ||
        ancestor.canScrollHorizontally(1) || ancestor.canScrollHorizontally(-1)
    }

  /**
   * Nothing renders, and only low-resolution copies of the visible pages
   * stay, to show in place of blank ones until they render again.
   */
  private fun releaseWhileNotShown() {
    placeholderStats.onHidden(SystemClock.uptimeMillis())
    session?.submit(emptyList())
    lastSubmitted = emptyList()
    // Pool budget 0 first, so the evicted bitmaps are freed, not pooled.
    bitmapPool.clear()
    val visible = visiblePages().toSet()
    withoutLowResCopies { cache.trimTo(0, visible) }
    lowResCopies.removeIf { it !in visible }
    cache.clear()
    clearTiles()
    updateCacheStats()
    // A view out of sight in a pager is still drawn: its last frame would
    // keep the pixels of the bitmaps just recycled.
    invalidate()
  }

  /** Another viewer came on screen or left it: this one's share changed. */
  private fun onShareChanged() = requestRenders()

  private fun trimToVisible() {
    constrainedUntilMs = SystemClock.uptimeMillis() + MEMORY_PRESSURE_BACKOFF_MS
    passedTiles.values.forEach { releaseAfterFrame(it.bitmap) }
    passedTiles.clear()
    releaseOffscreen()
  }

  /** No backoff: nothing scrolls until the UI shows again ([onWindowVisibilityChanged]). */
  private fun releaseWhileHidden() {
    session?.submit(emptyList())
    lastSubmitted = emptyList()
    releaseOffscreen()
  }

  private fun releaseOffscreen() {
    val visible = visiblePages().toSet()
    withoutLowResCopies { cache.trimTo(0, visible) }
    lowResCopies.clear()
    bitmapPool.clear()
    updateCacheStats()
  }

  private fun releaseOffscreenTiles() {
    val visible = visiblePages()
    (tiles.keys + passedTiles.keys).filter { it !in visible }.forEach(::releaseTiles)
  }

  private fun releaseTiles(page: Int) {
    tiles.remove(page)?.let { releaseAfterFrame(it.bitmap) }
    passedTiles.remove(page)?.let { releaseAfterFrame(it.bitmap) }
  }

  private fun clearTiles() {
    (tiles.keys + passedTiles.keys).forEach(::releaseTiles)
    autoScrollTiles = null
    tileGeneration++
  }

  /**
   * Returns [bitmap] to the pool once the frame that may still reference it
   * has been drawn, so the renderer never overwrites pixels on screen.
   */
  private fun releaseAfterFrame(bitmap: Bitmap) {
    if (isAttachedToWindow) {
      postOnAnimation { bitmapPool.release(bitmap) }
    } else {
      // Not attached: no frame can reference it, and a posted runnable would
      // wait for the next attach.
      bitmapPool.release(bitmap)
    }
  }

  private inline fun withoutLowResCopies(evict: () -> Unit) {
    keepsLowResCopies = false
    try {
      evict()
    } finally {
      keepsLowResCopies = true
    }
  }

  private fun keepLowResCopy(page: Int, bitmap: Bitmap) {
    // Replaced by its new bitmap, or showing a form value that has changed.
    if (!keepsLowResCopies || page == storingPage || page in stalePages) return
    if (lowResCopies.capBytes == 0L || SystemClock.uptimeMillis() < constrainedUntilMs) return
    if (bitmap.width < LOW_RES_DIVISOR || bitmap.height < LOW_RES_DIVISOR) return
    Trace.beginSection("BetterPdf#lowResCopy")
    val copy = try {
      // Keeps the config: a grey page's copy is coverage too.
      Bitmap.createScaledBitmap(bitmap, bitmap.width / LOW_RES_DIVISOR, bitmap.height / LOW_RES_DIVISOR, true)
    } catch (_: OutOfMemoryError) {
      return
    } finally {
      Trace.endSection()
    }
    lowResCopies.put(page, copy)
  }

  /** Like [releaseAfterFrame], for bitmaps that are not the pool's size. */
  private fun recycleAfterFrame(bitmap: Bitmap) {
    if (isAttachedToWindow) postOnAnimation(bitmap::recycle) else bitmap.recycle()
  }

  private fun paintFor(bitmap: Bitmap): Paint = if (bitmap.isCoverage) coveragePaint else bitmapPaint

  /** The viewers on screen, this one included once it is: they share the budgets below. */
  private val sharingViewers: Int get() = shownViewers.count.coerceAtLeast(1)

  private fun poolBudget(): Long = javaHeapCaps()?.poolBytes ?: unboundedPoolBudget()

  private fun unboundedPoolBudget(): Long =
    MemoryBudgets.pool(width, height, plannedBaseBytes, plannedTilesAtFit, plannedGrey, sharingViewers)

  /** Null from API 26, where bitmap pixels are native. */
  private fun javaHeapCaps(): MemoryBudgets.HeapCaps? =
    if (BITMAPS_ON_JAVA_HEAP) {
      MemoryBudgets.javaHeapCaps(Runtime.getRuntime().maxMemory(), viewportBytes(), unboundedPoolBudget(), plannedGrey, sharingViewers)
    } else {
      null
    }

  private fun cacheBudget(): MemoryBudgets.CacheBudget = MemoryBudgets.cache(
    maxHeapBytes = Runtime.getRuntime().maxMemory(),
    viewportBytes = viewportBytes(),
    viewers = sharingViewers,
    pageBytes = plannedBaseBytes,
    heapCacheCapBytes = javaHeapCaps()?.cacheBytes,
    greyOnJavaHeap = BITMAPS_ON_JAVA_HEAP && plannedGrey,
  )

  private fun viewportBytes(): Long = max(1, width).toLong() * max(1, height) * ARGB_BYTES_PER_PIXEL

  private fun updateCacheStats() {
    statResidentPages = cache.count
    statCacheBytes = cache.values.sumOf { it.allocationByteCount.toLong() }
  }

  // endregion

  private companion object {
    /**
     * Inversion, then a 180° hue rotation (the luminance-preserving matrix
     * of CSS `hue-rotate`): white paper turns black, black text white, and
     * a red heading light red rather than cyan.
     */
    val DARK_PAGES = ColorMatrixColorFilter(darkPages())

    /**
     * Coverage back to its greys (255 − alpha) in one draw; paper and then
     * coverage would blend twice at an anti-aliased clip's edge.
     */
    val COVERAGE = ColorMatrixColorFilter(coverageToGrey())
    val DARK_COVERAGE = ColorMatrixColorFilter(coverageToGrey().apply { postConcat(darkPages()) })

    private fun darkPages() = ColorMatrix(
      floatArrayOf(
        -1f, 0f, 0f, 0f, 255f,
        0f, -1f, 0f, 0f, 255f,
        0f, 0f, -1f, 0f, 255f,
        0f, 0f, 0f, 1f, 0f,
      ),
    ).apply {
      postConcat(
        ColorMatrix(
          floatArrayOf(
            -0.574f, 1.43f, 0.144f, 0f, 0f,
            0.426f, 0.43f, 0.144f, 0f, 0f,
            0.426f, 1.43f, -0.856f, 0f, 0f,
            0f, 0f, 0f, 1f, 0f,
          ),
        ),
      )
    }

    private fun coverageToGrey() = ColorMatrix(
      floatArrayOf(
        0f, 0f, 0f, -1f, 255f,
        0f, 0f, 0f, -1f, 255f,
        0f, 0f, 0f, -1f, 255f,
        0f, 0f, 0f, 0f, 255f,
      ),
    )

    /** Translucent yellow and orange, readable over black text on white. */
    const val SEARCH_MATCH_COLOR = 0x66FFD600
    const val SEARCH_CURRENT_COLOR = 0x99FF8C00.toInt()
    /** A revealed match lands this far down (along) the view. */
    const val SEARCH_REVEAL_FRACTION = 0.3f
    const val DEFAULT_PAGE_ACCESSIBILITY_LABEL = "Page {page} of {pageCount}"
    const val MAX_PAGE_TEXTS = 32
    const val ACCESSIBILITY_SCROLL_FRACTION = 0.9f
    const val SETTLE_DELAY_MS = 80L
    /** Of the view's length: how far auto-scroll goes between zoom tiles. */
    const val AUTO_SCROLL_TILE_STEP = 0.25f

    /** Zoom changes below this (0.1%) are not reported. */
    const val SCALE_EPSILON = 0.001f
    const val PAGE_SNAP_DURATION_MS = 250
    /** How long to keep only visible pages after a memory-pressure signal. */
    const val MEMORY_PRESSURE_BACKOFF_MS = 30_000L
    const val OUT_OF_MEMORY_RETRY_DELAY_MS = 250L
    /** Render zoom tiles once the screen shows 15% more pixels than the base layer has. */
    const val TILE_THRESHOLD = 1.15f
    const val ARGB_BYTES_PER_PIXEL = 4
    const val LOW_RES_DIVISOR = 4

    val BITMAPS_ON_JAVA_HEAP = Build.VERSION.SDK_INT < Build.VERSION_CODES.O

    val shownViewers = ShownViewers<PdfDocumentView> { it.onShareChanged() }
  }
}

private val Bitmap.isCoverage: Boolean get() = config == Bitmap.Config.ALPHA_8
