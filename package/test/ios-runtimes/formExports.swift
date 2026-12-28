// Filled-in forms written as `exportDocument` and `print` write them, read
// back from the file's dictionaries rather than through PDFKit: since iOS 27
// PDFKit reads back button states no other viewer sees.
import PDFKit

// Stand-ins for the Nitro-generated types.
enum PdfFormFieldType: String {
  case text, checkbox, radio, signature
  case comboBox = "combo-box", listBox = "list-box", pushButton = "push-button"
  var stringValue: String { rawValue }
}

struct PdfFormWidget {
  let page: Double, x: Double, y: Double, width: Double, height: Double
}

struct NativePdfFormField {
  let name: String, type: PdfFormFieldType, isReadOnly: Bool, isRequired: Bool, widgets: [PdfFormWidget]
  let text: String, isChecked: Bool, options: [String], selectedOptions: [String], isMultiline: Bool
  let maxLength: Double, isMultiSelect: Bool, isEditable: Bool, isSigned: Bool
}

struct NativePdfFormValue {
  let name: String
  var text: String?
  var isChecked: Bool?
  var options: [String]?
}

/// With [forPrinting], a protected file is written so that it opens without a password.
func describeExport(of file: String, password: String? = nil, forPrinting: Bool = false) throws {
  let url = fixtures.appendingPathComponent(file)
  let shown = ColorSchemeDocument(url: url)!
  let copy = PDFDocument(url: url)!
  if let password {
    _ = shown.unlock(withPassword: password)
    _ = copy.unlock(withPassword: password)
  }
  let form = DocumentForm(document: shown)
  try form.setValues([
    NativePdfFormValue(name: "name", text: "Ewa (test)"),
    NativePdfFormValue(name: "agree", isChecked: true),
    NativePdfFormValue(name: "plan", text: "pro"),
    NativePdfFormValue(name: "country", text: "France"),
    NativePdfFormValue(name: "colours", options: ["Blue"]),
  ])
  let options = copy.protectedWriteOptions(unlockPassword: forPrinting ? nil : password)
  let data = try copy.data(filledIn: FormSnapshot(changesOf: form), options: options)
  let written = CGPDFDocument(CGDataProvider(data: data as CFData)!)!
  if let password, !forPrinting { written.unlockWithPassword(password) }
  print("\(file) \(forPrinting ? "for printing" : "exported"): encrypted \(written.isEncrypted), \(sections(of: data))")
  defer { withExtendedLifetime(written) {} }
  for number in 1...written.numberOfPages {
    let page = written.page(at: number)!.dictionary!
    print("  page \(number - 1): content \(contentLength(of: page) > 0 ? "kept" : "lost"), \(emptyContents(of: page))")
    for widget in dictionaries("Annots", in: page).sorted(by: { rect($0) < rect($1) }) {
      guard let name = fieldEntry(widget, { string("T", in: $0) }),
            ["name", "agree", "plan", "country", "colours"].contains(name) else { continue }
      if let state = pdfName("AS", in: widget) {
        let value = fieldEntry(widget) { pdfName("V", in: $0) } ?? "none"
        print("    \(name): state \(state), value \(value), appearances \(appearanceStates(of: widget))")
      } else {
        print("    \(name): value \(fieldEntry(widget) { string("V", in: $0) } ?? "none")")
      }
    }
  }
}

