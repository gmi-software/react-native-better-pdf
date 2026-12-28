import CoreGraphics

extension CGRect {
  /// PDFKit writes coordinates with a few decimals.
  func isClose(to other: CGRect) -> Bool { distance(to: other) < 0.1 }

  /// The furthest any side is from [other]'s.
  func distance(to other: CGRect) -> CGFloat {
    max(Swift.abs(minX - other.minX), Swift.abs(minY - other.minY), Swift.abs(maxX - other.maxX), Swift.abs(maxY - other.maxY))
  }
}
