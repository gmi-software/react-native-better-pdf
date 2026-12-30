# Limitations

For an overview of what each platform supports, see the
[capability matrix](compatibility.md#capability-matrix).

- **Not implemented yet**: creating and editing annotations (forms are
  filled in, not restructured); facing pages in horizontal or paged layouts,
  or right to left.
- **Dark pages on iOS**: annotations keep their own colours (see
  [Dark pages](guides/layout-and-appearance.md#dark-pages)).
- **Forms**: JavaScript actions and calculations in a form do not run;
  signature fields cannot be signed (their places are reported); XFA forms
  are not supported. iOS writes exports of a changed form anew with PDFKit
  (field hierarchy flattened into dotted names, field order may change;
  content PDFKit cannot read is not kept; a protected document gets a new
  owner password, see [Forms](guides/forms.md); seconds for long
  documents, in the background) and keeps one selected option per list box.
  Android: filling in needs Android 15+, or 12–14 with SDK extension 13
  (elsewhere fields are drawn from the appearance stored in the file, blank
  without one, `getFormFields` still reads their values,
  `setFormFieldValues` rejects and `exportDocument` copies the file); a choice's custom text cannot be typed by touch; a radio group
  that cannot be turned off cannot be cleared; screen readers do not reach form fields.
- **Several sources** are shown for reading only: no form filling,
  printing or export (see
  [Several documents as one](guides/sources-and-loading.md#several-documents-as-one)).
  Links from one source to another file are not followed.
- **Page overlays** are not clipped to their page, and are not drawn in
  page images or printing. On iOS an overlay's drawing is scaled with the
  page, so its text can soften at high zoom (sharp at 2.5× in tests);
  Android draws it again at the new size.
- **Text selection**: iOS uses PDFKit's selection, which can span pages.
  Android draws its own: a selection stays on one page, Select all selects
  that page, copying ends the selection (as in a text field), dragging a
  handle to the edge does not scroll, and a handle dragged past the other
  end stops at the first character.
- **Outline (`getOutline`)**: iOS (PDFKit) leaves PDF 1.1 named
  destinations (`/Dest /name`) without a page.
- **Metadata (`PdfDocument.getMetadata`)**: XMP metadata is not read, only
  the information dictionary.
- **Password-protected documents on Android**: the outline, metadata,
  links, form fields and page sizes are read from the file and decrypted
  with the standard security handler (RC4 and AES, revisions 2–6). Documents
  encrypted with certificates (the public-key handler) reject those reads
  with `not-supported`. Revision 6 passwords are normalized with SASLprep's
  mapping and NFKC, without its checks for prohibited characters.
- **Android**: several features come from the platform renderer's newer
  API — on Android 15+, and on Android 12–14 when the device has SDK
  extension 13 (the PDF module updated through Google Play system updates;
  the library then uses `PdfRendererPreV`). "Android 15+" below includes
  those devices.
  - Annotations and form fields: the platform renderer draws form fields,
    highlights, sticky notes and free text from Android 15+, stamps from
    Android 17, and never squares, circles, lines, polygons, ink, underline
    or strike-out. On other devices the library draws every kind that has
    an appearance stored in the file; the first pages can show for a moment
    without them. Printing hands the system the document itself, whose own
    renderer leaves them out there. iOS draws all of them. See
    [Forms and annotations](compatibility.md#forms-and-annotations).
  - Password-protected PDFs open on every version. Below Android 15 the
    renderer takes no password, so the library decrypts the document into a
    file in the app's cache directory before it shows the first page: the
    copy takes as much space as the document, and `onLoad` waits for it.
    The file's name is removed before anything is written, so no app or
    backup can open it and the system frees it when the document closes or
    the app ends; its bytes are on the device's storage meanwhile.
  - On Android 8.0 and 8.1, after a damaged document that could not be
    opened, no other document opens until the app restarts:
    `unsupported-pdf`. A file that is not a PDF at all does not cause this,
    and neither does a missing or wrong password.
  - Text selection requires Android 15+; other devices ignore long presses.
  - Search requires Android 15+; other devices report `isSupported: false`.
  - Links work on every Android version, in every form (read from the
    file, password-protected documents included).
  - `PdfRenderer` renders one page at a time per *process*, so several
    visible viewers share one render pipeline. They also share one memory
    budget, so each keeps fewer pages ahead than a viewer on its own.
  - A viewer that is mounted but out of sight (a pager page, another tab)
    keeps no rendered pages and renders its visible pages when it comes into
    view: the first time they are blank until then, later (Android 8 and
    newer, in a container that keeps the viewer attached) a low-resolution
    picture shows.
  - Page sizes are discovered as pages are first rendered (reading them up
    front costs memory equal to the file size in `PdfRenderer`). Documents
    with mixed page sizes may re-anchor slightly the first time a page far
    from the viewport is visited.
  - Documents are parsed in-process; the platform recommends an isolated
    process for untrusted input, which this library does not provide.
  - A page that cannot be rendered, or running out of memory while
    rendering, is reported through `onPageError` (1.4+), or `onError` without it, after
    `onLoad` (with `error.page`), and the document stays open (see
    [Errors](api.md#errors)). iOS reports load failures only.
- **iOS**: PDFKit does not expose cache statistics; `getStats()` reports
  `-1` for them.
- **iOS 26 and later**: PDFKit analyses every page it shows, and when that
  runs in several viewers at once it can leave threads blocked for the rest
  of the process (an iOS bug,
  [#78](https://github.com/gmi-software/react-native-better-pdf/issues/78)).
  Since 1.2.0 documents still load afterwards, but once enough threads are
  blocked (64 or more, depending on the device), other code in the app that
  uses concurrent dispatch queues can stop working. Avoid many viewers side
  by side, or opened quickly one after another: show
  thumbnails [as page images](guides/page-images-and-documents.md#thumbnails),
  not as one `singlePage` view each.
- A base64 source's text is held twice while the document is shown (your
  string and its native copy, each a third larger than the document), so
  large documents are better opened as files. `data:` URIs are not accepted
  (see [Base64 documents](guides/sources-and-loading.md#base64-documents)).
- Downloads use `GET` only, run only while the app runs, and are not
  limited in total size (see
  [Offline reading and caching](guides/offline-and-caching.md)).

## What's next

Being considered for later releases:

- Search and text selection on Android versions without the newer renderer
  API, with the library's own PDF reading.
- Creating and editing annotations.
- Downloads with `POST` and a body.
- Screen reader access to form fields on Android, and text selections
  across pages.
