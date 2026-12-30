import NitroModules
import PDFKit
import UIKit

/// iOS implementation of `BetterPdfView`.
///
/// PDFKit's `PDFView` owns scrolling, zooming, page virtualization and tiled
/// background rendering. This class owns everything around it: loading
/// (including remote download), scale mapping, initial page, events, and
/// resource lifecycle.
///
/// Threading: props, `afterUpdate` and `onDropView` arrive on the main thread.
/// Methods called through `hybridRef` arrive on the JS thread and hop to main.
final class HybridBetterPdfView: HybridBetterPdfViewSpec {
  private let container = PdfContainerView()
  private let pageOverlays = PageOverlays()
  private lazy var formInteraction = container.pdfView.map(FormInteraction.init(pdfView:))
  private lazy var searchController = PdfSearchController(pdfView: container.pdfView) { [weak self] event in
    self?.onSearchChange?(event)
  }
  var view: UIView { container }
  private var pdfView: PDFView? { container.pdfView }

  // MARK: Props

  var sources: [NativePdfSource]? {
    didSet { if sources.needsLoad(after: oldValue, lastLoadFailed: lastLoadFailed) { needsReload = true } }
  }
  var initialPosition: PdfInitialPosition?
  var minScale: Double? {
    didSet { needsScaleUpdate = true }
  }
  var maxScale: Double? {
    didSet { needsScaleUpdate = true }
  }
  var pageSpacing: Double? {
    didSet {
      applyPageSpacing()
      // The page view controller takes its spacing only when it is set up.
      if isPagedLayout && Self.resolvedSpacing(oldValue) != resolvedPageSpacing { needsLayoutModeUpdate = true }
    }
  }
  var horizontal: Bool? {
    didSet { if horizontal != oldValue { needsLayoutModeUpdate = true } }
  }
  var enablePaging: Bool? {
    didSet { if enablePaging != oldValue { needsLayoutModeUpdate = true } }
  }
  var enableRTL: Bool? {
    didSet { if enableRTL != oldValue { needsLayoutModeUpdate = true } }
  }
  var singlePage: Bool? {
    didSet { if singlePage != oldValue { needsLayoutModeUpdate = true } }
  }
  var fitPolicy: PdfFitPolicy? {
    didSet { if fitPolicy != oldValue { needsLayoutModeUpdate = true } }
  }
  var spreadMode: PdfSpreadMode? {
    didSet { if spreadMode != oldValue { needsLayoutModeUpdate = true } }
  }
  var colorScheme: PdfColorScheme? {
    didSet { if colorScheme != oldValue { applyColorScheme() } }
  }
  var contentInset: NativeContentInset? {
    didSet {
      guard contentInset?.top != oldValue?.top || contentInset?.bottom != oldValue?.bottom else { return }
      applyScrollInsets()
      // Fitting a page's height depends on the space between the insets.
      container.setNeedsLayout()
    }
  }
  var overlayLayerId: String? {
    didSet {
      pageOverlays.layerId = overlayLayerId
      layoutOverlaysSoon()
    }
  }
  var overlays: [PdfOverlayPlacement]? {
    didSet {
      pageOverlays.placements = overlays ?? []
      observeOverlayScrollViews()
      layoutOverlaysSoon()
    }
  }
  var enableDoubleTapZoom: Bool? {
    didSet { container.isDoubleTapZoomEnabled = enableDoubleTapZoom ?? true }
  }
  var pageAccessibilityLabel: String?
  var scrollEnabled: Bool? {
    didSet { configureScrollViews() }
  }
  var autoScrollSpeed: Double? {
    didSet { if (autoScrollSpeed ?? 0) > 0 { settle.noteMotion() } }
  }
  var autoScrollScalesWithZoom: Bool?
  var showsVerticalScrollIndicator: Bool? {
    didSet { configureScrollViews() }
  }
  var showsHorizontalScrollIndicator: Bool? {
    didSet { configureScrollViews() }
  }
  var enableTextSelection: Bool? {
    didSet { container.isTextSelectionEnabled = enableTextSelection ?? true }
  }
  var enableFormFilling: Bool? {
    didSet { applyFormFilling() }
  }
  var searchHighlightColor: Double? {
    didSet {
      guard let searchHighlightColor else { return }
      searchController.matchColor = UIColor(argb: searchHighlightColor)
    }
  }
  var searchCurrentHighlightColor: Double? {
    didSet {
      guard let searchCurrentHighlightColor else { return }
      searchController.currentColor = UIColor(argb: searchCurrentHighlightColor)
    }
  }
  var onLoadStart: (() -> Void)?
  var onLoad: ((PdfLoadEvent) -> Void)?
  var onLoadProgress: ((PdfLoadProgressEvent) -> Void)?
  var onError: ((PdfError) -> Void)?
  var onPageChange: ((PdfPageChangeEvent) -> Void)?
  var onLinkPress: ((PdfLinkPressEvent) -> Void)?
  var onPageTap: ((PdfPageTapEvent) -> Void)?
  var onScaleChange: ((PdfScaleChangeEvent) -> Void)?
  var onViewportChange: ((PdfViewportChangeEvent) -> Void)?
  var onSearchChange: ((PdfSearchChangeEvent) -> Void)?
  var onTextSelectionChange: ((PdfTextSelectionChangeEvent) -> Void)?
  var onFormChange: ((NativePdfFormChangeEvent) -> Void)?

  // MARK: State (main thread)

  private var needsReload = false
  private var lastLoadFailed = false
  private var loadingSources: [NativePdfSource]?
  private var isDropped = false
  private var needsScaleUpdate = false
  private var needsLayoutModeUpdate = false
  private var pageChangeObserver: NSObjectProtocol?
  private var loadTask: PdfLoadTask?
  /// The displayed document's sources; their downloaded copies are pinned
  /// until it is released.
  private var displayed: DisplayedDocument?
  private var pendingInitialPage: Int?
  /// With `pendingInitialPage`: the page point to put at the top-left corner.
  private var pendingInitialPoint: CGPoint?
  /// `initialScale`, applied with the document's first fit.
  private var pendingInitialScale: Double?
  /// Zoom asked for before the first layout, applied after the initial one.
  private var pendingZoom: Double?
  private var fitScale: CGFloat = 0
  /// Relative zoom last sent through `onScaleChange`; nil until the
  /// document's first fit, which is the baseline rather than a change.
  private var lastReportedScale: Double?
  private var scaleObserver: NSObjectProtocol?
  /// Scale and viewport events wait for the viewport to stop moving.
  private lazy var settle = SettleDebouncer(delay: Self.settleDelay) { [weak self] in
    self?.reportIfSettled()
  }
  /// Runs while the document scrolls by itself. The settle starts it, and
  /// anything else that moves the viewport ends it.
  private var autoScrollTicker: FrameTicker?
  private var autoScroller = AutoScroller()
  private var isAutoScrollWriting = false
  /// Nothing reports that the reader is done with a touch, a selection or a form field.
  private lazy var autoScrollRetry = SettleDebouncer(delay: Self.autoScrollRetryDelay) { [weak self] in
    self?.startAutoScroll()
  }
  private var backgroundObserver: NSObjectProtocol?
  /// UIKit sets an animation's end values at once: the scroll view does not say it is moving.
  private var runningAnimations = 0
  /// Last `onViewportChange` event; nil until the document's first.
  private var lastReportedViewport: PdfViewportChangeEvent?
  /// Paged layouts: the current page's 1.0, the scale PDFKit showed it at on
  /// arrival (see `relativeScale`); nil from a page change until read.
  private var pagedFitScale: CGFloat?
  private var lastReportedPage = -1
  /// The page a layout switch or resize keeps: the reported page, except
  /// that with facing pages a page the reader was on stays while it is on
  /// screen — spreads report the first page of the row under the centre,
  /// which on a tall view can be the row below the one navigated to.
  /// Switching to spreads and back returns to the reader's page.
  private var readingPage = -1
  /// While a layout mode switch or resize is applied: PDFKit passes through
  /// other pages (often page 1) on the way, which must not count as the
  /// reader's page or reach `onPageChange`.
  private var isRelayingOut = false
  /// The container size of the last layout; a change is a resize.
  private var lastLayoutSize: CGSize = .zero
  /// `getOutline()` result for the displayed files (main thread).
  private var outlineCache: (files: [SourceFile], values: [PdfOutlineEntry])?
  /// `getPageSizes()` result for the displayed files (main thread).
  private var pageSizesCache: (files: [SourceFile], values: [PdfPageSize])?
  /// The displayed document's form, read on first use, and the values
  /// changed in it (main thread).
  private var documentForm: DocumentForm?
  /// Reads separate instances of the displayed files (outline, page sizes).
  private static let readQueue = DispatchQueue(label: "com.betterpdf.read", qos: .userInitiated)
  /// Writes exports: seconds for long documents, so not on `readQueue`.
  private static let writeQueue = DispatchQueue(label: "com.betterpdf.write", qos: .userInitiated)
  /// Scroll-offset observation of PDFView's internal scroll view; drives
  /// `onPageChange` with the same rule as Android (see `reportCurrentPage`).
  private var offsetObservation: NSKeyValueObservation?
  /// Content-size observation of the same scroll view; keeps a short
  /// document at the top while it is zoomed (see `applyScrollInsets`).
  private var contentSizeObservation: NSKeyValueObservation?
  /// The other scroll views in the PDF view: in paged layouts every page of
  /// the page view controller zooms and pans in its own. Overlays follow
  /// them too; re-collected as pages show (the controller creates them).
  private var overlayScrollObservations: [NSKeyValueObservation] = []
  private weak var scrollView: UIScrollView?

