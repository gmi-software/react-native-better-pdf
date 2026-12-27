import UIKit

/// Calls `onFrame` with each frame's presentation time for as long as it lives.
final class FrameTicker {
  private let onFrame: (CFTimeInterval) -> Void
  private var link: CADisplayLink?

  init(onFrame: @escaping (CFTimeInterval) -> Void) {
    self.onFrame = onFrame
    let target = Target()
    target.ticker = self
    let link = CADisplayLink(target: target, selector: #selector(Target.step(_:)))
    link.add(to: .main, forMode: .common)
    self.link = link
  }

  deinit {
    link?.invalidate()
  }

  /// A display link retains its target.
  private final class Target: NSObject {
    weak var ticker: FrameTicker?

    @objc func step(_ link: CADisplayLink) {
      ticker?.onFrame(link.targetTimestamp)
    }
  }
}
