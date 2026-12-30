# Performance results

Every number here was produced by `benchmarks/run-android.mjs` (see
[../benchmarks.md](../benchmarks.md) for the method) or by the named probe.
Medians of 3 runs unless stated. Raw JSON: `benchmarks/results/` (gitignored;
file names below).

**Environment**: Android emulator `sdk_gphone64_arm64`, API 35, 1080×2400,
release build of the example app, host Apple Silicon Mac under other load.
Emulator timings are not device timings; use them for before/after and
library-vs-library comparisons only. Differences below ~1 percentage point of
janky frames or ~10% CPU are within run-to-run noise here.

> **Correction (2026-12-28): do not use the total and render-thread CPU
> figures in §1–§23.** The harness added up the CPU time of the threads
> alive at each sample, so a thread that exited in between took its whole
> time out of the total. Totals came out too low, and in some runs negative.
> This applies to every library comparison made from them. Load, memory and
> frame figures are not affected. The numbers are left as they were recorded.
> §24 has the details.

## 1. Baseline (before optimization)

`android-2026-09-29T14-33-32-528Z.json`

| Fixture | Library | Load (ms) | Jump (ms) | Peak PSS (MB) | Janky % | p90 frame (ms) | JS thread CPU % | Total CPU % |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| small | better | 160 | 1 | 122.5 | 3.7 | 26 | 2.1 | 36.8 |
| small | react-native-pdf | 190 | 49 | 88.9 | 3.4 | 27 | 2.1 | 65.6 |
| medium | better | 323 | 0 | 150.9 | 4.3 | 29 | 2.7 | 62.2 |
| medium | react-native-pdf | 433 | 34 | 130.7 | 2.6 | 28 | 2.7 | 123.5 |
| large | better | 800 | 1 | 351.0 | 3.0 | 29 | 2.7 | 70.0 |
| large | react-native-pdf | 769 | 51 | 544.4 | 8.9 | 36 | 2.1 | 117.9 |
| extreme | better | 1182 | 1 | 532.2 | 3.5 | 28 | 2.3 | 85.9 |
| extreme | react-native-pdf | 2118 | 34 | 898.5 | 4.8 | 29 | 2.4 | 121.5 |

## 2. B1 — page-size measurement retained the whole file in PDFium

**Evidence** (temporary probe logging `Debug.getNativeHeapAllocatedSize()`
around `PdfRenderer(...)` and around the loop that opened every page to read
its size; debug build; probe removed afterwards):

| Pages | File | Constructor: Δ native / time | + size loop: Δ native / time |
| ---: | ---: | --- | --- |
| 10 | 0.8 MB | 0 MB / 27 ms | 0 MB / 45 ms |
| 100 | 19 MB | 0 MB / 3 ms | 19 MB / 123 ms |
| 500 | 225 MB | 0 MB / 6 ms | 226 MB / 796 ms |
| 1000 | 395 MB | 0 MB / 3 ms | 400 MB / 1692 ms |

A second probe (open `extreme`, then render ~200 pages via jumps) showed the
native heap jump happening at open and then staying flat while rendering —
ruling out the render cache.

**Change**: lazy page sizes (page 0 at load, others on first render, layout
re-anchored on correction) + re-create the renderer every 48 page opens.

**Result** (`android-2026-09-29T14-43-44-561Z.json`, better only):

| Fixture | Load before → after | Peak PSS before → after | Janky % before → after | Total CPU % before → after |
| --- | --- | --- | --- | --- |
| small | 160 → 122 ms | 122.5 → 122.7 MB | 3.7 → 4.3 | 36.8 → 38.9 |
| medium | 323 → 118 ms (−63%) | 150.9 → 128.4 MB (−15%) | 4.3 → 5.1 | 62.2 → 68.8 |
| large | 800 → 112 ms (−86%) | 351.0 → 136.1 MB (−61%) | 3.0 → 4.3 | 70.0 → 74.3 |
| extreme | 1182 → 113 ms (−90%) | 532.2 → 142.1 MB (−73%) | 3.5 → 5.1 | 85.9 → 92.7 |

Cost: parsing moved from load to first render. Mean render time on
`extreme` went from 74–85 ms to 88–121 ms per page and render-thread CPU
from ~48% to ~55% while scrolling. Cache hit rate unchanged (71–78%).

## 3. B2 — evicted bitmaps left to the GC

Applied before the baseline, so it has no clean before/after in the table
above. Stress-flow memory sampling (debug build, `stress-open-close` +
`stress-rapid`, B1 still present): peak native heap 611 → 578 MB. The effect
is small because B1 dominated; kept because it removes GC-timing dependence
from pixel memory.

## 4. B3 — bitmap pool size

**Hypothesis**: the pool kept up to `max(16 MB, 2 viewports)` of free bitmaps.

**Change**: `max(8 MB, 1 viewport)`.

**Result** (`android-2026-09-29T14-49-59-890Z.json`, better only):

| Fixture | Peak PSS before → after | Bitmap allocations / run before → after | Janky % | CPU % |
| --- | --- | --- | --- | --- |
| small | 122.7 → 116.3 MB (−5%) | ~11 → ~16 | 4.3 → 4.4 | 38.9 → 37.1 |
| extreme | 142.1 → 138.1 MB (−3%) | ~10 → ~25 (of ~95 renders) | 5.1 → 3.3 | 92.7 → 91.4 |

Kept: bounded memory is the primary goal and ~15 extra 6.6 MB allocations
per minute of scrolling showed no measurable CPU or frame-time cost.

## 5. B4/C2 — cache misses on direction changes, and plan/budget thrashing

**Symptom** (first 5-minute soak): 121 of 1688 pages (7.2%) were not rendered
when they scrolled into view.

**Diagnosis** (60 s scroll windows on `extreme`, 2 runs each,
`--reverse-every 0` vs `5`):

| Scrolling | Misses | Renders | Page crossings |
| --- | ---: | ---: | ---: |
| forward only | 14 / 14 (4.1%) | 366 / 362 | 328 / 323 |
| every 5th swipe reversed | 39 / 35 (11%) | 466 / 456 | 326 / 323 |

Forward-only misses equal the page jumps + first page: sequential scrolling
never misses, so render throughput is *not* the bottleneck and a
low-resolution fling mode would not help. Misses and ~95 extra renders come
from reversals: pages just scrolled past had been evicted. The budget (4
viewports ≈ 32 MB ≈ 4.8 page bitmaps) was smaller than the render plan
(2–3 visible + 2 ahead + 1 behind).

**Failed attempt — reverted**: `behind = 2` with a 5-viewport budget (36 MB).
The plan (~7 pages ≈ 46 MB) exceeded the budget and the cache thrashed —
every render evicted another planned page:

| Scrolling | Misses | Renders | Total CPU % |
| --- | ---: | ---: | ---: |
| reversed every 5th | 190 / 206 (57–61%) | 728 / 723 | 121 |
| forward only | 190 / 238 (56–70%) | 886 / 754 | 120 |

This exposed a latent bug (C2): any configuration where the plan exceeds the
budget thrashes — tablets and landscape are likely candidates.

**Fix**: `PrefetchPlanner.fitToBudget` — the cache budget grows to cover the
whole plan (up to 128 MB); beyond that the lowest-priority planned pages are
dropped. Unit tested. Then `behind = 2` was re-tested on top of it.

| Variant (reversed every 5th) | Misses | Renders | Peak PSS | CPU % |
| --- | ---: | ---: | ---: | ---: |
| before | 37 (11%) | 461 | ~140 MB | ~80 |
| budget covers plan, behind = 1 | 27 / 27 (8.2%) | 460 / 470 | 138.5 / 141.3 MB | 78.5 / 81.3 |
| budget covers plan, behind = 2 | 27 / 17 (6.5%) | 376 / 367 | 147.4 / 145.3 MB | 81.0 / 78.8 |

Forward-only was unchanged by both (14 misses). Kept: budget fit +
`behind = 2` — about +6 MB for 19% fewer renders and fewer placeholders.

## 6. Final comparison

Better PDF: `android-2026-09-29T16-11-47-624Z.json` (all changes applied).
react-native-pdf: `android-2026-09-29T15-14-47-441Z.json` (same session, same
emulator; its code did not change between the two runs).

| Fixture | Library | Load (ms) | Jump (ms) | Peak PSS (MB) | Janky % | p90 frame (ms) | JS thread CPU % | Total CPU % | JS callbacks while scrolling (8 s) |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| small | better | **109** | 1 | 116.5 | 4.7 | 27 | 2.2 | **37.4** | 29 |
| small | react-native-pdf | 136 | 37 | **90.7** | 3.6 | 28 | 2.8 | 77.9 | 27 |
| medium | better | **123** | 1 | **126.6** | 4.1 | 29 | 2.2 | **56.7** | 48 |
| medium | react-native-pdf | 467 | 34 | 131.3 | 3.2 | 29 | 2.6 | 124.5 | 51 |
| large | better | **116** | 0 | **135.8** | 4.1 | 29 | 2.3 | **63.7** | 48 |
| large | react-native-pdf | 1841 | 41 | 546.1 | 4.2 | 28 | 2.5 | 122.2 | 48 |
| extreme | better | **134** | 1 | **143.7** | 3.9 | 27 | 2.4 | **78.5** | 49 |
| extreme | react-native-pdf | 2371 | 34 | 897.8 | 7.6 | 29 | 2.6 | 120.8 | 45 |

### Before → after (Better PDF)

| Scenario | Before | After | Change |
| --- | ---: | ---: | ---: |
| Load, 1000 pages | 1182 ms | 134 ms | −89% |
| Load, 500 pages | 800 ms | 116 ms | −86% |
| Peak PSS, 1000 pages | 532.2 MB | 143.7 MB | −73% |
| Peak PSS, 500 pages | 351.0 MB | 135.8 MB | −61% |
| Peak PSS, 10 pages | 122.5 MB | 116.5 MB | −5% |
| Total CPU while scrolling, 1000 pages | 85.9% | 78.5% | −9% |
| Cache misses, 5-min soak | 7.2% | 2.6% | −64% |
| Renders per page crossed, 5-min soak | 1.33 | 1.17 | −12% |
| Janky frames while scrolling | 3.0–4.3% | 3.9–4.7% | within noise |
| Page jump (to page-change event) | 1 ms | 1 ms | — |

### Where react-native-pdf is better

- **Memory on small documents**: 90.7 vs 116.5 MB on the 10-page fixture.
  Our cache holds the prefetch window as full-resolution ARGB page bitmaps
  (≈ 31.5 MB at budget). react-native-pdf (AndroidPdfViewer 4.0.1) renders
  256-px parts in `RGB_565` unless `useBestQuality` is set (react-native-pdf
  does not set it) — half the bytes per pixel, visibly lower quality in
  images — plus 0.3× thumbnails. Not copied: halving via RGB_565 would lower
  quality, and shrinking the window would bring back misses (§5). (Since
  §20 grey pages take a quarter of the bytes with the same pixels.)
