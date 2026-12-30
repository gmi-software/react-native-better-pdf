# E2E test matrix

What the e2e.com suite (`example/tests/`, see [E2E.md](E2E.md)) checks, on
which platform, and what stays manual. Where each former Maestro flow went:
[E2E_MIGRATION.md](E2E_MIGRATION.md).

**Devices.** iPhone 17 Pro simulator, iOS 26.5 (Xcode 27.2); Pixel 7
emulator (arm64, `google_apis`), API 35 for the default suite (as in CI)
and API 34 (SDK extension 7) for the legacy-renderer tests. Release builds, no Metro.
Results of the last runs: [Validation](#validation).

**Legend.** ✅ automated and passing · ⚠️ automated as an expected failure
(a library bug; `test.fail` turns it into `UNEXPECTED_PASS` once fixed) ·
— not applicable on the platform · 🖐 manual.

## Loading and sources (`pdf/loading`, `pdf/sources`, `android/content-sources`)

| Scenario | Signal | iOS | Android |
| --- | --- | --- | --- |
| Bundled asset (`require`) | 3 pages, asset file path, drawn, `goToPage` both ways | ✅ | ✅ |
| Local file, text + photos (100 p.) | `fixtures/medium.pdf`, drawn | ✅ | ✅ |
| Large scan (500 image pages) | 500 pages, drawn | ✅ | ✅ |
| Remote PDF (local fixture server) | `session/<hash>.pdf` cache copy, drawn | ✅ | ✅ |
| Download progress | `Downloading N% (x / 19.1 MB)`, then loaded | ✅ | ✅ |
| Base64 | 12 pages, no file, drawn | ✅ | ✅ |
| Redirects: same origin keeps headers, other origin drops them, loop fails | loads (the server answers 401/403 otherwise); `network-error` + "more than 10 redirects" | ✅ | ✅ |
| Cookies: the download sends what the app's `fetch` received (signed out, in, out) | `http-error`, 100 pages, `http-error` | ✅ | ✅ |
| Several sources: page numbering, a source's link, paging across a boundary, the outline, search, sizes, images; printing refused | exact pages and events | ✅ | ✅ |
| One source missing / locked / with its own password | `http-error` / `password-required` "source 2 of 2" / unlocked | ✅ | ✅ |
| Base64 sources: equal sources and new signed URLs don't reload, a new set does | `loads: N`, event order (`start, load, p1 s1`; no `onLoadStart` for equal sources) | ✅ | ✅ |
| Sources over HTTP in parallel, left mid-download and reopened | 103 pages | ✅ | ✅ |
| `content://`: file, pipe, part of a file, broken pipe, stalled pipe replaced, sets | pages, `invalid-pdf` + message, progress | — | ✅ |

## Errors and passwords (`pdf/errors`)

| Scenario | Code | iOS | Android |
| --- | --- | --- | --- |
| Missing file | `file-not-found` | ✅ | ✅ |
| HTTP 404 | `http-error` | ✅ | ✅ |
| Server unreachable | `network-error` | ✅ | ✅ |
| Not a PDF, empty file, not a PDF as base64 | `invalid-pdf` | ✅ | ✅ |
| Invalid base64, `data:` URI | `invalid-source` + exact message | ✅ | ✅ |
| Truncated file, garbage xref | `invalid-pdf` or recovered, no crash | ✅ | ✅ |
| Documents after one that failed | They open, in the same process; on Android 8 `unsupported-pdf` until a restart | ✅ | ✅ from Android 9; run by hand on API 24 and 26, which is where it can fail |
| Password-protected (file and base64) | `password-required` → `invalid-password` → unlocked, drawn | ✅ | ✅ |
| A protected document left locked, then others; one replaced while unlocked | They open, in the same process | ✅ | ✅ |
| Every new password loads again | `start, error` per wrong password, then `start, load, p1 s1` | ✅ | ✅ |
| The drawn-page check on an error screen | must fail (guards `expectDrawn`) | ✅ | ✅ |

Each error test returns to the list: the app stays responsive.

## Navigation and layouts (`pdf/navigation`, `pdf/layouts`, `pdf/inset`)

| Scenario | iOS | Android |
| --- | --- | --- |
| `goToPage` (First, Last, ±10), page events, drawn pages | ✅ | ✅ |
| Vertical scrolling; `onViewportChange` after a fling settles | ✅ | ✅ |
| `goToViewport` and `initialViewport` ("Resume") restore the exact viewport line (vertical, horizontal, paged, zoomed) | ✅ | ✅ |
| `initialPage` + `initialScale`; page taps in page points at 2×; no scale event for the initial zoom | ✅ | ✅ |
| Navigation called from `onLoad` at zero width | ✅ | ✅ |
| `singlePage` preview: taps and drags reach its parents | ✅ | ✅ |
| Page images as a thumbnail strip: drawn, tap, scroll, reopened, another document | ✅ | ✅ |
| The first `goToPage(last)` on `page-boxes` (short last page) | ✅ | ⚠️ |
| Switching layouts keeps the page; exactly one page per paged swipe (vertical and horizontal) | ✅ | ✅ |
| `enableRTL` continuous | — (PDFKit ignores it; documented) | ✅ |
| `enableRTL` paged, mirrored navigation | ✅ | ✅ |
| Spreads (pairs, book), resize keeps the spread, last page at the end | ✅ | ✅ |
| `fitPolicy`: page (taps beside the strip hit nothing), width, height, back to default | ✅ (PDFKit's paged view fits whole pages: documented) | ✅ |
| Mixed page sizes drawn | ✅ | ✅ |
| Short document stays at the top, also after zooming | ✅ | ✅ |
| `minScale` < 1: paged layout snaps at 1× | ✅ | ✅ |
| `contentInset`: first page, `goToPage`, zoom, end, spreads, fit height | ✅ | ✅ |
| `contentInset` set after `onLoad` | ⚠️ | ✅ |
| `initialPage` on the last page with an inset, and with a bar taller than the room left | ✅ | ✅ |

## Zoom (`pdf/zoom`)

| Scenario | iOS | Android |
| --- | --- | --- |
| `zoomTo`, one `onScaleChange` per settled change, back to 1× | ✅ | ✅ |
| `onPageChange` after `zoomTo` keeps the visible page | ⚠️ | ✅ |
| `zoomTo` then `goToPage` at once | ✅ | ✅ |
| `goToPage` then `zoomTo` at once | ⚠️ | ✅ |
| Double tap in and out; off (`enableDoubleTapZoom={false}`): both taps are page taps; with `minScale` < 1 | ✅ | ✅ |
| `onScaleChange` rules: none for scrolls, repeats, page turns, rotation; relative to the page shown | ✅ | ✅ |
| Pinch zoom between `minScale` and `maxScale`; below 1 with `minScale` | ✅ | 🖐 |
| Zoom tiles: taps render nothing, a pan renders | — (no counter on iOS) | ✅ |

## Interaction and features (`pdf/interaction`, `pdf/features`, `pdf/forms`)

| Scenario | iOS | Android |
| --- | --- | --- |
| Links: URL reported, page links followed, other taps are page taps in PDF points | ✅ | ✅ |
| Link kinds: `/Dest`, named GoTo, JavaScript (a page tap) | ✅ | ✅ |
| Links to a point inside a page (`/XYZ`, `/FitH`, a named `/XYZ null`, `/Fit`) | ✅ (PDFKit honours `/XYZ` with both coordinates only; page 3 for the rest) | ✅ (exact `y`) |
| A pager parent: a drag the document can't scroll turns the parent's page (vertical, horizontal to its end, paged) | ✅ | ✅ |
| A drag after a held press scrolls (selection on and off) and still turns a pager | — | ✅ (adb `motionevent`, checked with the finger down) |
| Viewers mounted out of sight (pager, a pager inside the window, tabs) keep no pages and draw again when shown | — | ✅ (all Android versions; `getStats()`) |
| A double tap is a zoom, not two page taps (counted) | ✅ | ✅ |
| Text selection: long press, Copy menu, handle drag, tap clears, `enableTextSelection={false}` (vertical and paged) | ✅ | ✅ |
| Page overlays: placed in page points, follow scroll, jumps, resize, zoom (and grow), paged, RTL, pairs | ✅ | ✅ |
| Plain views rendered in place of overlays show (#136); overlays after a full-screen modal, reordered, and gone with the source | ✅ | ✅ |
| `scrollEnabled={false}`: no drag scrolling or panning; code and taps work; inside a `ScrollView` the parent scrolls | ✅ | ✅ |
| Search: matches, next / previous, wrap, case, none; custom highlight colours; a long document (iOS 100 pages, Android 1,000) cleared and retyped | ✅ | ✅ |
| Outline: nesting, scripts, each destination kind, no destination, compressed streams, no outline | ✅ (catalog `/Dests` —) | ✅ |
| `renderPage` (PNG, JPEG, crop and rotation) and `getPageSizes`, also on an encrypted copy | ✅ | ✅ |
| Annotations: which kinds render, by colour, per the documented platform matrix (API 35 and 37; every kind on the legacy renderer, also zoomed in and on a protected form) | ✅ | ✅ |
| Dark pages: inverted in pixels, and back | ✅ | ✅ |
| `PdfCapabilities.get()` before any document: all true (only `passwords` on the legacy renderer) | ✅ | ✅ |
| Screen readers: page nodes with text and a localised label (Android); PDFKit's text (iOS) | ✅ | ✅ |
| Forms by touch: text (on return), checkbox, radio, choice (picker / list), a field under the keyboard | ✅ | ✅ |
| Forms from code, rejected exports, filling off, export and reopen; a downloaded form never writes the cache; base64 form export | ✅ (iOS 26.5; see Print) | ✅ |

## Auto-scroll (`pdf/auto-scroll`)

| Scenario | iOS | Android |
| --- | --- | --- |
| Speed measured with `getViewport` at 1×, at 2×, and at 2× without `autoScrollScalesWithZoom`; paused: none | ✅ | ✅ |
| Goes on after `goToPage`, after a swipe back from the end, after the background and a full-screen modal | ✅ | ✅ |
| To the end: vertical, horizontal, right to left, with `contentInset`; nothing in a paged layout | ✅ (a continuous layout stays left to right) | ✅ |
| Waits while text is selected, a form field is edited, or no part of the viewer shows in a parent scroll view | ✅ | ✅ |
| A page tap during it is placed where the finger was | ✅ | ✅ |

## Documents, cache, printing, lifecycle

| Scenario | iOS | Android |
| --- | --- | --- |
| `PdfDocument`: metadata, sizes, outline, cover, thumbnails, calls after `close()` | ✅ | ✅ |
| `PdfDocument` downloaded, from base64, from a content pipe | ✅ (no pipe) | ✅ |
| `PdfDocument` encrypted: errors, then open; metadata | ✅ | ✅ |
| `PdfCache`: persistent vs session copies across a restart, 304 revalidation, stale offline, download never falls back, removal, cancel, clear | ✅ | ✅ |
| Retry with `reload()` after `network-error`, once back online | ✅ | ✅ |
| An unopenable copy is never served again (view, document, stored, offline); a copy needing a password stays | ✅ | ✅ |
| Print dialog previews and cancels (plain, filled-in form, RC4, AES protected) | ✅ (iOS 26.5. iOS 27 writes forms another way: CI checks the written file with `package/test/ios-runtimes`; run the forms and print suites on iOS 27 by hand) | ✅ |
| Save as PDF submits under the source's name | — (no printer) | ✅ |
| Leaving while iOS prepares the print copy opens no dialog | ✅ | — |
| An entry opened by a link stays closed after leaving its tab (the example app) | ✅ | ✅ |
| Documents opened in a row, 10 mounts, swaps (`start, load, p5 s1` each time), backgrounding, rotation | ✅ | ✅ |

## Android API levels

| API level | How it is covered |
| --- | --- |
| 35+ | The default suite (`bun run e2e:android`); run on API 37 locally, API 35 in CI |
| 31–34 without SDK extension 13 | `android/legacy-renderer` (`bun run e2e:android-legacy`): search unsupported, base64, several sources from each file's own links; plus the `any-renderer` tests (links, link destinations, passwords, printing a protected document, annotations, capabilities, `content://`, documents after one that failed) |
| 34 and 35, `smoke` (`bun run e2e:android-smoke`) | Open, scroll, zoom, search, password, form, replace, close and reopen; where the legacy renderer cannot, that it says so |
| 24–30 | Not run by CI. The 31–34 selection passes on them (API 24 and 26 emulators) and was run for 1.4; the library's API 24 renderer lock has its own checks. |

A run fails at its start when the emulator's renderer is not the one it
expects (`E2E_ANDROID_RENDERER`), so the default suite never half-skips on
an old image.

## Stress, probes, benchmark (not in the default run)

| Suite | What | Command |
| --- | --- | --- |
| `regression/stress` | 10× open/close of the 1000- and 500-page scans; rapid gestures; closing during renders, search, images, downloads, outline. One process: the pid must not change | `bun run e2e:stress` |
| `regression/probes` | `PdfDocument` timings, outline timing, 200-call render burst (asserts call order), memory growth; numbers in `.e2e/probes/` | `bun run e2e:probe` |
| `bench/ios-sim` | One iOS simulator benchmark run | `benchmarks/run-ios-sim.sh` |

## Known issues found by the suite

- **iOS: `onPageChange` reports the wrong page after `zoomTo`.** At the top
  of `medium`, `zoomTo(2.5)` makes `onPageChange` report page 21 while the
  screen and `onViewportChange` stay on page 1. Still reproduces on main
  (c95da70). The same defect when `goToPage(+10)` and `zoomTo(2.5)` are
  called together in that order: the viewport lands on page 11 at 2.5×,
  `onPageChange` reports 31. Expected failures in `zoom › onPageChange
  keeps reporting…` and `zoom › page and zoom requested together, page
  first…`.
- **iOS: a `contentInset` set after load leaves page 1 under the header.**
  The viewport reports `y 118` (the 80 pt bar at fit-width) and the
  screenshot shows "Page 1" behind the bar. The Android twin was fixed in
  #106; the iOS path had not been run. Expected failure in
  `inset › an inset set from onLoad…`.
- **Android: the first `goToPage(last)` on `page-boxes` reports page 6 of
  7**; a second call reports 7. This is the documented limitation
  (docs/limitations.md): Android lays pages out from the first page's size
  and corrects each as it renders, and api-design.md notes the page-tree
  sizes could remove it. Expected failure in `features › the first
  goToPage(last) on page-boxes…`; the `renderPage` test there taps twice
  to get on with its own checks.
- **iOS stress: closing documents while their work runs** timed out
  reading the screen on c95da70 (likely #78). It has passed since, but
  stopping that test's 7-minute video times out afterwards, so the run
  exits with code 3 on iOS although the tests pass. With `--video off` it
  exits 0.

## Known limitations of the automation

- **Android pinch is not automated**: agent-device's injected pinch zoomed
  Google Maps on the same emulator but not the viewer (agent-device
  0.21.39, 2026-11-22; not retried on 0.21.42). Cause not established.
  Manual check.
- **Long text documents on iOS**: each read of the screen has PDFKit join
  the text of every page on the main thread (6 s for 1,000 pages on a busy
  Mac, over 15 s on a CI runner). The search test uses 100 pages there.
- **Android double tap** is two `adb shell input tap` calls in one shell;
  e2e's own double tap arrives as single taps there.
- **iOS typing into the search field** goes through backspaces typed at the
  keyboard: agent-device's iOS `fill` / `clear` lose the field once it
  holds text.
- **Text selection handles** are dragged with agent-device's pan on iOS
  and a timed swipe on Android; page points are read before the edit menu
  opens (Android's menu is nearly the canvas colour).
- **Pixel checks prove content, not correctness**: `expectDrawn` (detail),
  the annotation colours and the dark inversion are relative checks
  without baselines. Glyph-level correctness is judged by the optional
  agent tests and by people.
- **Memory release** is not asserted; the stress tests check that the
  process survives, and the probes record numbers for a person to read.
- **Agent tests** have not run: no `AI_GATEWAY_API_KEY` was available, so
  no replay recordings exist yet.

## Automated vs manual

| Automated | Manual |
| --- | --- |
| Everything in the tables above marked ✅ or ⚠️ | Android pinch, printing to a real printer, VoiceOver / TalkBack speech, physical devices, the look of each annotation kind beyond its colour |

## Validation

Local runs, 2026-12-27, on `main` at 861d49b plus this suite: Release
builds, iPhone 17 Pro simulator on iOS 26.5 (Xcode 27.2), Pixel 7 arm64
emulators, on one Mac that ran both platforms (and other work) at the same
time. "Passed" counts the expected failures (⚠️), which e2e reports as
failed as expected.

| Run | iOS | Android |
| --- | --- | --- |
| Default suite, one full pass (4 agent tests skipped: no key) | 115/115 in CI mode (`CI=1`, `--shard 1/2` and `2/2` on two simulators, no video), 14 and 11 minutes, no retry used. The changed tests had been repeated 3 times before: 20/21; a tap on "Back" did nothing once, cause not established, and not again in 24 runs of the two offline tests that open and close stored copies | API 35: 117/119. "Save as PDF": a tap on the file picker's SAVE did nothing, cause not established. Overlay reuse: a second local run closed the shared device session. Both passed 5/5 afterwards |
| Legacy renderer (`bun run e2e:android-legacy`) | — | API 34, SDK extension 7: 11/11 |
| Probes (`e2e:probe`) | 4/4 | API 35: 4/4 |
| Stress (`e2e:stress`) | 2/3: the simulator did not confirm typed text once in the close-during-work test; that test alone passed on a rerun with `--video off` | API 35: 3/3 |
| Benchmark driver (`benchmarks/run-ios-sim.sh <udid> small`) | table written for both libraries; a run whose download fails now fails with the app's error and writes no result | — |

On GitHub (run 49105957051, 4dfc8d8, 2026-12-13), Android passed: 106
passed, 1 passed on retry, legacy 11/11, 52 minutes. The iOS job was
cancelled at its 120-minute limit: stopping each test's video hung for a
minute. iOS now records no video in CI and runs in two shards.

Run 52137242819 (d419abb, 2026-12-27): Android 119/119, legacy 11/11 with
one retry. Both iOS shards finished, in 46 and 58 minutes, and failed: the
1,000-page search test, and 4 tests at the start, when the new simulator
took over 30 s to open the app. The search test is now shorter on iOS, the
simulator boots before the build, and CI waits longer for the app to open.

Run 52146124653 (6ec23cd, 2026-12-27): Android 119/119, legacy 11/11 with
one retry. iOS 113/115: the first test, while the new simulator still kept
the runner busy, and `facing pages`, which ran out of its 180 s after 43
passed steps. CI now gives a test 420 s and the reads after an action 45 s.

Not run: Android pinch (manual), the agent tests (no `AI_GATEWAY_API_KEY`),
API 36 and 37 in this round.