  /// Read from the JS thread by `getStats()`.
  private let statsLock = NSLock()
  private var statsPageCount = 0

  override init() {
    super.init()
    applyPageSpacing()
    container.onLayout = { [weak self] in self?.layoutDidChange() }
    // A layout pass, so a moved overlay is back before the next frame shows.
    pageOverlays.overlayLeftWindow = { [weak container] in container?.setNeedsLayout() }
    container.onLeaveWindow = { [weak self] in self?.pauseAutoScroll() }
    backgroundObserver = NotificationCenter.default.addObserver(
      forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: .main
    ) { [weak self] _ in
      self?.pauseAutoScroll()
    }
    container.linkPressed = { [weak self] url in
      self?.onLinkPress?(PdfLinkPressEvent(url: url.absoluteString))
    }
    container.pageTapped = { [weak self] page, point in
      self?.reportPageTap(page: page, point: point)
    }
    container.selectionSettled = { [weak self] text in
      self?.onTextSelectionChange?(PdfTextSelectionChangeEvent(text: text))
    }
    _ = formInteraction
    searchController.clearance = { [weak self] in self?.clearance ?? (0, 0) }
    // Posted for every frame of a pinch; reported once the zoom settles.
    scaleObserver = NotificationCenter.default.addObserver(
      forName: .PDFViewScaleChanged, object: container.pdfView, queue: .main
    ) { [weak self] _ in
      self?.layoutOverlays()
      self?.settle.noteMotion()
    }
  }

  func afterUpdate() {
    // Reloading first leaves no document to relayout, so the outgoing one
    // reports no page; present() applies the new layout to the incoming one.
    if needsReload {
      needsReload = false
      load()
    }
    if needsLayoutModeUpdate {
      needsLayoutModeUpdate = false
      applyLayoutMode()
    }
    if needsScaleUpdate {
      needsScaleUpdate = false
      applyScaleLimits(preservingRelativeScale: true)
    }
  }

  func onDropView() {
    isDropped = true
    releaseCallbacks()
    searchController.clear()
    documentForm = nil
    offsetObservation = nil
    contentSizeObservation = nil
    overlayScrollObservations = []
    // They can outlive this view: it goes when the source becomes null.
    pageOverlays.release()
    if let scaleObserver { NotificationCenter.default.removeObserver(scaleObserver) }
    scaleObserver = nil
    if let backgroundObserver { NotificationCenter.default.removeObserver(backgroundObserver) }
    backgroundObserver = nil
    autoScrollTicker = nil
    autoScrollRetry.cancel()
    settle.cancel()
    if let pageChangeObserver { NotificationCenter.default.removeObserver(pageChangeObserver) }
    pageChangeObserver = nil
    loadTask?.cancel()
    loadTask = nil
    // Release PDFKit's page views, tiles and the document now rather than
    // whenever JS garbage-collects its reference to this hybrid object.
    container.releasePdfView()
    releaseDisplayed()
    scrollView = nil
    setStatsPageCount(0)
  }

  /// The callbacks hold JS functions, which hold the JS wrapper's state and
  /// with it this hybrid object (`hybridRef`): a cycle through a JS GC root
  /// that kept every closed viewer alive (measured, see
  /// docs/performance/results.md). Also, no events into JS for a dropped view.
  private func releaseCallbacks() {
    onLoadStart = nil
    onLoad = nil
    onLoadProgress = nil
    onError = nil
    onPageChange = nil
    onLinkPress = nil
    onPageTap = nil
    onScaleChange = nil
    onViewportChange = nil
    onSearchChange = nil
    onTextSelectionChange = nil
    onFormChange = nil
  }

  // MARK: Methods (JS thread)

  func goToPage(page: Double, animated: Bool) throws {
    guard let index = page.pageIndex else { return }
    DispatchQueue.main.async { [weak self] in
      guard let self else { return }
      // Not laid out yet: the first layout goes there, as on Android.
      if self.fitScale == 0, let count = self.pdfView?.document?.pageCount, count > 0 {
        self.pendingInitialPage = min(max(index, 0), count - 1)
        self.pendingInitialPoint = nil
        return
      }
      self.keepReadingPage(index)
      self.scrollToPage(index, animated: animated)
    }
  }

  /// Navigation names the reader's page, also within a spread whose first
  /// page is reported (see `readingPage`).
  private func keepReadingPage(_ index: Int) {
    guard let count = pdfView?.document?.pageCount, count > 0 else { return }
    readingPage = min(max(index, 0), count - 1)
  }

  func goToViewport(viewport: PdfViewport) throws {
    guard let index = viewport.page.pageIndex,
          [viewport.x, viewport.y, viewport.scale].allSatisfy(\.isFinite), viewport.scale > 0 else { return }
    let point = CGPoint(x: viewport.x, y: viewport.y)
    DispatchQueue.main.async { [weak self] in
      guard let self else { return }
      if self.fitScale == 0, let count = self.pdfView?.document?.pageCount, count > 0 {
        let page = min(max(index, 0), count - 1)
        self.pendingInitialPage = page
        self.pendingInitialPoint = page == index ? point : nil
        self.pendingZoom = viewport.scale
        return
      }
      self.applyViewport(page: index, point: point, scale: viewport.scale)
    }
  }

  func getViewport() throws -> Promise<PdfViewportChangeEvent> {
    let promise = Promise<PdfViewportChangeEvent>()
    DispatchQueue.main.async { [weak self] in
      // Without `scaleReference`, which moves the zoom limits: a page that
      // is still turning in a paged layout shows at its fit.
      guard let self, self.displayed != nil, self.fitScale > 0, let pdfView = self.pdfView,
            let viewport = self.currentViewport(
              scale: self.isPagedLayout
                ? self.pagedFitScale.map { Double(pdfView.scaleFactor / $0) } ?? 1
                : Double(pdfView.scaleFactor / self.fitScale)
            ) else {
        promise.reject(withError: PdfMethodFailure.notLoaded)
        return
      }
      promise.resolve(withResult: viewport)
    }
    return promise
  }

  func search(query: String) throws {
    DispatchQueue.main.async { [weak self] in
      guard let self else { return }
      self.searchController.search(query, startPage: max(self.lastReportedPage, 0))
    }
  }

  func searchNext() throws {
    DispatchQueue.main.async { [weak self] in self?.searchController.next() }
  }

  func searchPrevious() throws {
    DispatchQueue.main.async { [weak self] in self?.searchController.previous() }
  }

  func goToSearchResult(index: Double) throws {
    DispatchQueue.main.async { [weak self] in self?.searchController.goTo(Int(index)) }
  }

  func getSearchResults(offset: Double, limit: Double) throws -> Promise<[PdfSearchResult]> {
    let promise = Promise<[PdfSearchResult]>()
    DispatchQueue.main.async { [weak self] in
      guard let self, self.displayed != nil else {
        promise.reject(withError: PdfMethodFailure.notLoaded)
        return
      }
      promise.resolve(withResult: self.searchController.results(offset: Int(offset), limit: Int(limit)))
    }
    return promise
  }

  func clearSearch() throws {
    DispatchQueue.main.async { [weak self] in self?.searchController.clear() }
  }

  func reload() throws {
    DispatchQueue.main.async { [weak self] in
      // A load would pin a cached copy that nothing releases after onDropView.
      guard let self, !self.isDropped, self.sources?.isEmpty == false else { return }
      self.load()
    }
  }

  func getOutline() throws -> Promise<[PdfOutlineEntry]> {
    // Resolving outline destinations is slow (measured ~130 ms for 1,000
    // entries); several sources' outlines follow each other, at their pages.
    return readFiles(cache: \.outlineCache, failure: "The outline could not be read") { document, file in
      document.outlineEntries().map { $0.movedTo(firstPage: file.firstPage) }
    }
  }

  func getPageSizes() throws -> Promise<[PdfPageSize]> {
    return readFiles(cache: \.pageSizesCache, failure: "The page sizes could not be read") { document, _ in
      document.pageSizes()
    }
  }