- Janky frames on `small`/`medium`: equal within noise.

### What the numbers do not say

- "Jump" is time to the page-change event, not to pixels (see methodology).
  react-native-pdf's ~35–50 ms includes its JS `setNativeProps` round trip.
- JS thread CPU (~2.5%) is the benchmark's own `requestAnimationFrame`
  monitor for both libraries; neither library does JS work while scrolling.
- JS callbacks while scrolling are `onPageChange` events, one per page
  boundary crossed, identical for both libraries by design.

## 7. Structural guarantees (unit tests)

| Guarantee | Test |
| --- | --- |
| No per-frame JS events; boundary exactly the reviewed props/events | `package/src/nitroBoundary.test.ts` |
| Re-render with equal inline source/callbacks sends nothing to native | `package/src/PdfView.test.tsx` |
| Work for pages the user left is never started | `RenderQueueTest` |
| In-flight request never duplicated; queue ≤ latest plan | `RenderQueueTest` |
| Render plan does not grow with document size | `PrefetchPlannerTest` |
| Cache budget always covers the render plan (no thrashing); only visible pages under memory pressure | `PrefetchPlannerTest` |
| Cache never exceeds its budget except for visible pages | `LruByteCacheTest` |

## 8. Memory soak

`extreme` (1000 pages, 395 MB), 5 min 20 s of continuous host-driven swipes
(every 5th reversed), one run per variant. PSS sampled every 500 ms.

| Library / version | Before scroll | After 1 min | After 5 min | End | Peak | Page crossings | Misses | Renders | Bitmap allocations | Total CPU % |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| better, after B1 (`…15-28-32…`) | 122.3 | 118.9 | 131.5 | 123.1 | 143.6 | 1693 | 121 (7.2%) | 2253 | 378 | 88.8 |
| better, final (`…16-20-01…`) | 123.9 | 136.1 | 142.6 | 134.8 | 148.6 | 1469 | 38 (2.6%) | 1722 | 186 | 74.7 |
| react-native-pdf (`…15-28-32…`) | 877.7 | 901.7 | 901.3 | 894.3 | 903.3 | 1691 | – | – | – | 118.8 |

Stress flows (`stress-open-close` + `stress-rapid`, sampled every second,
Android emulator): peak PSS **768 MB** before the changes
(`android-stress-memory.csv`, debug build) → **170 MB** after
(`android-final-stress-memory.csv`, release build), returning to 87 MB on the
document list.

Memory stays flat over five minutes: no growth attributable to the document
(PDFium object cache bounded by renderer recycling, bitmap cache bounded by
budget). The final version holds ~10 MB more than the post-B1 version because
of the larger plan (§5).

## 9. iOS (simulator)

> **Correction (2026-10-04):** every iOS row for `large` before §12 measured
> blank pages: the fixture declared its scans as DeviceGray while their
> JPEGs have three components, which PDFKit does not draw. See §12.

**Caveat**: iOS Simulator on an Apple Silicon Mac. Memory is the host
process's physical footprint (`footprint -p`) of the simulated app — useful
for relative comparisons and leak detection, not a device number. One run per
cell. Script: `benchmarks/run-ios-sim.sh`. Both libraries use PDFKit on iOS,
so this compares wrappers around the same engine.

| Fixture | Library | Load (ms) | Peak footprint (MB) | Footprint after run (MB) | JS callbacks while scrolling |
| --- | --- | ---: | ---: | ---: | ---: |
| small | better | 22 | 278 | 180 | 7 |
| small | react-native-pdf | 25 | 343 | 332 | 4 |
| medium | better | 50 | 320 | 189 | 22 |
| medium | react-native-pdf | 93 | 393 | 245 | 9 |
| large | better | 40 | 174 | 68 | 22 |
| large | react-native-pdf | 125 | 176 | 65 | 9 |
| extreme | better | 226 | 204 | 90 | 21 |
| extreme | react-native-pdf | 226 | 203 | 67 | 9 |

- Load and memory are close for scanned documents, as expected with the same
  engine; the text-heavy fixtures peak higher than the scans for both
  libraries (PDFKit tiles dense vector text at full resolution — unverified
  without Instruments on a device).
- Better PDF emits more `onPageChange` events because it reports the page
  under the viewport centre continuously (the same rule as Android, see audit
  M8); react-native-pdf relays PDFKit's coarser `PDFViewPageChanged`.

## 10. iOS leak — hybrid objects outliving their views

**Found by**: repeating `stress-open-close` (10× open/close of the 1000- and
500-page scans) in one process and reading the footprint after each round.

**Evidence**: temporary `NSLog` probes in `present`, `onDropView` and `deinit`
of `HybridBetterPdfView`: `onDropView` ran for every close but `deinit`
never did. With `hybridRef` removed from the JS wrapper, `deinit` ran after
every close — JS kept the hybrid object (and its `PDFView`) alive until a
Hermes GC, which a PDF viewer's small JS heap rarely triggers.

**Change**: `onDropView` destroys the `PDFView` (not just its document), so a
lingering hybrid object is an empty `UIView`. Android: `onDropView` also
empties the bitmap pool.

| Footprint after each round of 10 open/close cycles | Before | After |
| --- | ---: | ---: |
| start | 34 MB | 34 MB |
| round 1 | 231 MB | 76 MB |
| round 2 | 361 MB | 82 MB |
| round 3 | 512 MB | 88 MB |
| growth per round | ~150 MB | ~6 MB |

The remaining ~0.3 MB per opened viewer is the empty native shells and their
JS wrappers until the JS garbage collector runs. (Not so: a reference cycle
through a GC root kept them for the life of the runtime; see §14.)

## 11. Re-run after text selection (2026-09-30)

Same method, emulator and fixtures as §6; release builds that include text
selection (render queue with an urgent slot, selection controller) and
`initialScale` / `filePath`. react-native-pdf 7.0.5 unchanged.

**Android** (`android-2026-09-30T12-51-30-492Z.json`, medians of 3):

| Fixture | Library | Load (ms) | Jump (ms) | Peak PSS (MB) | Janky % | p90 frame (ms) | JS thread CPU % | Total CPU % | JS callbacks while scrolling |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| small | better | **122** | 0 | 118.2 | 4.3 | 23 | 1.8 | **30.8** | 27 |
| small | react-native-pdf | 162 | 50 | **91.0** | 2.1 | 29 | 1.7 | 60.2 | 27 |
| medium | better | **90** | 0 | **126.8** | 3.2 | 24 | 1.8 | **47.6** | 49 |
| medium | react-native-pdf | 288 | 34 | 132.1 | 1.0 | 25 | 1.9 | 119.8 | 49 |
| large | better | **91** | 0 | **141.2** | 3.7 | 20 | 1.9 | **58.0** | 48 |
| large | react-native-pdf | 900 | 34 | 546.7 | 1.2 | 24 | 1.8 | 116.0 | 48 |
| extreme | better | **91** | 1 | **146.8** | 4.3 | 24 | 1.9 | **72.4** | 46 |
| extreme | react-native-pdf | 1207 | 50 | 900.5 | 1.5 | 23 | 1.8 | 116.4 | 47 |

- Load, memory, CPU and jump latency reproduce §6. No regression from text
  selection: Better PDF's janky frames (3.2–4.3%) are in §6's range
  (3.9–4.7%).
- react-native-pdf's janky frames were lower in this run (1.0–2.1%) than in
  §6 (3.2–7.6%). Janky-frame percentages on this emulator vary by more than
  the difference between the libraries; they need a device to compare.
- JS-thread dropped frames (`requestAnimationFrame`, medians): zoom 1–3 vs
  1–4, page jumps 1–5 vs 1–6 — equal. While scrolling, Better PDF dropped
  11–17 vs 8–12 JS frames, with equal JS-thread CPU (1.8–1.9%).

**iOS simulator** (one run per cell; `ios-sim-20260930T144205.txt`; the
`large` rows measured blank pages, see §12):

| Fixture | Library | Load (ms) | Peak footprint (MB) | Footprint after run (MB) | JS callbacks while scrolling |
| --- | --- | ---: | ---: | ---: | ---: |
| small | better | 31 | 286 | 171 | 7 |
| small | react-native-pdf | 28 | 344 | 279 | 4 |
| medium | better | 56 | 318 | 214 | 22 |
| medium | react-native-pdf | 99 | 353 | 290 | 9 |
| large | better | 99 | 175 | 65 | 22 |
| large | react-native-pdf | 134 | 175 | 65 | 9 |
| extreme | better | 229 | 204 | 75 | 21 |
| extreme | react-native-pdf | 246 | 234 | 67 | 9 |

**Remote documents** (new: `--source remote` / `SOURCE=remote`; the fixture
is opened from `http://localhost:8090` with a fresh URL per run, so the time
to load includes each library's download; react-native-pdf with
`cache: false`):

iOS simulator (`ios-sim-20260930T145031.txt`, one run per cell; the `large`
row measured blank pages, see §12):

| Fixture | Library | Load incl. download (ms) | Peak footprint (MB) |
| --- | --- | ---: | ---: |
| small | better | 54 | 282 |
| small | react-native-pdf | 48 | 346 |
| medium | better | 80 | 321 |
| medium | react-native-pdf | 94 | 393 |
| large | better | 376 | 175 |
| large | react-native-pdf | 374 | 182 |

On iOS both download natively (URLSession; react-native-blob-util's native
side), so times are equal within one run's noise.

Android: with its default `trustAllCerts: true`, react-native-pdf 7.0.5
failed to load every remote document (`android-2026-09-30T13-25-01-233Z.json`,
9 of 9 runs; the host script reports them as load timeouts): react-native-blob-util
0.25.1 throws `IllegalStateException: Use of own trust manager but none
defined` in `getUnsafeOkHttpClient`, and `onError` receives "ReactNativeBlobUtil
request error". The benchmark now passes `trustAllCerts={false}`.

Android emulator with `trustAllCerts={false}` (`android-2026-09-30T13-33-31-232Z.json`,
medians of 3; the fixture server runs on the host, reached through
`adb reverse`):

| Fixture | Library | Load incl. download (ms) | Peak PSS (MB) | Janky % | Total CPU % while scrolling |
| --- | --- | ---: | ---: | ---: | ---: |
| small (0.76 MB) | better | **145** | 118.3 | 1.9 | **32.7** |
| small | react-native-pdf | 332 | **100.1** | 2.1 | 72.3 |
| medium (19 MB) | better | **298** | **133.7** | 2.7 | **55.8** |
| medium | react-native-pdf | 666 | 141.1 | 1.8 | 119.2 |
| large (225 MB) | better | **2028** | **137.1** | 2.2 | **64.1** |
| large | react-native-pdf | 4057 | 784.2 | 2.1 | 117.3 |