/// Forms the renderer draws and other tools write, but with something about
/// their buttons that `PdfFileAmendment` can't take as it is: the export
/// succeeds, and says the state.
func describeOddForms() throws {
  let button = "/Type /Annot /Subtype /Widget /FT /Btn /AS /Off"
  let states = "/AP << /N << /Off 5 0 R /Yes 5 0 R >> >>"
  let agree = "<< \(button) /T (agree) /Rect [ 50 300 70 320 ] \(states) >>"
  let cases: [(String, String, String, [String])] = [
    ("one appearance, as iOS 27 writes it", "3 0 R", "6 0 R", ["<< \(button) /T (agree) /Rect [ 50 300 70 320 ] /AP << /N 5 0 R >> >>"]),
    ("no appearance", "3 0 R", "6 0 R", ["<< \(button) /T (agree) /Rect [ 50 300 70 320 ] >>"]),
    ("a widget listed twice", "3 0 R", "6 0 R 6 0 R", [agree]),
    ("a page listed twice", "3 0 R 3 0 R", "6 0 R", [agree]),
    ("a button without a place before it", "3 0 R", "7 0 R 6 0 R", [agree, "<< \(button) /T (other) \(states) >>"]),
  ]
  for (label, pages, annotations, objects) in cases {
    let file = pdf(form(annotations: annotations, objects: objects, pages: pages))
    let url = FileManager.default.temporaryDirectory.appendingPathComponent("\(UUID()).pdf")
    try file.write(to: url)
    let shown = ColorSchemeDocument(url: url)!
    let form = DocumentForm(document: shown)
    try form.setValues([NativePdfFormValue(name: "agree", isChecked: true)])
    let data = try PDFDocument(url: url)!.data(filledIn: FormSnapshot(changesOf: form), options: [:])
    let written = CGPDFDocument(CGDataProvider(data: data as CFData)!)!
    withExtendedLifetime(written) {
      let widgets = dictionaries("Annots", in: written.page(at: 1)!.dictionary!)
      let widget = widgets.first { fieldEntry($0) { string("T", in: $0) } == "agree" }
      print("  \(label): state \(widget.flatMap { pdfName("AS", in: $0) } ?? "none"), \(widget.flatMap { dictionary("AP", in: $0) } == nil ? "nothing drawn" : "drawn"), \(sections(of: data))")
    }
  }
}

/// `PdfFileAmendment` on files spelled as PDFKit may, on every iOS version.
func describeAmendments() {
  let on = PdfFileAmendment.Button(
    page: 0, index: 0, twin: 0, name: "agree", bounds: CGRect(x: 50, y: 300, width: 20, height: 20), isOn: true, onState: "Yes")
  let widget = "/Type /Annot /Subtype /Widget /FT /Btn /Rect [ 50 300 70 320 ] /T (a\\) >> /AS /No)"
  let cases: [(String, String, String?)] = [
    ("in the page, an escaped name", "<< \(widget) /AS /Off /V /Off /AP << /N << /Off 5 0 R /Ja#20#23 5 0 R >> >> >>", nil),
    ("no state, no value", "6 0 R", "<< \(widget) /AP << /N << /On 5 0 R >> >> >>"),
    ("listed twice, no state", "6 0 R 6 0 R", "<< \(widget) /AP << /N << /On 5 0 R >> >> >>"),
    ("two on states", "6 0 R", "<< \(widget) /AS /Off /AP << /N << /Aaa 5 0 R /Yes 5 0 R >> >> >>"),
    ("no appearances", "6 0 R", "<< \(widget) /AS /Off >>"),
    ("one appearance for all states", "6 0 R", "<< \(widget) /AS /Off /AP << /N 5 0 R >> >>"),
    ("only an off appearance", "6 0 R", "<< \(widget) /AS /Off /AP << /N << /Off 5 0 R >> >> >>"),
    ("moved", "6 0 R", "<< \(widget.replacingOccurrences(of: "50 300 70 320", with: "50 200 70 220")) /AS /Off >>"),
    ("no widget", "", nil),
  ]
  for (label, annotation, object) in cases {
    var file = pdf(form(annotations: annotation, objects: object.map { [$0] } ?? [], contents: ""))
    do {
      let form = WrittenForm(file, passwords: [])
      let amendment = try file.withUnsafeBytes {
        // Twice: the order of buttons must not matter.
        try PdfFileAmendment(to: $0.bindMemory(to: UInt8.self), buttons: [on, on], in: form)
      }
      file.append(amendment.update)
      let written = CGPDFDocument(CGDataProvider(data: file as CFData)!)!
      withExtendedLifetime(written) {
        let page = written.page(at: 1)!.dictionary!
        let widget = dictionaries("Annots", in: page).first
        let state = widget.flatMap { pdfName("AS", in: $0) } ?? "none"
        let value = widget.flatMap { pdfName("V", in: $0) } ?? "none"
        print("  \(label): state \(state), value \(value)\(amendment.unset.isEmpty ? "" : ", not set"), \(emptyContents(of: page)), \(sections(of: file))")
      }
    } catch {
      print("  \(label): \(error)")
    }
  }
}