  /// `read` of every displayed file in source order, joined, and kept in
  /// `cache` for those files. PDFKit objects are not thread-safe, while the
  /// view's document is in use by PDFView on the main thread: each read
  /// opens a separate instance of a file, off the main thread. Weak: a read
  /// must not keep the view alive, nor release it off the main thread.
  private func readFiles<T>(
    cache: ReferenceWritableKeyPath<HybridBetterPdfView, (files: [SourceFile], values: [T])?>,
    failure: String,
    read: @escaping (PDFDocument, SourceFile) -> [T]
  ) -> Promise<[T]> {
    let promise = Promise<[T]>()
    DispatchQueue.main.async { [weak self] in
      guard let self, let displayed = self.displayed else {
        promise.reject(withError: PdfMethodFailure.notLoaded)
        return
      }
      let files = displayed.files
      if let cached = self[keyPath: cache], cached.files == files {
        promise.resolve(withResult: cached.values)
        return
      }
      self.asyncWhileDisplayed(on: Self.readQueue, rejecting: promise) { [weak self] in
        var values: [T] = []
        for file in files {
          guard let document = Self.openCopy(of: file)?.document else {
            promise.reject(withError: PdfMethodFailure(.ioError, failure))
            return
          }
          values += read(document, file)
        }
        DispatchQueue.main.async { [weak self] in
          if self?.displayed?.files == files { self?[keyPath: cache] = (files, values) }
        }
        promise.resolve(withResult: values)
      }
    }
    return promise
  }

  func renderPage(page: Double, options: PdfRenderPageOptions) throws -> Promise<PdfPageImage> {
    let promise = Promise<PdfPageImage>()
    DispatchQueue.main.async { [weak self] in
      guard let self, let displayed = self.displayed else {
        promise.reject(withError: PdfMethodFailure.notLoaded)
        return
      }
      let request: PageImageRequest
      do {
        request = try PageImageRequest(page: page, pageCount: displayed.document.pageCount, options: options)
      } catch {
        promise.reject(withError: error.asMethodFailure)
        return
      }
      guard let located = displayed.file(ofPage: request.page) else {
        promise.reject(withError: PdfMethodFailure(.invalidPdf, "Page \(request.page) could not be read"))
        return
      }
      // Commits text being typed, so the image shows it.
      self.container.endEditing(true)
      let filledForm = self.filledFormSnapshot()
      // A separate instance of the page's file, like getOutline: PDFKit
      // objects are not thread-safe and the view draws its own document on
      // main. A filled-in form is copied over to it.
      self.asyncWhileDisplayed(on: Self.readQueue, rejecting: promise) {
        do {
          guard let renderDocument = Self.openCopy(of: located.file, filledIn: filledForm)?.document else {
            throw PdfMethodFailure(.ioError, "The document could not be opened for rendering")
          }
          promise.resolve(withResult: try request.render(pageInFile: located.page, from: renderDocument))
        } catch {
          promise.reject(withError: error.asMethodFailure)
        }
      }
    }
    return promise
  }

  func getPageText(page: Double) throws -> Promise<String> {
    let promise = Promise<String>()
    DispatchQueue.main.async { [weak self] in
      guard let self, let displayed = self.displayed else {
        promise.reject(withError: PdfMethodFailure.notLoaded)
        return
      }
      let located: (file: SourceFile, page: Int)
      do {
        let index = try requirePage(page, pageCount: displayed.document.pageCount)
        guard let file = displayed.file(ofPage: index) else {
          throw PdfMethodFailure(.invalidPdf, "Page \(index) could not be read")
        }
        located = file
      } catch {
        promise.reject(withError: error.asMethodFailure)
        return
      }
      // A separate instance of the page's file, like renderPage.
      self.asyncWhileDisplayed(on: Self.readQueue, rejecting: promise) {
        guard let pdfPage = Self.openCopy(of: located.file)?.document.page(at: located.page) else {
          return promise.reject(withError: PdfMethodFailure(.ioError, "The document could not be opened to read its text"))
        }
        promise.resolve(withResult: pdfPage.text)
      }
    }
    return promise
  }

  func print(jobName: String) throws -> Promise<PdfPrintResult> {
    let promise = Promise<PdfPrintResult>()
    DispatchQueue.main.async { [weak self] in
      guard let self else { return promise.reject(withError: PdfMethodFailure.notLoaded) }
      guard let source = self.oneSource(for: "Printing", rejecting: promise) else { return }
      let document = source.loaded.document
      guard UIPrintInteractionController.isPrintingAvailable else {
        promise.reject(withError: PdfMethodFailure(.notSupported, "Printing is not available on this device"))
        return
      }
      guard document.allowsPrinting else {
        promise.reject(withError: PdfMethodFailure(.notPermitted, "The document does not permit printing"))
        return
      }
      guard !self.isPrinting else {
        promise.reject(withError: PdfMethodFailure(.busy, "A print dialog is already open"))
        return
      }
      self.isPrinting = true
      // A filled-in form prints as shown, text being typed included.
      self.container.endEditing(true)
      let filledForm = self.filledFormSnapshot()
      guard document.isEncrypted || filledForm != nil else {
        self.presentPrintDialog(printing: source.file.url, jobName: jobName, promise: promise)
        return
      }
      // The print system opens files without a password: print an unlocked
      // copy, filled in like the displayed document, kept in memory.
      // Serialized off the main thread on a separate instance of the file,
      // like renderPage.
      let file = source.file
      Self.writeQueue.async { [weak self] in
        // Without options PDFKit keeps some ciphers' encryption (AES-128).
        let result = Result {
          guard let document = Self.openCopy(of: file)?.document else {
            throw PdfMethodFailure(.ioError, "The document could not be prepared for printing")
          }
          return try document.data(filledIn: filledForm, options: document.protectedWriteOptions(unlockPassword: nil))
        }
        DispatchQueue.main.async { [weak self] in
          // Closed or replaced meanwhile: no dialog over another screen.
          guard let self, self.pdfView?.document === document else {
            self?.isPrinting = false
            promise.reject(withError: PdfMethodFailure.closed)
            return
          }
          switch result {
          case .success(let data):
            self.presentPrintDialog(printing: data, jobName: jobName, promise: promise)
          case .failure(let error):
            self.isPrinting = false
            promise.reject(withError: error.asMethodFailure)
          }
        }
      }
    }
    return promise
  }

  func getFormFields() throws -> Promise<[NativePdfFormField]> {
    let promise = Promise<[NativePdfFormField]>()
    DispatchQueue.main.async { [weak self] in
      guard let self, let pdfView = self.pdfView else {
        promise.reject(withError: PdfMethodFailure.notLoaded)
        return
      }
      guard let file = self.oneSource(for: "The form", rejecting: promise)?.file else { return }
      // Commits text being typed, so it is read too.
      self.container.endEditing(true)
      let box = pdfView.displayBox
      let filledForm = self.filledFormSnapshot()
      // Reading every field loads every page with widgets (measured: 260–440 ms
      // for 1,000 pages on the simulator): a separate instance off the main
      // thread instead, filled in like the displayed document, as for
      // renderPage. A ColorSchemeDocument, so its widgets are read as the
      // displayed document's are.
      self.asyncWhileDisplayed(on: Self.readQueue, rejecting: promise) {
        guard let copy = Self.openCopy(of: file, filledIn: filledForm, opening: ColorSchemeDocument.init(url:))?.document else {
          promise.reject(withError: PdfMethodFailure(.ioError, "The form could not be read"))
          return
        }
        promise.resolve(withResult: DocumentForm(document: copy).fields().compactMap { field in
          NativePdfFormField(name: field.name, widgets: field.widgets, document: copy, box: box)
        })
      }
    }
    return promise
  }

  func setFormFieldValues(values: [NativePdfFormValue]) throws -> Promise<Void> {
    let promise = Promise<Void>()
    DispatchQueue.main.async { [weak self] in
      guard let self else { return promise.reject(withError: PdfMethodFailure.notLoaded) }
      guard self.oneSource(for: "The form", rejecting: promise) != nil else { return }
      guard let document = self.pdfView?.document as? ColorSchemeDocument, let form = self.form() else {
        promise.reject(withError: PdfMethodFailure.notLoaded)
        return
      }
      // Commits text being typed first, so it does not overwrite the values.
      self.container.endEditing(true)
      do {
        try document.withoutReportingChanges { try form.setValues(values) }
        promise.resolve(withResult: ())
      } catch {
        promise.reject(withError: error.asMethodFailure)
      }
    }
    return promise
  }

