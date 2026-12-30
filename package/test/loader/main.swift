// Runs ios/PdfDocumentLoader.swift and the cache behind it on macOS for
// loader.test.ts: one command per line on stdin, one result line each.
//
//   load <uri> [cache=persistent] [maxAgeMs=<n>] [password=<p>]
//   error <uri>
//   base64 <path>                                  (loads the file as a base64 source)
//   fill                                           (downloads run out of space from now on)
//   redact [<uri>]
//   download <uri> [cache=persistent] [maxAgeMs=<n>] [header=<name>:<value>]
//   start <name> <uri> [viewer] [options as for download]   (answers at once;
//                                  as PdfCache.download, or as a view with viewer)
//   await <name>                                   (the result of start)
//   cancel <name>                                  (cancels start)
//   get <uri>                                      (a plain request)
//   clear
//   remove <uri>
//   discard <uri>                                  (deletes the stored copy only)
//   cookie <uri> <name>=<value>   (stored as a response from <uri> would)
//   entry <uri>
//   replace <uri>
//   fixture <path> [password=<p>]
import Foundation
import NitroModules
import PDFKit

// Stand-ins for the types Nitro generates.
enum PdfCacheMode: String { case session, persistent }
enum PdfErrorCode: String {
  case invalidSource = "invalid-source"
  case fileNotFound = "file-not-found"
  case networkError = "network-error"
  case httpError = "http-error"
  case invalidPdf = "invalid-pdf"
  case passwordRequired = "password-required"
  case invalidPassword = "invalid-password"
  case unsupportedPdf = "unsupported-pdf"
  case pageRenderFailed = "page-render-failed"
  case outOfMemory = "out-of-memory"
  case storageFull = "storage-full"
}
struct PdfError {
  let code: PdfErrorCode
  let message: String
  let page: Double?
  let sourceIndex: Double?
  let httpStatus: Double?
  let nativeDescription: String?
}
struct NativePdfSource {
  var uri: String
  var base64: ArrayBuffer? = nil
  var headers: [String: String]? = nil
  var cache: PdfCacheMode? = nil
  var maxAgeMs: Double? = nil
  var cacheKey: String? = nil
  var password: String? = nil
}
final class ColorSchemeDocument: PDFDocument {}

/// Fails every request as URLSession does on a full disk (measured on iOS 26.5).
final class FullDisk: URLProtocol {
  override class func canInit(with request: URLRequest) -> Bool { true }
  override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
  override func startLoading() {
    client?.urlProtocol(self, didFailWithError: NSError(domain: NSPOSIXErrorDomain, code: Int(ENOSPC)))
  }
  override func stopLoading() {}
}

setvbuf(stdout, nil, _IONBF, 0)

/// Results of `start`, and `await`s still waiting, by name; main queue only.
var started: [String: String] = [:]
var awaiting: [String: (String) -> Void] = [:]
var subscriptions: [String: DocumentCache.Subscription] = [:]

func downloadResult(_ result: String, of name: String) {
  DispatchQueue.main.async {
    if let done = awaiting.removeValue(forKey: name) { done(result) } else { started[name] = result }
  }
}

func source(_ words: [Substring]) -> NativePdfSource {
  var source = NativePdfSource(uri: String(words[1]))
  for option in words.dropFirst(2) {
    let parts = option.split(separator: "=", maxSplits: 1)
    let value = String(parts[1])
    switch parts[0] {
    case "cache": source.cache = PdfCacheMode(rawValue: value)
    case "maxAgeMs": source.maxAgeMs = Double(value)
    case "password": source.password = value
    case "header":
      let header = value.split(separator: ":", maxSplits: 1, omittingEmptySubsequences: false).map(String.init)
      guard header.count == 2 else { fatalError("Expected header=<name>:<value>, got \(option)") }
      source.headers = (source.headers ?? [:]).merging([header[0]: header[1]]) { $1 }
    default: fatalError("Unknown option \(option)")
    }
  }
  return source
}

