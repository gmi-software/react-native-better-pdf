# End-to-end tests

The example app is tested end to end with [e2e.com](https://e2e.com/docs)
(`e2e`, mobile engine `@e2e-dev/mobile`). The tests drive a **Release build
of the example app** on an iOS simulator and an Android emulator, so every
assertion goes through the real native viewer: PDFKit on iOS, the library's
PdfRenderer pipeline on Android. Nothing is mocked.

- What is covered, per platform: [E2E_TEST_MATRIX.md](E2E_TEST_MATRIX.md)
- Where each former Maestro flow went: [E2E_MIGRATION.md](E2E_MIGRATION.md)

## Architecture

```
example/
├── e2e.config.ts              targets ios + android, fixture server, reporters, cache, agent model
└── tests/
    ├── pdf/                   the default suite, one file per feature area
    │   ├── loading.e2e.ts         every source kind, progress, redirects
    │   ├── sources.e2e.ts         several sources as one document
    │   ├── errors.e2e.ts          each PdfError code, passwords
    │   ├── navigation.e2e.ts      goToPage, scrolling, viewports, initial props, thumbnails
    │   ├── layouts.e2e.ts         horizontal, paged, RTL, spreads, fitPolicy, mixed sizes, minScale
    │   ├── inset.e2e.ts           contentInset
    │   ├── zoom.e2e.ts            zoomTo, onScaleChange, double tap, pinch, zoom tiles
    │   ├── interaction.e2e.ts     links, page taps, text selection, overlays, scrollEnabled
    │   ├── auto-scroll.e2e.ts     autoScrollSpeed: speed, layouts, what it waits for
    │   ├── features.e2e.ts        search, outline, page images and sizes, annotations, dark, screen readers
    │   ├── forms.e2e.ts           AcroForm by touch and from code, export
    │   ├── document.e2e.ts        PdfDocument (no view)
    │   ├── offline.e2e.ts         PdfCache and cache options
    │   ├── print.e2e.ts           ref.print and the system dialog
    │   ├── lifecycle.e2e.ts       mounts, source swaps, background, rotation
    │   └── demo.e2e.ts            the Demo tab and the scenes it opens
    ├── android/               content:// sources; the legacy-renderer tests (tag legacy-renderer)
    ├── smoke/                 five short tests for both Android renderers (tag smoke)
    ├── regression/            stress (tag stress) and measurement probes (tag probe)
    ├── bench/                 one iOS benchmark run for benchmarks/run-ios-sim.sh (tag bench)
    ├── agent/                 the only tests that call a model (tag agent)
    ├── tsconfig.json          Node-side typecheck (`bun run typecheck` runs it)
    ├── scripts/build.sh       Release build for ios | android
    └── support/
        ├── fixtures.ts        `test`: per-device setup, renderer check, fixture-server reset
        ├── viewer.ts          locators, waits, layout switches, page turns for the example's screens
        ├── pixels.ts          "is the page drawn?" from a screenshot (no baselines)
        ├── host.ts            every adb / simctl / agent-device call (pinch, double tap, typing, pid)
        └── fixture-server.mjs     generates and serves benchmarks/fixtures
```

- **One fresh launch per test.** Each test launches the app fresh and opens
  its document directly (`openEntry`): on Android through the example's
  `betterpdfexample://open?entry=<id>` link, on iOS with that link as the
  launch argument `-BetterPdfLink <link>` (a simulator asks "Open in …?"
  before a link).
  The ids are the `DOCUMENTS` entries in `example/documents.ts`. Tests that
  need one process throughout (restarts in offline.e2e.ts, the stress
  tests, which check the pid at the end) navigate the list instead
  (`openFromList`, `relaunch`).
- **Geometry from the PDF, not the screen.** Taps on page content (links,
  form fields, words) are computed from the fixture's PDF coordinates and
  the viewer's frame (`pagePoint`), so text size and screen size don't
  matter. Gestures that must turn exactly one page (`turnPage`) resend a
  swipe the device dropped, and fail on a swipe that turned two.
- **Clean shared state.** One install serves a whole run, so the fixture
  server is put back online, with no broken downloads queued, before every
  test (`cleanServer` in support/fixtures.ts); offline.e2e.ts clears the
  cache before each of its tests.
- **Deterministic signals.** Tests read what the example prints from the
  viewer's callbacks, by testID: `page-label` (`onLoad` page count and
  `onPageChange`), `viewport-status` (`onViewportChange`: page, offset,
  scale, end), `last-event` (`onLoad` file, link presses, page taps, scale
  and selection events, method results), `tap-count` (page taps, also those
  a later event replaced on that line), `error-code` (`onError`),
  `load-count` and `event-order`.