  func exportDocument(filePath: String) throws -> Promise<PdfExportResult> {
    let promise = Promise<PdfExportResult>()
    DispatchQueue.main.async { [weak self] in
      guard let self else { return promise.reject(withError: PdfMethodFailure.notLoaded) }
      guard let source = self.oneSource(for: "Exporting", rejecting: promise) else { return }
      let url = source.file.url
      // `onLoad`'s `filePath`: a remote document's copy in the cache, which
      // displays through its pin; nil for `{ base64 }`.
      let displayedFile = source.loaded.filePath.map { URL(fileURLWithPath: $0) }
      // Ends text editing, so a field being typed in is written too.
      self.container.endEditing(true)
      let destination: URL
      do {
        destination = try filePath.isEmpty
          ? Self.newExportFile(named: displayedFile != nil ? url : nil)
          : Self.exportFile(at: filePath)
      } catch {
        promise.reject(withError: error.asMethodFailure)
        return
      }
      // The displayed file is read while the copy is written, and is never
      // changed (an export over it would replace it). A remote document's
      // is the cache's copy, which displays through its pin.
      let resolvedDestination = destination.standardizedFileURL.resolvingSymlinksInPath()
      if [url, displayedFile].compactMap({ $0 }).contains(where: {
        $0.standardizedFileURL.resolvingSymlinksInPath() == resolvedDestination
      }) {
        promise.reject(withError: PdfMethodFailure(.invalidArgument, "The export cannot replace the displayed document's file"))
        return
      }
      // Nor any other copy: the cache would serve the export as the
      // server's document, with the server's ETag.
      if DocumentCache.shared.store.contains(destination) {
        promise.reject(withError: PdfMethodFailure(.invalidArgument, "The export path is in the cache of downloaded documents"))
        return
      }
      let file = source.file
      let filledForm = self.filledFormSnapshot()
      // Off the main thread: PDFKit writes a long document in seconds.
      self.asyncWhileDisplayed(on: Self.writeQueue, rejecting: promise) {
        do {
          if let filledForm {
            guard let copy = Self.openCopy(of: file) else {
              throw PdfMethodFailure(.ioError, "The document could not be opened for writing")
            }
            let options = copy.document.protectedWriteOptions(unlockPassword: copy.unlockPassword)
            try copy.document.write(filledIn: filledForm, options: options, to: destination)
          } else {
            // Nothing changed: the file as it is, its own protection included.
            try Self.copyReplacing(url, to: destination)
          }
          promise.resolve(withResult: PdfExportResult(filePath: destination.path))
        } catch {
          promise.reject(withError: error.asMethodFailure)
        }
      }
    }
    return promise
  }

  /// The file `filePath` names. A directory is rejected: replacing it would
  /// delete everything in it.
  private static func exportFile(at filePath: String) throws -> URL {
    var isDirectory: ObjCBool = false
    if filePath.hasSuffix("/")
      || (FileManager.default.fileExists(atPath: filePath, isDirectory: &isDirectory) && isDirectory.boolValue) {
      throw PdfMethodFailure(.invalidArgument, "The export path is a directory, not a file: \(filePath)")
    }
    return URL(fileURLWithPath: filePath, isDirectory: false)
  }

  /// Copies `source` over `destination` in one step, as Android does: the
  /// copy is written beside it and renamed over it, so a failed copy leaves
  /// an existing file as it was, and rename(2) never replaces a directory.
  /// The copy's name does not repeat the target's, which may already be
  /// close to the 255-byte limit.
  private static func copyReplacing(_ source: URL, to destination: URL) throws {
    let partial = destination.deletingLastPathComponent()
      .appendingPathComponent(".\(UUID().uuidString).partial")
    defer { try? FileManager.default.removeItem(at: partial) }
    try FileManager.default.copyItem(at: source, to: partial)
    if rename(partial.path, destination.path) != 0 {
      throw POSIXError(POSIXErrorCode(rawValue: errno) ?? .EIO)
    }
  }

  /// A new file in the caches directory with the document's file name.
  private static func newExportFile(named source: URL?) throws -> URL {
    let directory = try FileManager.default
      .url(for: .cachesDirectory, in: .userDomainMask, appropriateFor: nil, create: true)
      .appendingPathComponent("BetterPdfExports", isDirectory: true)
      .appendingPathComponent(UUID().uuidString, isDirectory: true)
    try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
    let name = source?.deletingPathExtension().lastPathComponent ?? ""
    return directory.appendingPathComponent(name.isEmpty ? "document" : name).appendingPathExtension("pdf")
  }

  /// The displayed document's form, read once per document.
  private func form() -> DocumentForm? {
    guard let document = pdfView?.document else { return nil }
    if let documentForm { return documentForm }
    let form = DocumentForm(document: document)
    documentForm = form
    return form
  }

  /// The form's changed values, to copy to separate instances of the file
  /// (exports, page images, printing, reading the fields); nil while it is
  /// as loaded. Main thread.
  private func filledFormSnapshot() -> FormSnapshot? {
    documentForm.flatMap(FormSnapshot.init(changesOf:))
  }

  /// The source whose file is the whole document, for `feature`; nil, with
  /// `promise` rejected, when nothing is loaded or the document is made of
  /// several sources, which have no one file: no form, print or export.
  private func oneSource<T>(for feature: String, rejecting promise: Promise<T>) -> DisplayedSource? {
    guard let displayed else {
      promise.reject(withError: PdfMethodFailure.notLoaded)
      return nil
    }
    guard let source = displayed.single else {
      promise.reject(withError: PdfMethodFailure(.notSupported, "\(feature) is not available with several sources"))
      return nil
    }
    return source
  }

  /// Runs `work` on `queue` unless the view lets go of the displayed
  /// document before its turn: `promise` then rejects with `closed`, as
  /// Android's queued work does. Main thread.
  private func asyncWhileDisplayed<T>(on queue: DispatchQueue, rejecting promise: Promise<T>, _ work: @escaping () -> Void) {
    guard let lifetime = displayed?.lifetime else { return promise.reject(withError: PdfMethodFailure.notLoaded) }
    queue.async {
      guard !lifetime.hasEnded else { return promise.reject(withError: PdfMethodFailure.closed) }
      work()
    }
  }

  /// A separate instance of a displayed file, unlocked and filled in like
  /// the displayed document; for the calling (background) thread only.
  private static func openCopy(
    of file: SourceFile,
    filledIn form: FormSnapshot? = nil,
    opening open: (URL) -> PDFDocument? = PDFDocument.init(url:)
  ) -> (document: PDFDocument, unlockPassword: String?)? {
    guard let copy = open(file.url) else { return nil }
    let unlockPassword = copy.isLocked ? file.password : nil
    if let unlockPassword { _ = copy.unlock(withPassword: unlockPassword) }
    guard !copy.isLocked else { return nil }
    form?.apply(to: copy)
    return (copy, unlockPassword)
  }

  private func reportFormChange(_ widget: FormWidgetAnnotation) {
    guard formInteraction?.isActive == true else { return }
    form()?.noteChange(of: widget)
    guard onFormChange != nil, let name = widget.fieldName else { return }
    // After PDFKit's setter returns, with the whole radio group updated.
    DispatchQueue.main.async { [weak self] in
      guard let self, let onFormChange = self.onFormChange, let pdfView = self.pdfView,
            let document = pdfView.document, let form = self.form(),
            let field = NativePdfFormField(
              name: name, widgets: form.widgets(named: name), document: document, box: pdfView.displayBox
            ) else { return }
      onFormChange(NativePdfFormChangeEvent(field: field))
    }
  }

  private func applyFormFilling() {
    let isEnabled = isFormFillingEnabled
    (pdfView?.document as? ColorSchemeDocument)?.isFormFillingEnabled = isEnabled
    if !isEnabled { container.endEditing(true) }
  }

  /// Forms are filled in only in a document of one source.
  private var isFormFillingEnabled: Bool {
    (enableFormFilling ?? true) && displayed?.isSet != true
  }

  /// Whether this view's print dialog is open (main thread).
  private var isPrinting = false

  /// `item`: a file URL or PDF data. Main thread.
  private func presentPrintDialog(printing item: Any, jobName: String, promise: Promise<PdfPrintResult>) {
    let controller = UIPrintInteractionController.shared
    let info = UIPrintInfo(dictionary: nil)
    info.jobName = jobName
    info.outputType = .general
    controller.printInfo = info
    controller.printingItem = item
    // For a locked document `present` returns false and the completion still runs later.
    var isSettled = false
    let completion: UIPrintInteractionController.CompletionHandler = { [weak self] _, completed, error in
      guard !isSettled else { return }
      isSettled = true
      self?.isPrinting = false
      if let error {
        promise.reject(withError: PdfMethodFailure(.ioError, "The print job failed", underlying: error))
      } else {
        promise.resolve(withResult: PdfPrintResult(isSubmitted: completed))
      }
    }
    // iPad shows the dialog as a popover, which needs an anchor.
    let presented = UIDevice.current.userInterfaceIdiom == .pad
      ? controller.present(from: container.bounds, in: container, animated: true, completionHandler: completion)
      : controller.present(animated: true, completionHandler: completion)
    if !presented, !isSettled {
      isSettled = true
      isPrinting = false
      promise.reject(withError: PdfMethodFailure(.busy, "The print dialog could not be opened (another one may be open)"))
    }
  }

