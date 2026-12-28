#!/usr/bin/env node
// Android benchmark driver. See docs/benchmarks.md for the methodology.
//
//   node benchmarks/run-android.mjs [--runs 3] [--fixtures small,medium] [--libraries better,react-native-pdf]
//   node benchmarks/run-android.mjs --scroll-seconds 300 --fixtures extreme --runs 1   # memory soak
//   node benchmarks/run-android.mjs --source remote   # open from the fixture server: load includes the download
//   node benchmarks/run-android.mjs --zoom 0.05 --fixtures extreme --libraries better   # scroll zoomed out (minScale lowered to it)
//   node benchmarks/run-android.mjs --no-memory   # the CPU pass: sampling memory costs CPU in the app's process
//
// Prerequisites:
// - A RELEASE build of the example app installed on a single connected device
//   (dev builds run JS unoptimized and would penalize the JS-heavy library).
// - `node benchmarks/serve-fixtures.mjs` running and `adb reverse tcp:8090 tcp:8090`.
//
// For every (library, fixture, run) it cold-starts the app with a deep link,
// samples memory (`dumpsys meminfo`) and CPU (/proc), performs swipes during
// the app's scroll window, reads `dumpsys gfxinfo`, and collects the app's own
// JSON result from logcat. The calculations are in android-metrics.mjs.

import { execFile, spawn } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import {
  cpuSnapshotCommand,
  cpuUsage,
  invalidCpu,
  parseCpuSnapshot,
  parseRefreshRate,
  peakPssMb,
  round,
  summarize,
} from './android-metrics.mjs';

const run = promisify(execFile);
const PACKAGE = 'software.gmi.betterpdf.example';
const PREFIX = 'BETTERPDF_BENCH';
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const RESULTS_DIR = join(ROOT, 'benchmarks', 'results');

const args = parseArgs(process.argv.slice(2));
const RUNS = Number(args.runs ?? 3);
const FIXTURES = (args.fixtures ?? 'small,medium,large,extreme').split(',');
const LIBRARIES = (args.libraries ?? 'better,react-native-pdf').split(',');
const REMOTE = args.source === 'remote';
const MEMORY_SAMPLING = !args['no-memory'];
const SCROLL_SECONDS = args['scroll-seconds']
  ? Number(args['scroll-seconds'])
  : null;
// `--reverse-every 0` scrolls in one direction only (isolates direction changes).
const REVERSE_EVERY = Number(args['reverse-every'] ?? 5);
// The scroll window's zoom; below 1 the viewers' minScale is lowered to it.
// Up to the viewers' maxScale (4): beyond it they would clamp it, and the
// recorded zoom would not be the one measured.
const ZOOM = args.zoom == null ? null : Number(args.zoom);
if (ZOOM != null && !(ZOOM > 0 && ZOOM <= 4)) {
  console.error(`--zoom must be greater than 0 and at most 4: ${args.zoom}`);
  process.exit(1);
}

const adb = async (...command) =>
  (await run('adb', command, { maxBuffer: 64 * 1024 * 1024 })).stdout;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function main() {
  // `wm size` is always the natural (portrait) size; swipes need the rotated one.
  const [width, height] = (await adb('shell', 'dumpsys', 'window', 'displays'))
    .match(/cur=(\d+)x(\d+)/)
    .slice(1)
    .map(Number);
  const device = {
    model: (await adb('shell', 'getprop', 'ro.product.model')).trim(),
    sdk: (await adb('shell', 'getprop', 'ro.build.version.sdk')).trim(),
    // S extension 13+ has the mainline PDF renderer; empty before Android 11.
    sdkExtensionS:
      (await adb('shell', 'getprop', 'build.version.extensions.s')).trim() ||
      null,
    abi: (await adb('shell', 'getprop', 'ro.product.cpu.abi')).trim(),
    width,
    height,
    refreshRateHz: parseRefreshRate(await adb('shell', 'dumpsys', 'display')),
  };
  const provenance = {
    date: new Date().toISOString(),
    arguments: process.argv.slice(2),
    memorySampling: MEMORY_SAMPLING,
    checkout: await checkoutInfo(),
    installedApp: await installedAppInfo(),
  };
  if (provenance.installedApp.buildType !== 'release')
    console.warn('The installed app is not a release build.');
  const clockTicks =
    Number((await adb('shell', 'getconf', 'CLK_TCK')).trim()) || 100;
  console.log(`Device: ${JSON.stringify(device)}`);

  const results = [];
  for (const fixture of FIXTURES) {
    for (let index = 0; index < RUNS; index++) {
      // Interleave libraries so thermal state affects both equally.
      for (const library of index % 2 === 0
        ? LIBRARIES
        : [...LIBRARIES].reverse()) {
        process.stdout.write(`${library} × ${fixture} #${index + 1} … `);
        const result = await runOnce({
          library,
          fixture,
          runId: index + 1,
          device,
          clockTicks,
        });
        results.push(result);
        console.log(
          result.app?.error ??
            `load ${result.app?.timeToLoadMs} ms, peak ${result.memory.peakPssMb ?? '–'} MB`,
        );
      }
    }
  }

  mkdirSync(RESULTS_DIR, { recursive: true });
  const file = join(
    RESULTS_DIR,
    `android-${new Date().toISOString().replace(/[:.]/g, '-')}.json`,
  );
  writeFileSync(
    file,
    JSON.stringify({ provenance, device, runs: RUNS, results }, null, 2),
  );
  console.log(`\nRaw results: ${file}\n`);
  console.log(
    summarize(results, {
      memorySampling: MEMORY_SAMPLING,
      soak: SCROLL_SECONDS != null,
    }),
  );
}