- **Rendering is checked in pixels**, without stored baselines:
  `expectDrawn` screenshots the screen, crops to the viewer, and requires
  page detail (sharp luminance steps between neighbouring pixels, which
  text, photos and scans all have). Measured on iOS: drawn pages 12–37 %
  detail, the error card 1.9 %, the loading spinner 1.1 %; the threshold is
  5 %. A blank page or the bare canvas should measure near 0, but those two
  were not measured. A test in `errors.e2e.ts` checks that it fails on the
  error screen.
- **Offline fixtures.** `tests/support/fixture-server.mjs` generates the PDF
  fixtures (`benchmarks/generate-fixtures.mjs`) when they are missing and
  serves them. It is the targets' `app.command`, so `e2e run` starts and
  stops it. No test touches the internet.
- **Agent steps are optional.** Only `tests/agent/agent.e2e.ts` uses the
  model, and it skips without `AI_GATEWAY_API_KEY`. Everything else makes no
  model call.
- **Tags pick the suites.** The default run (`bun run e2e`, `e2e:ios`,
  `e2e:android`, CI) leaves out the tags `stress`, `probe`, `smoke`,
  `bench` and `legacy-renderer`; each has its own script. Tests tagged `any-renderer`
  (links, `content://`) run in the default suite and in the legacy one.

## Requirements

| | iOS | Android |
| --- | --- | --- |
| Host | macOS with Xcode and an iOS simulator runtime | macOS or Linux with the Android SDK and an emulator (KVM on Linux) |
| Device | A simulator (tested: iPhone 17 Pro, iOS 26.5) | An emulator, **API 35 or newer** for the default suite (tested: API 35 and 37); API 34 (SDK extension 7) for `e2e:android-legacy` |
| Build | Release simulator `.app` | Release `.apk` for the emulator's ABI |

Plus Node 24.8+ (or 22.22.3+) and Bun. e2e's mobile engine runs on Node;
`bunx e2e` uses Node when it is installed. Java 17 for the Android build.

## Local setup

```sh
bun install
bun run fixtures                      # optional: the run generates them too

cd example
bun run e2e:build:ios                 # prebuild if needed, pod install, Release build
bun run e2e:build:android             # prebuild if needed, Release APK for this host's ABI
```

Pin your devices. Without a device the engine takes **any** booted simulator
or emulator that no other agent-device session holds, which on a shared
machine can be someone else's:

```sh
xcrun simctl create "BetterPdf e2e" "iPhone 17 Pro" com.apple.CoreSimulator.SimRuntime.iOS-26-5
xcrun simctl boot <udid>
export E2E_IOS_DEVICE=<udid>
export E2E_IOS_APP=ios/build/e2e/Build/Products/Release-iphonesimulator/BetterPDF.app

emulator -avd <your API 35+ AVD> &
export E2E_ANDROID_DEVICE=emulator-5554
export E2E_ANDROID_APP=android/app/build/outputs/apk/release/app-release.apk
```

With `E2E_IOS_APP` / `E2E_ANDROID_APP` set, the suite installs that build on
the device before its first test; without them it tests the build that is
already installed.

Check the setup:

```sh
bun run e2e:doctor                    # Node, config, agent-device, Xcode / SDK, devices, app build
```

### Environment variables

| Variable | Default | Meaning |
| --- | --- | --- |
| `E2E_IOS_DEVICE` / `E2E_ANDROID_DEVICE` | any free booted device | Simulator UDID or name / emulator serial |
| `E2E_IOS_APP` / `E2E_ANDROID_APP` | installed build | Build to install before the run |
| `E2E_FIXTURE_PORT` | `8090` | Host port of the fixture server. iOS gets it as a launch argument; on Android the emulator's 8090 is mapped to it (`adb reverse`). Use another port when another checkout's server holds 8090 |
| `E2E_REUSE_FIXTURE_SERVER` | off | `1` reuses a server already on the port instead of failing with `APP_ALREADY_RUNNING`. Only for a server of this checkout: the suite switches it offline in one test |
| `E2E_ANDROID_ABI` | host's | ABIs for `e2e:build:android` (`x86_64` for CI emulators) |
| `E2E_ANDROID_RENDERER` | `modern` | The PDF renderer the Android device must have: `legacy` for `e2e:android-legacy`. A device that differs fails the run at its start, with the reason |
| `AI_GATEWAY_API_KEY` | none | Turns on `tests/agent/agent.e2e.ts` (Vercel AI Gateway) |
| `E2E_MODEL` | `anthropic/claude-sonnet-5-5` | Gateway model id for the agent tests |
| `E2E_TELEMETRY_DISABLED` | unset | `1` sends no e2e telemetry (CI sets it) |

## Running tests

From `example/` (or `bun run e2e:ios` / `bun run e2e:android` from the root):

