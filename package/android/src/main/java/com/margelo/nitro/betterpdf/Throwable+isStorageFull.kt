package com.margelo.nitro.betterpdf

/**
 * Whether a write failed because the device, or the app's quota, has no
 * space left. Told by the system's text for the error: it is in the message
 * of the platform's exceptions (`write failed: ENOSPC (No space left on
 * device)`) and of the native code's, which carry no error number.
 */
internal fun Throwable.isStorageFull(): Boolean =
  generateSequence(this) { it.cause }.take(MAX_CAUSES).any { error ->
    val message = error.message ?: return@any false
    STORAGE_FULL_TEXTS.any { it in message }
  }

/** ENOSPC and EDQUOT ("Quota exceeded" or "Disc quota exceeded"). */
private val STORAGE_FULL_TEXTS = listOf("No space left on device", "uota exceeded")

/** A cause chain can be a cycle. */
private const val MAX_CAUSES = 8
