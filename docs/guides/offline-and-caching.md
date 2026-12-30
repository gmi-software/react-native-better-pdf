# Offline reading and caching

Remote documents are downloaded natively and stored. The source says for
how long, and how often the server is asked for a newer version:

```tsx
const source: PdfUriSource = {
  uri: `https://example.com/documents/${id}.pdf`,
  headers: { Authorization: `Bearer ${token}` },
  cache: 'persistent',        // keep across launches (default 'session')
  cacheKey: `document-${id}`, // the token changes: identify the copy by id
  maxAgeMs: 0,                // ask the server on every open (default: never)
};

<PdfView source={source} onLoad={({ isStale }) => setOfflineBanner(isStale)} />;
```

- **`cache`**: `'session'` keeps the download until the app exits; opening
  the document again does not download it. `'persistent'` keeps it across
  launches where the OS does not purge it and backups do not include it,
  until you remove it.
- **`maxAgeMs`**: once a copy is older, opening the document asks the
  server whether it changed (`If-None-Match` / `If-Modified-Since`). An
  unchanged document is not downloaded again; a changed one replaces the
  copy.
- **Offline**: when the server cannot be reached (no connection, no answer
  within 10 seconds, a 5xx response, or an `http://` URL the platform
  refuses; see [Plain `http://`](sources-and-loading.md#plain-http)), the
  view shows the stored copy and `onLoad` reports `isStale: true`. Without a
  copy it fails with `network-error`. The same goes for a new version there
  is no space left to store, which fails with `storage-full` (1.4+). A 4xx response is an error even with a
  copy, and so are a redirect that is not followed and more than 10
  redirects; see
  [Redirects](sources-and-loading.md#redirects).
- **`cacheKey`** identifies the copy instead of `uri` and `headers`. Set it
  when they change between opens — signed URLs, rotating tokens — or the
  copy is not found again. Sources with the same `cacheKey` are the same
  document: a new URL or token does not reload the view. After a failed
  load (a `401` for an expired token, say), it does: the view loads again
  with the new URL or headers, also when the token changed while the
  failing load ran (that load reports no error). So keep the source the
  same between renders: a URL or header made anew on every render (a
  timestamp, a URL signed during render) would load again after every
  failure.
- A response that is not a PDF (a login page, a captive portal) fails with
  `invalid-pdf` and is never stored.
- A response that starts like a PDF but cannot be opened (cut short, or
  damaged on the server) is not kept either. The open fails with
  `invalid-pdf` and removes the copy, so the next open asks the server
  again. A copy that was already stored when the open began (by
  `PdfCache.download` or an earlier version, also one the server has just
  confirmed unchanged) is removed and the document downloaded once more
  within the same open, and stays persistent if it was. That download can
  fail like any other: when the copy was shown because the server could not
  be reached, the open then fails with `network-error` or `http-error`, as
  without a copy. A copy that needs a password stays.

`PdfCache` manages the copies without a view, with the same source object:

```ts
import { PdfCache, PdfDownloadError } from 'react-native-better-pdf';

// "Download for offline reading", with progress and cancellation.
const controller = new AbortController();
try {
  const entry = await PdfCache.download(source, {
    onProgress: ({ loadedBytes, totalBytes }) => setProgress({ loadedBytes, totalBytes }),
    signal: controller.signal,
  }); // { filePath, byteSize, cache, validatedAtMs }
} catch (error) {
  if (error instanceof PdfDownloadError && error.httpStatus === 401) await refreshToken();
}

await PdfCache.getEntry(source); // the stored copy, or undefined; no network
await PdfCache.remove(source);   // true when there was a copy
await PdfCache.getByteSize();    // all stored copies, in bytes
await PdfCache.clear();          // e.g. on sign-out
```

- `download` resolves at once when the stored copy is fresh enough, and
  joins a download of the same copy already in progress (e.g. by a
  `PdfView`): the file is downloaded once. Unlike the view, it never falls
  back to an old copy — it rejects (`PdfDownloadError` with a `code`, or an
  `AbortError` when cancelled) and the old copy stays.
- `download` does not open the document: it only checks that the response
  starts like a PDF. A damaged file is stored and returned as an entry,
  until `PdfView` or `PdfDocument.open` finds it unreadable (see above).
- Cancelling stops the download unless a `PdfView` is waiting for it too.
- `remove` and `clear` do not disturb documents on screen. Since 1.3.2, a
  download of a removed copy that is still running is no longer joined or
  stored: views already waiting for it still get its file, kept outside the
  cache until the next `clear` or launch (or `network-error`, when it was
  revalidating the removed copy); `download` calls waiting for it reject
  with `network-error`; a later request downloads again. Page images from
  `renderPage` are not affected.
- Session copies from the previous launch are deleted on first use.
- There is no list of stored copies (it would mean keeping URLs and
  headers on disk) and no size limit: keep track of what you download and
  remove what is no longer needed. Downloads run while the app runs; there
  are no background transfers.
