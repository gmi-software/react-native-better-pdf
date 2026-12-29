package com.margelo.nitro.betterpdf

/**
 * One document's [AnnotationLayer], written with [write] once, by the first
 * that needs it. Thread-safe. A layer that cannot be written is none: the
 * document shows without it.
 */
internal class AnnotationLayerCache(
  private val write: (pageCount: Int, isCancelled: () -> Boolean) -> AnnotationLayer?,
) : AutoCloseable {
  private val writing = Any()
  private var isWritten = false
  @Volatile private var isClosed = false

  /** The layer, once written. */
  @Volatile var current: AnnotationLayer? = null
    private set

  /** The layer; null when there is nothing to draw, or it could not be written. Blocking. */
  fun get(pageCount: Int): AnnotationLayer? = synchronized(writing) {
    if (isWritten || isClosed) return current
    isWritten = true
    val layer = try {
      write(pageCount) { isClosed }
    } catch (_: Exception) {
      null
    } catch (_: OutOfMemoryError) {
      null
    }
    synchronized(this) {
      if (!isClosed) current = layer else layer?.close()
    }
    current
  }

  override fun close() = synchronized(this) {
    isClosed = true
    current?.close()
    current = null
  }
}
