package com.margelo.nitro.betterpdf

/**
 * After its long press, `GestureDetector` ignores every move and the fling
 * of the gesture, so a finger held still and then dragged would not scroll.
 * This tells the view when to hand the detector a fresh `ACTION_DOWN` at the
 * original down point: on the first move past the touch slop, the same test
 * the detector uses, so that move starts a scroll from touch down at once
 * and the gesture can no longer end as a tap or a second long press.
 */
internal class LongPressRearm(private val touchSlop: Int) {
  var downX = 0f
    private set
  var downY = 0f
    private set
  private var isLongPressed = false

  fun down(x: Float, y: Float) {
    downX = x
    downY = y
    isLongPressed = false
  }

  fun longPressed() {
    isLongPressed = true
  }

  /** The gesture ended or became a pinch. */
  fun end() {
    isLongPressed = false
  }

  /**
   * True once per long press, for the move that should be preceded by a down
   * at [downX], [downY]. [slopMultiplier]: the detector's ambiguous-gesture
   * multiplier when the move is classified ambiguous; it raises its slop by it.
   */
  fun shouldRearm(x: Float, y: Float, slopMultiplier: Float = 1f): Boolean {
    if (!isLongPressed) return false
    val dx = (x - downX).toInt()
    val dy = (y - downY).toInt()
    val slopSquare = (touchSlop * touchSlop * (slopMultiplier * slopMultiplier)).toInt()
    if (dx * dx + dy * dy <= slopSquare) return false
    isLongPressed = false
    return true
  }
}
