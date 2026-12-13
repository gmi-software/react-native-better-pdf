package com.margelo.nitro.betterpdf

/**
 * Quarter-scale copies of pages the page cache evicted, a byte-capped LRU.
 * [onDrop] also receives a copy too large to keep. UI thread only.
 */
class LowResCopies<V : Any>(
  capBytes: Long,
  private val sizeOf: (V) -> Long,
  private val onDrop: (V) -> Unit,
) {
  private val copies = LruByteCache<Int, V>(capBytes, sizeOf) { _, copy -> onDrop(copy) }

  val capBytes: Long get() = copies.budgetBytes
  val sizeBytes: Long get() = copies.sizeBytes
  val count: Int get() = copies.count
  val pages: Set<Int> get() = copies.keys

  fun get(page: Int): V? = copies.get(page)

  fun put(page: Int, copy: V) {
    if (sizeOf(copy) > copies.budgetBytes) {
      onDrop(copy)
      return
    }
    copies.put(page, copy)
  }

  fun remove(page: Int) = copies.remove(page)

  fun removeIf(predicate: (Int) -> Boolean) {
    copies.keys.filter(predicate).forEach(copies::remove)
  }

  fun setCap(bytes: Long) = copies.updateBudget(bytes)

  fun clear() = copies.clear()
}
