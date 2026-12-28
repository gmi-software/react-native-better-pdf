import PDFKit

extension PDFDocument {
  /// This document — an instance only the calling thread uses — filled in
  /// and written as a file. Throws when the file is known not to have a
  /// change; a button that can't be checked does not fail it.
  func data(filledIn form: FormSnapshot?, options: [PDFDocumentWriteOption: Any]) throws -> Data {
    // Since iOS 27, PDFKit writes a button whose state was set with one
    // appearance instead of one per state, and `/AS` as it was (measured on
    // 27.2): other viewers show it off, or a radio group's old choice. A
    // button nothing was set on is written as in the file, so buttons get
    // their states after PDFKit has written the rest.
    let setsButtonsAfterwards: Bool
    if #available(iOS 27, *) { setsButtonsAfterwards = true } else { setsButtonsAfterwards = false }

    let missing = form?.apply(to: self) { $0.button == nil || !setsButtonsAfterwards } ?? []
    if !missing.isEmpty { throw Self.lostChanges(on: missing.map(\.page)) }
    var data = try written(options: options)
    guard setsButtonsAfterwards else { return data }

    guard let form, !form.buttons.isEmpty else {
      data.append(data.settingStates(of: [], passwords: []).update)
      return data
    }
    let passwords = [options[.ownerPasswordOption], options[.userPasswordOption]].compactMap { $0 as? String }
    var (update, unset) = data.settingStates(of: form.buttons, passwords: passwords)
    if !unset.isEmpty {
      // PDFKit draws the rest itself. Most often a form exported on iOS 27
      // before, whose buttons have one appearance already.
      let indistinct = data.radioButtonsOnTogether(form.buttons, passwords: passwords)
      let missing = form.redraw(unset, in: self)
      if !indistinct.isEmpty || !missing.isEmpty { throw Self.lostChanges(on: indistinct.map(\.page) + missing.map(\.page)) }
      data = Data() // Not both files in memory.
      data = try written(options: options)
      (update, _) = data.settingStates(of: form.buttons, passwords: passwords, acceptsOneAppearance: true)
    }
    data.append(update)
    let lost = WrittenForm(data, passwords: passwords).map { written in
      form.buttons.filter { written.outcome(of: $0) == .lost }
    } ?? []
    if !lost.isEmpty { throw Self.lostChanges(on: lost.map(\.page)) }
    return data
  }

  /// [data(filledIn:options:)] in a file: one that is there stays as it is
  /// unless the whole document was written.
  func write(filledIn form: FormSnapshot?, options: [PDFDocumentWriteOption: Any], to destination: URL) throws {
    try data(filledIn: form, options: options).write(to: destination, options: .atomic)
  }

  private static func lostChanges(on pages: [Int]) -> PdfMethodFailure {
    let list = Set(pages).sorted().map(String.init).joined(separator: ", ")
    return PdfMethodFailure(.ioError, "Changes to form fields could not be written (page indexes: \(list))")
  }

  private func written(options: [PDFDocumentWriteOption: Any]) throws -> Data {
    guard let data = dataRepresentation(options: options) else {
      throw PdfMethodFailure(.ioError, "The document could not be written")
    }
    return data
  }
}

private extension Data {
  /// Those of [buttons] that PDFKit has turned on together though their radio
  /// group allows one: options without a name in the file, often lost in an
  /// earlier export. On different pages they can be one option, repeated.
  func radioButtonsOnTogether(_ buttons: [PdfFileAmendment.Button], passwords: [String]) -> [PdfFileAmendment.Button] {
    let groups = Dictionary(grouping: buttons.filter(\.isOn)) { [$0.name, String($0.page)] }.values.filter { $0.count > 1 }
    guard !groups.isEmpty, let form = WrittenForm(self, passwords: passwords) else { return [] }
    return groups.filter { $0.contains(where: form.hasNoName) }.flatMap { $0 }
  }

  /// What to append to this file, and the [buttons] that does not cover.
  func settingStates(
    of buttons: [PdfFileAmendment.Button], passwords: [String], acceptsOneAppearance: Bool = false
  ) -> (update: Data, unset: [PdfFileAmendment.Button]) {
    let form = buttons.isEmpty ? nil : WrittenForm(self, passwords: passwords)
    return withUnsafeBytes {
      guard let amendment = try? PdfFileAmendment(
        to: $0.bindMemory(to: UInt8.self), buttons: buttons, in: form, acceptsOneAppearance: acceptsOneAppearance
      ) else { return (Data(), buttons) }
      return (amendment.update, amendment.unset)
    }
  }
}
