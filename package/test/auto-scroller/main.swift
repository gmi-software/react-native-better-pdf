// Runs ios/AutoScroller.swift for autoScroller.test.ts: `<speed> <hz> <frames>`
// prints the pixels moved in each frame.
import Foundation

let arguments = CommandLine.arguments.dropFirst().compactMap(Double.init)
let (speed, hz, frames) = (arguments[0], arguments[1], Int(arguments[2]))
var scroller = AutoScroller()
var steps: [Double] = []
for frame in 0...frames {
  // Frame times waver by a few microseconds, as a display link's do.
  let jitter = frame % 3 == 1 ? 0.000_02 : 0
  let pixels = scroller.pixelsDue(at: 1000 + Double(frame) / hz + jitter, pixelsPerSecond: speed)
  scroller.moved(pixels)
  steps.append(pixels)
}
print(steps.map { String(Int($0)) }.joined(separator: " "))
