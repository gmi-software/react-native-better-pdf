import Foundation

/// How far auto-scroll moves the content in each frame, in whole pixels:
/// `UIScrollView` rounds its offset to them, so smaller steps get lost.
/// Follows the same rules as Android's `AutoScroller.kt`.
struct AutoScroller {
  private var lastFrame: CFTimeInterval?
  /// Distance due and not moved yet, in pixels.
  private var due = Self.headStart

  /// Whole pixels to move in the frame at `time`; report what came of them to `moved`.
  mutating func pixelsDue(at time: CFTimeInterval, pixelsPerSecond: Double) -> Double {
    if let lastFrame {
      // A stalled frame must not turn into a jump.
      due += pixelsPerSecond * min(time - lastFrame, Self.maxFrameTime)
    }
    lastFrame = time
    return due.rounded(.towardZero)
  }

  /// The content moved by `pixels`.
  mutating func moved(_ pixels: Double) {
    due -= pixels
  }

  /// Off the rounding edge, where a microsecond of jitter turns steps of 3, 3, 3 into 2, 4, 3.
  private static let headStart = 0.45
  private static let maxFrameTime: CFTimeInterval = 0.1
}