Better PDF downloads on its document thread straight into the file it
opens; react-native-pdf downloads through react-native-blob-util, whose
completion reaches JS, which then mounts the native view with the path.
Janky frames were equal in this run (1.9–2.7% vs 1.8–2.1%), which supports
reading the local run's difference as emulator noise.

## 12. iOS `large` re-measured (2026-10-04)

`large` (500 pages, 230 MB of grayscale-looking scans) drew as blank pages
on iOS: `benchmarks/generate-fixtures.mjs` declared its images
`/ColorSpace /DeviceGray`, but `jpeg-js` writes three-component (YCbCr)
JPEGs only. PDFium (Android) decodes them anyway; CoreGraphics (iOS, macOS)
checks the component count and draws nothing. Found while measuring PDFKit
writing a filled-in form, which dropped those pages' images (now kept,
compared pixel for pixel). The generator now declares the scans as
DeviceRGB; the pixels are the same gray, so Android's numbers stand (its
renderer drew the images before and after). Only `large.pdf` changes;
`medium`, `extreme` and the other fixtures were already DeviceRGB.

iOS simulator, Release build, one run per cell (`ios-sim-20261004T213423.txt`;
all four fixtures re-run together for comparison):

| Fixture | Library | Load (ms) | Peak footprint (MB) | Footprint after run (MB) | JS callbacks while scrolling |
| --- | --- | ---: | ---: | ---: | ---: |
| small | better | 48 | 283 | 204 | 7 |
| small | react-native-pdf | 30 | 345 | 284 | 4 |
| medium | better | 59 | 320 | 153 | 22 |
| medium | react-native-pdf | 115 | 365 | 281 | 9 |
| large | better | 56 | 197 | 67 | 21 |
| large | react-native-pdf | 48 | 207 | 68 | 9 |
| extreme | better | 197 | 204 | 67 | 21 |
| extreme | react-native-pdf | 234 | 210 | 68 | 9 |

Remote (`SOURCE=remote`, `ios-sim-20261004T214249.txt`): `large` better
280 ms / 189 MB peak, react-native-pdf 246 ms / 207 MB.

- With its images drawn, `large` peaks ~20–30 MB higher than measured
  before (174 → 197 MB, react-native-pdf 176 → 207 MB) and loads in the
  same time for both libraries (56 vs 48 ms; the earlier 40 vs 125 ms was
  blank pages and one run's noise). Both use PDFKit, as for the other
  fixtures.
- The other fixtures are within one run's noise of §9 and §11.
- The `stress-open-close` flow, which opens `large` and `extreme`
  repeatedly, passes on iOS with the images drawn.


## 13. Re-run before 1.0 (2026-10-07)

The 1.0 release candidate (forms, overlays, `PdfDocument`, the link parser
and the library built with hidden symbols since §11) against
react-native-pdf 7.0.5, unchanged. Same method and fixtures as §11, but the
API 35 emulator image is gone: `sdk_gphone64_arm64`, **API 37**, 1080×2400,
release builds, arm64 only, unminified.

**Android** (`android-2026-10-07T07-18-59-703Z.json`, medians of 3):

| Fixture | Library | Load (ms) | Jump (ms) | Peak PSS (MB) | Janky % | p90 frame (ms) | JS thread CPU % | Total CPU % | JS callbacks while scrolling |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| small | better | **55** | 0 | 118 | 51.8 | 19 | 0.7 | **15.1** | 25 |
| small | react-native-pdf | 82 | 48 | **89.6** | 40.9 | 19 | 0.6 | 22.4 | 27 |
| medium | better | **64** | 0 | **130.1** | 35.7 | 19 | 0.7 | **24.4** | 44 |
| medium | react-native-pdf | 198 | 35 | 131.1 | 15.4 | 19 | 0.7 | 49.9 | 43 |
| large | better | **64** | 0 | **138.4** | 52.4 | 18 | 0.6 | **27.7** | 44 |
| large | react-native-pdf | 482 | 34 | 551.1 | 0.4 | 18 | 0.9 | 113.1 | 45 |
| extreme | better | **91** | 0 | **143.7** | 51.8 | 19 | 0.6 | **27.4** | 42 |
| extreme | react-native-pdf | 746 | 34 | 897 | 0.2 | 18 | 0.7 | 114.2 | 41 |

Remote (`--source remote`, `android-2026-10-07T07-28-20-053Z.json`,
medians of 3):

| Fixture | Library | Load incl. download (ms) | Peak PSS (MB) | Total CPU % while scrolling |
| --- | --- | ---: | ---: | ---: |
| small | better | **72** | 123.4 | **14.1** |
| small | react-native-pdf | 113 | **104.8** | 23.4 |
| medium | better | **128** | **139.4** | **20.7** |
| medium | react-native-pdf | 262 | 146.1 | 61.4 |
| large | better | **585** | **138.3** | **24** |
| large | react-native-pdf | 965 | 564.8 | 108 |

- Load, memory, CPU and jump latency keep §11's picture. Loads and HTTP
  loads are faster for both libraries than on the API 35 image (e.g.
  react-native-pdf `extreme` 1207 → 746 ms), so compare libraries within a
  run, not across sections.
- **Janky frames are not comparable on this image.** Runs split into two
  modes, for both libraries: ~490 frames with 0.2% janky, or ~310 frames
  with ~50% janky, at the same frame times (p50 17 ms). `dumpsys gfxinfo`
  shows the cause: frames miss the FrameTimeline deadline ("Slow issue draw
  commands") with a GPU p50 of 16 ms for Better PDF and 12–13 ms for
  react-native-pdf — at the 16.7 ms budget of the emulated GPU; the legacy
  janky count of the same run is 1.5% (react-native-pdf 7.8%).
  react-native-pdf draws RGB_565 page parts (half the bytes per pixel, see
  §6), likely the GPU difference (not measured separately).
- The ~38-fps mode draws fewer frames, so it costs less CPU: Better PDF's
  CPU medians above come mostly from that mode. Its runs at ~490 frames
  used 23–38% (`extreme` 37.7%) against react-native-pdf's 108–115% on
  `large` and `extreme`: 3× less CPU, not the medians' 4×.
- Driver fix after this run: `input swipe` can inject a swipe whose moves
  arrive too late, which the viewer sees as a tap; two at one spot are a
  double tap, which zooms the viewer for the rest of the scroll window
  (seen once while recording a video of a run, at 1.76×). Consecutive
  flings now alternate between two columns. Page changes per run do not
  drop as a 1.76× zoom would make them, so the runs above were not zoomed.
- **Not a regression**: the code §11 measured (`9d9cef5`), built and run
  on this emulator, shows the same modes (21–47% janky,
  `android-2026-10-07T07-41-11-460Z-bed0738.json`), with p99 frame times of
  48–125 ms and 64–69% CPU on `large` and `extreme`, against 20–32 ms and
  ~27% now. Frame pacing needs a device to compare (§6).

**iOS simulator** (Release build, one run per cell, two passes:
`ios-sim-20261007T094433.txt`, `ios-sim-20261007T095306.txt`):

| Fixture | Library | Load (ms), pass 1 / 2 | Peak footprint (MB), pass 1 / 2 | Footprint after run (MB), pass 1 / 2 |
| --- | --- | ---: | ---: | ---: |
| small | better | 49 / 28 | 277 / 277 | 166 / 201 |
| small | react-native-pdf | 83 / 24 | 338 / 347 | 324 / 279 |
| medium | better | 52 / 57 | 325 / 322 | 159 / 185 |
| medium | react-native-pdf | 51 / 95 | 359 / 377 | 248 / 240 |
| large | better | 57 / 54 | 209 / 204 | 67 / 67 |
| large | react-native-pdf | 65 / 65 | 212 / 236 | 68 / 67 |
| extreme | better | 216 / 184 | 215 / 198 | 68 / 76 |
| extreme | react-native-pdf | 249 / 250 | 211 / 214 | 68 / 68 |

Remote (`SOURCE=remote`, `ios-sim-20261007T100126.txt`, one run per cell):
small 87 vs 93 ms, medium 152 vs 92 ms, large 304 vs 300 ms (better vs
react-native-pdf; peaks 280 / 325 / 197 vs 351 / 353 / 220 MB).

- Both libraries render with PDFKit, so the numbers are close and single
  runs are noisy (react-native-pdf `small`: 83 then 24 ms). Better PDF
  loads local files as fast or faster in most cells and peaks at the same
  or lower footprint; after a run its footprint is lower for `small` and
  `medium`. Remote loads are within one run's noise except `medium`, where
  this run was slower.

## 14. Closed viewers never released (2026-10-14)

**Found by**: a code audit (not measured then). Native stores each `on*`
callback as a JS function, which Nitro keeps as a GC root. The callback's
closure shares an environment with the `PdfView` ref that `hybridRef`
fills, and that hybrid object owns the native view, which owns the
callbacks: a cycle the garbage collector cannot break. Separately, iOS's
search and form kept the displayed `PDFDocument` after `onDropView`.

**Method**: debug builds of the example (RN 0.86.3, Nitro 0.37.1) with
temporary probes: a live-instance count of `HybridBetterPdfView` and of
the displayed `ColorSchemeDocument` (iOS: `init` / `deinit`; Android: weak
references, counted at each `init`), logged. Maestro opens and closes the
Viewer screen's bundled sample (which sets `onLoad`) 20 times. Garbage is
then collected by force: Hermes through Metro's inspector
(`HeapProfiler.collectGarbage`), Android's ART with `am dumpheap`, in the
order ART, Hermes, ART, twice. Instances are counted independently with
`heap <pid>` (iOS simulator) and from the heap dump (Android). iOS
simulator "iPhone 17 Pro" (iOS 26.5) and Android emulator
`sdk_gphone64_arm64` (API 37).

**Change**: `onDropView` sets every `on*` callback to `nil` / `null`
before it tears down, which also stops events into JS for a dropped view.
iOS: `PdfSearchController.clear()` releases its document, and `onDropView`
and `load()` clear the search and the form. Clearing the search on a
source change (as Android already does) also stops the old document's
search from reporting while the next one loads.

| Alive after closing | Before | After |
| --- | ---: | ---: |
| iOS viewers, after forced GC | 12 of 12 | 0 of 20 |
| Android viewers, after forced GC | 20 of 20 | 0 of 20 |
| iOS `PDFDocument`s of searched viewers, no GC | 6 of 6 | 0 of 5 |

- iOS before: `onDropView` ran for every close, `deinit` never, also after
  five forced collections; `heap` listed 12 `HybridBetterPdfView` and 12
  `PdfContainerView`. After: 16 of 20 were released by Hermes's own
  collections during the loop, the rest by the forced one. The final code,
  without the probes, again left none (`heap`).
- Android before: the heap dump held 21 `HybridBetterPdfView`,
  `PdfDocumentView`, `DocumentContainer` and `Func_void_PdfLoadEvent_cxx`
  (the 20 closed and one more opened to log the count); `dumpsys meminfo`
  counted 204 views on the document list. After: the view opened to log
  the count saw only itself; 164 views; the dump held one instance, the
  last closed (the one closed before it was gone once it had opened).
- Each closed viewer's `PDFDocument` went about 15 ms after `onDropView`
  even while the viewer itself waited for a collection; before, every
  searched one stayed with its viewer.
- In debug builds React DevTools keeps host components' props: in the
  example, `SearchBar`'s `pdf` (the `PdfView` ref) kept each viewer that
  had shown the search bar, now an empty shell without a document. Release
  builds have no DevTools; not measured there.
- On React Native 0.81, iOS never calls `onDropView` (Nitro's generated
  view calls it from `invalidate`, which 0.81 does not call for views that
  are not recycled), so none of this runs there and closed viewers stay as
  before.

## 15. iOS search highlights (2026-10-16)

**Found by**: issue #29. While a search ran, every new match could hand
PDFKit's `highlightedSelections` the full list of matches again (at most
every 100 ms), and next, previous and colour changes did it too.

**Method**: the harness that became
`benchmarks/ios-search-highlights/run.sh` (same phases and checks; see its
README; "before" is `REV` at the commit before the change), on the iOS
26.5 simulator (Apple Silicon Mac, quiet host): `PdfSearchController.swift`
and real PDFKit in a simulator process, a continuous `PDFView` (402×874 pt)
in an off-screen `UIWindow`, no app. `outline-large` (1,000 text pages),
searched from page 1. Stall: the longest wait of a main-queue ping sent in
a loop from another thread while searching. Colour change: setting
`matchColor`. Next / previous: the call, scroll included. Drag: 60 steps
of 200 pt to the scroll view's offset, with the view's per-frame hook.
Each run of the new code also checked that on every visible page the
highlighted ranges cover each occurrence of the query and nothing else,
and that PDFKit drew one `PDFSelectionLayer` per match, the current one in
its own colour. Not measured: a device, and Time Profiler on the example
app.

**Finding**: PDFKit's setter costs time per selection object on the
visible pages, not per match: 1,602 matches on three pages took 870–990 ms
as separate selections and 3–5 ms as one selection per page. Both draw the
same layers, one per match (`bounds(for:)` of all 1,602 took 0.3 ms). A
list of only the visible pages' matches, as separate selections, still
took 1.2 s at 528,449 matches.

**Change**: `PdfSearchController` hands PDFKit one selection per page,
holding the page's matches except the current one, for the visible pages
and one page either side, plus the current match. A page's selection is
kept until a match arrives on the page or the current match moves to or
from it. On every scroll frame the view checks whether the pages at its
corners left that range (~2 µs; `visiblePages` takes ~0.1 ms), and once
the viewport settles, whether any visible page did.

| | `or`, 102,528 matches: before | after | `e`, 528,449 matches: before | after |
| --- | ---: | ---: | ---: | ---: |
| Colour change | 72–76 ms | 1.2–1.6 ms | 1.25–1.30 s | 9–11 ms |
| Next / previous | 71–85 ms | 1.4–2.5 ms | 1.23–1.34 s | 10–19 ms |
| Longest main-thread stall while searching | 134 ms | 10 ms | 2.15 s | 20 ms |
| Stalls over 16 ms while searching | 41 | 0 | 48 | 1 |
| Search | 7.8 s | 3.9 s | 84 s | 5.1 s |
| Drag, mean / longest step | 6.2 / 21 ms | 0.8 / 7.9 ms | 127 / 542 ms | 3.1 / 25 ms |
| Jump to page 700 | 96 ms | 6.6 ms | 1.84 s | 29 ms |

- Before, a drag assigned nothing; its cost is PDFKit drawing the
  separate selections of the pages that come into view.
- The search is now mostly PDFKit's own find (`lorem`, 14,740 matches:
  3.4 s). In `viewer-search`, Maestro could no longer see a search of `l`
  on `outline-large` still running before clearing it (each view hierarchy
  snapshot of that document takes ~4 s), so that check was removed; the
  clear still comes ~1 s into the ~4 s search.