  func zoomTo(scale: Double, animated: Bool) throws {
    DispatchQueue.main.async { [weak self] in
      guard let self, let pdfView = self.pdfView, pdfView.document != nil else { return }
      if self.fitScale == 0 {
        self.pendingZoom = scale
        return
      }
      let reference = self.scaleReference(pdfView)
      guard reference > 0 else { return }
      let target = reference * CGFloat(self.clampScale(scale))
      // Paged layouts zoom the page's own scroll view, which reports nothing.
      if animated {
        self.animate(duration: 0.25) { pdfView.scaleFactor = target }
      } else {
        pdfView.scaleFactor = target
        self.settle.noteMotion()
      }
    }
  }

  func getStats() throws -> PdfViewStats {
    let pageCount = statsLock.withLock { statsPageCount }
    // PDFKit manages page views and tiles internally and does not expose
    // cache metrics; -1 marks "not tracked".
    return PdfViewStats(
      pageCount: Double(pageCount),
      residentPages: -1,
      cacheBytes: -1,
      cacheBudgetBytes: -1,
      cacheHits: -1,
      cacheMisses: -1,
      bitmapAllocations: -1,
      pagesRendered: -1,
      rendersCancelled: -1,
      meanRenderMs: -1,
      placeholderPages: -1,
      placeholderMs: -1,
      pageJumps: -1,
      lastPageJumpMs: -1
    )
  }

  // MARK: Loading

  private func load() {
    lastLoadFailed = false
    loadingSources = sources
    loadTask?.cancel()
    loadTask = nil
    // They would report a page of the outgoing document, or the incoming
    // one's before onLoad; applyLayoutMode observes the new document.
    offsetObservation = nil
    if let pageChangeObserver { NotificationCenter.default.removeObserver(pageChangeObserver) }
    pageChangeObserver = nil
    pdfView?.document = nil
    // The search and the form would keep the old document while the next
    // one loads, or for the life of the view if it fails to load.
    searchController.clear()
    documentForm = nil
    layoutOverlays()
    releaseDisplayed()
    container.resetSelection()
    fitScale = 0
    lastReportedPage = -1
    readingPage = -1
    setStatsPageCount(0)
    guard let sources else { return }
    // An empty list fails with invalid-source, which the wrapper also
    // reports without a load start.
    if !sources.isEmpty { onLoadStart?() }

    loadTask = DocumentSetLoader.load(
      sources: sources,
      progress: { [weak self] loadedBytes, totalBytes in
        self?.onLoadProgress?(PdfLoadProgressEvent(
          loadedBytes: Double(loadedBytes),
          totalBytes: totalBytes.map(Double.init)
        ))
      }
    ) { [weak self] result in
      guard let self else { return }
      self.loadTask = nil
      switch result {
      case .success(let displayed):
        self.present(displayed)
      case .failure(let failure):
        // The sources changed while this load ran (a new token): its error is stale.
        if self.sources.needsLoad(after: self.loadingSources, lastLoadFailed: true) {
          self.load()
          return
        }
        self.lastLoadFailed = true
        self.onError?(failure.toPdfError())
      }
    }
  }

  private func releaseDisplayed() {
    displayed?.lifetime.end()
    for pin in displayed?.sources.compactMap(\.loaded.pin) ?? [] {
      DocumentCache.shared.store.unpin(pin)
    }
    displayed = nil
  }

  private func present(_ displayed: DisplayedDocument) {
    let document = displayed.document
    self.displayed = displayed
    searchController.clear()
    lastReportedScale = nil
    lastReportedViewport = nil
    outlineCache = nil
    pageSizesCache = nil
    documentForm = nil
    guard let pdfView else { return }
    let pageCount = document.pageCount
    let position = initialPosition
    let requestedPage = position?.page.pageIndex ?? 0
    pendingInitialPage = min(max(requestedPage, 0), pageCount - 1)
    pendingInitialScale = position.flatMap { $0.scale.isFinite && $0.scale > 0 ? $0.scale : nil }
    pendingInitialPoint = nil
    pendingZoom = nil
    if let x = position?.x, let y = position?.y, x.isFinite, y.isFinite, pendingInitialPage == requestedPage {
      pendingInitialPoint = CGPoint(x: x, y: y)
    }
    if let document = document as? ColorSchemeDocument {
      document.isDark = colorScheme == .some(.dark)
      document.isFormFillingEnabled = isFormFillingEnabled
      document.widgetChanged = { [weak self] widget in self?.reportFormChange(widget) }
    }
    pdfView.document = document
    setStatsPageCount(pageCount)
    // onLoad comes first; layoutDidChange below reports the first page.
    let wasRelayingOut = isRelayingOut
    isRelayingOut = true
    // A new document starts at initialPage, not at the previous one's page.
    applyLayoutMode(keepingCurrentPage: false)
    container.applyDoubleTapZoom()
    container.applyTextSelection()
    isRelayingOut = wasRelayingOut

    let firstPage = document.page(at: 0)?.displaySize ?? .zero
    onLoad?(PdfLoadEvent(
      pageCount: Double(pageCount),
      firstPageWidth: Double(firstPage.width),
      firstPageHeight: Double(firstPage.height),
      // No one file holds a document of several sources.
      filePath: displayed.single?.loaded.filePath,
      isStale: displayed.sources.contains { $0.loaded.isStale },
      sources: displayed.sources.map { $0.toLoadedSource() }
    ))
    layoutDidChange()
  }

  // MARK: Layout & scale

  private func layoutDidChange() {
    let wasRelayingOut = isRelayingOut
    isRelayingOut = true
    defer {
      isRelayingOut = wasRelayingOut
      if !wasRelayingOut { reportCurrentPage() }
    }
    guard let pdfView, pdfView.document != nil, container.bounds.width > 0 else { return }
    // PDFKit does not keep the page across every resize (measured: a
    // horizontal layout returns to page 1), so the reader's page is restored.
    let isResize = lastLayoutSize != .zero && container.bounds.size != lastLayoutSize
    lastLayoutSize = container.bounds.size
    let pageToKeep = isResize && pendingInitialPage == nil ? readingPage : -1
    let newFit = currentFitScale(pdfView)
    if newFit > 0, Swift.abs(newFit - fitScale) > 0.0001 {
      applyScaleLimits(preservingRelativeScale: fitScale > 0)
    }
    if let page = pendingInitialPage, fitScale > 0 {
      pendingInitialPage = nil
      let point = pendingInitialPoint
      pendingInitialPoint = nil
      pdfView.layoutIfNeeded()
      if let point, !isPagedLayout, !isSinglePage, let scrollView, let pdfPage = pdfView.document?.page(at: page) {
        pdfView.scroll(scrollView, topLeftTo: point, on: pdfPage, topClearance: clearance.top)
      } else {
        scrollToPage(page, animated: false, centeredHorizontally: true)
      }
      keepReadingPage(page)
      reportCurrentPage()
    }
    // With facing pages the reported page can be another row's (see
    // readingPage): the kept page is lost only when it left the screen.
    let isPageLost = isSpreadLayout ? !isPageVisible(pageToKeep) : currentPageIndex() != pageToKeep
    if pageToKeep >= 0, isPageLost, let page = pdfView.document?.page(at: pageToKeep) {
      pdfView.layoutIfNeeded()
      // PDFKit shows a page of facing pages anywhere on screen; put its
      // spread at the top, like a layout switch.
      if isSpreadLayout {
        scrollToPage(pageToKeep, animated: false)
      } else {
        goToTop(of: page)
      }
    }
    applyScrollInsets()
    layoutOverlays()
    // The first layout and rotations move the viewport without scrolling.
    settle.noteMotion()
  }

  /// `goToViewport`: continuous layouts put the page point at the top-left
  /// corner; paged and single-page layouts (one page view per page, no
  /// scroll view spanning the document) go to the page at the zoom.
  private func applyViewport(page index: Int, point: CGPoint, scale: Double) {
    guard let pdfView, let document = pdfView.document, document.pageCount > 0, fitScale > 0 else { return }
    let clamped = min(max(index, 0), document.pageCount - 1)
    guard let page = document.page(at: clamped) else { return }
    keepReadingPage(clamped)
    if isPagedLayout || isSinglePage {
      // Same placement as goToPage; the zoom is relative to the page view
      // controller's own fit (see relativeScale), applied only if it differs.
      let previousPage = pdfView.currentPage
      scrollToPage(clamped, animated: false)
      if pdfView.currentPage != previousPage { pagedFitScale = nil }
      let target = scaleReference(pdfView) * CGFloat(clampScale(scale))
      if target > 0, Swift.abs(pdfView.scaleFactor - target) > 0.0001 { pdfView.scaleFactor = target }
      settle.noteMotion()
      return
    }
    pdfView.scaleFactor = fitScale * CGFloat(clampScale(scale))
    pdfView.layoutIfNeeded()
    if let scrollView {
      // A page outside the document is shown from its top.
      pdfView.scroll(scrollView, topLeftTo: clamped == index ? point : .zero, on: page, topClearance: clearance.top)
    }
    settle.noteMotion()
  }