/// What `WrittenForm` makes of files with and without a state.
func describeChecks() {
  let place = "/Type /Annot /Subtype /Widget /FT /Btn /Rect [ 50 300 70 320 ]"
  let states = "/AP << /N << /Off 5 0 R /Yes 5 0 R >> >>"
  let cases: [(String, String, [String])] = [
    ("on", "6 0 R", ["<< \(place) /AS /Yes /V /Yes \(states) >>"]),
    ("on, the value a string", "6 0 R", ["<< \(place) /AS /Yes /V (Yes) \(states) >>"]),
    ("on, the value on the field", "6 0 R", ["<< \(place) /AS /Yes /Parent 7 0 R \(states) >>", "<< /V /Yes /Kids [ 6 0 R ] >>"]),
    ("off", "6 0 R", ["<< \(place) /AS /Off /V /Off \(states) >>"]),
    ("off, no state", "6 0 R", ["<< \(place) \(states) >>"]),
    ("the state off, the value on", "6 0 R", ["<< \(place) /AS /Off /V (Yes) /AP << /N 5 0 R >> >>"]),
    ("the state off, its field's value on", "6 0 R", ["<< \(place) /AS /Off /Parent 7 0 R \(states) >>", "<< /V /Yes /Kids [ 6 0 R ] >>"]),
    ("the state on, the value off", "6 0 R", ["<< \(place) /AS /Yes /V /Off \(states) >>"]),
    ("on without an appearance for it", "6 0 R", ["<< \(place) /AS /On /V /On \(states) >>"]),
    ("a value spelled otherwise", "6 0 R", ["<< \(place) /AS /J#e4 /V (J\\344) /AP << /N 5 0 R >> >>"]),
    ("another place", "6 0 R", ["<< \(place.replacingOccurrences(of: "300", with: "200")) /AS /Off >>"]),
    ("two in its place", "8 0 R 6 0 R 7 0 R", [
      "<< \(place) /AS /Off >>", "<< \(place) /AS /Yes >>", "<< \(place.replacingOccurrences(of: "300", with: "200")) >>",
    ]),
    ("no form", "", []),
  ]
  for (label, annotations, objects) in cases {
    let written = WrittenForm(pdf(form(annotations: annotations, objects: objects)), passwords: [])!
    let outcomes = [true, false].map { isOn in
      written.outcome(of: PdfFileAmendment.Button(
        page: 0, index: 0, twin: 0, name: "agree", bounds: CGRect(x: 50, y: 300, width: 20, height: 20), isOn: isOn, onState: "Yes"))
    }
    print("  \(label): as on \(outcomes[0]), as off \(outcomes[1])")
  }
  print("  not a PDF: \(WrittenForm(Data("no".utf8), passwords: []) == nil ? "not read" : "READ")")
}

/// Files where the first widget in the right place is another field's.
func describeMisleadingForms() throws {
  let widget = "/Type /Annot /Subtype /Widget /FT /Btn /AS /Off /V /Off /AP << /N << /Off 5 0 R /Yes 5 0 R >> >>"
  let place = "/Rect [ 50 300 70 320 ]"
  let page = "/Type /Page /Parent 2 0 R /MediaBox [ 0 0 300 400 ] /Contents 4 0 R"
  let cases: [(String, [String])] = [
    ("a page after an empty branch", form(annotations: "7 0 R", objects: [
      "<< \(page) /Annots [ 8 0 R ] >>", "<< \(widget) \(place) /T (other) >>", "<< \(widget) \(place) /T (agree) >>",
      "<< /Type /Pages /Parent 2 0 R /Kids [ ] /Count 0 >>",
    ], pages: "9 0 R 3 0 R 6 0 R", count: 2)),
    ("in one place, after a button without a place", form(annotations: "6 0 R 7 0 R 8 0 R", objects: [
      "<< \(widget) /T (none) >>", "<< \(widget) \(place) /T (other) >>", "<< \(widget) \(place) /T (agree) >>",
    ])),
    // The sizes of the two differ in the last digit.
    ("in one place, spelled from another corner", form(annotations: "6 0 R 7 0 R", objects: [
      "<< \(widget) /Rect [ 18.1 656.3 7.2 640.3 ] /T (agree) >>", "<< \(widget) /Rect [ 7.2 640.3 18.1 656.3 ] /T (other) >>",
    ])),
  ]
  for (label, objects) in cases {
    let url = FileManager.default.temporaryDirectory.appendingPathComponent("\(UUID()).pdf")
    try pdf(objects).write(to: url)
    let form = DocumentForm(document: ColorSchemeDocument(url: url)!)
    try form.setValues([NativePdfFormValue(name: "agree", isChecked: true)])
    let data = try PDFDocument(url: url)!.data(filledIn: FormSnapshot(changesOf: form), options: [:])
    let written = CGPDFDocument(CGDataProvider(data: data as CFData)!)!
    withExtendedLifetime(written) {
      let states = (1...written.numberOfPages)
        .flatMap { written.page(at: $0)?.dictionary.map { dictionaries("Annots", in: $0) } ?? [] }
        .compactMap { widget -> String? in
          // Not every iOS version writes the one without a place.
          guard let name = string("T", in: widget), name != "none" else { return nil }
          return "\(name) \(pdfName("AS", in: widget) ?? "none")"
        }
      print("  \(label): \(states.joined(separator: ", ")), \(sections(of: data))")
    }
  }
}

