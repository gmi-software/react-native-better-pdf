# API reference

Every component, object and type is exported from the package root. The
[guides](../README.md#documentation) show each feature in use.

Strict presets with `exactOptionalPropertyTypes` are supported: every
optional prop, option and source field also takes `undefined`, which means the
same as leaving it out, and `onError`'s argument can be stored or handled as a
`PdfError`.

## Components

| Component | Description |
| --- | --- |
| `PdfView` | The viewer |
| `PdfPageOverlay` | A React view attached to a point of a page; a child of `PdfView` |

## `PdfView` props

| Prop | Type | Default | |
| --- | --- | --- | --- |
| `source` | `PdfSource \| PdfSource[] \| null` | — | optional; renders an empty viewer when `null` or `undefined`. A list is shown as one document, see [Several documents as one](guides/sources-and-loading.md#several-documents-as-one) |
| `password` | `string` | — | for every source without a `password` of its own; changing it re-opens the document (no re-download) |
| `initialPage` | `number` | `0` | zero-based, rounded to the nearest page, applied once per loaded document |
| `initialScale` | `number` | `1` | zoom applied once per loaded document, relative to the fitted page |
| `initialViewport` | `PdfViewport` | | position applied once per loaded document, e.g. where the reader left off; takes precedence over `initialPage` / `initialScale`; see [Reading position](guides/navigation.md#reading-position) |
| `minScale` / `maxScale` | `number` | `1` / `4` | relative to the fitted page (see `fitPolicy`) |
| `pageSpacing` | `number` | `8` | dp / pt; negative, `NaN` and infinite values are the default |
| `enableDoubleTapZoom` | `boolean` | `true` | double tap toggles zoom; `false` also delivers `onPageTap` without the ~300 ms double-tap wait |
| `scrollEnabled` | `boolean` | `true` | `false`: drags go to parent views (a surrounding `ScrollView` scrolls); zoom, taps and `goToPage` still work |
| `autoScrollSpeed` | `number` | `0` | (1.3.2+) scrolls by itself towards the end of the document, in dp / pt per second at zoom 1; `0` is off, as are negative, `NaN` and infinite values. Continuous layouts only; see [Auto-scroll](guides/navigation.md#auto-scroll) |
| `autoScrollScalesWithZoom` | `boolean` | `true` | (1.3.2+) `false`: `autoScrollSpeed` is the speed on screen at every zoom, instead of growing with it |
| `pageAccessibilityLabel` | `string` | `'Page {page} of {pageCount}'` | how screen readers name a page; localise it |
| `showsVerticalScrollIndicator` | `boolean` | `true` | platform scroll bar while scrolling |
| `showsHorizontalScrollIndicator` | `boolean` | `true` | shown only while zoomed wider than the view |
| `enableTextSelection` | `boolean` | `true` | long press selects text, handles adjust it, the system menu copies; `false` turns selection off (Android: 15+, or 12–14 with SDK extension 13) |
| `enableFormFilling` | `boolean` | `true` | form fields can be filled in by touch; `false` shows them as they are (taps on them are page taps); see [Forms](guides/forms.md) |
| `horizontal` | `boolean` | `false` | pages side by side |
| `enablePaging` | `boolean` | `false` | one page per swipe, along the `horizontal` axis |
| `enableRTL` | `boolean` | `false` | horizontal layouts run right to left (iOS: with `enablePaging` only) |
| `singlePage` | `boolean` | `false` | one static page (`initialPage`, switched by `goToPage`) for a preview; ignores touches. For thumbnails use [page images](guides/page-images-and-documents.md#thumbnails) |
| `fitPolicy` | `'width' \| 'height' \| 'page'` | `'width'`, or `'page'` with `horizontal` / `enablePaging` | how pages are scaled at zoom 1; iOS paging fits each page whole whatever this says |
| `spreadMode` | `'none' \| 'pairs' \| 'book'` | `'none'` | facing pages side by side in the vertical continuous layout; see [Facing pages](guides/layout-and-appearance.md#facing-pages) |
| `colorScheme` | `'light' \| 'dark'` (or `useColorScheme()`'s value) | `'light'` | `'dark'` shows pages with lightness inverted and hues kept; see [Dark pages](guides/layout-and-appearance.md#dark-pages) |
| `contentInset` | `{ top?, bottom? }` | none | dp / pt that pages scroll under, e.g. a translucent header; see [Translucent bars](guides/layout-and-appearance.md#translucent-bars) |
| `children` | `PdfPageOverlay` elements | | React views placed on pages, moving with them; see [Page overlays](guides/page-overlays.md) |
| `searchHighlightColor` | `ColorValue` | `'rgba(255, 214, 0, 0.4)'` | background of search matches; use a translucent colour |
| `searchCurrentHighlightColor` | `ColorValue` | `'rgba(255, 140, 0, 0.6)'` | background of the current match |
| `onLoadStart` | `() => void` | | (1.3.2+) a load starts: on mount, when `source` changes to another document or `password` changes, and on `reload()`; then `onLoadProgress` (remote only), then `onLoad` or `onError`. Not sent for a `source` that is the same document (only cache options, or the `uri` / `headers` under an unchanged `cacheKey`, differ) unless the last load failed, nor for an `invalid-source` found before loading (a malformed `source` or an empty list); see [Loading state](guides/sources-and-loading.md#loading-state) |
| `onLoad` | `({ pageCount, firstPageWidth, firstPageHeight, filePath?, isStale, sources }) => void` | | first page's size in PDF points, as displayed (crop box, rotation applied); `filePath`: the local file being displayed (downloaded copy, local file or extracted asset; not for `{ base64 }`, `content://` or several sources); `isStale`: an outdated stored copy shown because the server could not be reached (see [Offline reading and caching](guides/offline-and-caching.md)); `sources`: each source's `{ pageCount, firstPage, filePath?, isStale }` |
| `onLoadProgress` | `({ loadedBytes, totalBytes? }) => void` | | remote downloads (not when a stored copy is used) and, on Android, `content://` documents that are copied (see [Sources and loading](guides/sources-and-loading.md#content-uris-on-android)); at most every 100 ms plus once on completion |
| `onPageChange` | `({ page, pageCount }) => void` | | zero-based; once for the first page shown, after `onLoad` (also after a `source` change), then on every change. On iOS a view that has no width at load can report page 0 first, then `initialPage` once laid out |
| `onError` | `(error: PdfLoadError \| PdfPageError) => void` | | without `error.page`: the load failed and nothing is shown; with `error.page` (Android only, without `onPageError`): a page could not be rendered after `onLoad`, and the document stays open; see [Errors](#errors) |
| `onPageError` | `(error: PdfPageError) => void` | | (1.4+, Android only) a page could not be rendered after `onLoad`, and the document stays open; with it, `onError` reports load failures only |
| `onLinkPress` | `({ url }) => void` | | tap on a URL link; the viewer never opens URLs itself |
| `onPageTap` | `({ page, x, y }) => void` | | tap on a page outside links; zero-based page, `x`/`y` in PDF points from the top-left of the page as displayed (crop box, rotation applied) |
| `onScaleChange` | `({ scale }) => void` | | once per settled zoom change (pinch/double-tap end, `zoomTo`); relative to the fitted page |
| `onTextSelectionChange` | `({ text }) => void` | | once per settled selection (long press, handle drag or Select all ends); `text` is `''` when cleared |
| `onViewportChange` | `({ viewport, firstVisiblePage, lastVisiblePage, isAtEnd }) => void` | | once after loading and after every settled scroll, zoom or rotation, and with every new page of [auto-scroll](guides/navigation.md#auto-scroll), never per frame; see [Reading position](guides/navigation.md#reading-position) |
| `onFormChange` | `({ field }) => void` | | the reader changed a form field: at once for a checkbox, radio button or choice, when editing ends for text; see [Forms](guides/forms.md) |
| `onSearchChange` | `({ query, matchCount, currentMatch?, currentPage?, isComplete, isSupported }) => void` | | search progress and the current match; see [Search](guides/search.md) |

Plus all `View` props (`style`, `testID`, …). They apply to the viewer's
box, which clips the document: `borderRadius` rounds it on both platforms
(a shadow needs a surrounding view on iOS).

A document shorter than the view starts at the top in vertical continuous
layouts; horizontal layouts centre pages across, and paged layouts centre
each page. The viewer adds no safe-area insets on either platform, like
`ScrollView`: keep it below the status bar (e.g. in a `SafeAreaView`).

## `PdfViewRef` methods

| Method | Description |
| --- | --- |
| `goToPage(page, options?)` | Scroll to a zero-based page (clamped to the document), animated unless `{ animated: false }`. Ignored before `onLoad`: the first page is `initialPage` |
| `zoomTo(scale, options?)` | Zoom relative to the fitted page, clamped to `minScale` / `maxScale`. Ignored before `onLoad`: the first zoom is `initialScale` |
| `goToViewport(viewport)` | Jump to a position from `onViewportChange`. Ignored before `onLoad`: the first position is `initialViewport` |
| `getViewport()` | (1.3.2+) Where the viewport is now, also while it moves: a promise of `onViewportChange`'s event |
| `getOutline()` | The table of contents |
| `getPageSizes()` | Every page's size in PDF points |
| `renderPage(page, options)` | A PNG or JPEG file of a page |
| `getPageText(page)` | A page's text, `''` without text (1.4+) |
| `print(options?)` | The system print dialog; rejects with several sources |
| `getFormFields()` / `setFormFieldValues(values)` / `exportDocument(options?)` | Read, fill in and save the form; reject with several sources |
| `search(query)` / `searchNext()` / `searchPrevious()` / `clearSearch()` | Full-text search. `search` is ignored before `onLoad` |
| `getSearchResults({ offset?, limit? })` | The matches found, in document order: `{ page, rects }` (1.4+); see [A list of results](guides/search.md#a-list-of-results) |
| `goToSearchResult(index)` | Makes that match current and scrolls it into view (1.4+) |
| `getStats()` | Render and cache statistics, for diagnostics |
| `reload()` | (1.3.2+) Load the current `source` again, with its cache options, e.g. to retry after `onError` (see [Retrying a failed load](guides/sources-and-loading.md#retrying-a-failed-load)); sends `onLoadStart`, then `onLoad` or `onError`, and opens at `initialPage` / `initialScale` / `initialViewport`. Also after a successful load, and during one (which it replaces). Ignored without a source |

Before the native view is mounted, `goToPage`, `zoomTo`, `goToViewport`,
`search`, `searchNext`, `searchPrevious`, `goToSearchResult`,
`clearSearch` and `reload` are no-ops,
`getStats()` returns `null`, and the promise methods reject with code
`not-loaded`.

In development builds (1.3.2+), `goToPage`, `zoomTo`, `goToViewport` and
`search` warn once per method and view when they are called before `onLoad`
(also while a new `source` or `reload()` loads), e.g.
`goToPage() was ignored: the document has not loaded yet. Use initialPage,
or call it from onLoad.` Release builds print nothing.

The promise methods reject with a `PdfMethodError`; see
[Method errors](#method-errors).

`goToPage`, `zoomTo` and `goToViewport` ignore `NaN` and `±Infinity`, e.g.
`goToPage(Number(text) - 1)` while a page field holds a letter. A fractional
page is rounded to the nearest page on both platforms: `goToPage(1.6)` opens
page 2.

Calling the methods through a ref:

```tsx
import { useRef } from 'react';
import { PdfView, type PdfViewRef } from 'react-native-better-pdf';

const pdf = useRef<PdfViewRef>(null);
<PdfView ref={pdf} style={{ flex: 1 }} source={source} />;

// Later:
pdf.current?.goToPage(41);                     // zero-based, animated
pdf.current?.goToPage(0, { animated: false });
pdf.current?.zoomTo(2);                        // relative to the fitted page
pdf.current?.zoomTo(1);                        // reset
const toc = await pdf.current?.getOutline();   // [{ title, page?, children }]
const sizes = await pdf.current?.getPageSizes(); // [{ width, height }] per page, PDF points
const image = await pdf.current?.renderPage(0, { width: 600 }); // { uri, width, height }, a PNG file
const text = await pdf.current?.getPageText(0); // the first page's text, '' for a scan
const printed = await pdf.current?.print();    // { isSubmitted }, the system print dialog
const fields = await pdf.current?.getFormFields(); // [{ name, type, value… }], see Forms
await pdf.current?.setFormFieldValues({ name: 'Anna', agree: true });
const { filePath } = await pdf.current!.exportDocument(); // the filled-in PDF
pdf.current?.search('invoice');                // highlights matches, see onSearchChange
pdf.current?.searchNext();                     // wraps around; searchPrevious() too
await pdf.current?.getSearchResults();         // each match's page and rectangles
pdf.current?.goToSearchResult(2);              // the third match
pdf.current?.clearSearch();                    // or search('')
pdf.current?.goToViewport(saved);              // a position from onViewportChange
pdf.current?.reload();                         // load the same source again
```

## Objects

| Object | Description |
| --- | --- |
| `PdfDocument` | `PdfDocument.open(source, options?)`: a document without a view — `pageCount`, `getMetadata()`, `getPageSizes()`, `getOutline()`, `renderPage()`, `getPageText()` (1.4+), `close()` |
| `usePdfDocument(source, { password?, onProgress? }?)` | (1.4+) A `PdfDocument` for as long as a component is mounted: `{ status, document, error, reload }`; see [In a component](guides/page-images-and-documents.md#in-a-component) |
| `PdfCache` | Stored downloads: `download()`, `getEntry()`, `remove()`, `getByteSize()`, `clear()` |
| `PdfCapabilities` | `PdfCapabilities.get()` (1.3.2+): what this device supports, see [Device capabilities](#device-capabilities) |
| `PdfOpenError` | Rejection of `PdfDocument.open`, with the view's error `code` |
| `PdfDownloadError` | Rejection of `PdfCache.download`, with a `code` and `httpStatus` |
| `PdfMethodError` | Rejection of the ref's promise methods, `PdfDocument`'s reads and `PdfCache`'s other methods, with a `code` |

## Device capabilities

`PdfCapabilities.get()` (1.3.2+) says which features this device supports,
before any `PdfView` mounts, so an app can leave out UI the device cannot
back. It is synchronous and returns the same frozen
`PdfDeviceCapabilities` object on every call: the answer cannot change
while the app runs.

```tsx
import { PdfCapabilities } from 'react-native-better-pdf';

const { search, formFilling } = PdfCapabilities.get();
{search && <SearchButton />}
```

iOS reports all four `true`. On Android `passwords` is `true` and the others
are `true` on Android 15+ and on Android 12–14 with SDK extension 13, `false`
elsewhere (see [Compatibility](compatibility.md#capability-matrix)). Viewing, links, the
outline, page images and printing work everywhere and are not listed;
which annotations are drawn and whether screen readers read page text
also differ by Android version (see
[Forms and annotations](compatibility.md#forms-and-annotations) and the same
table).

| Key | When `false` |
| --- | --- |
| `search` | `search()` finds nothing and `onSearchChange` reports `isSupported: false` |
| `textSelection` | Long presses are ignored, even with `enableTextSelection`; `onTextSelectionChange` never fires |
| `formFilling` | Fields are drawn from the appearance stored in the file (blank without one) and cannot be edited; `onFormChange` never fires; `setFormFieldValues` rejects with `not-supported`; `exportDocument` copies the file unchanged; `getFormFields` still works |
| `passwords` | Never on 1.4+: every supported device opens password-protected documents |

`formFilling: true` is about the device: a document without a form, or a
view showing several sources, still has nothing to fill in.

## Errors

`error.code` is stable and identical on both platforms:

`invalid-source` · `file-not-found` · `network-error` · `http-error`
(`error.httpStatus`) · `invalid-pdf` · `password-required` ·
`invalid-password` · `unsupported-pdf` · `page-render-failed` (`error.page`) ·
`out-of-memory` (`error.page` while rendering) · `storage-full` (1.4+)

`storage-full`: no space is left on the device for a download, or for the
copy a base64, `content://` or bundled source is opened from. Before 1.4 it
was `network-error` for a download and `invalid-pdf` for the others. A view
that has an older copy of the document shows that one instead (`isStale`).

`unsupported-pdf` is a document encrypted in a way this device cannot
decrypt, such as with certificates instead of a password. On Android 8.0 and
8.1 it is also every document after a damaged one that could not be opened,
until the app restarts. A file that is not a PDF at all does not cause this,
and neither does a missing or wrong password (1.4+).
`error.message` says which, for logging; on those versions, don't tell
readers that the document has a password. One that is already open keeps
the pages it has drawn; others fail with `page-render-failed`, and
`renderPage` rejects with `unknown`.

A redirect that is not followed is an `http-error` with the redirect's
status; see [Redirects](guides/sources-and-loading.md#redirects).

`error.message` is human-readable and may change; `error.nativeDescription`
carries the platform error for logging. A source URL in `error.message` is
shown as `scheme://host[:port]/path`: the user-info, the query (shown as `?…`)
and the fragment are left out, but the path is kept, so a token inside the
path is still visible. Load failures carry
`error.sourceIndex`, the source that could not be loaded (`0` for a single
source; unset when the set failed as a whole, as when Android runs out of
memory laying out many sources' pages).

On Android, a page that cannot be rendered is reported after `onLoad`, to
`onPageError` (1.4+) or, without it, to `onError`: `page-render-failed`, or
`out-of-memory` while rendering, both with `error.page` and without
`error.sourceIndex`. The document stays
open and the other pages keep working (on Android 8.0 and 8.1, not after
another document could not be opened; see above):

- `page-render-failed`: the page stays blank until the document is loaded
  again, e.g. with `ref.reload()`. Each page is reported once.
- `out-of-memory`: the viewer frees memory and tries the page again later.
  Reported once per document.

`onPageError` receives a `PdfPageError`. `onError` receives a `PdfLoadError`
or, without `onPageError`, a `PdfPageError`, and
`error.page !== undefined` tells them apart (it narrows the type to
`PdfPageError`). iOS reports load failures only (PDFKit draws the pages).

Without a handler for them, development builds warn about failures with
`console.warn`, once per source and code; release builds print nothing.
The warning names the code but leaves out the message, which can quote the
source URL, header names and their tokens.

### `PdfDocument.open` and `PdfCache.download` errors

`PdfDocument.open` rejects with a `PdfOpenError` and `PdfCache.download`
with a `PdfDownloadError`, both with the codes above. Each call can only
reject with some of them, exported as types. A call cancelled through its
`signal` rejects with the signal's reason instead (an `AbortError` when it
has none), which has none of these codes:

| Type | Codes |
| --- | --- |
| `PdfOpenErrorCode` | Every code except `page-render-failed`; `unsupported-pdf` and `out-of-memory` on Android only |
| `PdfDownloadErrorCode` | `invalid-source`, `network-error`, `http-error`, `invalid-pdf`, `storage-full` (1.4+) |

The classes' `code` is typed as the whole `PdfErrorCode` until 2.0; narrow
it for an exhaustive `switch`:

```ts
try {
  await PdfCache.download(source);
} catch (error) {
  if (!(error instanceof PdfDownloadError)) throw error;
  switch (error.code as PdfDownloadErrorCode) {
    case 'network-error':
      /* offline */ break;
    case 'http-error':
      /* error.httpStatus */ break;
    case 'invalid-pdf':
      /* e.g. a login page */ break;
    case 'invalid-source':
      /* a bug in the source */ break;
    case 'storage-full':
      /* ask to free some space */ break;
  }
}
```

`PdfCache`'s other methods (`getEntry`, `remove`, `clear`,
`getByteSize`) reject with a `PdfMethodError`: `invalid-argument` for an
invalid source, with the same message `download` gives.

### Method errors

The ref's promise methods (`getViewport`, `getOutline`, `getPageSizes`, `renderPage`,
`getPageText`, `getSearchResults`, `print`, `getFormFields`, `setFormFieldValues`, `exportDocument`),
`PdfDocument`'s reads and `PdfCache`'s methods other than `download`
reject with a `PdfMethodError`. Its `code`
(`PdfMethodErrorCode`) is stable and identical on both platforms:

| Code | When |
| --- | --- |
| `not-loaded` | Before `onLoad`, also while a new `source` loads; before the view mounts |
| `closed` | `PdfDocument` after `close()`; the view closed or its `source` changed while the call waited for its turn (a call already running finishes) |
| `invalid-argument` | `PdfCache`: an invalid source. `renderPage`: a page outside the document, a `width` outside 1–4096 px, an image over 4096 × 4096 px. `getPageText`: a page outside the document. `getSearchResults`: an `offset` or `limit` that is not a whole number from 0. `setFormFieldValues`: an unknown field, a value its type does not take, text over its maximum length, an option it does not have. `exportDocument`: a `filePath` that is a directory, the displayed file or in the download cache |
| `not-supported` | Several sources (`print`, the form methods, `exportDocument`); a device that cannot print (on Android: no print service, or the system opens no print dialog); filling forms, `getPageText` and `getSearchResults` on Android below 15 without SDK extension 13; selecting several options of a list box on iOS; clearing a radio group that cannot be turned off on Android; the outline, metadata and form of documents encrypted with certificates on Android |
| `not-permitted` | The document does not permit printing (iOS); a read-only form field |
| `busy` | A print dialog of the view is open; on Android, the app is not in the foreground |
| `io-error` | A file could not be read or written: a copy of the document, an export, a page image. On iOS, the exported or printed file is known to miss a change to a form field (since 1.3.3; before, it was written); see [Forms](guides/forms.md). The print job failed |
| `storage-full` | No space is left on the device for a page image, an export or another file (1.4+; `io-error` before) |
| `invalid-pdf` | The outline, metadata or form could not be parsed |
| `out-of-memory` | Out of memory, e.g. while rendering a page image |
| `unknown` | Anything else; see `nativeDescription` |

`error.message` is one sentence and may change; `error.nativeDescription`
is the platform's text (on Android with the stack trace), for logging.

## Types

| Type | Description |
| --- | --- |
| `PdfViewProps` | Props for `PdfView` |
| `PdfPageOverlayProps` | Props for `PdfPageOverlay` |
| `PdfSource` / `PdfUriSource` / `PdfFileSource` / `PdfBase64Source` | Where a document comes from: a URI (with cache options for downloads), a file path, a base64 string or a bundled asset; all but the asset can carry their own `password` |
| `PdfLoadedSource` | One source as `onLoad` reports it: `{ pageCount, firstPage, filePath?, isStale }` |
| `PdfError` / `PdfErrorCode` | Errors and their stable codes |
| `PdfLoadError` / `PdfPageError` | `onError`'s and `onPageError`'s argument: a load failure, or a page that could not be rendered after `onLoad` (Android, with `page`) |
| `PdfOpenErrorCode` / `PdfDownloadErrorCode` | The codes `PdfDocument.open` and `PdfCache.download` can reject with, see [their errors](#pdfdocumentopen-and-pdfcachedownload-errors) |
| `PdfMethodErrorCode` | The stable codes of `PdfMethodError`, see [Method errors](#method-errors) |
| `PdfViewport` | A reading position: `{ page, x, y, scale }` |
| `PdfFormField` | A form field, discriminated by `type` (`PdfTextFormField`, `PdfCheckboxFormField`, …) |
| `PdfOutlineItem` | An outline entry: `{ title, page?, children }` |
| `PdfPageSize` | `{ width, height }` in PDF points |
| `PdfSearchResult` / `PdfSearchResultsOptions` | `{ page, rects }`, a match from `getSearchResults()`; its `{ offset, limit }` (1.4+) |
| `PdfRect` | `{ x, y, width, height }` in PDF points from the page's top-left corner (1.4+) |
| `PdfPageImage` | A rendered page: `{ uri, width, height }` |
| `PdfFitPolicy` / `PdfSpreadMode` / `PdfColorScheme` | Layout options |
| `PdfCacheEntry` / `PdfCacheMode` | Stored downloads |
| `PdfDeviceCapabilities` | `PdfCapabilities.get()`'s result: `{ search, textSelection, formFilling, passwords }` (1.3.2+) |
| `PdfDocumentState` / `PdfDocumentHookOptions` | What `usePdfDocument` returns, discriminated by `status`, and its options (1.4+) |
| `PdfDocumentMetadata` | Title, author, dates and the rest of the information dictionary |
| `Pdf…Event` | Event payloads (`PdfLoadEvent`, `PdfPageTapEvent`, `PdfSearchChangeEvent`, …) |

Every type is exported from the package root; see
[docs/api-design.md](api-design.md) for the decisions behind them.
