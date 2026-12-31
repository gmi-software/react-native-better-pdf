# Example app

An Expo development build that shows every feature of
`react-native-better-pdf` on generated documents: forms, links, outlines,
scans of 1,000 pages, encrypted and damaged files. Its benchmark screen runs
react-native-pdf and this library on the same documents. The e2e.com suite
lives in [tests](tests) ([E2E.md](../E2E.md)).

The Demo tab is the place to start: a reader around a bundled contract, and
one scene per feature (search, forms, page overlays, dark pages, print) that
plays it through the public API. Each scene is also a link, for screen
recordings: `betterpdfexample://showcase?feature=search` (`reader`, `search`,
`forms`, `overlays`, `dark`, `print`). The other tabs are the test screens
the e2e suite drives.

<p align="center">
  <img src="../assets/demo.gif" alt="Four scenes of the Demo tab on the iOS simulator. A search for payment steps through its matches. A form is filled in from code. React views stay on a signature page while it zooms. The contract switches to dark pages." width="420" />
</p>

## Running it

From the repository root:

```bash
bun install
bun run fixtures                        # test documents (~650 MB), served by the next line
node benchmarks/serve-fixtures.mjs      # on :8090; keep it running in its own terminal (Android: adb reverse tcp:8090 tcp:8090)
cd example && bunx expo run:ios         # or run:android
```

[CONTRIBUTING.md](../CONTRIBUTING.md) covers the toolchain and the
end-to-end flows; [Benchmarks](../docs/benchmarks.md) covers running the
benchmark.