/// Buttons turned on by a tap that only their place identifies.
func describeTappedForms() throws {
  let states = { (on: String) in "/AS /Off /AP << /N << /Off 5 0 R /\(on) 5 0 R >> >>" }
  let widget = "/Type /Annot /Subtype /Widget /FT /Btn"
  let place = "/Rect [ 50 300 70 320 ]"
  let radio = "<< /FT /Btn /Ff 49152 /T (plan) /V /Off /Kids [ 7 0 R 8 0 R ] >>"
  let cases: [(String, Int, [String])] = [
    ("the second of two options in one place, after a button without a place", 1, form(annotations: "6 0 R 7 0 R 8 0 R", objects: [
      "<< \(widget) /T (none) \(states("Yes")) >>", "<< \(widget) \(place) /Parent 9 0 R \(states("A")) >>",
      "<< \(widget) \(place) /Parent 9 0 R \(states("B")) >>", radio,
    ])),
    ("the second of two options almost in one place", 1, form(annotations: "6 0 R 7 0 R", objects: [
      "<< \(widget) \(place) /Parent 8 0 R \(states("A")) >>",
      "<< \(widget) /Rect [ 50.04 300 70.04 320 ] /Parent 8 0 R \(states("B")) >>",
      "<< /FT /Btn /Ff 49152 /T (plan) /V /Off /Kids [ 6 0 R 7 0 R ] >>",
    ])),
    ("a field without a name", 0, form(annotations: "6 0 R", objects: ["<< \(widget) \(place) \(states("Yes")) >>"])),
    ("a page without a type before it", 0, form(annotations: "", objects: [
      "<< /Parent 2 0 R /MediaBox [ 0 0 300 400 ] /Contents 4 0 R >>",
      "<< /Type /Page /Parent 2 0 R /MediaBox [ 0 0 300 400 ] /Contents 4 0 R /Annots [ 8 0 R ] >>",
      "<< \(widget) \(place) /T (agree) \(states("Yes")) >>",
    ], pages: "3 0 R 6 0 R 7 0 R", count: 3)),
  ]
  for (label, tapped, objects) in cases {
    let url = FileManager.default.temporaryDirectory.appendingPathComponent("\(UUID()).pdf")
    try pdf(objects).write(to: url)
    let document = ColorSchemeDocument(url: url)!
    let form = DocumentForm(document: document)
    let buttons = (0..<document.pageCount).flatMap { document.page(at: $0)!.annotations }
      .compactMap { $0 as? FormWidgetAnnotation }.filter { $0.bounds.minX.rounded() == 50 }
    buttons[tapped].buttonWidgetState = .onState
    form.noteChange(of: buttons[tapped])
    let data = try PDFDocument(url: url)!.data(filledIn: FormSnapshot(changesOf: form), options: [:])
    let written = CGPDFDocument(CGDataProvider(data: data as CFData)!)!
    withExtendedLifetime(written) {
      let states = (1...written.numberOfPages)
        .flatMap { written.page(at: $0)?.dictionary.map { dictionaries("Annots", in: $0) } ?? [] }
        .filter { fieldEntry($0) { string("T", in: $0) } != "none" }
        .map { pdfName("AS", in: $0) ?? "none" }
      print("  \(label): \(states.joined(separator: ", ")), \(sections(of: data))")
    }
  }
}

