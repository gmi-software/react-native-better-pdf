<div align="center">

<a href="https://gmi.software/open-source?utm_source=github&utm_medium=opensource&utm_campaign=react-native-better-pdf&utm_content=readme-banner">
  <img src="./assets/react-native-better-pdf.png" alt="React Native Better PDF: the PDF viewer that uses the engine your phone already has, by GMI Software" width="100%" />
</a>

**Your PDF screen does not need a bundled PDFium, `react-native-blob-util` or 600 MB of memory. iOS and Android already have a PDF engine.**

`react-native-better-pdf` is a PDF viewer for React Native and Expo, and a replacement for **[react-native-pdf](https://github.com/wonday/react-native-pdf)**. It draws with PDFKit on iOS and the platform `PdfRenderer` on Android, in native views built on **[Nitro Views](https://nitro.margelo.com/docs/guides/view-components)**, with no JavaScript in the scroll, zoom and render path. Search, forms, page overlays, an offline cache and printing are built in.

[![npm version](https://img.shields.io/npm/v/react-native-better-pdf.svg)](https://www.npmjs.com/package/react-native-better-pdf)
[![npm downloads](https://img.shields.io/npm/dw/react-native-better-pdf.svg)](https://www.npmjs.com/package/react-native-better-pdf)
[![GitHub stars](https://img.shields.io/github/stars/gmi-software/react-native-better-pdf?style=flat)](https://github.com/gmi-software/react-native-better-pdf/stargazers)
[![New Architecture](https://img.shields.io/badge/New_Architecture-required-0F52FF.svg)](https://reactnative.dev/architecture/landing-page)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)
[![CI](https://github.com/gmi-software/react-native-better-pdf/actions/workflows/ci.yml/badge.svg)](https://github.com/gmi-software/react-native-better-pdf/actions/workflows/ci.yml)

[Why switch](#fixes-over-react-native-pdf) • [Features](#features) • [Installation](#installation) • [Usage](#usage) • [Migration](#migration) • [Benchmark](#benchmark) • [Documentation](#documentation) • [Example app](./example)

</div>

<div align="center">
  <img src="./assets/demo.gif" alt="Four scenes of the example app on the iOS simulator. A search for payment steps through its matches. A form is filled in from code. React views stay on a signature page while it zooms. The contract switches to dark pages." width="540" />
  <br />
  <sub>The <a href="./example">example app</a> on the iOS simulator: search, a form filled in from code, React views on a page, dark pages.</sub>
</div>

## Fixes over react-native-pdf

Problems that come up again and again in react-native-pdf's issues, and what happens to each one here:

| In react-native-pdf | In this library |
| --- | --- |
| Android 16 KB page size ([#960](https://github.com/wonday/react-native-pdf/issues/960) and others) | The native library is 16 KB aligned |
| New Architecture / Fabric ([#878](https://github.com/wonday/react-native-pdf/issues/878) and others) | Built for Fabric, on Nitro Views |
| `react-native-blob-util` crashes and setup ([#796](https://github.com/wonday/react-native-pdf/issues/796) and others) | Not used: downloads are native |
| Android "Already closed" crashes ([#830](https://github.com/wonday/react-native-pdf/issues/830) and others) | Closing a document while it renders, searches or exports is handled and stress-tested |
| Link taps on Android ([#983](https://github.com/wonday/react-native-pdf/issues/983) and others) | Every link form on every Android version |

The requests for search ([#555](https://github.com/wonday/react-native-pdf/issues/555)), reading position ([#492](https://github.com/wonday/react-native-pdf/issues/492)), forms ([#748](https://github.com/wonday/react-native-pdf/issues/748)) and cache control ([#952](https://github.com/wonday/react-native-pdf/issues/952)) are features below. The full list, with reaction counts, is in [Community requests](docs/community-requests.md).

## Features

<p align="center">
  <img src="./assets/features.png" alt="Four screens of the example app on an iPhone. Search: the word payment highlighted on a contract page, 1 of 10 matches. Forms: a project kickoff form filled in from code, 10 of 10 fields. Page overlays: a comment, a Sign here flag and an Initials box drawn by React on the signature page. Dark pages: the contract with white text on black paper." width="100%" />
  <br />
  <sub>The <a href="./example">example app</a>'s Demo tab on the iOS simulator. The line of code on each screen is the call it runs.</sub>
</p>

`(1.4+)` marks what needs version 1.4.0. If the npm badge above shows an older version, it is not released yet.

- **[Search](docs/guides/search.md)** with highlights, next and previous, and a list of results (1.4+).
- **[Forms](docs/guides/forms.md).** Fill in by touch or from code, read the values, export the file.
- **[Page overlays](docs/guides/page-overlays.md).** React views pinned to points of a page, such as signature fields and comments. They move natively while the page scrolls and zooms.
- **[Offline reading](docs/guides/offline-and-caching.md).** A persistent cache, revalidation with `ETag` and `Last-Modified`, `PdfCache` to download ahead.
- **[Reading position](docs/guides/navigation.md).** `onViewportChange`, `initialViewport` and `goToViewport` restore where the reader left off. Links, page taps and the outline are there too.
- **[Layouts](docs/guides/layout-and-appearance.md).** Vertical, horizontal, paged, right to left, facing pages, dark pages.
- **[Documents without a view](docs/guides/page-images-and-documents.md).** `PdfDocument` and the `usePdfDocument` hook (1.4+): page images for covers and thumbnails, page text (1.4+), metadata.
- **[Any source](docs/guides/sources-and-loading.md).** Remote, local and bundled files, `content://` URIs, base64, several files shown as one document, password-protected files.

Also: [printing](docs/guides/printing.md), text selection, [VoiceOver and TalkBack](docs/guides/accessibility.md), and a [Jest mock](docs/guides/testing.md).

> [!CAUTION]
> Search, page text, text selection and filling in forms need Android 15, or Android 12–14 with SDK extension 13 (the PDF module updated through Google Play system updates). On other Android versions search reports `isSupported: false`, long presses select nothing, and form fields cannot be filled in: they are drawn from the appearance stored in the file (1.4+), when the file has one. `PdfCapabilities.get()` (1.3.2+) tells you which apply before you show any UI. See the [capability matrix](docs/compatibility.md#capability-matrix).

## Installation

iOS 15.1+ and Android 7.0+ (API 24), React Native **0.83+** with the **New Architecture**, and `react-native-nitro-modules` 0.37.2+. Expo SDK 55+ needs a [development build](https://docs.expo.dev/develop/development-builds/introduction/); Expo Go does not work.

```bash
npm install react-native-better-pdf react-native-nitro-modules
cd ios && pod install && cd ..
```

Rebuild the native app after installing. With Expo, install with `npx expo install` instead. No config plugin is needed: run `npx expo prebuild`, then `npx expo run:ios` or `run:android`. See [Compatibility](docs/compatibility.md) for the tested versions.

## Usage

```tsx
import { PdfView } from 'react-native-better-pdf';

export function Reader() {
  return (
    <PdfView
      style={{ flex: 1 }}
      source={{ uri: 'https://example.com/report.pdf' }}
      onLoad={({ pageCount }) => console.log('pages', pageCount)}
      onPageChange={({ page, pageCount }) => console.log(page + 1, '/', pageCount)}
      onError={(error) => console.warn(error.code, error.message)}
    />
  );
}
```

`PdfView` takes every `View` prop. Methods such as `search`, `goToPage` and `print` are on its ref: see the [API reference](docs/api.md).

## Migration

Remove `react-native-pdf` (and `react-native-blob-util`, unless something else in your app uses it), [install](#installation) this library, then:

```diff
- import Pdf from 'react-native-pdf';
+ import { PdfView } from 'react-native-better-pdf';

- <Pdf
-   source={{ uri: 'https://example.com/file.pdf', cache: true }}
+ <PdfView
+   source={{ uri: 'https://example.com/file.pdf', cache: 'persistent' }}
-   onLoadComplete={(numberOfPages) => setPageCount(numberOfPages)}
-   onPageChanged={(page, numberOfPages) => setPage(page)}
-   onError={(error) => console.warn(error)}
+   onLoad={({ pageCount }) => setPageCount(pageCount)}
+   onPageChange={({ page, pageCount }) => setPage(page + 1)}
+   onError={(error) => console.warn(error.code, error.message)}
    style={{ flex: 1 }}
  />
```

Callbacks take one event object, and `page` counts from 0. [Migrating from react-native-pdf](docs/migrating-from-react-native-pdf.md) maps every prop, callback and method, and lists what changes silently.

## Benchmark

Large scans on a phone: a Realme 8 Pro (Snapdragon 720G, Android 13, 60 Hz), with the same app, documents and layout for both libraries. Medians of 10 cold starts of a release build, react-native-better-pdf 1.3.1, 2026-12-12 ([raw data](benchmarks/published/realme-8-pro-2026-12-12.json)):

| Document | | Time to `onLoad` | Peak memory (PSS) | Frames in 9 s of scrolling |
| --- | --- | --- | --- | --- |
| 500 pages, grey scans, 225 MB | react-native-pdf 7.0.5 | 582 ms | 616 MB | 537 |
| | **react-native-better-pdf** | **77 ms** | **167 MB** | 535 |
| 1,000 pages, colour scans, 395 MB | react-native-pdf 7.0.5 | 1,065 ms | 968 MB | 541 |
| | **react-native-better-pdf** | **78 ms** | **247 MB** | 536 |

About a quarter of react-native-pdf's peak memory on these scans: only the pages around the viewport are kept, grey ones in one byte per pixel instead of four. The Android library is also smaller, ≈ 2.1 MB per ABI against ≈ 5.3 MB with the bundled PDFium, plus ≈ 1 MB of `react-native-nitro-modules` that every Nitro module in the app shares.

<div align="center">
  <img src="./assets/montage.gif" alt="Two side-by-side scenes on Android, react-native-better-pdf 1.2 against react-native-pdf 7.0.5. Opening a 1,000-page scan: the first page is on screen 0.3 s after the tap against 4.5 s. Scrolling it: 99 to 138 MB of memory in use against 877 to 900 MB" width="540" />
  <br />
  <sub>One app, one 1,000-page scan, the Android emulator: this library (1.2.0) on the left, react-native-pdf 7.0.5 on the right. The second scene plays at 2×. It was a slow day for react-native-pdf: see <a href="docs/benchmarks.md#the-recording-in-the-readme">how it was recorded</a>. The table above is from a phone.</sub>
</div>

**It is not faster everywhere:**

- **`onLoad` is not the first page.** It fires once the document is open, before the first page is drawn. The time until you see a page has not been measured on the phone, for either library.
- **Scrolling is a tie.** Both draw about 60 frames per second, which is all this screen can show.
- **Small documents are close.** 10 pages of text peaked at 85 MB against 90 MB on the emulator, and on the phone this library reached `onLoad` later with them (243 ms against 178 ms, one run).
- **iOS.** Both libraries render with PDFKit. Loads and memory are close on the simulator, no iPhone has been measured, and this library links more code (526 KB against 161 KB).

[Benchmarks](docs/benchmarks.md) has the method, the limits of these numbers and what has not been measured yet.

## Documentation

| | |
| --- | --- |
| [API reference](docs/api.md) | Every prop, ref method, object, error code and type |
| Guides | [Sources and loading](docs/guides/sources-and-loading.md) · [Navigation and reading position](docs/guides/navigation.md) · [Offline reading and caching](docs/guides/offline-and-caching.md) · [Layout and appearance](docs/guides/layout-and-appearance.md) · [Search](docs/guides/search.md) · [Forms](docs/guides/forms.md) · [Page overlays](docs/guides/page-overlays.md) · [Page images, page text and documents without a view](docs/guides/page-images-and-documents.md) · [Printing](docs/guides/printing.md) · [Accessibility](docs/guides/accessibility.md) · [Testing with Jest](docs/guides/testing.md) |
| [Migrating from react-native-pdf](docs/migrating-from-react-native-pdf.md) | Every prop, callback and method, what changes silently, and common migrations |
| [Compatibility](docs/compatibility.md) | Requirements, tested versions and what each Android version supports |
| [Limitations](docs/limitations.md) · [Troubleshooting](docs/troubleshooting.md) | Known platform constraints; Expo Go, New Architecture errors, documents that fail to open |
| [Performance](docs/benchmarks.md) · [Architecture](ARCHITECTURE.md) | Benchmark method and results; threading, virtualization, cache and lifecycle |
| [Example app](./example) | A demo of each feature, test screens on generated documents, the benchmark screen and the e2e.com suite ([E2E.md](./E2E.md)) |

Design notes: [API design](docs/api-design.md), [platform research](docs/architecture/research.md), the [audit](docs/audit.md) and [community requests](docs/community-requests.md).

AI coding agents learn this API and the migration from react-native-pdf with the [agent skill](https://github.com/gmi-software/better-skills/tree/main/skills/react-native-better-pdf): `npx skills add gmi-software/better-skills --skill react-native-better-pdf`.

## More from GMI Software

| Library | What it does |
| --- | --- |
| [react-native-better-maps](https://github.com/gmi-software/react-native-better-maps) | Apple Maps and Google Maps behind one typed API |
| [react-native-better-clustering](https://github.com/gmi-software/react-native-better-clustering) | Marker clustering for `react-native-maps`, built in C++ |
| [@gmisoftware/react-native-pay](https://github.com/gmi-software/react-native-pay) | Apple Pay and Google Pay in one package |
| [react-native-better-toasts](https://github.com/gmi-software/react-native-better-toasts) | Native toasts for iOS and Android |

We also build, take over and audit React Native apps: [what GMI Software does](https://gmi.software/services/mobile-apps?utm_source=github&utm_medium=opensource&utm_campaign=react-native-better-pdf&utm_content=readme-services).

## Contributing

See [CONTRIBUTING.md](./CONTRIBUTING.md) for the toolchain, tests, end-to-end flows, benchmarks and commit conventions. Releases are published from CI, see [RELEASING.md](./RELEASING.md). Report vulnerabilities privately, see [SECURITY.md](./SECURITY.md).

## License

MIT, see [LICENSE](./LICENSE).

---

<div align="center">

Built and maintained by [GMI Software](https://gmi.software/open-source?utm_source=github&utm_medium=opensource&utm_campaign=react-native-better-pdf&utm_content=readme-footer). If it saves your PDF screen, a ⭐ helps other React Native developers find it.

</div>
