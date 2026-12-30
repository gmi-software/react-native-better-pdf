import PDFKit

extension PDFPage {
  /// The page's text in reading order, with line ends as "\n" and without
  /// blank space around the text or at a line's end, as on Android; ""
  /// without text.
  var text: String {
    (string ?? "")
      .replacingOccurrences(of: "\r\n?", with: "\n", options: .regularExpression)
      .split(separator: "\n", omittingEmptySubsequences: false)
      .map { line in line.lastIndex { !$0.isWhitespace }.map { line[...$0] } ?? "" }
      .joined(separator: "\n")
      .trimmingCharacters(in: .whitespacesAndNewlines)
  }
}