/// Exports of up to 1.3.2, which left the buttons to PDFKit, filled in again.
/// Those of iOS 27 don't have the name of the option "pro" any more.
func describeRewrittenForms() throws {
  let earlier = PDFDocument(url: fixtures.appendingPathComponent("forms.pdf"))!
  for widget in earlier.page(at: 0)!.annotations {
    let isOn = widget.fieldName == "agree" || (widget.fieldName == "plan" && widget.buttonWidgetStateString == "pro")
    if isOn { widget.buttonWidgetState = .onState }
  }
  var file = earlier.dataRepresentation()!
  for agree in [false, true, false, true] {
    let url = FileManager.default.temporaryDirectory.appendingPathComponent("\(UUID()).pdf")
    try file.write(to: url)
    let form = DocumentForm(document: ColorSchemeDocument(url: url)!)
    try form.setValues([NativePdfFormValue(name: "agree", isChecked: agree), NativePdfFormValue(name: "plan", text: "basic")])
    file = try PDFDocument(url: url)!.data(filledIn: FormSnapshot(changesOf: form), options: [:])
    let written = CGPDFDocument(CGDataProvider(data: file as CFData)!)!
    withExtendedLifetime(written) {
      let states = dictionaries("Annots", in: written.page(at: 1)!.dictionary!).compactMap { widget -> String? in
        guard let name = fieldEntry(widget, { string("T", in: $0) }), ["agree", "plan"].contains(name) else { return nil }
        let value = fieldEntry(widget) { pdfName("V", in: $0) ?? string("V", in: $0) } ?? "none"
        return "\(name) \(pdfName("AS", in: widget) ?? "none") (\(value))"
      }
      let drawn = markedButtons(of: PDFDocument(data: file)!.page(at: 0)!).filter { $0.hasPrefix("agree") || $0.hasPrefix("plan") }
      print("  agree \(agree), plan basic, shown on: \(drawn.joined(separator: " and ")): \(states.joined(separator: ", ")), \(sections(of: file))")
    }
  }
}

/// An option of a radio group chosen after PDFKit has turned others on and
/// off on iOS 27 and written them without their names: which one was chosen
/// can't be told any more.
func describeNamelessOptions() throws {
  var file = try Data(contentsOf: fixtures.appendingPathComponent("forms.pdf"))
  for option in ["pro", "basic"] {
    let document = PDFDocument(data: file)!
    let widgets = document.page(at: 0)!.annotations.filter { $0.fieldName == "plan" }
    let names = ["basic", "pro"]
    for (widget, name) in zip(widgets, names) { widget.buttonWidgetState = name == option ? .onState : .offState }
    file = document.dataRepresentation()!
  }
  let url = FileManager.default.temporaryDirectory.appendingPathComponent("\(UUID()).pdf")
  try file.write(to: url)
  let shown = ColorSchemeDocument(url: url)!
  let form = DocumentForm(document: shown)
  let widget = shown.page(at: 0)!.annotations.filter { $0.fieldName == "plan" }[1] as! FormWidgetAnnotation
  widget.buttonWidgetState = .onState
  form.noteChange(of: widget)
  let outcome: String
  do {
    let data = try PDFDocument(url: url)!.data(filledIn: FormSnapshot(changesOf: form), options: [:])
    let plan = markedButtons(of: PDFDocument(data: data)!.page(at: 0)!).filter { $0.hasPrefix("plan") }
    outcome = plan == ["plan 1"] ? "written" : "SHOWN ON: \(plan)"
  } catch let failure as PdfMethodFailure where failure.code == .ioError { outcome = "refused" }
  let expected: String
  if #available(iOS 27, *) { expected = "refused" } else { expected = "written" }
  print("  \(outcome == expected ? "written before iOS 27, refused since" : outcome)")
}

