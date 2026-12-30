# Benchmarks

`react-native-better-pdf` vs `react-native-pdf` 7.0.5.

No number in this document is estimated. Every figure comes from a run of the
scripts below; the raw JSON for each run is in `benchmarks/results/`
(gitignored — regenerate locally), and the data behind the README's phone
numbers is in [`benchmarks/published/`](../benchmarks/published/). Where a
number could not be measured on the available hardware, it says so.

## Fixtures

Generated deterministically by `node benchmarks/generate-fixtures.mjs`
(seeded PRNG, no external inputs):

| Fixture   | Pages | Size    | Content                                                                 |
| --------- | ----: | ------: | ----------------------------------------------------------------------- |
| `small`   |    10 | 0.76 MB | dense text, per-character kerned runs, uncompressed streams             |
| `medium`  |   100 | 19 MB   | text + one 900×600 colour JPEG per page                                 |
| `large`   |   500 | 225 MB  | full-page 150 dpi greyscale scans (1240×1754 JPEG), one image object per page |
| `extreme` |  1000 | 395 MB  | full-page 150 dpi colour scans (1240×1754 JPEG), one image object per page |

Every page has its own image object, so neither renderer can reuse a decoded
image across pages. Additional fixtures for correctness tests: `mixed-sizes`
(portrait, landscape, a 226×3000 pt receipt, square), `mixed-colour` (100
pages alternating text and text with a colour photo), `encrypted` (RC4-40,
password `secret`), and malformed files (empty, not a PDF, truncated,
corrupt xref).

## Harness

The example app's **Bench** tab runs the same scenario for either
library (`example/bench/scenario.ts`). Both viewers are configured as
equivalently as their APIs allow: vertical continuous scroll, fit width,
`minScale 1`, `maxScale 4`, 8 pt spacing; react-native-pdf with
`cache: false` and `trustAllCerts={false}` (its default breaks HTTP loads on
Android, see results §11). By default both open the same local `file://`
copy and **no network time is included**; the remote variant opens the
fixture from the fixture server under a fresh URL per run, so the load time
includes each library's download.

Scenario, per run (fresh mount, app cold-started by the host driver):

1. **Load** — mount → `onLoad` / `onLoadComplete`.
2. **Idle** — 1.5 s, JS frame monitor running.
3. **Page jumps** — 5 non-animated jumps (50%, 90%, 10%, 75%, 25% of the
   document), each timed from the call to the page-change event for that
   page; 0.7 s dwell after each.
4. **Zoom** — to 2.5× and back to 1× (react-native-pdf: via its `scale`
   prop, the only zoom API it has), JS frame monitor running.
5. **Scroll window** — 10 s during which the host performs swipes
   (Android: `adb shell input swipe`, 80% → 30% of the screen, 120 ms,
   every fifth swipe reversed). Since 1.3.3 the swipes stop 8 s after the
   window opens, not 8 s after the first CPU sample, so its frame counts are
   a little lower than older ones.

### What is measured, and what is not

| Question | Measured today |
| --- | --- |
| Time to `onLoad`: when is the document open? | Yes, both libraries |
| Time to the first visible page: when does the reader see something? | **No**, for neither library |
| Time to the first sharp page: when is it at full resolution? | **No**, for neither library |
| Peak process memory | Yes, sampled every 0.5 s or slower: a shorter peak can be missed |
| CPU while scrolling | Yes since 1.3.3, in a pass of its own (`--no-memory`). No comparison has been published with it yet |
| Frame timing | Frame count and `dumpsys gfxinfo` percentiles. Missed deadlines need a Perfetto trace |

`onLoad` is not proof that a page is visible: it fires before the first page
is drawn. A fair time to the first visible page has to come from outside
both libraries (a screen recording, or the frames the system presented),
because a load event says that a document was opened, not what was drawn.

### What each metric means