## 16. Android view reads in a burst (2026-10-16)

**Found by**: issue #24. The view's `renderPage`, `getOutline`,
`getPageSizes` and `exportDocument` each ran on a thread of its own
(Nitro's `Promise.parallel`), and each page image opened its own renderer
and bitmap: nothing bounded how many ran at once.

**Method**: `example/e2e/probe-render-burst.yaml` (a long press on "Image"
in the viewer: 200 `renderPage(i % pageCount, { width: 300 })` calls at
once, PNG) on `large` (500 pages), debug builds (arm64), the API 37
emulator (4 cores) on a host shared with other emulators, so times swing
up to 4× between runs. Builds alternated, seven runs each; the first
pair with `benchmarks/sample-android-threads.sh` and
`benchmarks/sample-android-memory.sh` running, the last two also timing
images 1–10.

**Change**: each open document has a `BetterPdf-read` thread (exits when
idle) for the view's reads, one at a time in call order, as `PdfDocument`
and iOS do, and a `BetterPdf-write` thread for exports, which take
seconds for long documents (iOS: `com.betterpdf.write`). Work still
queued when the document closes rejects.

| | before | after |
| --- | ---: | ---: |
| Order of resolution | random | call order |
| Threads at peak, first pair (all / `Thread-N` / `BetterPdf-read`) | 251 / 199 / 0 | 54 / 0 / 1 |
| PSS at peak, first pair (≈ 230 MB at start) | 481 MB | 272 MB |
| Images 1–10 all there (last two pairs) | 6.7–10.9 s | 0.3–0.7 s |
| All 200 | 3.0–14.0 s | 5.9–26.9 s |
| All 200, after ÷ before in the same pair | | 1.3–2.1× |

- The whole burst takes longer: PDFium renders one page at a time in the
  process, but opening renderers, PNG encoding and file writes ran in
  parallel before. A list's first screenful arrives 9–35× sooner instead,
  since those images no longer wait behind the rest.

## 17. Android zoomed out below the fitted width (2026-10-16)

**Found by**: issue #30. With `minScale` below 1, every visible page was
still rendered and kept at fit width whatever the zoom, and the cache
keeps visible pages beyond its cap, so their memory grew with 1 / zoom².

**Method**: `run-android.mjs --zoom 0.05 --fixtures extreme --libraries
better` (new: `minScale` 0.05, `zoomTo(0.05)` before the scroll window,
stats read 3 s after it), release builds (arm64) with the same JS, the
API 37 emulator (1080×2400; the bench viewer is ~1080×1800). Three runs
of each build, then three interleaved pairs. Other emulators loaded the
host for all but the first "before" set (95–100% janky frames in both
builds, also at zoom 1; 21% in that set), so only counts and PSS are
compared, and render times only within pairs. Zoom 1:
`--fixtures medium,extreme`, three runs of each build. Raw JSON:
`android-2026-10-16T17-24-28-711Z.json` (before) and
`android-2026-10-16T17-36-10-405Z.json` (after), the pairs from
`android-2026-10-16T17-42-16-509Z.json` on.

**Change**: `BaseResolution` renders the base layer at half the fitted
size at zoom ½ and below, and at a quarter at ¼ and below, never with
fewer pixels than the screen shows. A cached page of another width renders
again, as after a rotation. Above ½ nothing changes.

| Zoom 0.05, `extreme` | before | after |
| --- | ---: | ---: |
| Pages cached 3 s after scrolling | 23–24 at fit width | 81 at a quarter |
| `cacheBytes` (cap 128 MB) | 145–151 MB | 32 MB |
| Peak PSS | 238–246 MB | 144–155 MB |
| Pages rendered in the window (pairs) | 98–136 | 156–200 |
| Mean render (pairs) | 117–181 ms | 87–101 ms |
| Bitmap allocations | 34–104 | 98–102 |
| Page changes while scrolling (pairs) | 38 / 88 / 87 | 46 / 92 / 86 |

| Zoom 1 | `medium` before | after | `extreme` before | after |
| --- | ---: | ---: | ---: | ---: |
| Peak PSS | 131–132 MB | 128–133 MB | 145–150 MB | 139–148 MB |
| Pages rendered | 59–63 | 56–60 | 56–59 | 54–67 |
| Bitmap allocations | 20–23 | 19–20 | 17–20 | 15–19 |
| `cacheBytes` | 38–44 MB | 38 MB | 38 MB | 38 MB |

- More allocations, each 1/16 the size: 38–39 MB allocated per run in the
  pairs instead of 214–252 MB. The cache's budget (at least 4 viewports)
  now holds ~100 pages, and the allocations are it filling up.
- More pages render with the same render-thread CPU (62–75% of a core in
  both builds).
- On screen: at 0.05 every visible page was drawn; a double tap back to
  zoom 2 was sharp within 3 s.
- Below ¼ the visible pages' memory grows with 1 / zoom again. It stays
  under 128 MB down to zoom 0.01 on phones and tablets
  (`BaseResolutionTest`); at 0.005 a tablet shows 225 pages (194 MB).

## 18. Base64 sources (2026-10-15)

**Question**: how large may a `{ base64 }` document be before it costs
visibly more than a file? The string crosses into native code with the
`source` prop, on the main thread, and is decoded on the loading thread.

**Method**: the example app with temporary probes (not committed): the
time from setting the source state in JS to `onLoad`, the native `source`
prop setter including Nitro's conversion of the string (iOS: the generated
component's `setSource`, on the main thread; Android: the generated state
updater's `setSource`, on the UI thread, which builds the Java string), and
the decoding on the loading thread (iOS: decode + write the pin; Android:
decode + write + open the descriptor + delete). Documents of 1, 5 and
20 MB (5, 25 and 100 pages of the `medium` fixture's kind), each opened
3 times as a file (`{ uri }`) and as base64, in a new viewer each time;
Android 6 times for base64 (two rounds). Reading the file into a string
(`File.base64()`) is the app's cost and not timed. iOS simulator "iPhone 17
Pro" (iOS 26.5), **debug** build (the library's Swift unoptimized); Android
emulator `sdk_gphone64_arm64` (API 37), **release** build; the host was
under other load (load average about 3), so single runs vary a lot.

| | 1 MB | 5 MB | 20 MB |
| --- | ---: | ---: | ---: |
| iOS: file → `onLoad` (ms) | 20–63 | 22–51 | 23–43 |
| iOS: base64 → `onLoad` (ms) | 24–46 | 31–77 | 100–116 |
| iOS: `source` prop setter, main thread (ms) | 0.5–0.7 | 2.7–6.7 | 12–39 |
| iOS: decode + write (ms) | 1–2 | 3–5 | 12–14 |
| Android: file → `onLoad` (ms) | 22–65 | 24–177 | 23–188 |
| Android: base64 → `onLoad` (ms) | 25–113 | 82–420 | 297–1157 |
| Android: `source` prop setter, UI thread (ms) | 2–8 | 8–31 | 31–39, once 177 |
| Android: decode + write + open (ms) | 16–66 | 62–277 | 232–866 |

- Up to a few MB base64 costs little: on iOS a few milliseconds more than
  the file; on Android tens of milliseconds, and the UI thread is held for
  under 10 ms at 1 MB.
- At 20 MB the Android UI thread is held for over 30 ms (two frames or
  more) while the prop is set, and opening takes about 0.3 s more than the
  file; one run paused 177 ms on the UI thread and 866 ms in decoding, as a
  garbage collection would. That design would have needed "up to a few MB"
  in the documents; the next section removed the cost.
- Android's cost is the string, not the file: the Java string is built on
  the UI thread, and the decoder is a Kotlin loop (10–20× iOS's time, where
  padded base64 goes through Foundation's decoder; see api-design
  "Source"). In the debug build the same 20 MB took 0.4–1.3 s to decode and
  43–177 ms on the UI thread. Passing the text without a Java string removes
  both; see the next section.
- Once loaded, a base64 document is read like a file: page sizes, search,
  page images and export work from the pin (iOS) or the descriptor
  (Android), see `viewer-base64`.

### The text in a native buffer (2026-10-16)

**Change**: `NativePdfSource.base64` is no longer a string but the text in a
native-owned `ArrayBuffer`, filled in JS once per distinct text. Android
decodes it in C++ straight into the file; iOS reads the same buffer (see
api-design "Source").

**Method**: as above (the same probes, plus the JS copy into the buffer),
same simulator and emulator, same builds (iOS debug, Android release), host
load average 4–15. The tables above are the string design; "→" gives the
new range.

| | 1 MB | 5 MB | 20 MB |
| --- | ---: | ---: | ---: |
| iOS: base64 → `onLoad` (ms) | 24–46 → 24–40 | 31–77 → 25–49 | 100–116 → 36–63 |
| iOS: `source` prop setter, main thread (ms) | 0.5–0.7 → ≤ 0.02 | 2.7–6.7 → ≤ 0.02 | 12–39 → ≤ 0.02 |
| iOS: decode + write (ms) | 1–2 → 1–2 | 3–5 → 3–5 | 12–14 → 9–13 |
| iOS: JS copy into the buffer (ms) | – → 0.1–0.6 | – → 0.7–21 | – → 6–11 |
| Android: base64 → `onLoad` (ms) | 25–113 → 39–107 | 82–420 → 57–185 | 297–1157 → 46–73 |
| Android: `source` prop setter, UI thread (ms) | 2–8 → 0.06–0.22 | 8–31 → 0.05–0.24 | 31–177 → 0.01–0.04 |
| Android: decode + write + open (ms) | 16–66 → 9–18 | 62–277 → 21–32 | 232–866 → 26–35 |
| Android: JS copy into the buffer (ms) | – → 0.2–2.6 | – → 9–17 | – → 5–6 |

The same files opened in 21–64, 25–66 and 22–50 ms on iOS and in 38–170,
71–183 and 24–205 ms on Android.

- Neither thread is held any more: the setter only passes a pointer. At
  20 MB a base64 document now opens within tens of milliseconds of the same
  file on both platforms, so the size advice is about memory, not time:
  while the document is shown, the app's string and the native buffer each
  hold the text.
- The JS copy (`TextEncoder.encodeInto`, Hermes) runs once per text; its
  spread at 5 MB (up to 21 ms, more than at 20 MB) came with the host load.
- Android now decodes in C++ at about 1 ms per MB of base64, opening the
  file included (release build), with no Java string or byte array of the
  document's size for the garbage collector (the string design paused once
  for 177 ms on the UI thread). The two decode rows do not compare the
  platforms: iOS's is a debug build and does not include opening.

## 19. iOS forms on long documents (2026-10-16)

**Found by**: issue #28. `DocumentForm` found a field's widgets by
loading the annotations of every page with widgets, on the main thread:
for `getFormFields`, for every reader's edit while `onFormChange` was set,
for `setFormFieldValues`, and to copy every widget's value before
`exportDocument`, `print` and `renderPage` of a changed form.

**Method**: `benchmarks/ios-forms/run.sh` (see its README; "before" is
`REV` at the commit before the change), on the iOS 26.5 simulator (Apple
Silicon Mac, quiet host): the form sources and real PDFKit in a simulator
process, a freshly loaded document in a continuous `PDFView` (402×874 pt)
in an off-screen `UIWindow` for every row, no app; the view's main-thread
calls are replayed, not run. `forms-long`: the `forms` fixture's two
pages, then a parent field with four text fields on each further page
(1,000 pages, 4,005 fields; 5,000 pages, 20,005 fields, generated with a
larger `pageCount`). 1,000 pages: two runs of each version, alternating
(ranges below); 5,000 pages: one run each. Then Time Profiler with the
Hangs instrument on the example app (release build, same simulator):
`forms-long` open, Fields, a tap into the first field and typing, Fields,
Export, with taps sent to the simulator (Maestro's view hierarchy reads
would add their own main-thread work). Not measured: a device.

**Change**: the form reads, from the page dictionaries, which pages each
field's widgets are on (with the pages that have widgets, which it read
before), and loads only those. It keeps the widgets changed by the reader
or by code: the snapshot for exports, printing and page images holds
those fields only, and is nil while nothing changed (formerly a change
counter, which a rejected `setFormFieldValues` also raised).
`getFormFields` reads a separate instance of the file on the read queue,
filled in with that snapshot, as page images are.

