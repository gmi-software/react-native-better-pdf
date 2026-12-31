// Renders every page of a PDF to PNG with PDFKit (the engine the library uses on iOS).
// usage: swift render-pages.swift <in.pdf> <out-dir> <pixel-width>
import Foundation
import PDFKit
import AppKit

let args = CommandLine.arguments
guard args.count == 4, let doc = PDFDocument(url: URL(fileURLWithPath: args[1])),
      let width = Double(args[3]) else { fatalError("usage") }
let name = URL(fileURLWithPath: args[1]).deletingPathExtension().lastPathComponent
for index in 0..<doc.pageCount {
  guard let page = doc.page(at: index) else { continue }
  let box = page.bounds(for: .mediaBox)
  let scale = width / Double(box.width)
  let w = Int(width), h = Int((Double(box.height) * scale).rounded())
  let rep = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: w, pixelsHigh: h,
    bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false,
    colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
  let ctx = NSGraphicsContext(bitmapImageRep: rep)!
  let cg = ctx.cgContext
  cg.setFillColor(CGColor(red: 1, green: 1, blue: 1, alpha: 1))
  cg.fill(CGRect(x: 0, y: 0, width: w, height: h))
  cg.scaleBy(x: CGFloat(scale), y: CGFloat(scale))
  page.draw(with: .mediaBox, to: cg)
  let out = "\(args[2])/\(name)-\(index + 1).png"
  try! rep.representation(using: .png, properties: [:])!.write(to: URL(fileURLWithPath: out))
  print(out, w, h, "box", box.width, box.height)
}