/// The same for the first option of groups where not every option lost its
/// name, or none had one.
func describePartlyNamelessOptions() throws {
  let widget = { (left: Int, appearance: String) in
    "<< /Type /Annot /Subtype /Widget /FT /Btn /AS /Off /Rect [ \(left) 300 \(left + 20) 320 ] /Parent 9 0 R \(appearance) >>"
  }
  let named = "/AP << /N << /Off 5 0 R /Yes 5 0 R >> >>"
  let nameless = "/AP << /N 5 0 R >>"
  let offOnly = "/AP << /N << /Off 5 0 R >> >>"
  let group = "<< /FT /Btn /Ff 49152 /T (plan) /V /Off /Kids [ 6 0 R 7 0 R ] >>"
  let secondPage = "<< /Type /Page /Parent 2 0 R /MediaBox [ 0 0 300 400 ] /Contents 4 0 R /Annots [ 7 0 R ] >>"
  let cases: [(String, Bool, [String])] = [
    ("one of them, beside an option named Yes", true, form(annotations: "6 0 R 7 0 R", objects: [widget(50, named), widget(100, nameless), "null", group])),
    ("no appearances", true, form(annotations: "6 0 R 7 0 R", objects: [widget(50, ""), widget(100, ""), "null", group])),
    ("only off appearances", true, form(annotations: "6 0 R 7 0 R", objects: [widget(50, offOnly), widget(100, offOnly), "null", group])),
    ("one option, repeated on the next page", false, form(
      annotations: "6 0 R", objects: [widget(50, nameless), widget(50, nameless), secondPage, group], pages: "3 0 R 8 0 R")),
  ]
  for (label, isRefusedSince27, objects) in cases {
    let url = FileManager.default.temporaryDirectory.appendingPathComponent("\(UUID()).pdf")
    try pdf(objects).write(to: url)
    let shown = ColorSchemeDocument(url: url)!
    let form = DocumentForm(document: shown)
    let option = shown.page(at: 0)!.annotations[0] as! FormWidgetAnnotation
    option.buttonWidgetState = .onState
    form.noteChange(of: option)
    let outcome: String
    do {
      _ = try PDFDocument(url: url)!.data(filledIn: FormSnapshot(changesOf: form), options: [:])
      outcome = "written"
    } catch let failure as PdfMethodFailure where failure.code == .ioError { outcome = "refused" }
    var expected = "written"
    if #available(iOS 27, *), isRefusedSince27 { expected = "refused" }
    let known = isRefusedSince27 ? "written before iOS 27, refused since" : "written"
    print("  \(label): \(outcome == expected ? known : "WRONGLY \(outcome)")")
  }
}

/// The buttons PDFKit draws with a mark in the middle, as "<field> <option>".
private func markedButtons(of page: PDFPage) -> [String] {
  var options: [String: Int] = [:]
  return page.annotations.filter { $0.type == "Widget" && $0.widgetFieldType == .button }.compactMap { widget in
    let name = widget.fieldName ?? ""
    let option = options[name, default: 0]
    options[name] = option + 1
    let middle = widget.bounds.insetBy(dx: widget.bounds.width * 0.3, dy: widget.bounds.height * 0.3)
    let side = 20
    let context = CGContext(
      data: nil, width: side, height: side, bitsPerComponent: 8, bytesPerRow: side, space: CGColorSpaceCreateDeviceGray(), bitmapInfo: 0)!
    context.setFillColor(gray: 1, alpha: 1)
    context.fill(CGRect(x: 0, y: 0, width: side, height: side))
    context.scaleBy(x: CGFloat(side) / middle.width, y: CGFloat(side) / middle.height)
    context.translateBy(x: -middle.minX, y: -middle.minY)
    page.draw(with: .mediaBox, to: context)
    let pixels = UnsafeBufferPointer(start: context.data!.assumingMemoryBound(to: UInt8.self), count: side * side)
    return pixels.filter { $0 < 160 }.count > side ? "\(name) \(option)" : nil
  }
}

