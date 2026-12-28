# Contributing

## Repository layout

- `package/` — the published library (`react-native-better-pdf`)
- `example/` — Expo SDK 57 development-build app: a viewer, a benchmark
  screen, and the e2e.com end-to-end suite (`example/tests/`, see
  [E2E.md](E2E.md))
- `benchmarks/` — fixture generator, fixture server, benchmark drivers
- `docs/` — guides, API reference, design, research, benchmarks, audit

Bun workspaces with `linker = "hoisted"` (see `bunfig.toml`): react-native-pdf,
used as the benchmark baseline, expects a flat `node_modules`.

## Setup

```sh
bun install
bun run fixtures          # generates benchmarks/fixtures/*.pdf (~650 MB, gitignored)
```

Toolchain: Node 24, Bun 1.3, Xcode 27, JDK 17 (JDK 25 breaks the CMake
configure step of some React Native dependencies), Android SDK 36, NDK 27.1.
With several Android devices attached, set `ANDROID_SERIAL`.

## Everyday commands

```sh
bun run typecheck                       # library + example
bun run lint
bun run test                            # JS unit tests (bun test); on macOS also iOS's base64 decoder and loader, built with swiftc
cd package && bun run specs             # regenerate Nitro bindings after editing *.nitro.ts
```

Android JVM unit tests (layout, prefetch planner, LRU, download cache against
a local HTTP server):

```sh
cd example/android && ./gradlew :react-native-better-pdf:testDebugUnitTest
```

iOS on several iOS versions: PDFKit changes between them, and a crash can
hit only some (#115 crashed every document on iOS 16 and 17.0). Each script
makes a new simulator per version given; a version that is not installed
fails, and `app.sh` skips one older than the app's deployment target.

```sh
package/test/ios-runtimes/install-runtime.sh 15.5  # no Apple ID; 16–18 need Xcode 26 or older (DEVELOPER_DIR)
package/test/ios-runtimes/run.sh 15.5 16.4 17.0    # the classes that subclass PDFKit's, against expected.txt
package/test/ios-runtimes/app.sh <BetterPDF.app> 16.4 27.2   # a Release build of the example opens documents
```

## Running the example

```sh
node benchmarks/serve-fixtures.mjs      # serves fixtures on :8090
adb reverse tcp:8090 tcp:8090           # Android only
cd example && bunx expo run:ios         # or run:android
```

The fixture server is plain HTTP, so `example/app.json` allows it:
`usesCleartextTraffic` for Android release builds (debug builds allow it
anyway), and `NSAllowsLocalNetworking` for iOS 17 and later, which refuse
`http://127.0.0.1` otherwise.

`betterpdfexample://reopen?count=150` opens a document 150 times in a row and
closes each viewer right after it loads. Add `&source=file` or `&source=remote`
for a downloaded copy or a remote document instead of the bundled sample. Read
the result on screen: `Reopened 150 / 150`, or `Stalled: open N never loaded`.
On iOS 26 PDFKit can block a thread for good when page analyses in different
viewers overlap, as they do here, and loads must go on past the process's
constrained thread limit (`sysctl kern.wq_max_constrained_threads`, 64 or more
depending on the Mac). It is not an e2e test: once those threads are
blocked, the simulator's accessibility snapshots slow down enough to time
out.

## End-to-end tests (e2e.com)

The suite in `example/tests/` drives a Release build on a simulator and an
emulator, and runs in CI (`.github/workflows/e2e.yml`). Setup, commands and
debugging: [E2E.md](E2E.md); coverage: [E2E_TEST_MATRIX.md](E2E_TEST_MATRIX.md);
where each former Maestro flow went: [E2E_MIGRATION.md](E2E_MIGRATION.md).

```sh
cd example
bun run e2e:build:ios && E2E_IOS_DEVICE=<udid> bun run e2e:ios
bun run e2e:build:android && E2E_ANDROID_DEVICE=<serial> bun run e2e:android
E2E_ANDROID_DEVICE=<API 34 serial> bun run e2e:android-legacy   # the legacy PDF renderer
bun run e2e:stress --target ios        # stress: 10× open/close of the largest scans, rapid gestures, close during work
bun run e2e:probe --target android     # timing and memory probes
```

Run one emulator per host where you can. Short of memory, the emulator
falls back to software rendering (its log says "Software GL rendering" and
its renderer is SwiftShader): scrolls take seconds, System UI can stop
responding, and failures there say little about the library.

While a stress test or a probe runs, `benchmarks/sample-android-memory.sh`
records memory once per second, and `benchmarks/sample-android-threads.sh`
the app's thread count about five times per second; the probes log the
app's pid. Watch logcat (`adb logcat -b crash`) and the iOS crash reports
during the stress tests: they fail if the app's process changed.

## Benchmarks

See [docs/benchmarks.md](docs/benchmarks.md). Always benchmark **release**
builds.

## Change guidelines

- Keep the hot path native. A change that adds per-frame JS work, a new
  per-gesture event, or a React-managed page needs a design note first.
- Anything that allocates bitmaps must say who frees them and when.
- For public API changes, update `docs/api.md`, the feature's guide in
  `docs/guides/` and `docs/api-design.md`; for new features or platform
  support, also the README's feature list and capability matrix. Update the
  [agent skill](https://github.com/gmi-software/better-skills/tree/main/skills/react-native-better-pdf)
  in gmi-software/better-skills when they are released.
- Validate both iOS and Android for native changes.
- Performance claims need a benchmark run attached.

## Commit messages

This project uses [Conventional Commits](https://www.conventionalcommits.org/):
the release notes are generated from them. Commit messages are validated
locally by a Husky hook (installed by `bun install`) and on pull requests in
CI.

```text
<type>[optional scope]: <description>
```

Common types: `feat`, `fix`, `perf`, `docs`, `refactor`, `test`, `build`,
`ci`, `chore`. Scopes in use: `ios`, `android`, `example`, `bench`, `e2e`.

```text
feat: add contentInset for translucent bars
fix(ios): write form exports off the main thread
perf(android): build the library with hidden symbols
```

## Pull requests

`main` is protected: every change lands through a reviewed pull request, and
three checks have to pass: `quality`, `commitlint` and `native-gate`.

`native-gate` runs on every pull request. When the change touches a native
path, it waits for the iOS and Android builds, the Kotlin unit tests and
both iOS scripts above on iOS 16.4 and 27.2; otherwise it passes within a
minute. The native paths are listed in `.github/workflows/native.yml`. After
a merge, and for a release, the scripts also run on iOS 15.5, 17.0, 18.0 and
26.5. The same builds run on the minimum supported Expo SDK weekly
(`.github/workflows/native-minimum.yml`).

## Releasing

Maintainers cut releases from CI — see [RELEASING.md](RELEASING.md).

## Code of conduct

This project follows the [Contributor Covenant](CODE_OF_CONDUCT.md). By taking
part you are expected to uphold it; report unacceptable behavior to
security@gmi.software.

## Security

Do not report vulnerabilities through issues or pull requests. See
[SECURITY.md](SECURITY.md) for the private reporting channel.