| Main thread | 1,000 pages: before | after | 5,000 pages: before | after |
| --- | ---: | ---: | ---: | ---: |
| The form, on first use | 10.5–10.7 ms | 12.8–13.0 ms | 51 ms | 65 ms |
| First edit, page 1 (form created, `onFormChange` field) | 167–189 ms | 13.4–14.0 ms | 1.05 s | 70 ms |
| First edit, last page | 176–217 ms | 13.7–14.0 ms | 1.38 s | 64 ms |
| `getFormFields` after an edit | 256–370 ms | 0.1 ms | 3.24 s | 0.0 ms |
| Snapshot for `exportDocument`, `print`, `renderPage` (two fields changed) | 256–285 ms | 0.1 ms | 3.09 s | 0.1 ms |
| `setFormFieldValues`, one field on the last page (form created) | 179–205 ms | 12.8–14.6 ms | 1.42 s | 69 ms |

| Example app, main thread in the view's form code (Time Profiler) | before | after |
| --- | ---: | ---: |
| Fields, as loaded | 226 ms | 1 ms |
| Tap into the first field, typing (form created, `onFormChange`) | 5 ms (pages loaded by Fields) | 8 ms |
| Fields after the edit | 89 ms | 15 ms |
| Export | 88 ms | 8 ms |
| Hangs reported | one, 295 ms | one, 275 ms |

- The one hang in each trace is PDFKit creating its text field and the
  keyboard taking it (`-[PDFKitTextView initWithAnnotation:…]`,
  `becomeFirstResponder`) on the tap into the field, not the library's
  code. The view's form work before the change stayed under the
  instrument's 250 ms threshold in the app, but held the main thread for
  up to 226 ms.
- What is left on the main thread is the form's first use: walking the
  page dictionaries, 13 µs per page.
- `getFormFields` resolves after 261–272 ms at 1,000 pages (3.6 s at
  5,000), on the read queue; the returned fields are the same in both
  versions (hash in the run's output) and equal the displayed document's
  own.
- Exports, page images and printing of a changed form fill in only the
  changed fields of the copy; the others are as the file has them. The
  export's fields equal the displayed document's (checked for the five
  form fixtures); the write itself (2.3–2.9 s at 1,000 pages) was already
  off the main thread.
- `viewer-forms`, `viewer-base64`, `viewer-print` and `viewer-page-image`
  pass on iOS.

## 20. Android grey pages in one byte per pixel (2026-10-17)

**Found by**: §6 and §13 left one row where react-native-pdf used less
memory: `small` (10 text pages), 118 vs 89.6 MB peak PSS.

**Breakdown** (`dumpsys meminfo` about once a second through the bench
scenario, before the change, API 37 emulator, release): the app without a
viewer is 64–67 MB for both libraries. While scrolling, Better PDF's
native heap was 58.7 MB, react-native-pdf's 26.5 MB, the app alone 17.2
MB. Better PDF's 41.5 MB were the page cache (33 MB: 5 pages of 6.6 MB in
ARGB), one pooled page (6.6 MB) and ~2 MB besides. In some runs of Better
PDF one 500 ms sample also held a transient ~10 MB of `Dalvik Other` (GC
data), which then made the run's peak: `small`'s peak PSS varies by about
10 MB between runs for that reason alone.

**Change**: a page whose pixels are all grey (r = g = b, as on text pages
and greyscale scans) is kept as ALPHA_8 coverage, 255 − grey, in a quarter
of the bytes, and drawn through a colour matrix that turns the coverage
back into the same greys (`DocumentPage+renderPixels.kt`, `PageCoverage.cpp`).
`PdfRenderer` renders into ARGB only, so a page renders in 1 MB bands into
a scratch bitmap, each converted as it is drawn: a grey page never needs a
page-sized ARGB bitmap. At the first band with colour the rest of the page
renders in one pass into ARGB and the bands before it are converted back;
once a document's new page had colour, the next new pages render in one
pass and are converted afterwards if grey, and a page known to have colour
is not checked, and one known to be grey renders in bands. The cache counts every page at 4 bytes per pixel, as the
render plan does, so it keeps the same pages either way; the pool keeps a
quarter of its budget plus the band for grey documents. Zoom tiles follow
the same rule. Colour pages are unchanged.

**Pixels**:

- A temporary probe rendered every request a second time in one pass into
  ARGB and compared the two (API 37): 15 renders of `small` (all coverage,
  one a 2.5× tile) and 21 of `medium` (all ARGB, three tiles), 0 differing
  pixels.
- Screenshots, before vs after, on API 37 and on API 34 without the updated
  PDF module (S extension 7, plain `PdfRenderer`), the same on both: the
  Embedded sample (text) in light and dark differs by 1–2 levels of 255 at
  2,400–2,700 pixels (rounding in the colour matrix); `medium` at 2× is
  identical. `small` at 2.5× differs by up to 6 levels at glyph edges
  (119,733 pixels, as many lighter as darker), while the probe found the
  rendered tile identical: the difference comes from drawing, most likely
  the GPU's filtering of a one-byte texture at the tile's fractional offset,
  not from rendering in bands. Repeated screenshots of each build are
  identical. A first version drew the paper and then the coverage over it:
  up to 34 levels at 14 pixels on the view's rounded corner, where the
  anti-aliased clip blended twice; the colour matrix draws once.
