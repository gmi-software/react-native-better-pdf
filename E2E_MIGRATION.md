# E2E migration: Maestro to e2e.com

Every Maestro flow of `example/e2e/` (76 YAML files and 3 scripts: 49
regression flows, 4 of them outside `run.sh`'s default list, 3 stress
flows, 4 probes, 5 legacy-renderer flows, the adb double-tap and held-drag
scripts with their 5 and 6 subflows, the 4 shared subflows and `run.sh`)
and the Maestro driver of the iOS simulator benchmark
(`benchmarks/ios-sim-bench.yaml`) now has an e2e.com counterpart in `example/tests/`. Maestro is gone from
the repository: no flow, script, CI step or document needs it.

## Before and after

| | Maestro (removed) | e2e.com |
| --- | --- | --- |
| Build | Debug + Metro + dev-client UI to dismiss | Release, no Metro |
| CI | None | `.github/workflows/e2e.yml` (iOS, Android 15, Android 14 legacy) |
| Targeting | Text and screen percentages, tuned to one text size | testIDs, roles, and page points from the fixture's PDF geometry |
| Rendering | Screenshots for a human | Pixel check (`expectDrawn`) |
| Android double tap | A separate adb script around 5 subflows | `doubleTapAt` in support/host.ts, same test on both platforms |
| Shared state | `_start.yaml` restart only | Fresh launch per test, fixture server reset before each |
| Language | YAML, unchecked | TypeScript, type-checked and linted with the repo |
| Stress, probes | Separate flows, samplers by hand | Tagged tests (`stress`, `probe`) in the same suite; probes write `.e2e/probes/*.json` |

## Flow by flow

`→` names the test file under `example/tests/`; "+" is what the e2e.com
test checks beyond the flow.

### Regression flows

| Maestro flow | e2e.com test | Notes |
| --- | --- | --- |
| `viewer-bundled` | pdf/loading › a bundled asset loads… | + drawn-page check, filePath |
| `viewer-load-progress` | pdf/loading › a throttled download reports progress | same `x / 19.1 MB` text |
| `viewer-initial` | pdf/navigation › initialPage + initialScale…, navigation called from onLoad…; pdf/loading (filePath of downloads and assets) | page-tap coordinates from the view's frame |
| `viewer-redirects` | pdf/loading › redirects keep headers… | |
| `viewer-errors` | pdf/errors › each failure code, truncated / garbage-xref | + "the drawn-page check fails on an error screen" |
| `viewer-password` | pdf/errors › fixture-encrypted…, every new password loads again… | + drawn after unlocking; `onLoadStart` then `onLoad` / `onError` per password |
| `viewer-cookies` | pdf/loading › downloads send the cookies the app's fetch received… | signed out, in, out again in one process, as the flow did |
| `viewer-capabilities`, `android-legacy/capabilities` | pdf/features › PdfCapabilities.get() matches the renderer… (tag `any-renderer`) | one test: all true on iOS and the newer renderer, all false on the legacy one |
| `viewer-pager` | pdf/pager › a drag the document cannot scroll turns the parent pager | both platforms; iOS opens `pager` through the `-BetterPdfLink` launch argument |
| `viewer-held-drag` + `held-drag/*` + `run-android.sh` | pdf/pager › a drag after a held press scrolls… (Android), a sideways drag after a held press… (Android) | the same `adb shell input motionevent` touches (`holdAndDrag` in support/host.ts); the assertions run with the finger still down, the release is in a `finally` |
| `viewer-base64` | pdf/lifecycle › a base64 source…; pdf/errors › base64-encrypted…; pdf/forms › a base64 form exports… | |
| `viewer-sources` | pdf/sources (6 tests) | the parallel HTTP case leaves mid-download, as the flow did |
| `viewer-event-order` | pdf/lifecycle › swapping the source…; pdf/sources › base64 sources… | `start, load, p5 s1`: `onLoadStart` first |
| `viewer-scroll-zoom` | pdf/navigation › vertical scrolling…; pdf/zoom › zoomTo… | asserts pages and scale instead of "no crash" |
| `viewer-viewport` | pdf/navigation › goToViewport and initialViewport… (vertical), …horizontal and paged… | exact viewport text compared, as the flow did |
| `viewer-single-page` | pdf/navigation › singlePage thumbnails… | |
| `viewer-layout-modes` | pdf/layouts › switching layouts keeps the page… | `turnPage` resends a dropped swipe only |
| `viewer-rtl` | pdf/layouts › enableRTL, continuous (Android), enableRTL, paged | iOS continuous RTL is a PDFKit limitation, as before |
| `viewer-spreads` | pdf/layouts › facing pages… | |
| `viewer-fit-policy` | pdf/layouts › fitPolicy… | + drawn checks |
| `viewer-mixed-sizes` | pdf/layouts › pages of mixed sizes… | screenshots replaced by drawn checks |
| `viewer-short-document` | pdf/layouts › a document shorter than the view… | the rounded card's screenshot became a drawn check |
| `viewer-min-scale` | pdf/layouts › minScale below 1…; pdf/zoom › with minScale below 1, a double tap… | |
| `viewer-inset`, `-inset-after-load`, `-inset-last-page` | pdf/inset (4 tests) | |
| `viewer-scale-change` | pdf/zoom › onScaleChange (2 tests), page and zoom requested together | the long-press `zoomTo` + `goToPage` cases (both orders) now run on iOS too |
| `viewer-double-tap` + `double-tap/*` + `run-android.sh` | pdf/zoom › a double tap zooms…, enableDoubleTapZoom={false}…, with minScale below 1… | one test for both platforms |
| `viewer-zoom-tiles` | pdf/zoom › zoom tiles… (Android) | fixed pauses kept: render counts have no event to wait for |
| `viewer-links` | pdf/interaction › links…, link kinds…, links to a point inside a page land there (link-destinations), a double tap on the page is a zoom (iOS) | taps from the fixtures' PDF rectangles; per-platform landing points as in the flow |
| `viewer-text-selection` | pdf/interaction › text selection… | with selection off, the flow required the line to stay `selection #5: ""`; the test requires no new selection and no edit menu, and accepts a page tap there (PDFKit reports one in some runs) |
| `viewer-overlays` | pdf/interaction › page overlays… | + the overlay's position in page points, its growth when zoomed |
| `viewer-overlay-reuse` + `_assert-overlay-reuse-cells` | pdf/interaction › plain views rendered in place of page overlays all show | also the overlays after a modal, reordered, and without a source |
| `viewer-auto-scroll` | pdf/auto-scroll › …moves at the asked speed…, …goes on after goToPage | speeds measured with the screen left alone, as reading it blocks iOS's main thread |
| `viewer-auto-scroll-layouts` | pdf/auto-scroll › …stops at the end…, …reaches the end of a horizontal…, …does nothing in a paged layout | |
| `viewer-auto-scroll-pauses` | pdf/auto-scroll › …waits while text is selected, …a form field is edited, …no part of the viewer shows…, …goes on after the background…, a page tap during auto-scroll… | the form field tapped at its PDF rectangle |
| `viewer-scroll-enabled` | pdf/interaction › scrollEnabled={false} (2 tests) | |
| `viewer-search` | pdf/features › search… (2 tests) | |
| `viewer-outline` | pdf/features › the outline… | catalog `/Dests` Android-only, as before |
| `viewer-page-image`, `viewer-page-sizes` | pdf/features › renderPage and getPageSizes (2 tests) | |
| `viewer-annotations` | pdf/features › annotations render per the documented platform matrix | was a screenshot for review; now each kind's colour is counted in the viewer and checked against the docs' iOS / Android 15–16 / 17+ table |
| `viewer-dark` | pdf/features › colorScheme="dark"… | asserts the inversion in pixels |
| `viewer-accessibility` | pdf/features › screen readers (Android, iOS) | |
| `viewer-forms` | pdf/forms (3 tests) | fields tapped at their PDF rectangles; typing goes to the focused field |
| `viewer-print` | pdf/print (5 tests) | |
| `viewer-offline` | pdf/offline (3 tests) | + Retry (`reload()`) after `network-error` once back online |
| `viewer-unreadable-copy` | pdf/offline › an unopenable… (2 tests), a stored copy that needs a password… | |
| `viewer-content` | android/content-sources (3 tests) | |
| `pdf-document` | pdf/document (4 tests) | |

