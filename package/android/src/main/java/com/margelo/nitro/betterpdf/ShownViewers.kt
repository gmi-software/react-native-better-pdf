package com.margelo.nitro.betterpdf

/**
 * The viewers on screen in this process, which share one memory budget
 * ([MemoryBudgets]). When one is shown or stops being shown, the others hear
 * of it ([onShareChanged]) so their caches follow their new share.
 *
 * UI thread only, like everything the budgets size.
 */
class ShownViewers<T : Any>(private val onShareChanged: (T) -> Unit) {
  private val members = LinkedHashSet<T>()

  val count: Int get() = members.size

  fun update(viewer: T, shown: Boolean) {
    val changed = if (shown) members.add(viewer) else members.remove(viewer)
    if (!changed) return
    for (other in members.toList()) if (other !== viewer) onShareChanged(other)
  }
}
