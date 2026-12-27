import PDFKit
import UIKit

/// Places `PdfPageOverlay` views — React views in a layer above the PDF
/// view, a sibling in the same box — on their pages. Run on every frame
/// the document moves (scroll, zoom, layout), so overlays follow their
/// pages without JS. Views are found by their `nativeID` (which React
/// Native keeps as `nativeId` on its component views; read through KVC, as
/// the class is not visible to Swift) and cached until they leave the
/// layer. `OverlayPlacement` takes each one's changes back.
final class PageOverlays {
  var placements: [PdfOverlayPlacement] = []
  var layerId: String? {
    didSet {
      if layerId != oldValue {
        layer = nil
        release()
      }
    }
  }

  /// An overlay left the window and was released. React Native also moves
  /// views that way (reordered children), so it may need its place back.
  var overlayLeftWindow: (() -> Void)?

  private weak var layer: UIView?
  private var placed: [String: WeakPlacement] = [:]

  /// Places every overlay for the current scroll position and zoom.
  func layout(pdfView: PDFView, container: UIView) {
    guard !placements.isEmpty, let layer = findLayer(near: container), layer.window != nil else { return }
    // No document (loading, failed): every overlay hides.
    let document = pdfView.document
    let pageCount = document?.pageCount ?? 0
    let visible = Set(pdfView.visiblePages.map { ObjectIdentifier($0) })
    for placement in placements {
      guard let overlay = overlay(for: placement.id, in: layer), let view = overlay.view,
            let parent = view.superview else { continue }
      guard placement.page >= 0, placement.page < Double(pageCount),
            let page = document?.page(at: Int(placement.page)),
            visible.contains(ObjectIdentifier(page)) else {
        view.isHidden = true
        continue
      }
      // PDF points from the page's top-left, as onPageTap reports them.
      let pageRect = page.pageRect(
        fromTopLeft: CGRect(x: placement.x, y: placement.y, width: placement.width, height: placement.height),
        box: pdfView.displayBox
      )
      // Into the coordinates of the overlay's parent (the layer, or a view in it).
      let rect = parent.convert(pdfView.convert(pageRect, from: page), from: pdfView)
      place(overlay, view, in: rect, scalesWithZoom: placement.scalesWithZoom)
      view.isHidden = false
    }
  }

  /// Gives every overlay back as React Native laid it out: off screen.
  func release() {
    for overlay in placed.values { overlay.placement?.release() }
    placed.removeAll()
  }

  /// Transforms `view` (laid out at the overlay's size in points) so it
  /// covers `rect`, or — not scaling — so its top-left corner is there.
  private func place(_ overlay: OverlayPlacement, _ view: UIView, in rect: CGRect, scalesWithZoom: Bool) {
    let size = view.bounds.size
    guard size.width > 0, size.height > 0 else { return }
    let scale = scalesWithZoom ? rect.width / size.width : 1
    let target = CGPoint(x: rect.minX + size.width * scale / 2, y: rect.minY + size.height * scale / 2)
    // UIView transforms apply around the centre the layout gave the view.
    let center = view.center
    overlay.apply(
      CGAffineTransform(translationX: target.x - center.x, y: target.y - center.y).scaledBy(x: scale, y: scale),
      to: view
    )
  }

  private func findLayer(near container: UIView) -> UIView? {
    if let layer, layer.window != nil, Self.nativeId(of: layer) == layerId { return layer }
    guard let layerId else { return nil }
    // container → React Native's view for PdfView's native component → the box.
    var ancestor = container.superview
    for _ in 0..<3 {
      guard let current = ancestor else { break }
      if let found = current.subviews.first(where: { Self.nativeId(of: $0) == layerId }) {
        layer = found
        release()
        return found
      }
      ancestor = current.superview
    }
    return nil
  }

  private func overlay(for id: String, in layer: UIView) -> OverlayPlacement? {
    if let cached = placed[id]?.placement, let view = cached.view,
       view.isDescendant(of: layer), Self.nativeId(of: view) == id {
      return cached
    }
    placed[id]?.placement?.release()
    guard let found = Self.descendant(of: layer, nativeId: id) else { return nil }
    let overlay = OverlayPlacement(view: found)
    overlay.leftWindow = { [weak self] in self?.overlayLeftWindow?() }
    placed[id] = WeakPlacement(placement: overlay)
    return overlay
  }

  private static func descendant(of root: UIView, nativeId: String) -> UIView? {
    var queue = root.subviews
    while !queue.isEmpty {
      let view = queue.removeFirst()
      if Self.nativeId(of: view) == nativeId { return view }
      queue.append(contentsOf: view.subviews)
    }
    return nil
  }

  private static func nativeId(of view: UIView) -> String? {
    guard view.responds(to: nativeIdSelector) else { return nil }
    return view.value(forKey: "nativeId") as? String
  }

  private static let nativeIdSelector = NSSelectorFromString("nativeId")
}

private struct WeakPlacement {
  weak var placement: OverlayPlacement?
}

/// The transform and visibility set on an overlay's React view, taken back
/// before React Native can use that view for something else: it recycles
/// removed views, also within one mount, and resets only what it set itself.
/// No callback tells that an overlay is being removed, so this is a subview
/// of it, which UIKit notifies while it leaves the window.
private final class OverlayPlacement: UIView {
  private(set) weak var view: UIView?
  var leftWindow: (() -> Void)?
  private var reactTransform = CATransform3DIdentity
  private var appliedTransform: CATransform3D?

  init(view: UIView) {
    self.view = view
    super.init(frame: .zero)
    isHidden = true
    view.addSubview(self)
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) {
    fatalError("init(coder:) is not supported")
  }

  func apply(_ transform: CGAffineTransform, to view: UIView) {
    if !isApplied(to: view) { reactTransform = view.layer.transform }
    view.transform = transform
    appliedTransform = view.layer.transform
  }

  func release() {
    if let view {
      view.isHidden = false
      if isApplied(to: view) { view.layer.transform = reactTransform }
    }
    view = nil
    removeFromSuperview()
  }

  /// The overlay's window, not this view's: React Native can move an
  /// overlay's subviews through a container that is not in the window yet.
  override func didMoveToWindow() {
    super.didMoveToWindow()
    guard let view, view.window == nil else { return }
    release()
    leftWindow?()
  }

  /// False before the first placement and after React set a transform itself.
  private func isApplied(to view: UIView) -> Bool {
    guard let appliedTransform else { return false }
    return CATransform3DEqualToTransform(view.layer.transform, appliedTransform)
  }
}