```sh
bun run e2e:ios                                # the default suite on iOS
bun run e2e:android                            # the default suite on Android (API 35+)
bun run e2e                                    # both targets, one after the other
bun run e2e:ios tests/pdf/zoom.e2e.ts          # one file
bun run e2e:ios tests/pdf/zoom.e2e.ts:44       # the test declared on that line
bun run e2e:ios --grep 'double tap'            # by title
bun run e2e:ios --last-failed                  # what failed last time
bun run e2e:android-legacy                     # API 34 emulator: tags legacy-renderer and any-renderer
bun run e2e:android-smoke                      # under a minute; on API 34 with E2E_ANDROID_RENDERER=legacy; no video
bun run e2e:stress --target ios                # stress (slow: extreme.pdf is 414 MB)
bun run e2e:probe --target android             # timing and memory probes: .e2e/probes/*.json
bun run e2e:no-cache --tag agent               # agent tests live: recordings neither replayed nor written
CI=1 bun run e2e:android                       # CI defaults: 1 retry, strict read-only agent cache
bun run e2e:ios --video on                     # keep a video of every test
```

`--retries 0` is the default locally, so a flaky test shows as a failure.

## Writing a new test

1. Use an existing `DOCUMENTS` entry, or add one to `example/documents.ts`
   (with a fixture in `benchmarks/generate-fixtures.mjs` if it needs a new
   PDF). Fixtures are generated, so a new one is code, not a binary.
2. If the behavior has no visible signal yet, make the example print it (a
   `last-event` message or a `testID` on a status `Text`). Assert on that,
   not on positions or timing.
3. Put it in the `tests/pdf/` file of its feature area. Write it with
   `openEntry`, `expectPage`, `expectDrawn` and the helpers in
   `support/viewer.ts`; tap page content with `pagePoint` from the
   fixture's PDF coordinates. Wait with `expect(...).toHaveText` or
   `expect.poll`, never with a fixed sleep. The one exception is asserting
   that something does **not** happen (a disabled double tap), where the
   test waits out the animation it rules out.
4. Platform differences are real (PDFKit vs PdfRenderer): use
   `{ platforms: ['ios'] }` and say why in the test.
5. Gestures the `screen` API lacks (pinch, an Android double tap, a long
   press at a point) go through `support/host.ts`.
6. Run it on both platforms, then once more with `--repeat-each 5` before
   relying on it.

