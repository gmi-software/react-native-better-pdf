import CoreGraphics

/// The objects of a file PDFKit wrote, with their places in it, which
/// neither PDFKit nor CGPDFDocument tells. See `PdfFileAmendment`.
struct PdfFileReader {
  indirect enum Value {
    /// Keys as spelled, with the slash.
    case dictionary([(key: [UInt8], value: Node)])
    case array([Node])
    case reference(Int)
    case name([UInt8])
    case number(Double)
    case other
  }

  struct Node {
    /// The object it is in.
    let object: Int
    let range: Range<Int>
    let value: Value
  }

  static let unreadable = PdfMethodFailure(.ioError, "The written document could not be checked")

  let bytes: UnsafeBufferPointer<UInt8>
  /// Offsets by object number, from the cross-reference table.
  private(set) var objects: [Int: (offset: Int, generation: Int)] = [:]
  private(set) var trailer = 0..<0
  private(set) var tableOffset = 0

  init(_ bytes: UnsafeBufferPointer<UInt8>) throws {
    self.bytes = bytes
    let tail = max(0, bytes.count - 1024)
    guard let marker = (tail..<bytes.count).last(where: { isKeyword("startxref", at: $0) }) else { throw Self.unreadable }
    var position = marker + 9
    tableOffset = try integer(&position)
    position = tableOffset
    guard isKeyword("xref", at: position) else { throw Self.unreadable }
    position += 4
    skipSpace(&position)
    while !isKeyword("trailer", at: position) {
      let first = try integer(&position)
      for number in try first..<(first + integer(&position)) {
        let offset = try integer(&position)
        let generation = try integer(&position)
        skipSpace(&position)
        if isKeyword("n", at: position) { objects[number] = (offset, generation) }
        position += 1
      }
      skipSpace(&position)
    }
    position += 7
    trailer = try node(in: 0, at: &position).range
  }

  // MARK: Objects

  var objectsWithoutBody: [Int] {
    objects.keys.filter { number in
      guard var position = start(of: number) else { return false }
      skipSpace(&position)
      return isKeyword("endobj", at: position)
    }
  }

  /// An object's value, without the data of a stream.
  func body(of number: Int) -> Range<Int> {
    (try? object(number).range) ?? 0..<0
  }

  func isStream(_ node: Node) -> Bool {
    var position = node.range.upperBound
    skipSpace(&position)
    return isKeyword("stream", at: position)
  }

  /// A dictionary's entry, references followed; nil when there is none.
  func value(_ key: String, of node: Node) throws -> Node? {
    guard case .dictionary(let entries) = node.value else { return nil }
    let name = Array("/\(key)".utf8)
    return try entries.first { $0.key == name }.map { try resolved($0.value) }
  }

  /// The [count] pages PDFKit sees; throws when they can't be told. A tree can
  /// have nulls and empty branches, which PDFKit writes back too, and it
  /// counts pages without the type they need.
  func pages(count: Int) throws -> [Node] {
    let leaves = try pageTreeLeaves()
    let typed = try leaves.filter { try isName("Page", value("Type", of: $0)) }
    if typed.count == count { return typed }
    let others = try leaves.filter { leaf in
      guard case .dictionary = leaf.value else { return false }
      return try !isName("Pages", value("Type", of: leaf))
    }
    guard others.count == count else { throw Self.unreadable }
    return others
  }

  private func pageTreeLeaves() throws -> [Node] {
    var position = trailer.lowerBound
    guard let root = try value("Root", of: node(in: 0, at: &position)),
          let tree = try value("Pages", of: root) else { throw Self.unreadable }
    var leaves: [Node] = []
    var pending = [(node: tree, depth: 0)]
    while let (node, depth) = pending.popLast() {
      guard case .array(let kids)? = try value("Kids", of: node)?.value else {
        leaves.append(node)
        continue
      }
      guard depth < 64 else { throw Self.unreadable }
      pending += try kids.reversed().map { (try resolved($0), depth + 1) }
    }
    return leaves
  }

  /// The entry at [place] of a page's `/Annots`; nil when there is none.
  func annotation(at place: Int, on page: Node) throws -> Node? {
    guard case .array(let annotations)? = try value("Annots", of: page)?.value, annotations.indices.contains(place) else { return nil }
    return try resolved(annotations[place])
  }

  /// The node of a widget's field, the widget itself or a parent, and the
  /// ones below it that have a value of their own.
  func field(of widget: Node) throws -> (node: Node, overrides: [Node]) {
    var below: [Node] = []
    var node: Node? = widget
    for _ in 0..<32 {
      guard let current = node else { break }
      if try value("T", of: current) != nil {
        return (current, try below.filter { try value("V", of: $0) != nil })
      }
      below.append(current)
      node = try value("Parent", of: current)
    }
    return (widget, [])
  }