- Older Android versions (2026-10-18; emulators with Google APIs arm64
  images, the plain `PdfRenderer`: no updated PDF module on any of them).
  The same screenshots before vs after, and the bench scenario with swipes
  for both builds and `small`, `medium`, `large`. "Pages" are `small`,
  `medium` (whose first page has its colour image below the text, so it
  takes the band-then-one-pass path) and `large` at load, and the Embedded
  sample in light and dark. Most differing level of 255, and pixels:

  | Android | Pages | `medium` at 2× | `small` at 2.5× (tile) | Scrolling: OOMs, before → after | Crashes |
  | --- | --- | --- | --- | --- | ---: |
  | 7.0 (API 24) | 1 (66,000–720,000) | identical but for the error text | 1 (67,488) | `small` 2 → 0, `medium` 3 → 2, `large` 2 → 0 | 0 |
  | 9 (API 28) | 1 (1,765–13,732) | identical | identical | none | 0 |
  | 12 (API 31) | 1 (1,866–14,751) | identical | identical | none | 0 |
  | 14 (API 34) | 2 (2,400–2,700) | identical | 6 (119,733) | – | 0 |
  | 16+ (API 37) | 2 (2,400–2,700) | identical | 6 (119,733) | none | 0 |

  `medium`'s first page, rendered in bands until its image, then in one
  pass from below the top, is identical on every version. The 6-level
  difference of zoomed text shows on API 34 and 37 only.
- **Android 7.0 runs out of memory on colour pages, before and after**
  (fixed in §21):
  before Android 8 a bitmap's pixels are on the Java heap, and the
  emulator's heap is 48 MB (`dalvik.vm.heapgrowthlimit`); the budgets
  (§5, `defaultCacheBudget`) count native memory. Both builds showed
  "Out of memory rendering page 4" opening `medium` at 2×. While scrolling,
  each OOM leaves only the visible pages for 30 s: misses before → after
  were 32 → 11 (`small`), 56 → 55 (`medium`), 58 → 14 (`large`). Grey
  documents now fit; colour ones do not. On Android 9 and 12 nothing ran
  out of memory, cache misses were unchanged (11, 14, 14) and the cache held
  6.3–7.9 instead of 25.2–31.5 MB for `small` and 9.4 instead of 37.8 MB
  for `large`.
- Not checked: Android 12–13 with the updated PDF module (S extension 13,
  `PdfRendererPreV`), which these emulator images do not have; real devices.
- `PageCoverage.cpp` has a host test (`package/test/coverage`); each of five
  broken variants (no alpha check, one channel compared, an off-by-one
  grey, a wrong alpha back, one row too many) fails it.

**Render time** (temporary probe: each variant rendered 7 times per page in
the same process, medians, pages 1–4 of each fixture, ms; "bands" is the
grey path, which on a colour page means bands until the first colour band,
then one pass):

| | one pass (before) | one pass + check | bands, 1 MB | 2 MB | 4 MB |
| --- | ---: | ---: | ---: | ---: | ---: |
| `small`, page | 6.7–8.2 | 6.8–9.0 | 6.9–8.3 | 6.4–9.2 | 6.8–7.5 |
| `small`, 2.5× tile | 8.5–9.7 | 8.9–16.4 | 9.6–18.3 | 9.3–12.8 | 8.8–11.4 |
| `large` (grey scans), page | 29.0–47.8 | 26.6–38.0 | 24.2–28.5 | 22.6–29.2 | 22.9–46.0 |
| `medium` (colour), page | 16.8–21.3 | 17.0–23.8 | 25.9–46.3 | 31.6–44.3 | 37.6–48.0 |
| `extreme` (colour scans), page | 27.7–42.1 | 25.8–45.4 | 37.2–45.7 | 34.4–37.9 | 42.2–51.4 |

Bands cost grey pages nothing measurable and colour pages up to twice a
pass, which is why only a document's first colour page renders that way;
the check after one pass is within the noise. Larger bands were no faster.

**Result** (3 interleaved pairs, before/after, then react-native-pdf 7.0.5
in the same session, on an emulator no other session used; medians, range
in brackets): `android-2026-10-17T10-35-36-620Z.json`, `…10-44-57-427Z…`,
`…10-55-24-353Z…` (before), `…10-40-14-706Z…`, `…10-50-35-245Z…`,
`…11-01-22-486Z…` (after), `…11-22-45-765Z…` and `…11-31-57-846Z…`
(react-native-pdf); HTTP: `…11-05-24-308Z…`, `…11-12-56-651Z…`,
`…11-09-05-103Z…`, `…11-16-51-209Z…`, `…11-27-46-755Z…`.

| Peak PSS (MB) | before | after | react-native-pdf | `cacheBytes` before → after | bitmap allocations | misses |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| `small` | 128.5 (122.3–137.6) | **90.9** (90.7–91.7) | 92.1 (90.7–92.8) | 37.8 → 9.4 MB | 18 → 26 | 11 → 11 |
| `small` over HTTP | 124.9 (123–126.8) | **96.6** (91.5–101.7) | 100.5 (99.6–101.5) | 31.5 → 9.4 MB | 19.5 → 26 | 12 → 11.5 |
| `medium` | 135.8 (135.7–142.7) | 134.2 (128.2–137.1) | 112.3 (110.7–129.5) | 37.8 → 37.8 MB | 22 → 26 | 14 → 14 |
| `medium` over HTTP | 136.4 (136.2–136.7) | 137.1 (133.8–140.4) | 147.3 (138–156.7) | 37.8 → 37.8 MB | 21 → 27.5 | 14 → 14 |
| `large` | 144.7 (144.3–146.3) | **110.4** (104.7–110.9) | 700 (one run) | 37.8 → 9.4 MB | 16 → 15 | 14 → 14 |
| `extreme` | 145.9 (139.9–146.1) | 142.4 (128.4–146.7) | 782.9 (one run) | 37.8 → 37.8 MB | 14 → 18 | 14 → 14 |

- Grey documents (`small`, `large`) hold the same pages (cache misses and
  renders unchanged) in a quarter of the bytes: 28–38 MB less at peak.
  Colour documents (`medium`, `extreme`) are unchanged within noise.
- `small` now peaks at or below react-native-pdf (90.9 vs 92.1 MB; over
  HTTP 96.6 vs 100.5 MB). The page pixels are below its own: while
  scrolling, native heap 31.5 vs 38.6 MB (one sample each). What is left
  is code: `.so` mappings of 12.5 vs 3.2 MB. `/proc/<pid>/smaps` puts it on
  Android's PDF module (API 35+): once `PdfRenderer` opens, the process maps
  306 libraries for 12.7 MB of PSS (`libpdfclient.so`, which contains
  PDFium, 2.3 MB, and the libraries it loads), against 3.1 MB before; the
  build before the change maps the same. react-native-pdf's own PDFium
  costs ~2 MB inside its APK mapping. Every app that uses `PdfRenderer` on
  API 35+ pays this once.
- The pairs ran the build before one rule was added (a page known to be
  grey renders in bands also after a colour page). One run of the final
  build: 91.1, 139.8, 113.6 and 142.6 MB (`…12-02-23-692Z…`).
- More bitmap allocations (+4 to +8 per run): the grey pool is a quarter
  of the size, and the first colour page of a document allocates a
  coverage bitmap it does not keep.
- **Times are not comparable in this session**: the host's load average was
  12–18 (other sessions' emulators and builds), the scroll windows drew 40–85
  frames in 10 s, and loads took 0.5–2 s for both libraries. Loading is not
  affected by the change (the load event comes before the first render);
  render cost is the probe above. react-native-pdf's `medium` peaked lower
  than in §13 (112 vs 131 MB), probably because its renders fell behind
  under this load; Better PDF's colour pages did not change.

## 21. Android 7.x: bitmaps on the Java heap (2026-10-18)

**Found by**: §20's check on Android 7.0. Before Android 8 (API 26) a
bitmap's pixels are on the Java heap, whose limit is `Runtime.maxMemory()`,
but the budgets counted native memory: the cache's floor alone (4
viewports, 31 MB on a 1080 × 1800 view) and its growth to the render plan
(up to 128 MB) exceed a small heap. On the API 24 emulator (48 MB,
`dalvik.vm.heapgrowthlimit`) the app's own objects took 9–12 MB of the heap
on the home screen; opening `medium` grew the heap to 40 MB within seconds,
then a 6.7 MB page failed with `OutOfMemoryError`.

**Change** (below API 26 only; API 26+ unchanged): the viewer's bitmaps get
a third of the Java heap (`MemoryBudgets.javaHeapCaps`: 16 MB of 48 MB,
64 MB of 192 MB). The pool keeps at most a quarter of it, one viewport stays
free for a zoom tile or the page being rendered (coverage and a band for
grey documents), and the cache gets the rest, never less than the visible
pages. The cache counts the bytes a page takes instead of 4 per pixel, with
budgets a quarter the size for grey documents, so it keeps the same pages
as on newer Android unless the heap cannot hold them.

**Method**: the bench scenario (load, jumps, zoom to 2.5×, swipes, every
fifth reversed) driven over adb on the API 24 and API 28 emulators of §20,
release builds, one run per document and build, alternating builds; "before"
is the build of §20. `Throwing OutOfMemoryError` counted in logcat; the
cache's bytes and misses from `getStats()`. For a typical heap, the API 24
emulator's `dalvik.vm.heapgrowthlimit` was set to 192 MB (`adb root`,
framework restarted). Unit tests: `MemoryBudgetsTest`.

| API 24, 48 MB heap, 2 pairs | OOMs, before → after | Misses, before → after | Cache, before → after |
| --- | --- | --- | --- |
| `small` | 0, 0 → 0, 0 | 11, 11 → 11, 11 | 6.3 MB, both |
| `medium` | 2, 2 → 0, 0 | 57, 58 → 58, 59 | 18.9 / 12.6 MB, both |
| `large` | 0, 0 → 0, 0 | 14, 14 → 14, 14 | 9.4 MB, both |
| `medium` opened at 2× | 2 → 0: "Out of memory rendering page 4" gone | | |
| `medium` scrolled at 1.3× (two pages, a tile each), 2 pairs | 3, 3 → 0, 0 | 46, 49 → 47, 49 | 12.6 MB, both |

