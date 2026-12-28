// The classes that subclass PDFKit's, on whichever iOS simulator runs this;
// run.sh compares the output with expected.txt. PDFKit differs between iOS
// versions (#115), and these classes hook into its internals.
import PDFKit

setvbuf(stdout, nil, _IONBF, 0)

let fixtures = URL(fileURLWithPath: CommandLine.arguments[1])
let files = ["annotations.pdf", "forms.pdf", "sample.pdf"]

func name(_ object: AnyObject?) -> String {
  object.map { String(describing: type(of: $0)) } ?? "nil"
}

func openDocument(_ file: String) -> ColorSchemeDocument {
  guard let document = ColorSchemeDocument(url: fixtures.appendingPathComponent(file)) else {
    print("\(file): failed to open")
    exit(1)
  }
  return document
}

func describe(_ document: PDFDocument, _ label: String) {
  print("\(label): \(document.pageCount) pages, delegate \(document.delegate === document ? "self" : "separate")")
  for index in 0..<document.pageCount {
    guard let page = document.page(at: index) else { continue }
    let annotations = page.annotations.map { "\($0.type ?? "?")=\(name($0))" }
    print("  page \(index): \(name(page)) [\(annotations.joined(separator: ", "))]")
  }
}

/// Mean lightness of the page drawn into a small bitmap, 0...255.
func lightness(of page: PDFPage) -> Int {
  let width = 60, height = 80
  var pixels = [UInt8](repeating: 0, count: width * height * 4)
  pixels.withUnsafeMutableBytes { buffer in
    let context = CGContext(
      data: buffer.baseAddress, width: width, height: height, bitsPerComponent: 8, bytesPerRow: width * 4,
      space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
    context.setFillColor(gray: 1, alpha: 1)
    context.fill(CGRect(x: 0, y: 0, width: width, height: height))
    let bounds = page.bounds(for: .mediaBox)
    context.scaleBy(x: CGFloat(width) / bounds.width, y: CGFloat(height) / bounds.height)
    page.draw(with: .mediaBox, to: context)
  }
  var sum = 0
  for index in stride(from: 0, to: pixels.count, by: 4) {
    sum += (Int(pixels[index]) + Int(pixels[index + 1]) + Int(pixels[index + 2])) / 3
  }
  return sum / (width * height)
}

weak var released: ColorSchemeDocument?

for file in files {
  autoreleasepool {
    let document = openDocument(file)
    describe(document, file)
    released = document
  }
  print("  released: \(released == nil)")
}

autoreleasepool {
  let assembled = ColorSchemeDocument()
  autoreleasepool {
    for file in files {
      let source = openDocument(file)
      for index in 0..<source.pageCount {
        assembled.insert(source.page(at: index)!, at: assembled.pageCount)
      }
    }
  }
  describe(assembled, "assembled")
  let page = assembled.page(at: 0)!
  let light = lightness(of: page)
  assembled.isDark = true
  let dark = lightness(of: page)
  print("  dark page darker: \(dark < light - 100)")
  released = assembled
}
print("  released: \(released == nil)")

autoreleasepool {
  let document = openDocument("forms.pdf")
  let widget = document.page(at: 0)!.annotations
    .compactMap { $0 as? FormWidgetAnnotation }
    .first { $0.fieldName == "name" }!
  var changes: [String] = []
  document.widgetChanged = { changes.append($0.fieldName ?? "?") }
  widget.widgetStringValue = "reported"
  document.withoutReportingChanges { widget.widgetStringValue = "quiet" }
  document.isFormFillingEnabled = false
  print("forms: changes \(changes), read-only while filling is off: \(widget.isReadOnly)")
}

try describeExport(of: "forms.pdf")
try describeExport(of: "forms-empty-streams.pdf")
try describeExport(of: "forms-encrypted.pdf", password: "secret")
try describeExport(of: "forms-encrypted.pdf", password: "secret", forPrinting: true)
print("odd forms exported:")
try describeOddForms()
print("buttons set in a written file:")
describeAmendments()
print("button states checked in a written file:")
describeChecks()
print("forms with another button in the way:")
try describeMisleadingForms()
try describeTappedForms()
print("forms PDFKit wrote before, filled in again:")
try describeRewrittenForms()
print("a radio group whose options have lost their names:")
try describeNamelessOptions()
try describePartlyNamelessOptions()
print("a form this library can't amend:")
try describeUnamendableForm()
print("a form field missing from the file:")
try describeMissingField()

print("done")