  /// Scale props are relative to the fitted page; PDFKit's are absolute. Re-derive
  /// the absolute limits whenever the fit scale or the props change, keeping
  /// the user's relative zoom across rotations.
  /// In paged layouts the reference is the current page's fit at the new
  /// size: PDFKit does not refit a page on a resize.
  private func applyScaleLimits(preservingRelativeScale: Bool) {
    guard let pdfView, pdfView.document != nil else { return }
    let newFit = currentFitScale(pdfView)
    guard newFit > 0 else { return }
    let relative = preservingRelativeScale && fitScale > 0
      ? Double(pdfView.scaleFactor / scaleReference(pdfView))
      : pendingInitialScale ?? resolvedMinScale
    pendingInitialScale = nil
    let isRefit = Swift.abs(newFit - fitScale) > 0.0001
    fitScale = newFit
    var reference = newFit
    if isPagedLayout {
      if !isRefit, let pagedFitScale {
        reference = pagedFitScale
      } else {
        let page = pdfView.currentPage.flatMap { pdfView.document?.index(for: $0) } ?? 0
        let pageFit = pdfView.scaleFactorToFit(.page, page: page == NSNotFound ? 0 : page)
        reference = pageFit > 0 ? pageFit : newFit
      }
      pagedFitScale = reference
    }
    applyScaleLimits(around: reference, scale: relative)
    if lastReportedScale == nil { lastReportedScale = relativeScale(pdfView) }
    if let pendingZoom {
      self.pendingZoom = nil
      pdfView.scaleFactor = reference * CGFloat(clampScale(pendingZoom))
    }
  }

  private func applyScaleLimits(around reference: CGFloat, scale: Double) {
    guard let pdfView else { return }
    // Widen first so the new range never momentarily excludes the current scale.
    pdfView.minScaleFactor = 0.01
    pdfView.maxScaleFactor = 1000
    pdfView.scaleFactor = reference * CGFloat(clampScale(scale))
    pdfView.minScaleFactor = reference * CGFloat(resolvedMinScale)
    pdfView.maxScaleFactor = reference * CGFloat(resolvedMaxScale)
  }

  /// What a relative zoom of 1 is: the fitted page, or in paged layouts the
  /// current page's arrival scale. Reading the arrival scale also moves the
  /// pinch limits to that page.
  private func scaleReference(_ pdfView: PDFView) -> CGFloat {
    guard isPagedLayout else { return fitScale }
    if let pagedFitScale { return pagedFitScale }
    let arrival = pdfView.scaleFactor
    // 0 while a swipe turns the page.
    guard arrival > 0 else { return 0 }
    pagedFitScale = arrival
    applyScaleLimits(around: arrival, scale: 1)
    return arrival
  }

  /// The viewport has settled when it did not move for `settleDelay` and no
  /// pinch, drag, deceleration or zoom bounce is in progress — the same rule
  /// as Android's settle.
  private func reportIfSettled() {
    // Also wait out page turns: during one, the page view controller updates
    // `currentPage` and `scaleFactor` at different times.
    // Paged: each page has its own scroll view, a new one can appear after the page change.
    let scrollViews = isPagedLayout ? pdfView?.descendantScrollViews() ?? [] : [scrollView].compactMap { $0 }
    if scrollViews.contains(where: {
      $0.isZooming || $0.isZoomBouncing || $0.isTracking || $0.isDragging || $0.isDecelerating
    }) {
      settle.noteMotion()
      return
    }
    if isPagedLayout { configureScrollViews() }
    reportScale()
    reportViewport()
    // Page turns and resizes don't move the observed scroll view.
    searchController.viewportDidSettle()
    startAutoScroll()
  }

  // MARK: Auto-scroll

  /// Where auto-scroll stops, in whole pixels like the offsets UIKit keeps;
  /// nil when there is nothing to scroll.
  private func autoScrollEnd(_ scrollView: UIScrollView) -> CGFloat? {
    guard (autoScrollSpeed ?? 0) > 0, fitScale > 0, !isPagedLayout, !isSinglePage, let window = scrollView.window else { return nil }
    let inset = scrollView.adjustedContentInset
    let end = isHorizontalLayout
      ? scrollView.contentSize.width + inset.right - scrollView.bounds.width
      : scrollView.contentSize.height + inset.bottom - scrollView.bounds.height
    let pixelEnd = (end * window.screen.scale).rounded(.down) / window.screen.scale
    let offset = isHorizontalLayout ? scrollView.contentOffset.x : scrollView.contentOffset.y
    return offset < pixelEnd - 0.01 ? pixelEnd : nil
  }

  private var isReaderBusy: Bool {
    guard let scrollView else { return false }
    return scrollView.isTracking || scrollView.isDragging || scrollView.isDecelerating || scrollView.isZooming
      || runningAnimations > 0 || formInteraction?.isEditing == true || container.isTouchedSelectedOrHidden
  }

  private func startAutoScroll() {
    guard autoScrollTicker == nil, let scrollView, autoScrollEnd(scrollView) != nil else { return }
    guard !isReaderBusy else {
      autoScrollRetry.noteMotion()
      return
    }
    autoScroller = AutoScroller()
    autoScrollTicker = FrameTicker { [weak self] time in self?.stepAutoScroll(at: time) }
  }

  private func stopAutoScroll() {
    autoScrollTicker = nil
    settle.noteMotion()
  }

  /// Reports where the reader is at once: JS may not run by the time the viewport settles.
  private func pauseAutoScroll() {
    guard autoScrollTicker != nil else { return }
    stopAutoScroll()
    reportViewport()
  }

  private func stepAutoScroll(at time: CFTimeInterval) {
    guard let pdfView, let scrollView, let end = autoScrollEnd(scrollView), !isReaderBusy else {
      stopAutoScroll()
      return
    }
    let screenScale = scrollView.window?.screen.scale ?? 1
    let zoom = autoScrollScalesWithZoom ?? true ? pdfView.scaleFactor / fitScale : 1
    let pixels = autoScroller.pixelsDue(at: time, pixelsPerSecond: (autoScrollSpeed ?? 0) * Double(screenScale * zoom))
    guard pixels > 0 else { return }
    let axis: WritableKeyPath<CGPoint, CGFloat> = isHorizontalLayout ? \.x : \.y
    let before = scrollView.contentOffset
    var offset = before
    offset[keyPath: axis] = min(before[keyPath: axis] + CGFloat(pixels) / screenScale, end)
    isAutoScrollWriting = true
    scrollView.contentOffset = offset
    isAutoScrollWriting = false
    autoScroller.moved(Double((scrollView.contentOffset[keyPath: axis] - before[keyPath: axis]) * screenScale))
  }

  private func reportScale() {
    guard let pdfView, fitScale > 0, let last = lastReportedScale else { return }
    guard let scale = relativeScale(pdfView) else { return }
    guard Swift.abs(scale - last) > 0.001 else { return }
    lastReportedScale = scale
    onScaleChange?(PdfScaleChangeEvent(scale: scale))
  }

  /// The zoom relative to the fitted page. PDFKit's page view controller
  /// fits every page itself, with insets that differ from ours (measured: a
  /// 226×3000 pt page at 0.1939 vs 0.1918 computed), so in paged layouts the
  /// scale PDFKit shows when a page arrives is that page's 1.0. A page change
  /// alone is then not a zoom change.
  private func relativeScale(_ pdfView: PDFView) -> Double? {
    let fit = scaleReference(pdfView)
    guard fit > 0 else { return nil }
    return Double(pdfView.scaleFactor / fit)
  }

  private func reportViewport() {
    guard let pdfView, fitScale > 0, let scale = relativeScale(pdfView), let event = currentViewport(scale: scale) else { return }
    if let lastReportedViewport, lastReportedViewport.isClose(to: event) { return }
    lastReportedViewport = event
    onViewportChange?(event)
  }

  private func currentViewport(scale: Double) -> PdfViewportChangeEvent? {
    guard let pdfView, let document = pdfView.document,
          let anchor = pdfView.topLeftAnchor(topClearance: clearance.top) else { return nil }
    let page = document.index(for: anchor.page)
    let visible = pdfView.visiblePages.map { document.index(for: $0) }.filter { $0 != NSNotFound }
    guard page != NSNotFound, let first = visible.min(), let last = visible.max() else { return nil }
    let isAtEnd = isPagedLayout || isSinglePage
      ? last == document.pageCount - 1 && pdfView.isDocumentEndVisible()
      : pdfView.isDocumentEndVisible(topClearance: clearance.top, bottomClearance: clearance.bottom)
    return PdfViewportChangeEvent(
      viewport: PdfViewport(page: Double(page), x: Double(anchor.point.x), y: Double(anchor.point.y), scale: scale),
      firstVisiblePage: Double(first),
      lastVisiblePage: Double(last),
      isAtEnd: isAtEnd
    )
  }

  private static let settleDelay: CFTimeInterval = 0.1
  private static let autoScrollRetryDelay: CFTimeInterval = 0.15