| Metric | How | Caveat |
| --- | --- | --- |
| Time to load | JS: mount → load event | Not "first pixel". Better PDF emits `onLoad` once the document is open (Android: after page 0's size, before the first render; iOS: after `PDFDocument` parsing). react-native-pdf emits after its own load. |
| Page jump | JS: `goToPage`/`setPage` → matching page-change event | Measures navigation + event delivery, **not** time until the target page's pixels are on screen. On iOS PDFKit posts the page-change notification synchronously inside `go(to:)`. |
| Jump to pixels | Android, Better PDF: `getStats().lastPageJumpMs`, from the `goToPage` call (native side, JS thread) to the first frame that draws the target page from a bitmap of any resolution | Not tracked for react-native-pdf or on iOS. Read after the 0.7 s dwell, or up to 5 s later |
| Blank pages / blank page time while scrolling | Android, Better PDF: change of `getStats().placeholderPages` / `placeholderMs` over the scroll window | A page counts from the first frame that draws it blank until a frame draws it with pixels (a low-resolution copy counts) or no longer draws it. `cacheMisses` counts pages whose base bitmap was missing, so it does not fall when copies cover them |
| JS dropped frames | `requestAnimationFrame` intervals > 1.5× median | Measures JS-thread availability, not UI smoothness |
| Process CPU | Android: change of utime + stime in `/proc/<pid>/stat` between two samples in the scroll window | Percent of one core. The kernel's counter for the whole process, so it keeps the time of threads that exited. Compare it from a `--no-memory` pass |
| Thread CPU (JS, UI, render threads) | Android: `/proc/<pid>/task/<tid>/stat` at the same two samples, matched by thread id | Covers only threads alive at both samples (`threadsAliveAtBothSamples`); the rest of the process's time is `unattributed` |
| Frames, janky frames, p90 frame time | Android: `dumpsys gfxinfo` reset at scroll start, read at end | Emulator GPU is not representative of devices. The janky percentage is not either on some phones (results §24): compare frame counts, or trace |
| Peak PSS | Android: `dumpsys meminfo` over the whole run, 500 ms after each answer | Includes the React Native runtime and the example app. Failed runs do not count |
| Native render time | Android: Perfetto `BetterPdf#renderPage` trace sections; mean also in `getStats().meanRenderMs` | react-native-pdf has no equivalent markers |
| Cache hit rate, bitmap allocations, cancelled renders | `getStats()` at the end of the run (Better PDF, Android only) | "Hit" = page was already rendered when it scrolled into view |

### CPU: a separate pass, and invalid samples

`dumpsys meminfo` makes the app's own process collect the numbers, so
sampling memory costs CPU in the process being measured. On a Realme 8 Pro
the app's binder threads, which answer it among other things, took 10–13% of
a core (results §24). Measure memory and CPU in two passes, the
second with `--no-memory`; a table from a pass that sampled memory says so
in its CPU columns.

A CPU sample is invalid, with a reason and no number, when the process
restarted, its counters could not be read, no time passed or a counter went
backwards, or when the scroll window ended before the second sample (the app
then unmounts the viewer). Invalid samples are left out of the median and
counted next to it: `88.1 (1 of 10 invalid)`.

**CPU figures from before 1.3.3 are wrong** and are not comparable with
these: that harness added up the threads alive at each sample, so a thread
that exited in between took its whole CPU time out of the total (results
§24).

### Provenance

Each results file records the date, the arguments, the device (model, API,
SDK extension, refresh rate where readable), the checkout's commit and
whether it had changes, both libraries' versions, and the installed app's
build type and install time. The commit is the one the script runs from.
Nothing ties the installed APK to it, so build and install from the same
state.

### Several viewers (Android)

`example/bench/MultiViewerScreen.tsx`, opened by
`betterpdfexample://multi?viewers=3&container=tabs&fixture=medium`, mounts
several Better PDF viewers of one document at once and shows one of them.
`benchmarks/run-android-multi.mjs` cold-starts it for each configuration
and compares it with one viewer. Containers:

| Container | What it is like | How the viewers that are not shown are kept |
| --- | --- | --- |
| `tabs` | a tab container that keeps every tab mounted | parent `display: 'none'` (the native parent is `INVISIBLE`) |
| `pager` | a full-width horizontal pager | attached and visible, outside the window |
| `inset` | the same pager 48 dp narrower on each side | attached and visible, inside the window but outside the ScrollView |
| `stack` | viewers one above the other | all shown |

Scenario, per run:

1. **First page** — mount → the shown viewer holds a rendered page
   (`getStats().residentPages > 0`, polled every frame). Every viewer
   mounts at once, so the others' loads and renders compete with it.
2. **Visits** — each viewer in turn is shown and jumps to pages 10, 30 and
   60, 1.5 s each, so that every one has rendered and cached pages.
3. **Steady** — back to the first viewer; total PSS is sampled for 6 s
   (`dumpsys meminfo`, every 500 ms; the median is reported) and each
   viewer's `getStats()` is read at the end.
4. **Switch back** — viewer 1 is shown again → it holds a rendered page.
   With every viewer's pages kept this is a frame or less; when they are
   released it is the time to render its visible page. Pages it draws blank
   until then are counted (`placeholderPages`); one drawn from a
   low-resolution copy is not blank.

The table reports steady and peak PSS, the bytes in all the viewers'
caches and in the ones not shown, the first page, the switch back and
the pages blank on return, each as the median and the range over the runs.
A viewer that fails to load, or shows no page within 15 s, fails its run.

## Running

```sh
bun run fixtures
node benchmarks/serve-fixtures.mjs &
```

**Android** (release build, one device connected or `ANDROID_SERIAL` set):

```sh
adb reverse tcp:8090 tcp:8090
cd example/android && ./gradlew :app:installRelease -PreactNativeArchitectures=arm64-v8a
cd ../.. && node benchmarks/run-android.mjs --runs 3
```

Each run copies its fixture onto the device first if needed; the copy happens
before the viewer mounts and is not part of any measurement.

Useful switches: `--libraries better`, `--fixtures extreme`,
`--scroll-seconds 320` (memory soak with PSS at 1 and 5 minutes),
`--no-memory` (the CPU pass), `--reverse-every 0` (scroll in one direction
only), `--source remote`
(open from the fixture server; load includes the download), `--zoom 0.05`
(scroll window zoomed out: `minScale` lowered to it, `zoomTo` it before the
swipes, and the stats read 3 s after them, once the dozens of visible pages
have rendered).

Several viewers (same prerequisites; `--apks` reinstalls each build in turn
and alternates their order, so two builds compare within one session):

```sh
node benchmarks/run-android-multi.mjs --runs 5
node benchmarks/run-android-multi.mjs --runs 5 --apks before.apk,after.apk
node benchmarks/run-android-multi.mjs --configs tabs:1,tabs:3 --fixture large
```

**iOS simulator** (Release build installed):

```sh
benchmarks/run-ios-sim.sh <simulator-udid> [fixtures…]
SOURCE=remote benchmarks/run-ios-sim.sh <simulator-udid> small medium large
```

Drives the same scenario through the e2e.com test
`example/tests/bench/ios-sim.e2e.ts` and reads the simulated app's
physical footprint with `footprint`. That is a host-process proxy — fine
for comparisons and leak detection, not a device number. Device memory and
CPU need Instruments (Allocations, Leaks, Time Profiler) on hardware.

**iOS search highlights** (no app; a simulator, booted if needed):

```sh
node benchmarks/generate-fixtures.mjs outline-large
benchmarks/ios-search-highlights/run.sh <simulator-udid>
REV=<commit> benchmarks/ios-search-highlights/run.sh <simulator-udid>   # the controller as of <commit>
```

Runs the real `PdfSearchController` and PDFKit in a simulator process and
times a search's main-thread stalls, colour changes, next/previous, a drag
and a jump, checking the highlights after each; see
[its README](../benchmarks/ios-search-highlights/README.md). Run it before
a release that touches iOS search.

**Native traces (Android)**:

```sh
adb shell perfetto -o /data/misc/perfetto-traces/pdf.pftrace -t 20s \
  -a software.gmi.betterpdf.example gfx view sched
```

Look for `BetterPdf#open`, `BetterPdf#renderPage` and `BetterPdf#recycleRenderer` slices.

## Size

Measured on release builds of the example app, which contains both
libraries, by attributing each file and each linked object to its library
(Android 2026-10-07, the 1.0 release candidate; iOS 2026-09-30, after text
selection was added, not measured again since). KB are 1,024 bytes.
react-native-pdf includes the
dependencies it requires (AndroidPdfViewer, pdfium-android, Gson,
react-native-blob-util). react-native-nitro-modules is listed separately: it
is shared by every Nitro module in an app.

**Android** (`app-release.apk`, arm64-v8a only; `.so` files are stored
uncompressed, so the stored size is the installed size; "gzip" estimates the
download; dex sizes are unminified, the example builds without R8):

| | react-native-better-pdf | react-native-pdf 7.0.5 |
| --- | ---: | ---: |
| Native code, per ABI | `libNitroBetterPdf.so` 1,850 KB (gzip 438 KB) | `libpdfium.so` 4,660 KB + `libpdfiumandroid.so` 422 KB = 5,082 KB (gzip 2,546 KB) |
| Dex | `com.margelo.nitro.betterpdf` 277 KB | `org.wonday.pdf` 8 KB + AndroidPdfViewer 44 KB + pdfium-android 75 KB + Gson 119 KB + blob-util 51 KB = 297 KB |
| **Total, one ABI** | **≈ 2.08 MB** | **≈ 5.25 MB** |
| Shared prerequisite | react-native-nitro-modules: `libNitroModules.so` 958 KB + 14 KB dex | — |

Native code is per ABI: an APK with all four ABIs carries PDFium four times
(≈ 20 MB); an app bundle delivers one ABI per device. On 2026-09-30
`libNitroBetterPdf.so` was 1,308 KB; what was added since (reading
position, page images, `PdfCache`, printing, `PdfDocument`, overlays,
forms) and its generated bindings grew it to 2,763 KB, of which `.dynstr` +
`.dynsym` + `.gnu.hash` for 4,774 exported symbols took 921 KB. The library
is now built with hidden visibility (`-fvisibility=hidden`: only
`JNI_OnLoad` and 78 type-information and vtable symbols from the C++
standard library and folly headers are exported; everything else is registered by address), which brought it to 1,701 KB.
Since `{ base64 }` (1.1) types keep default visibility
(`-fvisibility-ms-compat`), so that Nitro's native buffers are recognized
across libraries (see api-design "Source"): 1,850 KB with the base64 decoder,
of which the exported type information takes 126 KB.

**iOS** (Release, simulator arm64 slice; linker map of the app binary; both
libraries render with the system's PDFKit, which costs the app nothing):

| | react-native-better-pdf | react-native-pdf 7.0.5 |
| --- | ---: | ---: |
| Linked code | `NitroBetterPdf` 526 KB: 147 KB hand-written Swift, 378 KB Nitrogen-generated bindings | `react-native-pdf` 42 KB + `react-native-blob-util` 120 KB = 161 KB |
| Shared prerequisite | `NitroModules` 226 KB | — |

On iOS this library is larger: its generated JSI/Swift bindings outweigh
react-native-pdf's Objective-C view.

**npm** (unpacked): react-native-better-pdf 1.7 MB in 734 files (tarball
323 kB, npm's figures; 2026-10-06) + react-native-nitro-modules 581 KB; react-native-pdf 303 KB +
react-native-blob-util 893 KB + crypto-js 487 KB +
deprecated-react-native-prop-types 46 KB.

## Results

Full tables, baselines, every experiment (including the ones that were
reverted) and raw file names: [performance/results.md](performance/results.md).

**Phone**: Realme 8 Pro (Android 13, 60 Hz), Better PDF 1.3.1, medians of 10
runs (2026-12-12, results §24,
[raw data](../benchmarks/published/realme-8-pro-2026-12-12.json)):

| Fixture | Time to `onLoad`: Better / rn-pdf | Peak PSS: Better / rn-pdf | Frames in 9 s of scrolling: Better / rn-pdf |
| --- | --- | --- | --- |
| large (500 p) | 76.5 / 581.5 ms | 167.2 / 615.6 MB | 534.5 / 537 |
| extreme (1000 p) | 78 / 1064.5 ms | 246.5 / 968.1 MB | 535.5 / 541 |

One 60 Hz phone, scans only. `small` and `medium` ran there once, as a
warm-up, with no clear winner (§24). Not measured: 90/120 Hz screens, phones
with less memory, versions after 1.3.1.

**Android emulator** (API 37), release builds, medians of 3 runs, both
libraries in one session (2026-10-18, results §22). For comparison between
libraries only; absolute times are not a device's:

| Fixture | Load: Better / rn-pdf | Load from HTTP (incl. download): Better / rn-pdf | Peak PSS: Better / rn-pdf | Peak PSS over HTTP |
| --- | --- | --- | --- | --- |
| small (10 p) | 57 / 67 ms | 74 / 131 ms | 85.3 / 90.2 MB | 86.3 / 105.1 MB |
| medium (100 p) | 43 / 165 ms | 104 / 283 ms | 127.6 / 129.7 MB | 132.7 / 145.5 MB |
| large (500 p) | 47 / 417 ms | 592 / 1202 ms | 104.2 / 549.6 MB | 104.8 / 564.1 MB |
| extreme (1000 p) | 56 / 622 ms | — | 142.1 / 897.9 MB | — |

Page jumps: 0 ms vs 34–50 ms to the page-change event; to the target
page's first pixels Better PDF takes 100 ms (50–226, 15 jumps; results §23).
In a 5-minute soak 0.1% of the pages coming into view are drawn blank
(results §23, emulator; react-native-pdf not measured). The number of JS
callbacks while scrolling is equal. On this emulator image Better PDF often
drew fewer frames than react-native-pdf (results §13, §22), which the phone
did not reproduce. With its default
`trustAllCerts: true`, react-native-pdf could not open any HTTP document on
Android (results §11); the numbers above use `false`.

On iOS both libraries render with PDFKit, so the numbers are close: Better
PDF loads local files as fast or faster in most runs and peaks at the same
or lower footprint; HTTP loads are within one run's noise (both download
natively); see results §9, §12 and §13.

## The recording in the README

The side-by-side GIF in the README's Benchmark section is a recording, not a
benchmark run: react-native-better-pdf 1.2.0 (built from 1c286a8, which has
the same Android code) and react-native-pdf 7.0.5 in the same app, release
builds on the Android emulator (API 37), with the same 1,000-page scan,
already in the disk cache. The first scene opens it; the second scrolls it,
with the app's memory (PSS) sampled about every 0.7 s. Each side is the median
of 3 takes. The first scene plays at real speed and the second at 2×; the
times shown are real seconds.

It was recorded on 2026-11-06, a slow day for react-native-pdf: its load
event for this document took 1.6 to 4.6 s in that day's benchmark runs,
against 0.6 s on the emulator on 2026-10-18 and 1.1 s on the phone above.