func run(_ words: [Substring], done: @escaping (String) -> Void) {
  switch words[0] {
  case "load":
    let source = source(words)
    _ = PdfDocumentLoader.load(source: source, password: source.password, isDisplayed: false, progress: { _, _ in }) { result in
      switch result {
      case .success(let loaded):
        if let pin = loaded.pin { DocumentCache.shared.store.unpin(pin) }
        done("loaded pages=\(loaded.document.pageCount) stale=\(loaded.isStale)")
      case .failure(let failure):
        done("failed \(failure.code.rawValue)")
      }
    }
  case "base64":
    let text = Array(try! Data(contentsOf: URL(fileURLWithPath: String(words[1]))).base64EncodedString().utf8)
    let data = UnsafeMutablePointer<UInt8>.allocate(capacity: text.count)
    data.initialize(from: text, count: text.count)
    let source = NativePdfSource(uri: "", base64: ArrayBuffer(data: data, size: text.count))
    _ = PdfDocumentLoader.load(source: source, password: nil, isDisplayed: false, progress: { _, _ in }) { result in
      switch result {
      case .success(let loaded): done("loaded pages=\(loaded.document.pageCount) stale=\(loaded.isStale)")
      case .failure(let failure): done("failed \(failure.code.rawValue)")
      }
    }
  case "fill":
    URLProtocol.registerClass(FullDisk.self)
    done("full")
  case "error":
    _ = PdfDocumentLoader.load(source: source(words), password: nil, isDisplayed: false, progress: { _, _ in }) { result in
      guard case .failure(let failure) = result else { return done("loaded") }
      let error = failure.toPdfError()
      done("\(error.code.rawValue) status=\(error.httpStatus.map { String(Int($0)) } ?? "none") message=\(error.message) native=\(error.nativeDescription ?? "none")")
    }
  case "redact":
    done(String(words.dropFirst().first ?? "").redactedUri)
  case "download":
    _ = DocumentCache.shared.fetch(source: source(words), allowStale: false, acceptsDetached: false, listener: .init(
      onProgress: { _, _, _ in },
      onReady: { copy, _, _ in done("stored \(copy.mode.rawValue)") },
      onFailed: { done("failed \($0.code.rawValue)") }
    ))
  case "start":
    let name = String(words[1])
    let isViewer = words.contains("viewer")
    let rest = Array(words.dropFirst().filter { $0 != "viewer" })
    subscriptions[name] = DocumentCache.shared.fetch(
      source: source(rest), allowStale: isViewer, acceptsDetached: isViewer, listener: .init(
        onProgress: { _, _, _ in },
        onReady: { copy, _, _ in downloadResult("stored \(copy.mode.rawValue) bytes=\(copy.fileURL.fileSize())", of: name) },
        onFailed: { downloadResult("failed \($0.code.rawValue)", of: name) }
      ))
    done("started")
  case "await":
    let name = String(words[1])
    if let result = started.removeValue(forKey: name) { done(result) } else { awaiting[name] = done }
  case "cancel":
    subscriptions[String(words[1])]?.cancel()
    done("cancelled")
  case "get":
    URLSession.shared.dataTask(with: URL(string: String(words[1]))!) { _, response, _ in
      done("got \((response as? HTTPURLResponse)?.statusCode ?? 0)")
    }.resume()
  case "clear":
    try! DocumentCache.shared.clear()
    done("cleared")
  case "remove":
    done(DocumentCache.shared.remove(source: source(words)) ? "removed" : "none")
  case "discard":
    done(DocumentCache.shared.store.remove(key: source(words).storeKey()) ? "discarded" : "none")
  case "cookie":
    let url = URL(string: String(words[1]))!
    let cookies = HTTPCookie.cookies(withResponseHeaderFields: ["Set-Cookie": String(words[2])], for: url)
    HTTPCookieStorage.shared.setCookies(cookies, for: url, mainDocumentURL: nil)
    done("stored")
  case "entry":
    let copy = DocumentCache.shared.store.find(key: source(words).storeKey())
    done(copy.map { "entry \($0.mode.rawValue) bytes=\($0.fileURL.fileSize())" } ?? "entry none")
  case "replace":
    let store = DocumentCache.shared.store
    let key = source(words).storeKey()
    func commit(_ text: String) -> CachedCopy {
      let file = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
      try! Data(text.utf8).write(to: file)
      return try! store.commit(key: key, file: file, mode: .session, metadata: CacheMetadata(validatedAtMs: 0), isDetached: false)
    }
    let opened = try! store.pin(commit("%PDF-opened"))
    let newer = try! store.pin(commit("%PDF-newer"))
    let removedNewer = store.remove(key: key, ifCurrentIs: .init(opened)!)
    let removedOpened = store.remove(key: key, ifCurrentIs: .init(newer)!)
    done("newer \(removedNewer ? "removed" : "kept"), then its own \(removedOpened ? "removed" : "kept")")
  case "fixture":
    let document = PDFDocument()
    document.insert(PDFPage(), at: 0)
    let password = words.dropFirst(2).first.map { String($0.split(separator: "=")[1]) }
    let options: [PDFDocumentWriteOption: Any] = password.map { [.userPasswordOption: $0, .ownerPasswordOption: $0 + "-owner"] } ?? [:]
    done(document.write(to: URL(fileURLWithPath: String(words[1])), withOptions: options) ? "written" : "not written")
  default:
    fatalError("Unknown command \(words[0])")
  }
}

func next() {
  guard let line = readLine() else { exit(0) }
  run(line.split(separator: " ")) { result in
    print(result)
    DispatchQueue.main.async(execute: next)
  }
}

DispatchQueue.main.async(execute: next)
dispatchMain()