/**
 * The checkout this script runs from. Nothing ties the installed APK to it:
 * build and install from the same state.
 */
async function checkoutInfo() {
  const git = async (...command) =>
    (await run('git', ['-C', ROOT, ...command])).stdout.trim();
  const version = (path) => JSON.parse(readFileSync(path, 'utf8')).version;
  const require = createRequire(join(ROOT, 'example', 'package.json'));
  return {
    gitSha: await git('rev-parse', 'HEAD').catch(() => null),
    dirty: await git('status', '--porcelain').then(
      (changes) => changes !== '',
      () => null,
    ),
    betterPdfVersion: version(join(ROOT, 'package', 'package.json')),
    reactNativePdfVersion: version(
      require.resolve('react-native-pdf/package.json'),
    ),
  };
}

async function installedAppInfo() {
  const out = await adb('shell', 'dumpsys', 'package', PACKAGE);
  const flags = out.match(/^\s*(?:pkgFlags|flags)=\[(.*)\]/m)?.[1];
  return {
    buildType: flags
      ? /\bDEBUGGABLE\b/.test(flags)
        ? 'debug'
        : 'release'
      : null,
    lastUpdateTime: out.match(/lastUpdateTime=(.*)/)?.[1].trim() ?? null,
  };
}

async function runOnce({ library, fixture, runId, device, clockTicks }) {
  await adb('shell', 'am', 'force-stop', PACKAGE);
  await sleep(1500);
  await adb('logcat', '-c');

  const logcat = spawn('adb', [
    'logcat',
    '-v',
    'raw',
    'ReactNativeJS:I',
    '*:S',
  ]);
  const markers = new Map();
  const waiters = [];
  let buffer = '';
  logcat.stdout.on('data', (chunk) => {
    buffer += chunk;
    let newline;
    while ((newline = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, newline).trim();
      buffer = buffer.slice(newline + 1);
      const match = line.match(new RegExp(`${PREFIX}_(\\w+)\\s?(.*)`));
      if (!match) continue;
      markers.set(match[1], { value: match[2], at: Date.now() });
      for (const waiter of [...waiters]) {
        if (waiter.marker === match[1]) {
          waiters.splice(waiters.indexOf(waiter), 1);
          waiter.resolve(match[2]);
        }
      }
    }
  });
  const waitFor = (marker, timeoutMs) =>
    markers.has(marker)
      ? Promise.resolve(markers.get(marker).value)
      : new Promise((resolve, reject) => {
          waiters.push({ marker, resolve });
          setTimeout(
            () => reject(new Error(`timeout waiting for ${marker}`)),
            timeoutMs,
          );
        });

  await adb(
    'shell',
    'am',
    'start',
    '-W',
    '-a',
    'android.intent.action.VIEW',
    '-d',
    `'betterpdfexample://bench?library=${library}&fixture=${fixture}&run=${runId}${SCROLL_SECONDS ? `&scrollSeconds=${SCROLL_SECONDS}` : ''}${REMOTE ? '&source=remote' : ''}${ZOOM ? `&zoom=${ZOOM}` : ''}'`,
    PACKAGE,
  );

  const memory = [];
  let sampling = MEMORY_SAMPLING;
  const sampler = (async () => {
    while (sampling) {
      const kb = await totalPssKb().catch(() => null);
      if (kb != null) memory.push({ t: Date.now(), kb });
      await sleep(500);
    }
  })();

  let app;
  let scroll = null;
  try {
    await waitFor('LOADED', 180_000);
    const windowMs = Number(await waitFor('SCROLL_START', 60_000)) || 10_000;
    await adb('shell', 'dumpsys', 'gfxinfo', PACKAGE, 'reset');
    const before = await cpuSnapshot();
    const started = Date.now();
    const pssBeforeScroll = memory.at(-1)?.kb ?? null;
    await swipeUntil(markers.get('SCROLL_START').at + windowMs - 2_000, device);
    const after = await cpuSnapshot();
    // The app unmounts the viewer when its window ends; logcat can lag.
    const late =
      markers.has('SCROLL_END') ||
      Date.now() >= markers.get('SCROLL_START').at + windowMs;
    const seconds = (Date.now() - started) / 1000;
    const frames = parseGfxinfo(
      await adb('shell', 'dumpsys', 'gfxinfo', PACKAGE),
    );
    const pssAt = (ms) =>
      memory.find((sample) => sample.t >= started + ms)?.kb ?? null;
    scroll = {
      seconds,
      frames,
      cpu: late
        ? invalidCpu('the scroll window ended before the 2nd sample')
        : cpuUsage(before, after, clockTicks),
      pssBeforeScrollKb: pssBeforeScroll,
      pssAfter1MinKb: pssAt(60_000),
      pssAfter5MinKb: pssAt(300_000),
      pssEndKb: memory.at(-1)?.kb ?? null,
    };
    app = JSON.parse(await waitFor('RESULT', 60_000));
  } catch (error) {
    app = { error: String(error) };
  } finally {
    sampling = false;
    await sampler;
    logcat.kill();
  }

  return {
    library,
    fixture,
    source: REMOTE ? 'remote' : 'local',
    zoom: ZOOM ?? 1,
    runId,
    app,
    scroll,
    memory: {
      peakPssMb: peakPssMb(memory),
      finalPssMb: memory.length ? round(memory.at(-1).kb / 1024) : null,
      samples: memory.length,
    },
  };
}