Coding agents can write tests with the e2e MCP server, which is registered
in `.mcp.json` (see [MCP integration](#mcp-integration)).

## Debugging failed tests

Every run writes to `example/.e2e/` (gitignored):

| Path | Contents |
| --- | --- |
| `report.html` | The HTML report: tests by file, steps, screenshots, video. `bun run e2e:report` opens it |
| `report.json`, `junit.xml` | Machine-readable results |
| `results/<test>/trace.md` | For a failed test: each step with its duration and screen changes, the screen tree at the failure, the error |
| `results/<test>/attempt-N/screenshots/` | The failure screenshot and every `expectDrawn` screenshot |
| `results/<test>/attempt-N/video/video.mp4` | Screen recording of a failed attempt (`video: 'retain-on-failure'`; not in CI, where recording fails tests) |
| `logs/fixture-server.log` | Every request the app made to the fixture server |

- Read `trace.md` first: its screen tree shows exactly what the locator saw.
- `screen.debug()` in a test prints the current tree.
- `bunx e2e run --step tests/x.e2e.ts:12` runs one step at a time.
- A wedged iOS automation runner: `bunx agent-device daemon stop` (this stops
  **every** agent-device session on the machine), then reboot the simulator.
- Android: `adb -s <serial> logcat` alongside the run shows the library's
  native errors.
- An Android run fails at once with "has the legacy PDF renderer": the
  emulator is older than Android 15 (without SDK extension 13). Use an API
  35+ image, or `bun run e2e:android-legacy` for the legacy tests.
- Android tests time out one after another: the emulator may be short of host
  memory (its log says "Software GL rendering will be used due to system
  memory pressure"). Close other simulators and emulators, cold-boot it, and
  rerun. The suite turns off Android's "isn't responding" dialogs
  (`hide_error_dialogs`); `adb logcat -d | grep "ANR in"` lists what hung.
- Every test fails at once on iOS with an `Open in “Better PDF”?` alert in
  the trace: a link opened earlier (by hand, or by an interrupted run) left
  the simulator asking. Reboot the simulator
  (`xcrun simctl shutdown <udid> && xcrun simctl boot <udid>`).

## MCP integration

`.mcp.json` registers `e2e mcp` with this config for Claude Code (and any
client that reads `.mcp.json`). A coding agent can open a session on the
example app, walk a flow, get each step back as a test line in this suite's
API (`await screen.getByTestId('page-label')…`), and check locators before
running a test. It needs a booted device and an installed build, and it
reads `E2E_IOS_DEVICE` / `E2E_ANDROID_DEVICE` from the environment the
client starts it with.

## CI

`.github/workflows/e2e.yml` runs in two sizes:

- **Smoke**, about 12 minutes with the build: on every pull request that
  touches the library, the example, the fixtures or the lockfile.
- **Full**, about an hour: on pushes to `main` that touch the same paths,
  every night, and on demand. Run it before merging a change to gestures,
  layout, forms or printing, and any iOS change: the smoke tests run on
  Android only. Either add the `full e2e` label to the pull request (it runs
  once; remove and add the label to run it again), or start it for a branch
  with `gh workflow run e2e.yml --ref <branch>`.

| Job | Runs in | Runner | Device | Build |
| --- | --- | --- | --- | --- |
| Android build | both | `ubuntu-24.04` | none | Release APK, `x86_64`, built once for the Android jobs |
| Android smoke, API 34 and 35 | smoke, and full except by label | `ubuntu-24.04` + KVM | one `google_apis` x86_64 emulator each (`reactivecircus/android-emulator-runner`) | the APK above |
| Android 1/2 and 2/2 | full | `ubuntu-24.04` + KVM | API 35, half of the default suite each | the APK above |
| Android legacy | full | `ubuntu-24.04` + KVM | API 34, `e2e:android-legacy` | the APK above |
| iOS 1/2 and 2/2 | full | `macos-26` | iPhone 17 Pro, iOS 26.5 runtime (pinned; the job fails with the available list if the image lacks it) | Release simulator `.app`, host arch, built in each job |

- Each iOS job builds the app itself: a new simulator is busy for minutes
  after its first boot, and the build uses that time.
  `tests/scripts/wait-for-simulator.sh` then waits until the app launches
  quickly, for 5 minutes at most.
- The suite installs the app before its first test.
- Reports (`report.html`, `report.json`, `junit.xml`, `summary.md`) and the
  failed tests' traces and screenshots are uploaded as one artifact per job
  (`e2e-ios-1`, `e2e-android-2`, `e2e-android-smoke-34`, …), also when the
  run fails. `summary.md` is copied to the job summary.
- CI mode: one worker, one retry (a test that passes on retry is reported
  as flaky), the agent cache read-only and strict: a recording that no
  longer replays fails with `REPLAY_STALE` instead of calling the model.
- `AI_GATEWAY_API_KEY` (repository secret, optional) is passed only to
  pushes and manual runs, never to pull request code, and only when the
  repository variable `E2E_AGENT_TESTS` is `true`. Otherwise the agent tests
  are skipped. They have not run yet: run them once locally with a key
  before turning the variable on.
- The workflow is **not** a required check; `native-gate` stays the merge
  gate.

### Making the Android smoke tests required

The smoke jobs are the candidate for a required check: five tests that open,
draw, scroll, zoom, search, unlock, fill in and export, replace, close and
reopen documents on both Android renderers, without the long suite's time or
its gestures. Before requiring them:

1. Let them run on 20 pull requests and pushes in a row without a failure
   that a rerun turns green, and without a test reported as flaky.
2. Give them a gate job as `native-gate` in native.yml is one: it runs on
   every pull request and passes when no path of this workflow changed. A
   required check that a `paths` filter skips leaves a pull request waiting
   for good.
3. Then add that gate to the branch protection's required checks. The full
   Android and iOS suites stay informative.

## Agent-driven tests and the replay cache

`tests/agent/agent.e2e.ts` holds four tests that use the agent for what
locators cannot judge: that a page *looks* right, that zoomed text is
readable, that an error is shown rather than a blank screen. Each pairs the
agent step with a deterministic check, and no PDF rendering outcome depends
on a model: `expectDrawn` decides that from pixels.

- `agent.act` steps are recorded in the replay cache (`example/.e2e/cache/`)
  once a later check passes, and replay without a model call when the
  screen matches. `agent.assert` judgments always call the model, so these
  tests need a key even when every `act` replays.
- The cache directory is **not** ignored (`.gitignore` keeps the rest of
  `.e2e/` out): commit it after recording, and review it like test data.
  Record with `AI_GATEWAY_API_KEY=… bunx e2e run --tag agent`.
- CI reads it strictly (`cache` in e2e.config.ts): a stale recording fails
  as `REPLAY_STALE` rather than silently paying for a live run. Re-record
  with the command above, `CI` unset, and commit the result.
  `bun run e2e:no-cache --tag agent` neither replays nor records: it checks
  the tests against the live model.
- No recording has been made yet: the agent tests have not run with a key.
- The rest of the suite (all deterministic tests) never needs a key.
