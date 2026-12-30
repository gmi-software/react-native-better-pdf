package com.margelo.nitro.betterpdf

/** A load/render failure, convertible to the JS-facing [PdfError]. */
class PdfFailure(
  val code: PdfErrorCode,
  override val message: String,
  val page: Int? = null,
  val httpStatus: Int? = null,
  cause: Throwable? = null,
  /** The view's source that could not be loaded. */
  val sourceIndex: Int? = null,
) : Exception(message, cause) {
  /** This failure, of the view's source [index]. */
  fun ofSource(index: Int): PdfFailure = PdfFailure(code, message, page, httpStatus, cause, sourceIndex = index)

  fun toPdfError(): PdfError =
    PdfError(
      code = code,
      message = message,
      page = page?.toDouble(),
      sourceIndex = sourceIndex?.toDouble(),
      httpStatus = httpStatus?.toDouble(),
      // Platform texts may quote a source URI, not always as the app spelled it.
      nativeDescription = cause?.let { "${it.javaClass.simpleName}: ${it.message}".redactingUris() },
    )

  companion object {
    /** [cause]'s failure: `storage-full` when it is that, else [code] with [message]. */
    fun of(cause: Throwable, code: PdfErrorCode, message: String, sourceIndex: Int? = null): PdfFailure =
      if (cause.isStorageFull()) {
        PdfFailure(PdfErrorCode.STORAGE_FULL, "$message: no space is left on the device", cause = cause, sourceIndex = sourceIndex)
      } else {
        PdfFailure(code, message, cause = cause, sourceIndex = sourceIndex)
      }
  }
}
