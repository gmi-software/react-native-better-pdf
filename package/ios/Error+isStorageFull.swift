import Foundation

extension Error {
  /// Whether a write failed because the device, or a quota, has no space
  /// left. Foundation reports `NSFileWriteOutOfSpaceError` around the POSIX
  /// error, a URLSession download the POSIX error itself.
  var isStorageFull: Bool {
    var next: NSError? = self as NSError
    while let error = next {
      switch error.domain {
      case NSCocoaErrorDomain where error.code == NSFileWriteOutOfSpaceError: return true
      case NSPOSIXErrorDomain where error.code == Int(ENOSPC) || error.code == Int(EDQUOT): return true
      default: next = error.userInfo[NSUnderlyingErrorKey] as? NSError
      }
    }
    return false
  }
}