### Stress, probes, Android legacy, benchmark

| Maestro flow | e2e.com test | Notes |
| --- | --- | --- |
| `stress-open-close` | regression/stress › the largest documents opened and closed 10 times… | one process; the pid must not change |
| `stress-rapid` | regression/stress › rapid flings… | + drawn after it |
| `stress-close-during-work` | regression/stress › closing documents while… | the same rounds: renders, search, image, download, outline, form fill and export; then `PdfDocument` closed while it renders thumbnails |
| `probe-document-timing` | regression/probes › PdfDocument open and read times | numbers in `.e2e/probes/document-timing-<platform>.json` |
| `probe-outline-timing` | regression/probes › outline of 1,000 entries… | |
| `probe-render-burst` | regression/probes › 200 renderPage calls… | asserts call order, as the flow did |
| `probe-memory-growth` | regression/probes › memory while ~200 distinct pages… | logs the pid for `benchmarks/sample-android-memory.sh` |
| `android-legacy/*` (4, `capabilities` above) | android/legacy-renderer (4 tests, tag `legacy-renderer`) | `bun run e2e:android-legacy`; CI runs them on API 34 |
| `benchmarks/ios-sim-bench.yaml` | bench/ios-sim.e2e.ts (tag `bench`) | driven by `benchmarks/run-ios-sim.sh`, which builds the same table |
| `_start`, `_open-list-entry`, `_dismiss-dev-menu`, `run.sh` | support/viewer.ts (`openEntry`, `openFromList`), package scripts | a Release build has no dev menu to dismiss |

## What changed in the example app

Only what the tests needed, none of it library code:

- testIDs on the list rows (`entry-<id>`), the page label, the event line,
  the viewer, error code and message, and the Stats text; a page-tap counter
  (`tap-count`).
- `accessibilityRole="button"` on the shared `Button`, so buttons are found
  by role and exact title.
- `betterpdfexample://open?entry=<id>` to open an entry directly; on iOS
  every link the tests open (this one, `pager`) comes as the launch
  argument `-BetterPdfLink <link>` (`example/launchArguments.ts`), and
  `-BetterPdfFixturePort <port>` sets another fixture-server port.

## Not migrated one to one

- **Maestro's screenshots for review** (`takeScreenshot`) are not kept as
  such. Where a screenshot was the check (annotations, mixed sizes, the
  rounded card, the forms keyboard), the test asserts that the viewer drew
  page content; the screenshot it takes is in the report. Whether each
  annotation kind looks right remains a visual review.
- **Android pinch**: Maestro has no pinch, and agent-device's injected
  pinch did not zoom the viewer when last tried (agent-device 0.21.39,
  2026-11-22), though it zoomed Google Maps on the same emulator; not
  retried on 0.21.42. The pinch tests run on iOS; Android pinch is a
  manual check (E2E_TEST_MATRIX.md).
- **Historical records** — `docs/performance/results.md`, `docs/audit.md`
  and the measurement and regression notes in `docs/api-design.md` name Maestro flows as
  they were run when those measurements were taken. They are left as
  written: they record what was run then, not how to run tests now.
