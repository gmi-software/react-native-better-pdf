package com.margelo.nitro.betterpdf

import java.io.File

/**
 * A downloaded copy of a remote document in the [DocumentCacheStore], or
 * ([isDetached]) outside it: the result of a download that `clear` or
 * `remove` detached, kept only for the requests that were waiting for it.
 */
internal data class CachedCopy(
  val file: File,
  val mode: PdfCacheMode,
  val metadata: CacheMetadata,
  val isDetached: Boolean = false,
)
