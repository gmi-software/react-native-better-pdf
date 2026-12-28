import PDFKit

/// The values of a displayed document's changed form fields, read on the
/// main thread to fill in a separate instance of the same file on another
/// one, which is then written, drawn or read there while PDFView keeps the
/// main thread: PDFKit objects are not thread-safe, and writing a long
/// document takes seconds (measured: 5.7 s for 500 pages). The other
/// fields are as in the file in both instances.
struct FormSnapshot {
  struct Entry {
    let page: Int
    /// Its place among the page's annotations.
    let index: Int
    let name: String?
    let bounds: CGRect
    /// Text fields and choices.
    let text: String?
    /// Checkboxes and radio buttons.
    let button: PdfFileAmendment.Button?
  }

  let entries: [Entry]

  var buttons: [PdfFileAmendment.Button] { entries.compactMap(\.button) }

  /// Main thread: every widget of [form]'s changed fields; nil while the
  /// form is as loaded.
  init?(changesOf form: DocumentForm) {
    guard form.isChanged else { return nil }
    var places: [ObjectIdentifier: [ObjectIdentifier: (index: Int, twin: Int)]] = [:]
    entries = form.changedWidgets().compactMap { widget -> Entry? in
      guard let page = widget.page, let document = page.document else { return nil }
      let onPage = places[ObjectIdentifier(page)] ?? Self.places(of: page.annotations)
      places[ObjectIdentifier(page)] = onPage
      guard let (index, twin) = onPage[ObjectIdentifier(widget)] else { return nil }
      let isButton = widget.widgetFieldType == .button
      // Without a state.
      if isButton, widget.widgetControlType == .pushButtonControl { return nil }
      let pageIndex = document.index(for: page)
      return Entry(
        page: pageIndex,
        index: index,
        name: widget.fieldName,
        bounds: widget.bounds,
        text: isButton ? nil : widget.widgetStringValue,
        button: isButton ? PdfFileAmendment.Button(
          page: pageIndex,
          index: index,
          twin: twin,
          name: widget.fieldName ?? "",
          bounds: widget.bounds,
          isOn: widget.buttonWidgetState == .onState,
          onState: widget.buttonWidgetStateString
        ) : nil
      )
    }.sorted { ($0.page, $0.index) < ($1.page, $1.index) }
  }

  /// Each annotation's place among them all, and among the button widgets
  /// with the same bounds.
  private static func places(of annotations: [PDFAnnotation]) -> [ObjectIdentifier: (index: Int, twin: Int)] {
    var places: [ObjectIdentifier: (index: Int, twin: Int)] = [:]
    var buttons: [[CGFloat]: Int] = [:]
    for (index, annotation) in annotations.enumerated() {
      let bounds = [annotation.bounds.minX, annotation.bounds.minY, annotation.bounds.width, annotation.bounds.height]
      if places[ObjectIdentifier(annotation)] == nil { places[ObjectIdentifier(annotation)] = (index, buttons[bounds] ?? 0) }
      if annotation.type == "Widget", annotation.widgetFieldType == .button { buttons[bounds, default: 0] += 1 }
    }
    return places
  }

  /// Fills [document] in — an instance of the same file that only the
  /// calling thread uses — with the entries [isIncluded] picks. Widgets are
  /// found where they were; returns the entries that
  /// have none there.
  @discardableResult
  func apply(to document: PDFDocument, where isIncluded: (Entry) -> Bool = { _ in true }) -> [Entry] {
    var missing: [Entry] = []
    for entry in entries where isIncluded(entry) {
      guard let widget = Self.widget(of: entry, in: document) else {
        missing.append(entry)
        continue
      }
      if let button = entry.button {
        let state: PDFWidgetCellState = button.isOn ? .onState : .offState
        if widget.buttonWidgetState != state { widget.buttonWidgetState = state }
      }
      if let text = entry.text, widget.widgetStringValue != text { widget.widgetStringValue = text }
    }
    return missing
  }

  /// Has PDFKit draw [buttons] in the states of the snapshot. Without their
  /// old appearance: since iOS 27 PDFKit can keep it, and a button it has
  /// turned off once stays empty. Returns the entries that are missing.
  func redraw(_ buttons: [PdfFileAmendment.Button], in document: PDFDocument) -> [Entry] {
    let places = Set(buttons.map { [$0.page, $0.index] })
    let picked = entries.filter { $0.button.map { places.contains([$0.page, $0.index]) } ?? false }
    // Turning a radio button on turns off the one that was: on comes last.
    return [false, true].flatMap { isOn in
      picked.filter { $0.button?.isOn == isOn }.filter { entry in
        guard let widget = Self.widget(of: entry, in: document) else { return true }
        widget.removeValue(forAnnotationKey: .appearanceDictionary)
        widget.buttonWidgetState = isOn ? .onState : .offState
        return false
      }
    }
  }

  private static func widget(of entry: Entry, in document: PDFDocument) -> PDFAnnotation? {
    let annotations = document.page(at: entry.page)?.annotations ?? []
    let isThere = { (annotation: PDFAnnotation) in
      annotation.type == "Widget" && (annotation.widgetFieldType == .button) == (entry.button != nil) && annotation.bounds == entry.bounds
    }
    // Not by name first: PDFKit makes up another one in every instance for a
    // field without one.
    if annotations.indices.contains(entry.index), isThere(annotations[entry.index]) { return annotations[entry.index] }
    return annotations.first { isThere($0) && $0.fieldName == entry.name }
  }
}
