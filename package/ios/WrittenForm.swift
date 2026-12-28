import CoreGraphics
import Foundation

/// The form buttons of a file PDFKit has written, read with CGPDFDocument:
/// it counts pages as PDFKit does and, unlike PDFKit since iOS 27, shows the
/// states other viewers see. Holds the whole file.
final class WrittenForm {
  enum Outcome {
    case kept
    /// The file has another state.
    case lost
    /// The button was not found, or its value can't be compared.
    case unknown
  }

  private struct Widget {
    /// Its place in the page's `/Annots`.
    let place: Int
    let dictionary: CGPDFDictionaryRef
    let rect: CGRect
  }

  private let document: CGPDFDocument
  private var widgets: [Int: [Widget]] = [:]

  /// Nil for a file CGPDFDocument can't open.
  init?(_ data: Data, passwords: [String]) {
    guard let document = CGDataProvider(data: data as CFData).flatMap({ CGPDFDocument($0) }) else { return nil }
    if !document.isUnlocked { _ = passwords.first { document.unlockWithPassword($0) } }
    guard document.isUnlocked else { return nil }
    self.document = document
  }

  var pageCount: Int { document.numberOfPages }

  /// Where a button is in its page's `/Annots`.
  func place(of button: PdfFileAmendment.Button) -> Int? { widget(of: button)?.place }

  func outcome(of button: PdfFileAmendment.Button) -> Outcome {
    guard let widget = widget(of: button)?.dictionary else { return .unknown }
    let state = Self.name("AS", in: widget).flatMap { $0 == "Off" ? nil : $0 }
    guard button.isOn else {
      if state != nil { return .lost }
      guard Self.value(of: widget) == button.onState, !button.onState.isEmpty else { return .kept }
      // Another widget of the field may be on, with the same name.
      return Self.ownValue(of: widget) == nil ? .unknown : .lost
    }
    guard let state else { return .lost }
    if let states = Self.states(of: widget), !states.contains(state) { return .lost }
    // PDFKit writes the value as a string.
    guard let value = Self.value(of: widget) else { return .lost }
    if value == state { return .kept }
    // Names and strings encode other characters differently.
    return (value + state).allSatisfy(\.isASCII) ? .lost : .unknown
  }

  /// Whether another option of [button]'s radio group may have its name: an
  /// option without an appearance for its on state has none in the file, and is
  /// "Yes" to PDFKit. Not for groups whose options may be on together.
  func hasNoName(_ button: PdfFileAmendment.Button) -> Bool {
    guard let widget = widget(of: button)?.dictionary, Self.states(of: widget)?.isSubset(of: ["Off"]) ?? true else { return false }
    let flags = Self.inherited(widget) { node in
      var flags: CGPDFInteger = 0
      return CGPDFDictionaryGetInteger(node, "Ff", &flags) ? flags : nil
    } ?? 0
    let isRadio = flags & 1 << 15 != 0
    let mayBeOnTogether = flags & 1 << 25 != 0
    return isRadio && !mayBeOnTogether
  }

  // MARK: Finding widgets

  /// By place. Buttons in the same place are told apart by name, then by
  /// their order.
  private func widget(of button: PdfFileAmendment.Button) -> Widget? {
    let near = widgets(on: button.page).filter { $0.rect.isClose(to: button.bounds) }
    let nearest = near.map { $0.rect.distance(to: button.bounds) }.min() ?? 0
    // The same place spelled from another corner differs in the last digit.
    let found = near.filter { $0.rect.distance(to: button.bounds) <= nearest + 1e-6 }
    guard found.count > 1 else { return found.first }
    let named = found.filter { Self.fieldName(of: $0.dictionary) == button.name }
    // A page can list a widget twice.
    if Set(named.map(\.dictionary)).count == 1 { return named.first }
    guard found.indices.contains(button.twin) else { return nil }
    let twin = found[button.twin]
    // PDFKit makes up a name for a field without one.
    return named.isEmpty || named.contains { $0.place == twin.place } ? twin : nil
  }