Three more pairs with an intermediate version (the same caps, grey
documents' budget not yet a quarter) gave `medium` 2 → 0 OOMs each time.

| 192 MB heap (API 24) and API 28 | OOMs | Misses, before → after | Cache, before → after |
| --- | --- | --- | --- |
| API 24, `small` / `medium` / `large` | 0, both | 11 / 14 / 14 → 11 / 14 / 14 | 7.9 / 37.8 / 9.4 MB, both |
| API 28, `small` / `medium` / `large` | 0, both | 11 / 14 / 14 → 11 / 14 / 14 | 6.3 / 37.8 / 9.4 MB, both |

- On a 48 MB heap a colour page (6.7 MB) leaves room for no prefetch: the
  misses stay what they were after an OOM (each OOM kept only the visible
  pages for 30 s), but no render fails and no error reaches the app.
- On a 192 MB heap, a typical one, and from Android 8, nothing changes. The
  §20 numbers before grey pages for comparison (API 24, 48 MB): `small` 2
  OOMs and 32 misses, `large` 2 and 58, `medium` 3 and 56.
- The first version counted grey pages at 4 bytes per pixel under the cap
  (`small` misses 11 → 31, `large` 14 → 59), then real bytes against the
  normal budget, which filled the cache with grey pages on the 192 MB heap
  (`small` 7.9 → 15.7 MB, `large` 9.4 → 31.5 MB); the budgets now follow
  the document.
- **Documents that mix grey and colour pages** (found in review of this
  change): the plan estimated every page by the format of the last page
  rendered, so after a grey page the cached colour pages were counted at a
  quarter of their bytes, did not fit the budget and rendered again (the §5
  pattern). Now each page is estimated by the format it last rendered in,
  and only pages not rendered yet follow the last page (`PageFormats`); the
  pool and the heap caps use coverage sizes only when every planned page
  is grey. Measured with a new fixture, `mixed-colour` (100 pages: text,
  then text with a colour photo, alternating), one run per build, 2 pairs:

  | `mixed-colour` | Renders in the scroll window, before → after | Misses, before → after |
  | --- | --- | --- |
  | API 24, 192 MB heap | 1,749, 1,734 → 77, 76 | 47, 52 → 14, 14 |
  | API 24, 48 MB heap | 256, 240 → 67, 71 | 41, 41 → 49, 53 |
  | API 37 | 109, 126 → 110, 107 | 14, 14 → 14, 14 |

  On a typical heap the colour pages rendered again ~170 times a second
  before. On the 48 MB heap fewer colour pages fit once they are counted
  right, so a few more pages are blank when they scroll in, for a quarter
  of the renders. On API 37 bitmap allocations fell from 96–100 to 85–87
  (the pool can now hold a colour page) and peak PSS was 113.3 and 114.4 →
  123.1 and 114.2 MB, within the ~10 MB a GC transient makes (§20).
  `small`, `medium` and `large` on API 24 (48 MB) were unchanged (misses
  11, 54–56, 14).

## 22. Both libraries after §20 and §21 (2026-10-18)

The current build against react-native-pdf 7.0.5 in one session: API 37
emulator of its own (`sdk_gphone64_arm64`, 1080×2400), release builds,
`run-android.mjs --runs 3`, local then `--source remote`; host load average
4.5–7 (another session's iOS simulator), a continuous logcat with no other
session's input. `android-2026-10-18T13-16-21-641Z.json` (local),
`android-2026-10-18T13-25-40-165Z.json` (HTTP). Medians of 3:

| Fixture | Library | Load (ms) | Jump (ms) | Peak PSS (MB) | Total CPU % | Load over HTTP (ms) | Peak PSS over HTTP (MB) |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| small | better | **57** | 0 | **85.3** | **16.4** | **74** | **86.3** |
| small | react-native-pdf | 67 | 50 | 90.2 | 32.6 | 131 | 105.1 |
| medium | better | **43** | 0 | **127.6** | **25.5** | **104** | **132.7** |
| medium | react-native-pdf | 165 | 50 | 129.7 | 59 | 283 | 145.5 |
| large | better | **47** | 0 | **104.2** | **28.5** | **592** | **104.8** |
| large | react-native-pdf | 417 | 33 | 549.6 | 110.9 | 1202 | 564.1 |
| extreme | better | **56** | 0 | **142.1** | **33.8** | – | – |
| extreme | react-native-pdf | 622 | 34 | 897.9 | 110.7 | – | – |

- Better PDF is ahead in every cell. On `small` the peak is 85.3 (84.6–87.2)
  vs 90.2 (89.9–91.0) MB, the ranges apart; §20's 90.9 vs 92.1 MB was
  measured under a load average of 12–18.
- **Janky frames are not comparable here** (§13): frame times are equal for
  both libraries in every run (p50 16–17 ms, p90 17–18 ms, p99 19–22 ms),
  and each run is either ~490 frames at 0.2% janky or ~310–350 frames at
  40–59%. Better PDF's runs took the slow mode in 8 of 21, react-native-pdf's
  in 1 of 21 (`small` over HTTP), and two of its `medium` runs were at 9–13%.
  §13 put the cause on the emulator's software GPU, where Better PDF's
  draws come close to the 16.7 ms frame; a device is needed to compare.
- JS-thread CPU while scrolling: 0.7–1.2% for both. No crash, no
  `OutOfMemoryError`.

## 23. Android: time to pixels, blank pages, low-res copies (2026-12-12)

Two new measurements (`getStats()`, Android only): how long a visible page
is drawn blank (`placeholderPages`, `placeholderMs`), and how long a
`goToPage` takes until its page shows pixels (`pageJumps`,
`lastPageJumpMs`). Then quarter-scale copies of the pages the cache evicts,
drawn instead of a blank page until the page renders again.

Setup: API 37 emulator of its own (`BetterPdf_lowres_API37`,
`sdk_gphone64_arm64`, 1080×2400, `-gpu host`: Metal), release builds,
arm64-v8a, `extreme` (1000 pages), Better PDF only. Three builds:
**main** (`f653ea2`, no counters), **A** (this change with
`MemoryBudgets.lowResCopies` returning 0: counters, no copies) and **B**
(this change). A and B have byte-identical JS bundles. Six rounds of one
soak per build, order rotated, app reinstalled before every run, 13:17–15:11.
Other sessions' emulators ran throughout: host load average 4.7–25.8 (mean
over a run), and A happened to get more of it. Rules written before the
batch: drop invalid runs (none was), and a second table with runs at a mean
load ≤ 25 (drops one A run). These are emulator numbers.

Soak: `run-android.mjs --scroll-seconds 300 --fixtures extreme --runs 1
--libraries better`, counters taken over the scroll window. Medians of 6,
range in brackets:

| | main | A | B |
| --- | ---: | ---: | ---: |
| Pages that came into view | — | 1300 (876–1453) | 1412 (1296–1471) |
| … without a base bitmap (`cacheMisses`) | — | 38 (13–96) | 22 (11–39) |
| … drawn blank (`placeholderPages`) | — | **38 (13–96)** | **2 (0–10)** |
| Blank share | — | 3.0% (0.9–11.0) | 0.1% (0–0.7) |
| Blank page time (`placeholderMs`) | — | **5783 ms (495–65002)** | **460 ms (0–3093)** |
| Peak PSS | 151.1 MB (144.2–154.2) | 147.8 MB (146.1–150.6) | 153.5 MB (152.1–154.4) |
| Bitmap allocations (whole run) | 203 (164–272) | 201 (180–265) | 224 (186–246) |
| Frames in the scroll window | 11610 (8176–12372) | 10768 (7013–12401) | 11894 (10647–12441) |
| Janky frames | 40.7% (37.2–44.2) | 38.4% (37.8–42.7) | 38.8% (35.8–40.9) |
| p90 / p99 frame time | 25 / 68 ms | 27 / 87 ms | 21 / 61 ms |
| UI-thread CPU | 6.3% | 6.3% | 7.4% (6.5–8.6) |
| Mean render | 114 ms | 120 ms | 100 ms |
| Host load average | 10.2 (4.7–20.7) | 14.4 (6.0–25.8) | 9.1 (5.5–13.0) |

At a mean load ≤ 25 (main 6, A 5, B 6 runs): A 33 blank pages (13–68) for
2886 ms (495–19997), B unchanged; peak PSS, allocations and frame medians
move by under 1%, except A's frames (11402).

- In A every page that comes into view without a base bitmap is drawn
  blank. In B most of them are drawn from their copy, so `cacheMisses`
  stays and `placeholderPages` falls.
- Load decides how many pages miss: A's runs had more host load, and its
  blank pages rise with it (13 and 21 at load 6–7, 68 at 23, 96 at 26).
  At load 5.5–7, B drew 0 and 0; its worst run (load 9.5) drew 10.
- Memory: the copies take at most an eighth of the cache budget
  (`MemoryBudgets.lowResCopies`, 4.7 MB at the 37.8 MB budget of most
  runs). Peak PSS is 5.7 MB above A and 2.4 MB above main; B is already
  ~4 MB higher when the scroll window starts (probably copies of the jumps'
  pages).
- Bitmap allocations rose (median 201 → 224), as in the first measurement
  (176 → 215). Copies are not taken from the pool; the cause was not
  established.
- Frames: slightly worse in B. The frame count follows host load (main:
  12372 at load 6.5, 8176 at 19.1), and B ran at the lowest load, so its
  medians above flatter it. In the runs at a mean load ≤ 7.1 (picked after
  the batch): main 12210–12372 (40.9–41.5 fps), A 12270–12401
  (41.1–41.5), B 12134–12176 (40.6–40.8). Every B run is below every main
  and A run, about 1% (0.3–0.8 fps), with 2–3 runs a build, so the size is
  not established. UI-thread CPU is about 1 point higher in B (the
  scaling).

Page jumps (`run-android.mjs --fixtures extreme --libraries better --runs 1`,
A, B, A, B, A, B; five jumps a run): time to the target page's first pixels
100 ms (50–226; A, 15 jumps) and 99 ms (65–521; B, 15 jumps); to the
page-change event 1 ms (0–16) and 0 ms (0–21). Unchanged, as expected:
jumps land on pages that were never rendered.

Raw files (`benchmarks/results/`): main `android-2026-12-12T12-23-10-374Z.json`,
`…12-55-08-206Z`, `…13-07-52-622Z`, `…13-20-36-798Z`, `…13-51-30-878Z`,
`…14-03-29-196Z`; A `…12-29-37-790Z`, `…12-42-25-219Z`, `…13-14-14-021Z`,
`…13-26-58-162Z`, `…13-39-35-711Z`, `…14-09-53-359Z`; B `…12-36-00-942Z`,
`…12-48-47-030Z`, `…13-01-29-847Z`, `…13-33-30-650Z`, `…13-44-58-621Z`,
`…13-57-04-723Z`; jumps A `…14-11-29-257Z`, `…14-17-57-209Z`,
`…14-24-30-674Z`, B `…14-14-43-522Z`, `…14-21-14-301Z`, `…14-27-45-729Z`.

### Where the scaling runs (2026-11-22, not repeated)

Measured on the first build of this change (base `c9269a3`, same emulator
AVD, host GPU); not repeated on the current base. `Bitmap.createScaledBitmap` (filtered) of an evicted colour
page took 1.7 ms median, 4.2 ms p90, 7.5 ms p99 on the UI thread (98
copies; grey pages 2.5 / 4.4 / 8.2 ms, 325 copies, one outlier of 142 ms),
timed with a temporary log in a separate build. It stays on the UI thread.
Two background-thread variants were measured in that session (soaks as
above):

| | Blank pages | Blank page time | `cacheMisses` | Bitmap allocations | Peak PSS |
| --- | ---: | ---: | ---: | ---: | ---: |
| UI thread (3 runs) | 3 (3–4) | 243 ms (220–436) | 32 (28–35) | 215 (165–232) | 156.5 MB (155.9–159.0) |
| One shared thread at background priority, bitmap back to the pool after the copy reaches the UI thread (2 runs) | 3 (1–5) | 233 ms (20–446) | 26 (24–28) | **300 (263–336)** | 155.3 MB (155.2–155.5) |
| The same at default priority, bitmap back to the pool from that thread (4 runs) | **11 (1–14)** | **808 ms (16–1307)** | **36 (16–40)** | 190 (163–199) | 154.7 MB (152.3–156.5) |

The first held more bitmaps out of the pool; the second left more pages
blank and more pages unrendered when they came into view. In that session
the counters-only build drew 22 (17–30) pages blank for 1189 ms (857–1934),
7 runs. Raw files: counters only `android-2026-11-22T11-47-52-459Z.json`,
`…12-00-20-755Z`, `…12-46-48-989Z`, `…12-59-38-989Z`, `…13-23-40-420Z`,
`…13-47-19-859Z`, `…14-13-09-444Z`; UI thread `…11-54-07-435Z`,
`…12-06-34-439Z`, `…14-19-33-039Z`. The scaling times and the two
background variants have no raw file left.

Grey pages: copies of `large`'s coverage bitmaps stayed `ALPHA_8` (325 of
325; 98 colour copies stayed `ARGB_8888`), drawn with the page's own paint.

