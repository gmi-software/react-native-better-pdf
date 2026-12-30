import Foundation

/// `page` from JS as an index of a document of `pageCount` pages. Throws
/// for a page that is not a whole page of the document (rejected rather
/// than rounded or clamped).
func requirePage(_ page: Double, pageCount: Int) throws -> Int {
  guard page.isFinite, page == page.rounded(.down), page >= 0, page < Double(pageCount) else {
    throw PdfMethodFailure(.invalidArgument, "Page \(page) is outside the document (0–\(pageCount - 1))")
  }
  return Int(page)
}