  func rect(of widget: Node) throws -> CGRect {
    guard case .array(let sides)? = try value("Rect", of: widget)?.value, sides.count == 4 else { throw Self.unreadable }
    let numbers = try sides.map { side -> Double in
      guard case .number(let number) = try resolved(side).value else { throw Self.unreadable }
      return number
    }
    return CGRect(x: numbers[0], y: numbers[1], width: numbers[2] - numbers[0], height: numbers[3] - numbers[1]).standardized
  }

  private func isName(_ name: String, _ node: Node?) -> Bool {
    guard case .name(let bytes)? = node?.value else { return false }
    return bytes == Array("/\(name)".utf8)
  }

  private func resolved(_ node: Node) throws -> Node {
    guard case .reference(let number) = node.value else { return node }
    return try object(number)
  }

  private func object(_ number: Int) throws -> Node {
    guard var position = start(of: number) else { throw Self.unreadable }
    return try node(in: number, at: &position)
  }

  /// Where an object's value starts, after `12 0 obj`.
  private func start(of number: Int) -> Int? {
    guard var position = objects[number]?.offset, (try? integer(&position)) == number,
          (try? integer(&position)) != nil else { return nil }
    skipSpace(&position)
    return isKeyword("obj", at: position) ? position + 3 : nil
  }

  // MARK: Tokens

  private func node(in object: Int, at position: inout Int, depth: Int = 0) throws -> Node {
    guard depth < 64 else { throw Self.unreadable }
    skipSpace(&position)
    let start = position
    let value: Value
    switch byte(at: position) {
    case UInt8(ascii: "<") where byte(at: position + 1) == UInt8(ascii: "<"):
      position += 2
      var entries: [(key: [UInt8], value: Node)] = []
      while skipSpace(&position), byte(at: position) != UInt8(ascii: ">") {
        guard case .name(let key) = try node(in: object, at: &position, depth: depth + 1).value else { throw Self.unreadable }
        entries.append((key, try node(in: object, at: &position, depth: depth + 1)))
      }
      position += 2
      value = .dictionary(entries)
    case UInt8(ascii: "["):
      position += 1
      var items: [Node] = []
      while skipSpace(&position), byte(at: position) != UInt8(ascii: "]") {
        items.append(try node(in: object, at: &position, depth: depth + 1))
      }
      position += 1
      value = .array(items)
    case UInt8(ascii: "("):
      try skipString(&position)
      value = .other
    case UInt8(ascii: "<"):
      while byte(at: position) != UInt8(ascii: ">") {
        guard position < bytes.count else { throw Self.unreadable }
        position += 1
      }
      position += 1
      value = .other
    case UInt8(ascii: "/"):
      position += 1
      while isRegular(at: position) { position += 1 }
      value = .name(Array(bytes[start..<position]))
    default:
      while isRegular(at: position) { position += 1 }
      guard position > start else { throw Self.unreadable }
      let token = String(decoding: bytes[start..<position], as: UTF8.self)
      if let number = Int(token), let end = referenceEnd(after: position) {
        position = end
        value = .reference(number)
      } else {
        value = Double(token).map(Value.number) ?? .other
      }
    }
    guard position <= bytes.count else { throw Self.unreadable }
    return Node(object: object, range: start..<position, value: value)
  }

  /// Where the reference `12 0 R` ends, given the place after its `12`.
  private func referenceEnd(after position: Int) -> Int? {
    var position = position
    guard (try? integer(&position)) != nil else { return nil }
    skipSpace(&position)
    return isKeyword("R", at: position) && !isRegular(at: position + 1) ? position + 1 : nil
  }

  private func skipString(_ position: inout Int) throws {
    var depth = 0
    repeat {
      switch byte(at: position) {
      case nil: throw Self.unreadable
      case UInt8(ascii: "\\"): position += 1
      case UInt8(ascii: "("): depth += 1
      case UInt8(ascii: ")"): depth -= 1
      default: break
      }
      position += 1
    } while depth > 0
  }

  private func integer(_ position: inout Int) throws -> Int {
    skipSpace(&position)
    var result = 0
    let start = position
    while let digit = byte(at: position), (UInt8(ascii: "0")...UInt8(ascii: "9")).contains(digit), position - start < 18 {
      result = result * 10 + Int(digit - UInt8(ascii: "0"))
      position += 1
    }
    guard position > start else { throw Self.unreadable }
    return result
  }

  @discardableResult
  private func skipSpace(_ position: inout Int) -> Bool {
    while let next = byte(at: position), Self.space.contains(next) { position += 1 }
    return position < bytes.count
  }

  private func isRegular(at position: Int) -> Bool {
    byte(at: position).map { !Self.space.contains($0) && !Self.delimiters.contains($0) } ?? false
  }

  private func isKeyword(_ keyword: String, at position: Int) -> Bool {
    position >= 0 && position + keyword.utf8.count <= bytes.count
      && bytes[position..<(position + keyword.utf8.count)].elementsEqual(keyword.utf8)
  }

  private func byte(at position: Int) -> UInt8? {
    bytes.indices.contains(position) ? bytes[position] : nil
  }

  private static let space: Set<UInt8> = [0, 9, 10, 12, 13, 32]
  private static let delimiters = Set("()<>[]{}/%".utf8)
}
