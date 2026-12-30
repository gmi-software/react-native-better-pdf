# Sources and loading

## Sources

```ts
type PdfSource =
  | PdfUriSource    // { uri, headers?, password? } — https://, http://, file://, content:// (Android)
  | PdfFileSource   // { filePath, password? } — absolute path
  | PdfBase64Source // { base64, password? } — the document's bytes as a base64 string
  | number;         // require('./file.pdf')
```

Remote files are downloaded natively and reused for the rest of the app
session — or kept for offline reading; see
[Offline reading and caching](offline-and-caching.md). An inline
`source={{ uri }}` object is fine: the source is compared by value, so
re-renders never reload the document. A list of sources shows them as one
document; see [Several documents as one](#several-documents-as-one).

A protected document opens with the source's own `password`, or else with
`PdfView`'s `password` prop, which applies to every source without one
(bundled assets included). `PdfDocument.open` takes a source's own password
before its `password` option.

Give each source one of `uri`, `filePath` or `base64`. When a source has
more, `filePath` wins over `base64`, which wins over `uri`, and `headers`,
`cache`, `maxAgeMs` and `cacheKey` only apply to `uri` sources. A key set to
`undefined` counts as absent. Development builds warn about the keys a
source ignores with `console.warn`, once per combination of keys (names
only, never values); release builds print nothing:

```text
[react-native-better-pdf] A source with filePath ignores cache. Pass one of uri, filePath or base64; headers, cache, maxAgeMs and cacheKey apply to uri sources only.
```

`headers` are sent with the download. Each name must be an HTTP token
(letters, digits and ``!#$%&'*+-.^_`|~``) and no value may contain a line
break or another control character (tab is fine): such a source fails with
`invalid-source` on both platforms, before anything is sent.

## Empty state

`PdfView` accepts `source={null}` and `source={undefined}` while the document
is not known yet. In this state, it renders a plain `View` container with the
same style without mounting the native viewer; no load runs, no events fire,
and ref methods behave as they do before the native view is mounted:
`goToPage`, `zoomTo`, `goToViewport`, `search`, `searchNext`,
`searchPrevious` and `clearSearch` are no-ops, `getStats()` returns `null`,
and the promise methods reject with a `PdfMethodError` with code `not-loaded`
(see [Method errors](../api.md#method-errors)).

Setting a valid source afterwards mounts the native viewer and loads the
document. Setting the source back to `null` unmounts the native viewer, closing
the document.

## Invalid sources

A source must be a `require()` asset number or an object with `uri`, `filePath`
or `base64`. Anything else — a raw URL string (e.g. `'https://...'`), an empty
object `{}`, property types that do not match (such as `{ uri: 42 }`), or list
items that are not objects (such as `[null]`) — is malformed. So is a URI
source with an option of the wrong type: `headers` that is not an object of
strings (a header whose value is `undefined` included), `cache` other than
`'session'` or `'persistent'`, `maxAgeMs` that is not a finite number of at
least 0, or `cacheKey` that is not a string. `null` options count as absent.

- In `PdfView`: it never throws during render. Nothing is sent to native, and
  `onError` is called once with `code: 'invalid-source'` and an explanatory
  message. `sourceIndex` is `0` for a single invalid source and identifies the
  failing item for a list.
- In `PdfDocument.open` and `PdfCache.download`: the returned promise rejects
  with `PdfOpenError` or `PdfDownloadError` (`code: 'invalid-source'`).
- `PdfCache.getEntry` and `PdfCache.remove`: the promise rejects with a
  `PdfMethodError` (`code: 'invalid-argument'`), with the same message.
- An empty list `[]` reports an `invalid-source` error with no `sourceIndex`.

### Plain `http://`

Use `https://` where you can: both platforms refuse plain `http://` unless
the app allows it. The refusal is a `network-error`, and since it counts as
an unreachable server, a stored copy of the document opens instead, with
`isStale: true` (see [Offline reading and caching](offline-and-caching.md)).

- **iOS:** App Transport Security refuses `http://` to host names, except
  unqualified ones (`localhost`, `intranet`) and `.local` names. Allow a host
  in `Info.plist` (`ios.infoPlist` in Expo's app config):

  ```json
  "NSAppTransportSecurity": {
    "NSAllowsLocalNetworking": true,
    "NSExceptionDomains": {
      "intranet.example.com": { "NSExceptionAllowsInsecureHTTPLoads": true }
    }
  }
  ```

  The key is lowercase, without a port. Since iOS 17, IP addresses are
  refused too, unless `NSAllowsLocalNetworking` is `true` (as in the React
  Native and Expo templates; keep it) or the address, or a CIDR range, is a
  key here. App Review asks why you need
  `NSExceptionAllowsInsecureHTTPLoads`.

- **Android:** on Android 9 and later, an app with `targetSdkVersion` 28 or
  higher is refused cleartext to every host, `localhost` included. The React
  Native and Expo templates allow it in debug builds only (for Metro), so an
  `http://` document opens in development and fails in the release build.
  Allow a host with a network security config, set as
  `android:networkSecurityConfig` on `<application>`:

  ```xml
  <!-- android/app/src/main/res/xml/network_security_config.xml -->
  <network-security-config>
    <domain-config cleartextTrafficPermitted="true">
      <domain includeSubdomains="true">intranet.example.com</domain>
    </domain-config>
  </network-security-config>
  ```

  A config replaces `android:usesCleartextTraffic`, in debug builds too,
  where Metro needs cleartext: give debug builds a config of their own
  (`src/debug/res/xml/`, with
  `<base-config cleartextTrafficPermitted="true" />`). In Expo,
  `expo-build-properties` with `android.usesCleartextTraffic: true` allows
  every host in every build; Android will ignore that attribute for apps
  targeting API level 38 and above.

### Redirects

Both platforms follow redirects the same way:

- At most 10; more fail with `network-error`.
- From http to https, never from https to http or to anything but
  http(s): that fails with `http-error`, and `httpStatus` is the
  redirect's status (301, 302, 303, 307 or 308).
- `headers` go to the URL's origin (scheme, host and port) only,
  `Authorization` included. After a redirect to another origin, the rest of
  the download is sent without them, even if a later redirect comes back.
  http to https on the same host is another origin too: when you send
  credentials, use the https URL.

### Cookies

The download uses the cookie store of the app's `fetch`, on both
platforms (Android since 1.3.2; before, it sent none):

- Cookies stored for a URL are sent with each request to it, so a session
  your app signed in to with `fetch` reaches the document. After a redirect,
  the store picks the cookies for the target's URL, which include those
  whose `Domain` matches it (a `Domain=example.com` cookie set by
  `a.example.com` also goes to `b.example.com`).
- Cookies the server sets are stored, also from redirects and error
  responses.
- A `Cookie` in `headers` replaces the stored cookies on that request; it is
  not added to them.
- iOS uses `HTTPCookieStorage.shared`, Android the WebView `CookieManager`
  (where React Native's `fetch` keeps them). An Android device without a
  WebView sends none.

The stored copy is identified by the URL and `headers` (or `cacheKey`),
not by cookies. When another user can sign in on the same device, put the
user in `cacheKey`, or at sign-out call `PdfCache.clear()` and wait for it
before the next user signs in. Otherwise the next user may get the previous user's copy while it is fresh enough (by
default, a copy is never asked about again) or offline. Since 1.3.2,
`clear()` also covers downloads still running: a later request never joins
one, and none of them stores its result. Before 1.3.2, close the PDF screens
and abort `PdfCache.download` calls before `clear()`.

## `content://` URIs on Android

A `content://` URI (from the document picker, a share intent or another
app's provider) opens through the `ContentResolver`, with the read
permission your app was granted. Most providers (FileProvider, MediaStore,
the Downloads provider) hand out the file itself, which opens as it is.

A document the provider streams instead (through a pipe, for example when
it generates or decrypts the document as it is read), or hands out as part
of a larger file, is first copied into the app's cache. Nothing is shown
until the whole document has arrived, and the copy takes as much disk space
as the document until the document closes or the app ends.
`onLoadProgress` reports the copy, with `totalBytes` when the provider
states the size, and changing the source stops it. `onLoad`'s `filePath` is
`undefined` for every `content://` source.

## Base64 documents

A document you have as a base64 string — made with pdfmake or pdf-lib, or
received from an API — opens as `{ base64 }`, in `PdfView` and in
`PdfDocument.open`:

```tsx
import { PDFDocument } from 'pdf-lib';

const pdf = await PDFDocument.create();
pdf.addPage().drawText('Hello');
setSource({ base64: await pdf.saveAsBase64() });

<PdfView source={source} />;
```

- The string is standard base64 (RFC 4648). Line breaks, spaces and tabs are
  ignored, and the `=` padding may be left out. Anything else fails with
  `invalid-source`, as does an empty string; bytes that are not a PDF fail
  with `invalid-pdf`.
- Pass only the base64, not a `data:` URI: remove the
  `data:application/pdf;base64,` prefix. URL-safe base64 (with `-` and `_`)
  needs converting: `value.replace(/-/g, '+').replace(/_/g, '/')`.
- The string is decoded natively, off the main thread. `onLoad`'s
  `filePath` is `undefined`, as there is no file to hand to the app: iOS
  keeps the decoded document in a temporary file in the app's caches while
  it is shown (deleted when it closes, or at the next launch after a
  crash), and Android deletes its file as soon as the document is open. To
  share or upload the document, export a copy with `ref.exportDocument()`.
- The view reloads when the string's content changes, not when an equal
  string arrives in a new source object. Comparing two equal strings costs
  time in proportion to their length on every render (unless they are the
  very same string value), so keep the string in state instead of building
  it while rendering.
- `PdfCache` does not take base64 sources: there is nothing to download.

Decoding costs little: a 20 MB document opens within tens of milliseconds of
the same file, and neither the JS nor the main thread is held for long (see
[Performance](../performance/results.md#18-base64-sources-2026-10-15)).
Memory is the cost. While the document is shown, its text is held twice, as
your string and as the native copy made from it, each a third larger than
the document. For large documents, or many at once, write them to a file.

### Large documents

Write a large document to a file once and open the file:

```tsx
// Expo: expo-file-system
import { File, Paths } from 'expo-file-system';

const file = new File(Paths.cache, `${id}.pdf`);
file.write(base64, { encoding: 'base64' });

<PdfView source={{ uri: file.uri }} />;
```

```tsx
// Bare React Native: @dr.pogodin/react-native-fs (the react-native-fs API)
import { CachesDirectoryPath, writeFile } from '@dr.pogodin/react-native-fs';

const path = `${CachesDirectoryPath}/${id}.pdf`;
await writeFile(path, base64, 'base64');

<PdfView source={{ filePath: path }} />;
```

Give each document its own file name: a source with the same path does not
reload the view, even after the file is rewritten.

When the base64 comes from your own API (a PDF wrapped in JSON), consider
returning the PDF itself and passing its URL with `headers`: it is then
downloaded natively, with progress, caching and offline reading (see
[Offline reading and caching](offline-and-caching.md)), and is a quarter
smaller than its base64 form.

## Several documents as one

```tsx
const songs = useRef<PdfLoadedSource[]>([]);

<PdfView
  source={[
    { uri: 'https://example.com/setlist/1.pdf' },
    { uri: 'https://example.com/setlist/2.pdf', password: 'secret' },
    require('./encore.pdf'),
  ]}
  horizontal
  enablePaging
  onLoad={({ sources }) => {
    songs.current = sources;
  }}
  // The song the page belongs to, zero-based.
  onPageChange={({ page }) =>
    setSong(songs.current.filter((song) => song.firstPage <= page).length - 1)
  }
/>;
```

`onLoad` comes before the first `onPageChange` (see
[Loading state](#loading-state) for the whole order), but both can run
before a re-render, so a value set in `onLoad` is read from a ref, not from
state.

- The sources' pages follow one another in source order, and every page
  number counts across all of them: events, `initialPage`, `goToPage`,
  `goToViewport`, overlays and the ref's page methods. Zoom, layouts and
  paging work as with one file, also across the end of a source.
- `onLoad`'s `sources` tells where each source's pages are: `sources[i]` is
  `{ pageCount, firstPage, filePath?, isStale }`, and `pageCount` is their
  sum. A single source is listed there too. With several sources the
  top-level `filePath` is `undefined`, as no one file holds them.
- Any source can be in the list, base64 included, each with its own
  `password` or the prop's.
- **All or nothing:** sources load in parallel, and if one fails, the view
  shows none of them and `onError` reports `error.sourceIndex`. An empty
  list is an `invalid-source` error. `onLoadProgress` sums the downloads.
- **Reading only:** forms cannot be filled in, and `print`,
  `exportDocument`, `getFormFields` and `setFormFieldValues` reject with
  `not-supported`.
  Printing and exporting need one file, and Android has no API that merges
  PDF files.
- Links within a source lead to its pages, and "next page" / "previous
  page" links cross into the neighbouring source; the outline is the
  sources' outlines in order; search runs across every source. Changing
  any source reloads the whole set.
- Each source is opened like a single one (downloaded and cached
  natively). Android keeps at most three sources' renderers open at a
  time, so a long set costs about what one source costs (see
  [API design](../api-design.md#several-sources)). iOS keeps every source
  open while the set is shown, and reads each page's links before showing
  it (~0.2 ms a page).
- `PdfDocument.open` and `PdfCache` take one source: open or download each
  file on its own.

## Loading state

There is no built-in spinner. Show your own from `onLoadStart` (1.3.2+) until
`onLoad`, or `onError` without `error.page`; for remote documents
`onLoadProgress` reports the download. Native code sends the events of one
load in this order:

1. `onLoadStart`, once per load attempt;
2. `onLoadProgress`, for remote documents (and Android `content://`
   copies) that are downloaded;
3. `onLoad` or `onError`;
4. after `onLoad`, `onPageChange` for the first page and
   `onViewportChange`.

A load starts on mount, when `source` changes to another document, when a
`password` changes, and on [`reload()`](#retrying-a-failed-load). A new
load replaces one in progress, whose `onLoad` or `onError` then never comes.
A `source` that is the same document sends nothing: only cache options
differ, or only the `uri` and `headers` of a source whose `cacheKey` is
unchanged (e.g. a new signed URL). After a failed load it loads again
instead, so a fresh token retries. Without a source nothing is sent. An
`invalid-source` error for a malformed `source` or an empty list comes
without `onLoadStart`; one found while loading (e.g. an empty `uri`) comes
after it.

```tsx
const [state, setState] = useState<'loading' | 'loaded' | PdfLoadError>('loading');

<PdfView
  source={source}
  onLoadStart={() => setState('loading')}
  onLoad={() => setState('loaded')}
  onError={(error) => {
    if (error.page === undefined) setState(error);
  }}
  onPageError={(error) => console.warn(error.code, error.page)}
/>;
```

For remote documents, show the download:

```tsx
onLoadProgress={({ loadedBytes, totalBytes }) =>
  setProgress(totalBytes === undefined ? undefined : loadedBytes / totalBytes)
}
```

`totalBytes` is `undefined` when the server does not report a size.

On Android, a page that cannot be rendered is reported after `onLoad`, and
the rest of the document stays open. Keep the viewer on screen: pass
`onPageError` (1.4+), and `onError` reports load failures only.

Without `onPageError`, page failures reach `onError` with `error.page` set:

```tsx
onError={(error) => {
  if (error.page !== undefined) {
    console.warn(`${error.code} on page ${error.page + 1}`);
  } else {
    setLoadError(error); // nothing is shown
  }
}}
```

See the [API reference](../api.md#errors) for the error codes.

### Retrying a failed load

An equal `source` does not load again, so a Retry button calls
`ref.reload()` (1.3.2+). It loads the current source again with its cache
options and opens the document at `initialPage`, `initialScale` or
`initialViewport`; a load in progress is replaced. Like the first load, it
sends `onLoadStart`, then `onLoad` or `onError` (see
[Loading state](#loading-state)):

```tsx
const pdf = useRef<PdfViewRef>(null);
const [error, setError] = useState<PdfLoadError | null>(null);

<PdfView
  ref={pdf}
  source={source}
  onLoadStart={() => setError(null)}
  onError={(e) => {
    if (e.page === undefined) setError(e);
  }}
/>;
{error != null && (
  <Button title="Retry" onPress={() => pdf.current?.reload()} />
)}
```

`goToPage`, `zoomTo`, `goToViewport` and `search` are ignored until
`onLoad`, also while `reload()` or a new `source` loads. Development builds
warn once per method and view when one of them is called earlier; call
them from `onLoad`, or pass the `initial*` props.
