#!/usr/bin/env node
// Several mounted viewers vs one. See docs/benchmarks.md ("Several viewers").
//
//   node benchmarks/run-android-multi.mjs [--runs 3] [--fixture medium] [--configs tabs:1,tabs:3,pager:3,inset:3,stack:3]
//   node benchmarks/run-android-multi.mjs --apks before.apk,after.apk   # reinstall and interleave two builds
//
// Prerequisites as for run-android.mjs: a release build of the example app on
// one device (or ANDROID_SERIAL set), the fixture server and `adb reverse`.
//
// Each run cold-starts the app with a `multi` deep link (example/bench/MultiViewerScreen.tsx),
// samples total PSS every 500 ms and reads the app's result from logcat.

import { execFile, spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { median, round } from './android-metrics.mjs';

const run = promisify(execFile);
const PACKAGE = 'software.gmi.betterpdf.example';
const PREFIX = 'BETTERPDF_BENCH';
const RESULTS_DIR = join(dirname(fileURLToPath(import.meta.url)), 'results');
const CONTAINERS = ['tabs', 'pager', 'inset', 'stack'];
const FIXTURES = ['small', 'medium', 'large', 'extreme'];

const args = parseArgs(process.argv.slice(2));
const RUNS = Number(args.runs ?? 3);
const FIXTURE = args.fixture ?? 'medium';
const CONFIGS = (args.configs ?? 'tabs:1,tabs:3,pager:3,inset:3,stack:3')
  .split(',')
  .map((value) => {
    const [container, viewers] = value.split(':');
    return { container, viewers: Number(viewers) };
  });
const APKS = args.apks ? args.apks.split(',') : [null];

// The app ignores a link it cannot parse: each run would end in a timeout.
const isCount = (value) => Number.isSafeInteger(value) && value > 0;
if (!isCount(RUNS)) fail(`--runs must be a positive integer: ${args.runs}`);
if (!FIXTURES.includes(FIXTURE))
  fail(`--fixture must be one of ${FIXTURES.join(', ')}: ${FIXTURE}`);
for (const { container, viewers } of CONFIGS)
  if (!CONTAINERS.includes(container) || !isCount(viewers))
    fail(
      `--configs takes <${CONTAINERS.join('|')}>:<viewers>, comma-separated: ${args.configs}`,
    );

const adb = async (...command) =>
  (await run('adb', command, { maxBuffer: 64 * 1024 * 1024 })).stdout;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function main() {
  const device = {
    model: (await adb('shell', 'getprop', 'ro.product.model')).trim(),
    sdk: (await adb('shell', 'getprop', 'ro.build.version.sdk')).trim(),
    serial: process.env.ANDROID_SERIAL ?? null,
  };
  console.log(`Device: ${JSON.stringify(device)}`);
  const results = [];
  for (let index = 0; index < RUNS; index++) {
    // Alternate the order so drift (thermal, other load) hits every build alike.
    for (const apk of index % 2 === 0 ? APKS : [...APKS].reverse()) {
      if (apk != null) {
        await adb('install', '-r', apk);
        // The system relaunches the app's last task, with its old link.
        await sleep(8000);
        await adb('shell', 'am', 'force-stop', PACKAGE);
        await adb('shell', 'input', 'keyevent', 'HOME');
      }
      const build = apk == null ? 'installed' : basename(apk, '.apk');
      for (const config of index % 2 === 0 ? CONFIGS : [...CONFIGS].reverse()) {
        process.stdout.write(
          `${build} ${config.container}×${config.viewers} #${index + 1} … `,
        );
        const result = await runOnce({ ...config, build, runId: index + 1 });
        results.push(result);
        console.log(
          result.app?.error ??
            `first page ${result.app.firstPageMs} ms, switch ${result.app.switchFirstPageMs} ms (${result.app.switchBlankPages} blank), steady ${result.memory.steadyPssMb} MB, peak ${result.memory.peakPssMb} MB`,
        );
      }
    }
  }
  mkdirSync(RESULTS_DIR, { recursive: true });
  const file = join(
    RESULTS_DIR,
    `android-multi-${new Date().toISOString().replace(/[:.]/g, '-')}.json`,
  );
  writeFileSync(file, JSON.stringify({ device, runs: RUNS, results }, null, 2));
  console.log(`\nRaw results: ${file}\n`);
  console.log(summarize(results));
}

async function runOnce({ container, viewers, build, runId }) {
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
  let buffer = '';
  logcat.stdout.on('data', (chunk) => {
    buffer += chunk;
    let newline;
    while ((newline = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, newline).trim();
      buffer = buffer.slice(newline + 1);
      const match = line.match(new RegExp(`${PREFIX}_(\\w+)\\s?(.*)`));
      if (match) markers.set(match[1], { t: Date.now(), value: match[2] });
    }
  });
  const waitFor = async (marker, timeoutMs) => {
    const end = Date.now() + timeoutMs;
    while (!markers.has(marker)) {
      if (Date.now() > end) throw new Error(`timeout waiting for ${marker}`);
      await sleep(100);
    }
    return markers.get(marker);
  };

  await adb(
    'shell',
    'am',
    'start',
    '-W',
    '-a',
    'android.intent.action.VIEW',
    '-d',
    `'betterpdfexample://multi?viewers=${viewers}&container=${container}&fixture=${FIXTURE}&run=${runId}'`,
    PACKAGE,
  );

  const memory = [];
  let sampling = true;
  const sampler = (async () => {
    while (sampling) {
      const kb = await totalPssKb().catch(() => null);
      if (kb != null) memory.push({ t: Date.now(), kb });
      await sleep(500);
    }
  })();

  let app;
  let steady = [];
  try {
    const result = await waitFor('RESULT', 180_000);
    app = JSON.parse(result.value);
    const start = markers.get('STEADY_START')?.t;
    const end = markers.get('STEADY_END')?.t;
    if (start != null && end != null)
      steady = memory
        .filter((s) => s.t >= start && s.t <= end)
        .map((s) => s.kb);
  } catch (error) {
    app = { error: String(error) };
  } finally {
    sampling = false;
    await sampler;
    logcat.kill();
  }
  return {
    build,
    container,
    viewers,
    fixture: FIXTURE,
    runId,
    app,
    memory: {
      peakPssMb: memory.length
        ? round(Math.max(...memory.map((s) => s.kb)) / 1024)
        : null,
      steadyPssMb: steady.length ? round(median(steady) / 1024) : null,
      samples: memory.length,
    },
  };
}

async function totalPssKb() {
  const out = await adb('shell', 'dumpsys', 'meminfo', PACKAGE);
  const match = out.match(/TOTAL PSS:\s+(\d+)/) ?? out.match(/TOTAL\s+(\d+)/);
  return match ? Number(match[1]) : null;
}

function summarize(results) {
  const groups = new Map();
  for (const result of results) {
    const key = `${result.build}|${result.container}|${result.viewers}`;
    groups.set(key, [...(groups.get(key) ?? []), result]);
  }
  const cell = (values) => {
    const sorted = values
      .filter((v) => v != null && Number.isFinite(v))
      .sort((a, b) => a - b);
    if (!sorted.length) return '–';
    return `${round(median(sorted))} (${round(sorted[0])}–${round(sorted.at(-1))})`;
  };
  const rows = [
    '| Build | Container | Viewers | Steady PSS (MB) | Peak PSS (MB) | Cache, all viewers (MB) | Cache, viewers not shown (MB) | First page (ms) | Switch back (ms) | Blank on return | Failures |',
    '| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |',
  ];
  for (const [key, group] of groups) {
    const [build, container, viewers] = key.split('|');
    const ok = group.filter((r) => !r.app.error);
    rows.push(
      `| ${build} | ${container} | ${viewers} | ${cell(ok.map((r) => r.memory.steadyPssMb))} | ${cell(group.map((r) => r.memory.peakPssMb))} | ${cell(ok.map((r) => cacheMb(r.app.stats)))} | ${cell(
        ok.map((r) =>
          r.container === 'stack' ? null : cacheMb(r.app.stats.slice(1)),
        ),
      )} | ${cell(
        ok.map((r) => r.app.firstPageMs),
      )} | ${cell(ok.map((r) => r.app.switchFirstPageMs))} | ${cell(ok.map((r) => r.app.switchBlankPages))} | ${group.length - ok.length} |`,
    );
  }
  rows.push('', 'Median (min–max) over runs.');
  return rows.join('\n');
}

/** Bytes the viewers' page caches hold at the end of the steady window. */
const cacheMb = (stats) =>
  stats.reduce((sum, s) => sum + (s?.cacheBytes ?? 0), 0) / 1024 / 1024;

function fail(message) {
  console.error(message);
  process.exit(1);
}

function parseArgs(argv) {
  const result = {};
  for (let index = 0; index < argv.length; index += 2) {
    if (argv[index + 1] == null) fail(`${argv[index]} needs a value`);
    result[argv[index].replace(/^--/, '')] = argv[index + 1];
  }
  return result;
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