## 24. Both libraries on a phone (2026-12-12), and the CPU correction (2026-12-28)

Realme 8 Pro (RMX3081, Snapdragon 720G), Android 13 with SDK extension 23
(so Better PDF uses the PDF module's renderer), 1080×2400, 61 Hz. Release
build of the example app at `b3a7118` (1.3.1), react-native-pdf 7.0.5,
`run-android.mjs --runs 10` on `large` and `extreme`: cold starts, libraries
interleaved, no failed runs. Raw data:
[`benchmarks/published/realme-8-pro-2026-12-12.json`](../../benchmarks/published/realme-8-pro-2026-12-12.json).
Medians of 10, range in brackets:

| Fixture | Library | Time to `onLoad` (ms) | Peak PSS (MB) | Frames in the scroll window | Window (s) |
| --- | --- | ---: | ---: | ---: | ---: |
| large | better | **76.5** (73–79) | **167.2** (164.4–167.9) | 534.5 (530–542) | 8.9 |
| large | react-native-pdf | 581.5 (555–593) | 615.6 (613.9–620.2) | 537 (533–543) | 8.8 |
| extreme | better | **78** (74–83) | **246.5** (238.5–251.2) | 535.5 (530–548) | 9.0 |
| extreme | react-native-pdf | 1064.5 (884–1129) | 968.1 (966.6–971.3) | 541 (533–546) | 8.8 |

- `onLoad` comes 7.6× (`large`) and 13.6× (`extreme`) sooner, and peak PSS is
  27% and 25% of react-native-pdf's. The ranges are far apart.
- `onLoad` fires before a page is drawn. The time to the first visible page
  was not measured.
- Scrolling is a tie: both draw about 60 frames per second, the screen's
  rate. gfxinfo called 34–73% of the frames janky, for both libraries. In
  Perfetto traces of three more runs per library (`extreme`), the app missed
  its deadline on 5–7 (Better PDF) and 2–6 (react-native-pdf) of 414–430
  frames, so that percentage is not used here.
- One 60 Hz phone. Nothing here covers 90/120 Hz screens, small documents or
  versions after 1.3.1.

The warm-up pass before it, one run per cell and in no median:

| Fixture | Time to `onLoad`: Better / rn-pdf | Peak PSS: Better / rn-pdf |
| --- | --- | --- |
| small | 243 / **178** ms | **139.2** / 150.2 MB |
| medium | **91** / 385 ms | 212.3 / **184.7** MB |

One run shows no difference either way, but Better PDF did not win every
cell, so no claim is made for small documents.

### Why the older CPU figures are wrong

The harness added up utime + stime over the threads in `/proc/<pid>/task`,
grouped by name, at the start and the end of the scroll window. That sum
falls when a thread exits. The app unmounts the viewer as soon as its 10 s
window ends, and the second sample could come after that:

- Five more runs per cell with memory sampling paused during the scroll
  window started it about 0.6 s later. All 10 react-native-pdf totals came
  out negative (−48% to −51.2%), and Better PDF's render thread was missing
  from all 10 of its runs (29.5–36.2%).
- In the runs with sampling on, the render thread was missing from one of
  Better PDF's 20 runs (44.2%, the others 84.9–94.8%).

The traces (about 50 MB each, not in the repository) recorded the scheduler,
which gives the process's real time on the CPU in the same runs, from the
first swipe to the last (about 8 s), as percent of one core:

| `extreme`, run | Better: scheduler / old harness | rn-pdf: scheduler / old harness |
| --- | --- | --- |
| 1 | 102.2 / 96.1 | 132.2 / 127.8 |
| 2 | 101.9 / **50.3** | 131.6 / 126.8 |
| 3 | 97.8 / 93.3 | 134.6 / 131 |

By the scheduler, Better PDF used about three quarters of react-native-pdf's
CPU here, not the quarter to a third the emulator tables suggest. That is
three runs of one document, with tracing on and memory sampling running, so
it is a cross-check and not a published comparison. In every run the app's
binder threads, which answer the memory sampling among other things, took
10–13% of a core. A corrected comparison needs a `--no-memory` run on a
phone, which has not been done.

The scheduler figure, in Perfetto's SQL (`w`: the app's `upid`, and the times
of its first and last `deliverInputEvent` slice as `a` and `b`):

```sql
SELECT 100.0 * SUM(MIN(s.ts + s.dur, w.b) - MAX(s.ts, w.a)) / (w.b - w.a)
FROM sched s JOIN thread t USING (utid) JOIN w ON t.upid = w.upid
WHERE s.dur > 0 AND s.ts < w.b AND s.ts + s.dur > w.a
```

Since 1.3.3 the harness reads the process's own counter, keeps thread
figures apart, stops swiping in time for the second sample and marks a
sample it cannot trust as invalid (`benchmarks/android-metrics.mjs`, with
tests).

## 25. Several viewers: one memory budget per process (2026-12-29)

Every `PdfView` had its own page cache and bitmap pool, and released them
only when detached or when its window hid. A viewer kept mounted out of
sight (another tab, a pager page) kept its pages, and since API 34 no
memory-pressure signal reaches a foreground app to trim them. Now a viewer
that is not on screen keeps no pages, only low-resolution copies of its
visible ones, and the viewers on screen share one viewer's budget
(ARCHITECTURE.md, "Cache strategy").

`run-android-multi.mjs` (benchmarks.md, "Several viewers"), `medium`
fixture, two instances of one API 35 emulator image (arm64, 1080×2400 at
420 dpi, headless), release builds with byte-identical JavaScript, 3 runs
each, the two builds reinstalled in turn. Host load average 6–10 on 15
cores. Median (min–max); the cache columns were the same in every run.

| Container | Viewers | Build | Steady PSS (MB) | Peak PSS (MB) | Cache, all (MB) | Cache, not shown (MB) | First page (ms) | Switch back (ms) |
| --- | ---: | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| tabs | 1 | before | 135.8 (135.4–136.3) | 151.5 (135.8–154.1) | 37.8 | – | 171 (93–551) | – |
| tabs | 1 | after | 135.6 (135.1–136.3) | 146.6 (144.7–150.9) | 37.8 | – | 143 (121–225) | – |
| tabs | 3 | before | 212.8 (212–212.9) | 219.6 (219.2–219.8) | 113.3 | 75.5 | 236 (222–260) | 0 (0–0) |
| tabs | 3 | after | **136.1** (135.8–142.7) | **152.5** (151.9–160.9) | 37.8 | **0** | 175 (160–197) | 50 (46–62) |
| pager | 1 | before | 137.7 (136–137.8) | 146.9 (139.8–147) | 37.8 | – | 141 (117–210) | – |
| pager | 1 | after | 137.5 (136.6–137.8) | 146.9 (136.6–147) | 37.8 | – | 118 (106–226) | – |
| pager | 3 | before | 243.6 (243.2–244.5) | 255.4 (244.6–261.7) | 113.3 | 75.5 | 208 (184–378) | 0 (0–0) |
| pager | 3 | after | **139.1** (138.8–139.3) | **153.2** (146.9–157.8) | 37.8 | **0** | 168 (133–188) | 50 (48–66) |
| inset | 3 | before | 216.7 (216.1–217.3) | 222.8 (216.8–223.3) | 88.8 | 59.2 | 176 (169–228) | 0 (0–0) |
| inset | 3 | after | **121.9** (121.7–122.1) | **136.9** (136.8–146.4) | 22.2 | **0** | 176 (140–188) | 47 (35–49) |
| stack | 3 | before | 211.1 (211–212) | 224.8 (211.1–232.8) | 87 | – | 275 (160–440) | – |
| stack | 3 | after | **167.3** (167.1–167.8) | **172.3** (172.1–180.5) | 52.2 | – | 181 (174–224) | – |

- **Three mounted viewers, one shown**, now take about what one takes: 0.5
  and 1.6 MB more in `tabs` and `pager`, down from 77 and 106 MB. One
  viewer on its own is unchanged.
- **The cost: a viewer shown again renders its page**, 47–50 ms (median)
  after it comes back, where its page used to be ready. In `pager` and
  `inset` it draws the low-resolution copy meanwhile: 0 blank pages on
  return, in 3 more runs each of the final build. (Android 7 keeps no
  copies and does draw a blank page; the e2e suite checks both.) In `tabs`
  React Native detaches the viewer, so its 2 visible pages are blank until
  they render, before this change as after it.
- **A viewer never shown yet is blank when it first comes into view**: it
  used to render out of sight, and no longer does. The scenario does not
  time this.
- **Three viewers on screen at once** (`stack`, each a third of the height)
  split one viewer's default and do not grow. Each keeps at least three of
  its pages, and here that minimum set every budget (17.4 MB each, before
  29.0): the split itself is covered only by `MemoryBudgetsTest`.
- First page: no difference beyond the spread of the runs.
- An emulator; not measured on a phone.
