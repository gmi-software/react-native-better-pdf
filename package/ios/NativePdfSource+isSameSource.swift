import NitroModules

extension NativePdfSource {
  /// Whether two sources show the same document, so a re-sent source never
  /// reloads. Sources with a `cacheKey` are the same document when their
  /// keys are equal, whatever their `uri` and headers (signed URLs, rotating
  /// tokens). Cache options alone never reload; a changed password does.
  /// Base64 sources compare by buffer.
  func isSameSource(as other: NativePdfSource) -> Bool {
    guard isSameBuffer(base64, other.base64) else { return false }
    guard (password ?? "") == (other.password ?? "") else { return false }
    if cacheKey != nil || other.cacheKey != nil { return cacheKey == other.cacheKey }
    return uri == other.uri && (headers ?? [:]) == (other.headers ?? [:])
  }

  fileprivate func isEqualSource(as other: NativePdfSource) -> Bool {
    isSameSource(as: other) && uri == other.uri && (headers ?? [:]) == (other.headers ?? [:])
      && cacheKey == other.cacheKey && cache == other.cache && maxAgeMs == other.maxAgeMs
  }
}

extension Optional where Wrapped == [NativePdfSource] {
  /// Whether two lists of sources show the same documents, in order.
  func isSameSources(as other: [NativePdfSource]?) -> Bool {
    allPairs(other) { $0.isSameSource(as: $1) }
  }

  /// Whether these sources, replacing `previous`, need a load: they show
  /// another document, or the last load failed and any field changed (a new
  /// token under the same `cacheKey` retries it).
  func needsLoad(after previous: [NativePdfSource]?, lastLoadFailed: Bool) -> Bool {
    !isSameSources(as: previous) || (lastLoadFailed && !allPairs(previous) { $0.isEqualSource(as: $1) })
  }

  private func allPairs(_ other: [NativePdfSource]?, _ same: (NativePdfSource, NativePdfSource) -> Bool) -> Bool {
    switch (self, other) {
    case (nil, nil):
      return true
    case let (lhs?, rhs?):
      return lhs.count == rhs.count && zip(lhs, rhs).allSatisfy(same)
    default:
      return false
    }
  }
}

private func isSameBuffer(_ lhs: ArrayBuffer?, _ rhs: ArrayBuffer?) -> Bool {
  switch (lhs, rhs) {
  case (nil, nil):
    return true
  case let (lhs?, rhs?):
    return lhs.isOwner && rhs.isOwner && lhs.data == rhs.data
  default:
    return false
  }
}
