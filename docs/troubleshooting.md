# Troubleshooting

| Problem | Solution |
| --- | --- |
| The viewer does not appear in Expo Go | Use a development build (`npx expo run:ios` / `run:android`); Expo Go cannot load native modules. |
| An error about `BetterPdfView` right after installing | Rebuild the native app: `pod install` and a new build on iOS, a new build on Android. |
| The Android build fails in this library with `Unresolved reference 'PdfRendererPreV'` or `'VANILLA_ICE_CREAM'` | The app compiles against an SDK older than 35. Raise `compileSdkVersion` to 35 or newer: `ext.compileSdkVersion` in `android/build.gradle`, or `android.compileSdkVersion` in the `expo-build-properties` plugin. `minSdkVersion` stays as it is, so the app still runs on the same devices. |
| Errors about the legacy architecture | Enable the New Architecture; Nitro Views need Fabric. |
| The viewer stays blank | The load failed, or is still running (there is no built-in spinner). Pass `onError` and read `error.code` and `error.message`; without it, a development build prints a warning such as `[react-native-better-pdf] file-not-found. …` in Metro. |
| Jest fails with `Unexpected token 'export'` or `Failed to get NitroModules` | Mock the library: `jest.mock('react-native-better-pdf', () => require('react-native-better-pdf/jest'))` in a setup file (1.3.2+). See [Testing with Jest](guides/testing.md). |
| A password-protected document fails with `unsupported-pdf` on Android | The device is below Android 15 without SDK extension 13, where the platform renderer cannot open protected files. |
| Search reports `isSupported: false`, long presses select nothing | Same devices as above; see the [capability matrix](compatibility.md#capability-matrix). |
| On Android, a filled-in form looks empty, or highlights, stamps or drawings are missing | The platform renderer does not draw them: form fields and annotations not at all on the same devices as above, and only some annotation kinds on newer ones. `getFormFields()` still reads the values. See [Forms and annotations](compatibility.md#forms-and-annotations). |
| On Android, `onError` arrives while the document is shown | It has `error.page`: one page could not be rendered after `onLoad` (`page-render-failed`, or `out-of-memory`), and the document stays open. Keep the viewer on screen; only `onError` without `page` ends the load. See [Errors](api.md#errors). |
| A Retry button does nothing after a failed load | An equal `source` does not reload. Call `ref.reload()` (1.3.2+); before 1.3.2, give the `PdfView` a new `key`. |
| `goToPage() was ignored: the document has not loaded yet` in Metro | The call came before `onLoad` (also while a new `source` loads). Pass `initialPage` (or `initialScale`, `initialViewport`), or call the method from `onLoad`. |
| A remote document fails with `invalid-pdf` | The server answered with something else, often a login page, or with a damaged file: check the URL and `headers`. Such a copy is not kept, so opening the document again asks the server again. 1.2.0 and earlier kept a damaged copy and opened it again without a request: there, call `PdfCache.remove(source)` before retrying. |
| A remote document fails with `invalid-source` | Check that the URL is `http(s)://` and the `headers`: often a token read with a trailing newline. `error.message` names the header. |
| An `http://` document fails with `network-error` or opens a stale copy (on Android, often only in release builds) | The platform refuses plain HTTP: use `https://`, or allow the host (iOS: an `NSAppTransportSecurity` exception; Android: a network security config). See [Plain `http://`](guides/sources-and-loading.md#plain-http). |
| A remote document fails with `http-error` and a 3xx `httpStatus` | The server redirects from https to http, which is not followed. Use a URL that stays on https. See [Redirects](guides/sources-and-loading.md#redirects). |
| A remote document fails with `http-error` 401 or 403 after a redirect | The server redirects to another origin (another host or port, or http to https), and `headers` are not sent there. Use the final URL, or one the target accepts without your headers, such as a signed URL. |
| A remote document fails with `http-error` 401 on Android only, in an app that signs in with cookies | Before 1.3.2, Android sent no cookies with the download (iOS sends those of `fetch`). Update, or pass the cookie in `headers`. See [Cookies](guides/sources-and-loading.md#cookies). |
| A signed URL or rotating token downloads the document on every open | Set `cacheKey` on the source to identify the stored copy. |
| The document is a base64 string | Pass `source={{ base64 }}` (1.1+); for large documents write it to a file. See [Base64 documents](guides/sources-and-loading.md#base64-documents). |
| On Android, a `content://` document fails with `invalid-source` ("The PDF source is not seekable"), or with `file-not-found` and "Not a whole file" | The provider streams the document or hands out part of a file, which 1.1 and earlier cannot open. Later versions copy it first (see [`content://` URIs on Android](guides/sources-and-loading.md#content-uris-on-android)); on 1.1, copy it to a file and open that. |
| A base64 source fails with `invalid-source` | `error.message` says why: a `data:` URI prefix to remove, URL-safe base64 (`-`, `_`) to convert, or another character that is not base64. |
| Tapping a URL link does nothing | The viewer never opens URLs: open them in `onLinkPress`. |
| `onPageTap` arrives about 300 ms after the tap | It waits for a possible double tap; `enableDoubleTapZoom={false}` reports taps at once. |
| The first page sits under the status bar or a header | The viewer adds no safe-area insets: place it in a `SafeAreaView`, or use `contentInset` for translucent bars. |
