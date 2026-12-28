import CoreGraphics
import Foundation

/// An incremental update (ISO 32000-1, 7.5.6) to append to a file PDFKit has
/// just written: the changed objects and a cross-reference section for them.
/// - The states of form buttons, as `/AS` on the widget and `/V` on its field.
/// - A body for the objects PDFKit writes without one: since iOS 27, every
///   empty stream, among them page contents.
///
/// Reads only what PDFKit writes: a cross-reference table, and dictionaries
/// outside object streams. Anything else throws. Strings are copied as they
/// are, so an encrypted file stays valid.
struct PdfFileAmendment {
  struct Button {
    let page: Int
    /// Its place among the page's annotations, in PDFKit's order.
    let index: Int
    /// How many buttons in the same place come before it.
    let twin: Int
    /// Its field's full name.
    let name: String
    let bounds: CGRect
    let isOn: Bool
    /// The name of its on state, for a widget without appearances.
    let onState: String
  }

  /// Empty when the file needs no change.
  private(set) var update = Data()
  /// The buttons whose state is not in the update: their widget was not
  /// found, or has no appearance of its own for the state.
  private(set) var unset: [Button] = []

  private let file: PdfFileReader
  /// Replacements inside objects, by object number.
  private var edits: [Int: [(range: Range<Int>, text: [UInt8])]] = [:]

  /// [form] is the same file, to find the buttons in. With
  /// [acceptsOneAppearance], a widget with one appearance for every state, or
  /// none, gets its state too: PDFKit has drawn what it could.
  init(
    to bytes: UnsafeBufferPointer<UInt8>, buttons: [Button], in form: WrittenForm?, acceptsOneAppearance: Bool = false
  ) throws {
    file = try PdfFileReader(bytes)
    setStates(of: buttons, in: form, acceptsOneAppearance: acceptsOneAppearance)
    var objects = edits.map { ($0.key, edited($0.key, $0.value)) }
    // A stream that is valid both as page content and as an appearance.
    let emptyStream = Array("<< /Type /XObject /Subtype /Form /BBox [ 0 0 1 1 ] /Length 0 >>\nstream\n\nendstream".utf8)
    objects += file.objectsWithoutBody.map { ($0, emptyStream) }
    if !objects.isEmpty { write(objects.sorted { $0.0 < $1.0 }) }
  }

  private mutating func setStates(of buttons: [Button], in form: WrittenForm?, acceptsOneAppearance: Bool) {
    guard !buttons.isEmpty else { return }
    guard let form, let pages = try? file.pages(count: form.pageCount) else {
      unset = buttons
      return
    }
    // By place: a file can list a widget or a page twice.
    var states: [Int: (node: PdfFileReader.Node, value: [UInt8])] = [:]
    /// Each changed field's node and the state its widgets give it.
    var fields: [Int: (node: PdfFileReader.Node, value: [UInt8])] = [:]
    /// Nodes with a value of their own, and the place of their field.
    var overrides: [Int: (node: PdfFileReader.Node, field: Int)] = [:]
    for button in buttons {
      guard pages.indices.contains(button.page), let place = form.place(of: button),
            let widget = (try? file.annotation(at: place, on: pages[button.page])) ?? nil,
            (try? file.rect(of: widget))?.isClose(to: button.bounds) == true,
            let state = try? state(button, of: widget, acceptsOneAppearance: acceptsOneAppearance),
            let field = try? file.field(of: widget) else {
        unset.append(button)
        continue
      }
      let fieldPlace = field.node.range.lowerBound
      if button.isOn || states[widget.range.lowerBound] == nil { states[widget.range.lowerBound] = (widget, state) }
      if button.isOn || fields[fieldPlace] == nil { fields[fieldPlace] = (field.node, state) }
      for node in field.overrides { overrides[node.range.lowerBound] = (node, fieldPlace) }
    }
    for widget in states.values { set("AS", of: widget.node, to: widget.value) }
    for field in fields.values { set("V", of: field.node, to: field.value) }
    for override in overrides.values { fields[override.field].map { set("V", of: override.node, to: $0.value) } }
  }

  /// The state's name as the file spells it; nil when the widget has no
  /// appearance for it.
  private func state(_ button: Button, of widget: PdfFileReader.Node, acceptsOneAppearance: Bool) throws -> [UInt8]? {
    let name = Array("/".utf8) + button.onState.utf8.flatMap(Self.escaped)
    let named = button.isOn ? (button.onState.isEmpty ? nil : name) : Self.off
    guard let appearances = try file.value("AP", of: widget).flatMap({ try file.value("N", of: $0) }) else {
      return acceptsOneAppearance || !button.isOn ? named : nil
    }
    guard case .dictionary(let states) = appearances.value, !file.isStream(appearances) else {
      return acceptsOneAppearance ? named : nil
    }
    guard button.isOn else { return Self.off }
    let names = states.map(\.key).filter { $0 != Self.off }
    return names.first { $0 == name } ?? names.first
  }

  private mutating func set(_ key: String, of node: PdfFileReader.Node, to name: [UInt8]) {
    guard case .dictionary(let entries) = node.value else { return }
    let keyBytes = Array("/\(key)".utf8)
    if let entry = entries.first(where: { $0.key == keyBytes }) {
      edits[node.object, default: []].append((entry.value.range, name))
    } else {
      let start = node.range.lowerBound + 2
      edits[node.object, default: []].append((start..<start, Array(" /\(key) ".utf8) + name))
    }
  }

  private func edited(_ object: Int, _ edits: [(range: Range<Int>, text: [UInt8])]) -> [UInt8] {
    let body = file.body(of: object)
    var result: [UInt8] = []
    var position = body.lowerBound
    for edit in edits.sorted(by: { $0.range.lowerBound < $1.range.lowerBound }) {
      result += file.bytes[position..<edit.range.lowerBound]
      result += edit.text
      position = edit.range.upperBound
    }
    return result + file.bytes[position..<body.upperBound]
  }

  private mutating func write(_ objects: [(number: Int, body: [UInt8])]) {
    update.append(contentsOf: "\n".utf8)
    var table = "xref\n0 1\n0000000000 65535 f \n"
    for (number, body) in objects {
      let offset = file.bytes.count + update.count
      let generation = file.objects[number]?.generation ?? 0
      table += "\(number) 1\n" + String(format: "%010ld %05d n \n", offset, generation)
      update.append(contentsOf: "\(number) \(generation) obj\n".utf8)
      update.append(contentsOf: body)
      update.append(contentsOf: "\nendobj\n".utf8)
    }
    let tableOffset = file.bytes.count + update.count
    update.append(contentsOf: table.utf8)
    update.append(contentsOf: "trailer\n<< /Prev \(file.tableOffset)".utf8)
    update.append(contentsOf: file.bytes[(file.trailer.lowerBound + 2)..<file.trailer.upperBound])
    update.append(contentsOf: "\nstartxref\n\(tableOffset)\n%%EOF\n".utf8)
  }

  private static let off = Array("/Off".utf8)

  private static func escaped(_ byte: UInt8) -> [UInt8] {
    let isRegular = (0x21...0x7E).contains(byte) && !"#()<>[]{}/%".utf8.contains(byte)
    return isRegular ? [byte] : Array(String(format: "#%02X", byte).utf8)
  }
}
