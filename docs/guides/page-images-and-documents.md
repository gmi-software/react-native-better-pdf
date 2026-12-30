# Page images, page text and documents without a view

## Page images

```tsx
const image = await pdf.current!.renderPage(page, {
  width: 160 * PixelRatio.get(), // pixels; the height follows the page
  format: 'jpeg',                // default 'png'
  quality: 0.8,                  // JPEG only, default 0.9
});
<Image source={{ uri: image.uri }} style={{ width: 160, aspectRatio: image.width / image.height }} />;
```

- The page as displayed (crop box, rotation), on white, with the
  annotations the viewer draws. `width` is 1–4096 pixels, and an image is
  at most 4096 × 4096 pixels' worth (a very tall page needs a smaller
  width).
- Rendered off the main thread on a separate renderer, so the view keeps
  scrolling and its caches are untouched.
- Calls run one after another, in call order, together with `getOutline`
  and `getPageSizes`: requesting a whole list of images at once renders
  them one at a time, and the first ones arrive first.
- The file is written to the app's cache directory (`BetterPdf/renders`)
  and is yours: move it to keep it, delete it when done. The OS may clear
  cache files when storage is low.
- Without a view, `PdfDocument` renders the same images (next section).

## Thumbnails

Show thumbnails as page images in `<Image>`s, rendered by the viewer that
already has the document open:

```tsx
function Thumbnail({ pdf, page }: { pdf: RefObject<PdfViewRef | null>; page: number }) {
  const [uri, setUri] = useState<string>();
  useEffect(() => {
    let isGone = false;
    pdf.current
      ?.renderPage(page, { width: PixelRatio.getPixelSizeForLayoutSize(56), format: 'jpeg' })
      .then((image) => {
        if (isGone) new File(image.uri).delete(); // expo-file-system
        else setUri(image.uri);
      })
      .catch(() => {}); // the document was closed or replaced
    return () => {
      isGone = true;
    };
  }, [pdf, page]);
  return uri === undefined ? null : <Image source={{ uri }} style={{ width: 56, height: 72 }} resizeMode="contain" />;
}
```

- Mount thumbnails after `onLoad`, in a virtualized list, and give the list
  a new `key` for each loaded document.
- Every call renders a new file. For a long strip, ask for one page at a
  time so that pages scrolled past are never rendered, keep the results,
  and delete the files when the strip closes: the example does this in
  [ThumbnailStrip.tsx](../../example/screens/ThumbnailStrip.tsx) and
  [PageImages.ts](../../example/screens/PageImages.ts).
- For a document no viewer shows, call `renderPage` on a `PdfDocument`
  (below).

Don't mount one `singlePage` `PdfView` per thumbnail. Each opens the
document again, and on iOS 26 and later several viewers that show
their pages at the same time can block threads for good ([#78](https://github.com/gmi-software/react-native-better-pdf/issues/78),
see [Limitations](../limitations.md)). `singlePage` is for a single preview.

## Page text

(1.4+)

```ts
const text = await pdf.current!.getPageText(page); // zero-based; '' for a scan
```

- A page's text in reading order — for text-to-speech, indexing, copying a
  page or search snippets. Line ends are `\n`, and blank space
  around the text and at the end of lines is trimmed; nothing else is
  changed, so text can differ slightly between the platforms. A page without text (a scanned image)
  gives `''`.
- One page per call; there is no whole-document method, which would move
  megabytes at once. To read every page, call it page by page: calls run
  one after another, together with `renderPage`.
- With several sources the page counts across the document, as everywhere
  else.
- Read off the main thread from a separate renderer (Android) or a
  separate `PDFDocument` (iOS), so the view keeps scrolling.
- It works where search works: Android 15+, or Android 12–14 with SDK
  extension 13; elsewhere it rejects with `not-supported` (the same devices
  where `onSearchChange` reports `isSupported: false`). It rejects with
  `invalid-argument` for a page that is not a whole page of the document.
- Each platform's text engine decides how runs are joined (spaces between
  words set apart, the order of columns), so the text of a complex layout
  can differ between iOS and Android beyond line ends.
- The library does not check a document's permissions (for example "no
  copying") before returning its text.
- `PdfDocument` has the same method.

## Documents without a view

`PdfDocument` opens a document without showing it — for a document list
with titles, page counts and covers, or to check a password before opening
the viewer:

```ts
import { PdfDocument, PdfOpenError } from 'react-native-better-pdf';

try {
  const document = await PdfDocument.open(source, { password });
  try {
    document.pageCount;                          // 12
    const { title, author, createdAtMs } = await document.getMetadata();
    const cover = await document.renderPage(0, { width: 300 });
    const sizes = await document.getPageSizes(); // as in the view's ref
    const toc = await document.getOutline();     // as in the view's ref
    const text = await document.getPageText(0);  // as in the view's ref
  } finally {
    document.close();
  }
} catch (error) {
  if (error instanceof PdfOpenError && error.code === 'password-required') askForPassword();
}
```

- `open` takes every source `PdfView` takes and opens it the same way:
  remote documents are downloaded (or taken from the stored copy, see
  [Offline reading and caching](offline-and-caching.md)), with
  `onProgress` and an `AbortSignal` as options. It fails with a
  `PdfOpenError` whose `code` is one of the view's error codes. Offline, a
  remote document opens from its outdated copy and `isStale` is `true`.
- `getMetadata()` reads the document information dictionary: `title`,
  `author`, `subject`, `keywords`, `creator`, `producer`, and `createdAtMs`
  / `modifiedAtMs` (milliseconds since the epoch; `new Date(createdAtMs)`).
  Missing or empty entries are `undefined`.
- `getPageSizes`, `getOutline`, `renderPage` and `getPageText` work like
  the view's ref methods. Calls run one after another, so requesting twenty thumbnails at
  once renders them one at a time.
- **Call `close()`** when done: an open document keeps its file open until
  then (or until the JS garbage collector releases it, which can take
  long). Calls after `close()` reject with a `PdfMethodError` whose `code`
  is `closed`.

### In a component

`usePdfDocument` (1.4+) opens a document while a component is mounted, and
closes it on unmount or when the source changes:

```tsx
import { usePdfDocument } from 'react-native-better-pdf';

function DocumentCard({ uri, password }: { uri: string; password?: string }) {
  const { status, document, error, reload } = usePdfDocument({ uri }, { password });
  if (status === 'error') return <Retry message={error.message} onPress={reload} />;
  if (status === 'loading') return <ActivityIndicator />;
  return <Text>{document?.pageCount} pages</Text>;
}
```

- `status` is `idle` (the source is `null` or `undefined`), `loading`,
  `ready` (with `document`) or `error` (with `error`, normally a
  `PdfOpenError`).
- Sources are compared by value, as in `PdfView`, so an inline object is
  fine. Another document or a changed `password` opens again. A new `uri` or
  `headers` under the same `cacheKey` does not, except after an error.
- `reload()` opens the current source again, e.g. for a Retry button.
- **Don't call `close()`** on its document. A call that is still waiting when
  the document closes rejects with the code `closed`; ignore it.
- Each hook opens its own document: call it once and pass `document` down.