  /// PDFKit applies one scale to every page. Fit width in a vertical layout
  /// uses PDFKit's own size-to-fit, which fits the widest page; the other
  /// fits are computed from the first page.
  private func currentFitScale(_ pdfView: PDFView) -> CGFloat {
    let horizontal = isHorizontalLayout
    // Default: fit width when scrolling vertically through pages, else whole pages.
    let policy = fitPolicy ?? (horizontal || isPagedLayout || isSinglePage ? .page : .width)
    if policy == .width && !horizontal {
      return pdfView.scaleFactorForSizeToFit
    }
    return pdfView.scaleFactorToFit(policy, columns: isSpreadLayout ? 2 : 1, clearance: clearance.top + clearance.bottom)
  }

  private var resolvedMinScale: Double {
    let value = minScale ?? 1
    return value.isFinite && value > 0 ? value : 1
  }

  private var resolvedMaxScale: Double {
    let value = maxScale ?? 4
    return max(value.isFinite ? value : 4, resolvedMinScale)
  }

  private func clampScale(_ scale: Double) -> Double {
    guard scale.isFinite else { return resolvedMinScale }
    return min(max(scale, resolvedMinScale), resolvedMaxScale)
  }

  private var resolvedPageSpacing: CGFloat { Self.resolvedSpacing(pageSpacing) }

  private static func resolvedSpacing(_ spacing: Double?) -> CGFloat {
    let value = spacing ?? 8
    return CGFloat(value.isFinite && value >= 0 ? value : 8)
  }

  private func applyPageSpacing() {
    guard let pdfView else { return }
    let spacing = resolvedPageSpacing
    pdfView.pageBreakMargins = UIEdgeInsets(top: spacing / 2, left: 0, bottom: spacing / 2, right: 0)
    pdfView.pageShadowsEnabled = spacing > 0
  }

  // MARK: Navigation & events

  /// `centeredHorizontally`: a page wider than the view (zoomed in) starts
  /// centred instead of at its left edge — as on Android for the initial page.
  private func scrollToPage(_ index: Int, animated: Bool, centeredHorizontally: Bool = false) {
    guard let pdfView, let document = pdfView.document, document.pageCount > 0 else { return }
    let clamped = min(max(index, 0), document.pageCount - 1)
    guard let page = document.page(at: clamped) else { return }
    let bounds = page.bounds(for: pdfView.displayBox)
    // Top-left of the view in page space (PDF y axis points up).
    var x = bounds.minX
    if centeredHorizontally, pdfView.scaleFactor > 0 {
      let visibleWidth = pdfView.bounds.width / pdfView.scaleFactor
      x = max(bounds.minX, bounds.midX - visibleWidth / 2)
    }
    let destination = PDFDestination(page: page, at: CGPoint(x: x, y: bounds.maxY))
    if animated {
      animate(duration: 0.3) {
        pdfView.go(to: destination)
        self.alignTopBelowClearance(page)
      }
    } else {
      pdfView.go(to: destination)
      alignTopBelowClearance(page)
    }
  }

  private func animate(duration: TimeInterval, _ changes: @escaping () -> Void) {
    runningAnimations += 1
    UIView.animate(withDuration: duration, animations: changes) { [weak self] _ in
      self?.runningAnimations -= 1
      self?.settle.noteMotion()
    }
  }

  /// `go(to:)` for a page the reader keeps: its top below the clearance.
  private func goToTop(of page: PDFPage) {
    pdfView?.go(to: page)
    alignTopBelowClearance(page)
  }

  /// PDFKit's `go(to:)` ignores `contentInset`: it puts a page at the view's
  /// top, under a top inset, and with a bottom inset it can scroll past the
  /// page's top (measured: the last page under a 400 pt toolbar landed
  /// 389 pt below its top, near the document's end).
  private func alignTopBelowClearance(_ page: PDFPage) {
    guard let pdfView, let scrollView, clearance.top > 0 || clearance.bottom > 0 else { return }
    pdfView.alignTop(of: page, in: scrollView, topClearance: clearance.top)
  }

  /// `contentInset`, in vertical continuous layouts only: the space pages
  /// scroll under, which positions, the current page and the end refer
  /// past.
  private var clearance: (top: CGFloat, bottom: CGFloat) {
    guard !isHorizontalLayout, !isPagedLayout, !isSinglePage, let contentInset else { return (0, 0) }
    return (CGFloat(max(contentInset.top, 0)), CGFloat(max(contentInset.bottom, 0)))
  }

  /// The page under the viewport's vertical center, or the last page once
  /// scrolled to the end — the same rule as Android. PDFKit's own
  /// `currentPage` never reaches a last page shorter than the viewport.
  private var isSinglePage: Bool { singlePage ?? false }

  /// `singlePage` takes precedence over direction and paging.
  private var isHorizontalLayout: Bool { (horizontal ?? false) && !isSinglePage }

  private var isPagedLayout: Bool { (enablePaging ?? false) && !isSinglePage }

  private var isRightToLeftLayout: Bool { (enableRTL ?? false) && isHorizontalLayout }

  /// Moves the `PdfPageOverlay`s onto their pages for the current position.
  private func layoutOverlays() {
    guard let pdfView else { return }
    pageOverlays.layout(pdfView: pdfView, container: container)
  }

  /// After the props update: the overlay layer is a sibling React mounts
  /// in the same transaction, after this view.
  private func layoutOverlaysSoon() {
    DispatchQueue.main.async { [weak self] in self?.layoutOverlays() }
  }

  /// Draws the displayed document's pages dark or in their own colours.
  /// PDFKit keeps the tiles it drew and redraws none on request (measured:
  /// `setNeedsDisplay` on its layers and `annotationsChanged(on:)` leave
  /// them), but a display box change makes it lay out and draw every page
  /// again: switching away and back ends in the same layout, so the exact
  /// scroll position is put back (an anchor point could land a fraction
  /// off the end of the document and lose "at the end").
  private func applyColorScheme() {
    guard let pdfView, let document = pdfView.document as? ColorSchemeDocument else { return }
    let isDark = colorScheme == .some(.dark)
    guard document.isDark != isDark else { return }
    document.isDark = isDark
    let offset = isPagedLayout || isSinglePage ? nil : scrollView?.contentOffset
    let wasRelayingOut = isRelayingOut
    isRelayingOut = true
    defer {
      isRelayingOut = wasRelayingOut
      if !wasRelayingOut { reportCurrentPage() }
    }
    let box = pdfView.displayBox
    pdfView.displayBox = box == .cropBox ? .mediaBox : .cropBox
    pdfView.displayBox = box
    if let offset, let scrollView {
      pdfView.layoutIfNeeded()
      scrollView.setContentOffset(offset, animated: false)
    }
  }

  /// Facing pages side by side: `spreadMode` in the vertical continuous
  /// layout only. PDFKit lays out two-up pages only there (measured: its
  /// page view controller shows single pages, and horizontal two-up
  /// overlaps them).
  private var isSpreadLayout: Bool {
    guard !isHorizontalLayout, !isPagedLayout, !isSinglePage else { return false }
    switch spreadMode {
    case .some(.pairs), .some(.book): return true
    default: return false
    }
  }

  private func isPageVisible(_ index: Int) -> Bool {
    guard index >= 0, let pdfView, let page = pdfView.document?.page(at: index) else { return false }
    return pdfView.visiblePages.contains(page)
  }

  /// The first page of the spread showing page `index` (itself without spreads).
  private func spreadStart(of index: Int) -> Int {
    guard isSpreadLayout else { return index }
    if spreadMode == .some(.book) { return index == 0 ? 0 : index - (index - 1) % 2 }
    return index - index % 2
  }

  /// Scrolled to the far end where the last page is, even when it is too
  /// short to reach the centre. PDFKit mirrors RTL content without mirroring
  /// the scroll offset, so RTL checks the last page's on-screen frame.
  private func isLastPageEdgeReached(_ scrollView: UIScrollView) -> Bool {
    if isRightToLeftLayout {
      guard let pdfView, let document = pdfView.document, document.pageCount > 1,
            let lastPage = document.page(at: document.pageCount - 1) else { return false }
      return pdfView.isPageFullyVisible(lastPage)
    }
    return scrollView.isScrolledToEnd(horizontal: isHorizontalLayout, bottomClearance: clearance.bottom)
  }

  /// `pageAccessibilityLabel` with `{page}` (1-based) and `{pageCount}` filled in.
  private func accessibilityLabel(forPage index: Int, of pageCount: Int) -> String {
    (pageAccessibilityLabel ?? "Page {page} of {pageCount}")
      .replacingOccurrences(of: "{page}", with: String(index + 1))
      .replacingOccurrences(of: "{pageCount}", with: String(pageCount))
  }