async function totalPssKb() {
  const out = await adb('shell', 'dumpsys', 'meminfo', PACKAGE);
  const match = out.match(/TOTAL PSS:\s+(\d+)/) ?? out.match(/TOTAL\s+(\d+)/);
  return match ? Number(match[1]) : null;
}

/** Null when the device did not answer: an invalid sample, not a failed run. */
async function cpuSnapshot() {
  const out = await adb('shell', cpuSnapshotCommand(PACKAGE)).catch(() => null);
  return out && parseCpuSnapshot(out);
}

async function swipeUntil(end, { width, height }) {
  const low = Math.round(height * 0.8);
  const high = Math.round(height * 0.3);
  let down = true;
  let count = 0;
  while (Date.now() < end) {
    // Mostly forward flings with an occasional reversal, like reading.
    const [from, to] = down ? [low, high] : [high, low];
    // Consecutive flings in alternate columns: an injected swipe whose moves
    // arrive too late is a tap, and two taps at one spot are a double tap,
    // which zooms the viewer for the rest of the window.
    const x = Math.round(width * (count % 2 === 0 ? 0.33 : 0.67));
    await adb(
      'shell',
      'input',
      'swipe',
      String(x),
      String(from),
      String(x),
      String(to),
      '120',
    );
    count++;
    down = REVERSE_EVERY === 0 || count % REVERSE_EVERY !== 0;
  }
}

function parseGfxinfo(out) {
  const number = (pattern) => {
    const match = out.match(pattern);
    return match ? Number(match[1]) : null;
  };
  return {
    totalFrames: number(/Total frames rendered:\s+(\d+)/),
    jankyFrames: number(/Janky frames:\s+(\d+)/),
    jankyPercent: number(/Janky frames:\s+\d+ \(([\d.]+)%\)/),
    p50Ms: number(/50th percentile:\s+(\d+)ms/),
    p90Ms: number(/90th percentile:\s+(\d+)ms/),
    p99Ms: number(/99th percentile:\s+(\d+)ms/),
  };
}

function parseArgs(argv) {
  const result = {};
  for (let index = 0; index < argv.length; index++) {
    const name = argv[index].replace(/^--/, '');
    const next = argv[index + 1];
    // A name without a value is a switch.
    if (next == null || next.startsWith('--')) result[name] = true;
    else result[name] = argv[++index];
  }
  return result;
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