/// Arrays nested deeper than `PdfFileReader` follows. Before iOS 27 PDFKit
/// writes the state itself; since, the export must fail and leave the file
/// that is there.
func describeUnamendableForm() throws {
  let nested = String(repeating: "[ ", count: 80) + String(repeating: "] ", count: 80)
  let widget = "<< /Type /Annot /Subtype /Widget /FT /Btn /T (agree) /Rect [ 50 300 70 320 ] /Nested \(nested)"
  for isOn in [true, false] {
    let state = isOn ? "Off" : "Yes"
    let file = pdf(form(annotations: "6 0 R", objects: ["\(widget) /AS /\(state) /V /\(state) /AP << /N << /Off 5 0 R /Yes 5 0 R >> >> >>"]))
    let url = FileManager.default.temporaryDirectory.appendingPathComponent("\(UUID()).pdf")
    try file.write(to: url)
    let form = DocumentForm(document: ColorSchemeDocument(url: url)!)
    try form.setValues([NativePdfFormValue(name: "agree", isChecked: isOn)])
    let destination = FileManager.default.temporaryDirectory.appendingPathComponent("\(UUID()).pdf")
    try Data("earlier export".utf8).write(to: destination)
    let outcome: String
    do {
      try PDFDocument(url: url)!.write(filledIn: FormSnapshot(changesOf: form), options: [:], to: destination)
      let written = CGPDFDocument(destination as CFURL)!
      outcome = withExtendedLifetime(written) {
        let widget = dictionaries("Annots", in: written.page(at: 1)!.dictionary!)[0]
        return (pdfName("AS", in: widget) ?? "Off") == (isOn ? "Yes" : "Off") ? "written" : "WRONG STATE"
      }
    } catch let failure as PdfMethodFailure where failure.code == .ioError {
      outcome = try Data(contentsOf: destination) == Data("earlier export".utf8) ? "refused" : "REFUSED, EARLIER FILE LOST"
    }
    let expected: String
    if #available(iOS 27, *) { expected = "refused" } else { expected = "written" }
    print("  turned \(isOn ? "on" : "off"): \(outcome == expected ? "written before iOS 27, refused since" : outcome)")
  }
}

/// A change to a field the file to write does not have.
func describeMissingField() throws {
  for value in [NativePdfFormValue(name: "agree", isChecked: true), NativePdfFormValue(name: "name", text: "Ada")] {
    // A new form each time: a form keeps its earlier changes.
    let form = DocumentForm(document: ColorSchemeDocument(url: fixtures.appendingPathComponent("forms.pdf"))!)
    try form.setValues([value])
    let destination = FileManager.default.temporaryDirectory.appendingPathComponent("\(UUID()).pdf")
    try Data("earlier export".utf8).write(to: destination)
    let other = PDFDocument(url: fixtures.appendingPathComponent("sample.pdf"))!
    do {
      try other.write(filledIn: FormSnapshot(changesOf: form), options: [:], to: destination)
      print("  \(value.name): WRITTEN WITHOUT IT")
    } catch let failure as PdfMethodFailure {
      let isKept = try Data(contentsOf: destination) == Data("earlier export".utf8)
      print("  \(value.name): \(failure.code == .ioError ? "refused" : "\(failure)"), earlier file \(isKept ? "kept" : "LOST")")
    }
  }
}

/// Whether `startxref` and every `/Prev` point at a cross-reference table:
/// CGPDFDocument quietly repairs a file where they don't.
private func sections(of file: Data) -> String {
  func number(after keyword: String, in range: Range<Data.Index>, _ options: Data.SearchOptions = []) -> Int? {
    guard let found = file.range(of: Data(keyword.utf8), options: options, in: range) else { return nil }
    let digits = file[found.upperBound...].drop { $0 == 32 || $0 == 10 || $0 == 13 }.prefix { (48...57).contains($0) }
    return Int(String(decoding: digits, as: UTF8.self))
  }
  var next = number(after: "startxref", in: file.startIndex..<file.endIndex, .backwards)
  while let offset = next {
    guard offset < file.count, file[offset...].starts(with: Data("xref".utf8)) else { return "broken sections" }
    let end = file.range(of: Data("startxref".utf8), in: offset..<file.endIndex)!.upperBound
    let trailer = file.range(of: Data("trailer".utf8), in: offset..<end)!.upperBound
    next = number(after: "/Prev", in: trailer..<end)
  }
  return "sound sections"
}

private func form(annotations: String, objects: [String], pages: String = "3 0 R", count: Int? = nil, contents: String = "<< /Length 1 >>\nstream\nq\nendstream") -> [String] {
  [
    "<< /Type /Catalog /Pages 2 0 R /AcroForm << /Fields [ \(annotations.contains("<<") ? "" : annotations) ] >> >>",
    "<< /Type /Pages /Kids [ \(pages) ] /Count \(count ?? pages.components(separatedBy: "R").count - 1) >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [ 0 0 300 400 ] /Contents 4 0 R /Annots [ \(annotations) ] >>",
    contents,
    "<< /Type /XObject /Subtype /Form /BBox [ 0 0 20 20 ] /Length 1 >>\nstream\nq\nendstream",
  ] + objects
}