  /// The page under the viewport's centre, or the last page once scrolled
  /// to the end (see `reportCurrentPage`); nil without a document.
  private func currentPageIndex() -> Int? {
    guard let pdfView, let document = pdfView.document, document.pageCount > 0 else { return nil }
    let index: Int
    if isPagedLayout || isSinglePage, let page = pdfView.currentPage {
      index = document.index(for: page)
    } else if let scrollView, isLastPageEdgeReached(scrollView) {
      index = document.pageCount - 1
    } else {
      // The centre of the area between the clearances.
      let clearance = self.clearance
      let center = CGPoint(x: pdfView.bounds.midX, y: (pdfView.bounds.minY + clearance.top + pdfView.bounds.maxY - clearance.bottom) / 2)
      guard let page = pdfView.page(for: center, nearest: true) else { return nil }
      // Facing pages meet at the centre: report the spread's first page.
      index = spreadStart(of: document.index(for: page))
    }
    return index == NSNotFound ? nil : index
  }

  private func reportCurrentPage() {
    guard !isRelayingOut, let document = pdfView?.document, let index = currentPageIndex() else { return }
    if !(isSpreadLayout && isPageVisible(readingPage)) { readingPage = index }
    guard index != lastReportedPage else { return }
    lastReportedPage = index
    onPageChange?(PdfPageChangeEvent(page: Double(index), pageCount: Double(document.pageCount)))
    if autoScrollTicker != nil { reportViewport() }
    // PDFKit exposes the page text to VoiceOver but never says which page
    // is showing (its scroll bar counts screens, not pages).
    if UIAccessibility.isVoiceOverRunning {
      UIAccessibility.post(notification: .pageScrolled, argument: accessibilityLabel(forPage: index, of: document.pageCount))
    }
  }

  /// PDFView scrolls with an internal UIScrollView; there is no public
  /// scroll callback, so observe its offset. Runs natively per frame and only
  /// crosses into JS when the page actually changes.
  private func observeScrollOffset() {
    scrollView = pdfView?.firstDescendantScrollView()
    configureScrollViews()
    offsetObservation = scrollView?.observe(\.contentOffset, options: []) { [weak self] _, _ in
      self?.layoutOverlays()
      self?.reportCurrentPage()
      self?.searchController.viewportDidChange()
      guard let self, !self.isAutoScrollWriting else { return }
      // Every scroll frame, including animated zooms (PDFKit's double tap
      // posts PDFViewScaleChanged only when it starts).
      self.stopAutoScroll()
    }
    contentSizeObservation = scrollView?.observe(\.contentSize, options: []) { [weak self] _, _ in
      self?.applyScrollInsets()
    }
    applyScrollInsets()
    observeOverlayScrollViews()
  }

  private func observeOverlayScrollViews() {
    overlayScrollObservations = []
    guard !pageOverlays.placements.isEmpty, let pdfView else { return }
    for other in pdfView.descendantScrollViews() where other !== scrollView {
      overlayScrollObservations.append(other.observe(\.contentOffset, options: []) { [weak self] _, _ in
        self?.layoutOverlays()
      })
      overlayScrollObservations.append(other.observe(\.contentSize, options: []) { [weak self] _, _ in
        self?.layoutOverlays()
      })
    }
  }

  /// PDFKit centres a document shorter than the view; vertical continuous
  /// layouts start at the top instead, as on Android. PDFKit centres within
  /// the content insets, so a bottom inset as tall as the free space leaves
  /// nothing to centre. Horizontal layouts keep pages centred across and a
  /// single page stays centred, as on Android. Paged layouts (the page view
  /// controller's scroll view, not PDFKit's) centre each page in its slot.
  /// The only writer of the scroll view's insets: the app's clearance
  /// (`contentInset`), and below it the free height of a short document,
  /// which keeps it at the top — PDFKit centres a document shorter than its
  /// view within the content insets (measured), so a bottom inset as tall
  /// as the free space leaves nothing to centre.
  private func applyScrollInsets() {
    guard let scrollView, !isPagedLayout else { return }
    let isVerticalContinuous = !isHorizontalLayout && !isSinglePage
    let clearance = self.clearance
    let freeHeight = isVerticalContinuous
      ? max(0, scrollView.bounds.height - clearance.top - clearance.bottom - scrollView.contentSize.height)
      : 0
    let insets = UIEdgeInsets(top: clearance.top, left: 0, bottom: clearance.bottom + freeHeight, right: 0)
    if Swift.abs(scrollView.contentInset.top - insets.top) > 0.5 || Swift.abs(scrollView.contentInset.bottom - insets.bottom) > 0.5 {
      scrollView.contentInset = insets
    }
    let indicators = UIEdgeInsets(top: clearance.top, left: 0, bottom: clearance.bottom, right: 0)
    if scrollView.verticalScrollIndicatorInsets != indicators {
      scrollView.verticalScrollIndicatorInsets = indicators
    }
    // A document that fits has one valid offset, its top. Going to a page
    // while PDFKit still centred the document left the offset below it,
    // cutting the page off once the document moved up.
    let top = -scrollView.adjustedContentInset.top
    if freeHeight > 0, Swift.abs(scrollView.contentOffset.y - top) > 0.5 {
      scrollView.contentOffset.y = top
    }
  }

  /// Direction and paging. PDFKit replaces its internal scroll view when
  /// either changes, so observation and the fit scale are re-derived.
  /// Paging uses PDFKit's page view controller, which pages along
  /// `displayDirection`.
  private func applyLayoutMode(keepingCurrentPage: Bool = true) {
    guard let pdfView, pdfView.document != nil else { return }
    let wasRelayingOut = isRelayingOut
    isRelayingOut = true
    defer {
      isRelayingOut = wasRelayingOut
      if !wasRelayingOut { reportCurrentPage() }
    }
    // The page the app was told about (centre / end rule), not PDFKit's
    // top-of-viewport `currentPage`: they differ on a short last page.
    let currentPage = readingPage >= 0 ? pdfView.document?.page(at: readingPage) : pdfView.currentPage
    let paged = isPagedLayout
    // A single page is static, like react-native-pdf's: PDFKit shows one page
    // and touches go to the React Native parents (e.g. a Pressable thumbnail).
    pdfView.displayMode = isSinglePage ? .singlePage : (isSpreadLayout ? .twoUpContinuous : .singlePageContinuous)
    pdfView.displaysAsBook = isSpreadLayout && spreadMode == .some(.book)
    container.isUserInteractionEnabled = !isSinglePage
    pdfView.displayDirection = isHorizontalLayout ? .horizontal : .vertical
    pdfView.displaysRTL = isRightToLeftLayout
    pdfView.usePageViewController(paged, withViewOptions: paged ? [UIPageViewController.OptionsKey.interPageSpacing: resolvedPageSpacing] : nil)
    container.applyDoubleTapZoom()
    container.applyTextSelection()
    if let pageChangeObserver { NotificationCenter.default.removeObserver(pageChangeObserver) }
    pageChangeObserver = nil
    if paged || isSinglePage {
      // No single scroll view spans the document; PDFKit's current page is exact.
      pageChangeObserver = NotificationCenter.default.addObserver(
        forName: .PDFViewPageChanged, object: pdfView, queue: .main
      ) { [weak self] _ in
        self?.configureScrollViews()
        self?.observeOverlayScrollViews()
        self?.layoutOverlays()
        self?.reportCurrentPage()
        // The relative zoom is measured against the page that just arrived.
        self?.pagedFitScale = nil
        self?.settle.noteMotion()
      }
    }
    observeScrollOffset()
    fitScale = 0
    pagedFitScale = nil
    layoutDidChange()
    // Switching modes keeps the reader on the same page.
    if keepingCurrentPage, pendingInitialPage == nil, let currentPage {
      // PDFKit shows a page of facing pages anywhere on screen; put its
      // spread at the top, like goToPage and Android.
      if isSpreadLayout, let document = pdfView.document {
        scrollToPage(document.index(for: currentPage), animated: false)
      } else {
        goToTop(of: currentPage)
      }
    }
  }

  /// The scroll props on every PDFKit scroll view; the page view controller
  /// creates one per page as pages show. A disabled pan still pinch-zooms and
  /// lets an enclosing scroll view take the drag. No automatic safe-area
  /// insets, as in React Native's ScrollView: PDFKit's page navigation ignores
  /// insets, so a view under the status bar could show a page behind it.
  private func configureScrollViews() {
    let enabled = scrollEnabled ?? true
    let vertical = showsVerticalScrollIndicator ?? true
    let horizontal = showsHorizontalScrollIndicator ?? true
    for scrollView in pdfView?.descendantScrollViews() ?? [] {
      scrollView.isScrollEnabled = enabled
      scrollView.showsVerticalScrollIndicator = vertical
      scrollView.showsHorizontalScrollIndicator = horizontal
      scrollView.contentInsetAdjustmentBehavior = .never
    }
  }

  private func reportPageTap(page: PDFPage, point: CGPoint) {
    guard let onPageTap, let document = pdfView?.document else { return }
    let index = document.index(for: page)
    guard index != NSNotFound else { return }
    onPageTap(PdfPageTapEvent(page: Double(index), x: Double(point.x), y: Double(point.y)))
  }

  private func setStatsPageCount(_ count: Int) {
    statsLock.withLock { statsPageCount = count }
  }
}
