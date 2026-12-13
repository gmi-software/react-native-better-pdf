import Foundation

/// A downloaded copy of a remote document in the `DocumentCacheStore`, or
/// (`isDetached`) outside it: the result of a download that `clear` or
/// `remove` detached, kept only for the requests that were waiting for it.
struct CachedCopy {
  let fileURL: URL
  let mode: PdfCacheMode
  let metadata: CacheMetadata
  var isDetached = false
}