  private func widgets(on index: Int) -> [Widget] {
    if let known = widgets[index] { return known }
    var found: [Widget] = []
    var annotations: CGPDFArrayRef?
    if let page = document.page(at: index + 1)?.dictionary, CGPDFDictionaryGetArray(page, "Annots", &annotations), let annotations {
      for place in 0..<CGPDFArrayGetCount(annotations) {
        var annotation: CGPDFDictionaryRef?
        guard CGPDFArrayGetDictionary(annotations, place, &annotation), let annotation,
              Self.name("Subtype", in: annotation) == "Widget",
              Self.inherited(annotation, { Self.name("FT", in: $0) }) == "Btn" else { continue }
        if let rect = Self.rect(of: annotation) { found.append(Widget(place: place, dictionary: annotation, rect: rect)) }
      }
    }
    widgets[index] = found
    return found
  }

  /// The partial names from the top field down, as PDFKit joins them.
  private static func fieldName(of widget: CGPDFDictionaryRef) -> String {
    var names: [String] = []
    _ = inherited(widget) { node -> String? in
      if let name = string("T", in: node) { names.append(name) }
      return nil
    }
    return names.reversed().joined(separator: ".")
  }

  // MARK: Reading widgets

  /// The states with an appearance; nil when there is one for all, or none.
  private static func states(of widget: CGPDFDictionaryRef) -> Set<String>? {
    var appearances: CGPDFDictionaryRef?
    var normal: CGPDFDictionaryRef?
    guard CGPDFDictionaryGetDictionary(widget, "AP", &appearances), let appearances,
          CGPDFDictionaryGetDictionary(appearances, "N", &normal), let normal else { return nil }
    var states: Set<String> = []
    CGPDFDictionaryApplyBlock(normal, { key, _, _ in
      states.insert(String(cString: key))
      return true
    }, nil)
    return states
  }

  private static func value(of widget: CGPDFDictionaryRef) -> String? {
    inherited(widget, ownValue)
  }

  private static func ownValue(of node: CGPDFDictionaryRef) -> String? {
    string("V", in: node) ?? name("V", in: node)
  }

  /// An entry of a widget or of the nearest field above it.
  private static func inherited<Value>(_ widget: CGPDFDictionaryRef, _ entry: (CGPDFDictionaryRef) -> Value?) -> Value? {
    var node = widget
    for _ in 0..<32 {
      if let value = entry(node) { return value }
      var parent: CGPDFDictionaryRef?
      guard CGPDFDictionaryGetDictionary(node, "Parent", &parent), let parent else { return nil }
      node = parent
    }
    return nil
  }

  private static func string(_ key: String, in node: CGPDFDictionaryRef) -> String? {
    var string: CGPDFStringRef?
    guard CGPDFDictionaryGetString(node, key, &string), let string else { return nil }
    return CGPDFStringCopyTextString(string) as String?
  }

  private static func name(_ key: String, in node: CGPDFDictionaryRef) -> String? {
    var name: UnsafePointer<CChar>?
    return CGPDFDictionaryGetName(node, key, &name) ? name.map { String(cString: $0) } : nil
  }

  private static func rect(of widget: CGPDFDictionaryRef) -> CGRect? {
    var sides: CGPDFArrayRef?
    guard CGPDFDictionaryGetArray(widget, "Rect", &sides), let sides, CGPDFArrayGetCount(sides) == 4 else { return nil }
    let numbers = (0..<4).compactMap { index -> CGPDFReal? in
      var number: CGPDFReal = 0
      return CGPDFArrayGetNumber(sides, index, &number) ? number : nil
    }
    guard numbers.count == 4 else { return nil }
    return CGRect(x: numbers[0], y: numbers[1], width: numbers[2] - numbers[0], height: numbers[3] - numbers[1]).standardized
  }
}