private func pdf(_ objects: [String]) -> Data {
  var text = "%PDF-1.4\n"
  var table = "xref\n0 \(objects.count + 1)\n0000000000 65535 f \n"
  for (index, object) in objects.enumerated() {
    table += String(format: "%010d 00000 n \n", text.utf8.count)
    text += "\(index + 1) 0 obj\n\(object)\nendobj\n"
  }
  let start = text.utf8.count
  text += table + "trailer\n<< /Root 1 0 R /Size \(objects.count + 1) >>\nstartxref\n\(start)\n%%EOF\n"
  return Data(text.utf8)
}

// MARK: CGPDF

private func dictionary(_ key: String, in parent: CGPDFDictionaryRef) -> CGPDFDictionaryRef? {
  var value: CGPDFDictionaryRef?
  return CGPDFDictionaryGetDictionary(parent, key, &value) ? value : nil
}

private func dictionaries(_ key: String, in parent: CGPDFDictionaryRef) -> [CGPDFDictionaryRef] {
  var array: CGPDFArrayRef?
  guard CGPDFDictionaryGetArray(parent, key, &array), let array else { return [] }
  return (0..<CGPDFArrayGetCount(array)).compactMap { index in
    var value: CGPDFDictionaryRef?
    return CGPDFArrayGetDictionary(array, index, &value) ? value : nil
  }
}

private func pdfName(_ key: String, in parent: CGPDFDictionaryRef) -> String? {
  var value: UnsafePointer<CChar>?
  return CGPDFDictionaryGetName(parent, key, &value) ? value.map { String(cString: $0) } : nil
}

private func string(_ key: String, in parent: CGPDFDictionaryRef) -> String? {
  var value: CGPDFStringRef?
  return CGPDFDictionaryGetString(parent, key, &value) ? value.flatMap { CGPDFStringCopyTextString($0) as String? } : nil
}

/// An entry of a widget or, when it has none, of its field.
private func fieldEntry(_ widget: CGPDFDictionaryRef, _ entry: (CGPDFDictionaryRef) -> String?) -> String? {
  if let parent = dictionary("Parent", in: widget), let value = entry(parent) { return value }
  return entry(widget)
}

private func rect(_ widget: CGPDFDictionaryRef) -> (Int, Int) {
  var array: CGPDFArrayRef?
  var x: CGPDFReal = 0, y: CGPDFReal = 0
  guard CGPDFDictionaryGetArray(widget, "Rect", &array), let array else { return (0, 0) }
  CGPDFArrayGetNumber(array, 0, &x)
  CGPDFArrayGetNumber(array, 1, &y)
  return (-Int(y), Int(x))
}

private func appearanceStates(of widget: CGPDFDictionaryRef) -> String {
  guard let normal = dictionary("AP", in: widget).flatMap({ dictionary("N", in: $0) }) else { return "one for all" }
  var names: [String] = []
  CGPDFDictionaryApplyBlock(normal, { key, _, _ in
    names.append(String(cString: key))
    return true
  }, nil)
  return names.sorted().joined(separator: " ")
}

private func contentStreams(of page: CGPDFDictionaryRef) -> [CGPDFStreamRef?] {
  var stream: CGPDFStreamRef?
  if CGPDFDictionaryGetStream(page, "Contents", &stream) { return [stream] }
  var array: CGPDFArrayRef?
  guard CGPDFDictionaryGetArray(page, "Contents", &array), let array else { return [nil] }
  return (0..<CGPDFArrayGetCount(array)).map { index in
    var stream: CGPDFStreamRef?
    return CGPDFArrayGetStream(array, index, &stream) ? stream : nil
  }
}

private func contentLength(of page: CGPDFDictionaryRef) -> Int {
  contentStreams(of: page).compactMap { $0 }.reduce(0) { sum, stream in
    var format = CGPDFDataFormat.raw
    return sum + ((CGPDFStreamCopyData(stream, &format) as Data?)?.count ?? 0)
  }
}

private func emptyContents(of page: CGPDFDictionaryRef) -> String {
  contentStreams(of: page).contains { $0 == nil } ? "a content object is not a stream" : "every content object is a stream"
}
