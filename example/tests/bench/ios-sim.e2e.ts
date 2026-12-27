// One iOS simulator benchmark run, driven by benchmarks/run-ios-sim.sh (not
// a test: it skips unless BENCH_FIXTURE is set). Starts the run through the
// example's bench link, swipes during its 30 s scroll window, and records
// the app's footprint and the run's result line in
// .e2e/bench/<fixture>-<library>.json for the script's table.

import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from '../support/fixtures';
import { appPid } from '../support/host';
import { hold, relaunch } from '../support/viewer';

const fixture = process.env.BENCH_FIXTURE ?? '';
const library = process.env.BENCH_LIBRARY ?? 'better';
const source = process.env.BENCH_SOURCE ?? 'local';

test(
  'ios-sim benchmark run',
  {
    platforms: ['ios'],
    tags: ['bench'],
    skip: fixture === '' ? 'run through benchmarks/run-ios-sim.sh' : false,
    timeout: 600_000,
  },
  async ({ device, screen }) => {
    await relaunch(device);
    const pid = appPid(device);
    if (pid == null) throw new Error('the app is not running');
    const udid = device.unstable_raw.deviceId;
    const start = execFileSync('date', ['+%Y-%m-%d %H:%M:%S'], {
      encoding: 'utf8',
    }).trim();
    await device.openLink(
      `betterpdfexample://bench?library=${library}&fixture=${fixture}&run=1&scrollSeconds=30&source=${source}`,
    );
    // A simulator asks before an app opens a link.
    const confirm = screen.getByRole('button', 'Open');
    if ((await confirm.count()) > 0) await confirm.tap();
    await expect(screen.getByText(/^Running/)).toBeVisible({
      timeout: 120_000,
    });
    // Load, idle, jumps and zoom take ~9 s before the scroll window opens.
    await hold(12_000);
    for (let swipe = 0; swipe < 24; swipe++) {
      await screen.swipe({
        from: { x: '50%', y: '80%' },
        to: { x: '50%', y: '30%' },
        duration: 120,
      });
    }
    await expect(screen.getByText('Done')).toBeVisible({ timeout: 120_000 });
    const footprint = execFileSync('footprint', ['-p', String(pid)], {
      encoding: 'utf8',
    });
    // "phys_footprint_peak: 283 MB": the number, as the table's header has the unit.
    const megabytes = (key: string) =>
      new RegExp(`${key}:?\\s+([\\d.]+) MB`).exec(footprint)?.[1] ?? '–';
    const log = execFileSync(
      'xcrun',
      [
        'simctl',
        'spawn',
        udid,
        'log',
        'show',
        '--style',
        'compact',
        '--start',
        start,
        '--predicate',
        'eventMessage CONTAINS "BETTERPDF_BENCH_RESULT"',
      ],
      { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 },
    );
    // The unified log cuts a message at about 1 KB, and the better library's
    // result (with its native stats) is longer, so it is not whole JSON: read
    // the fields the table needs, which come first (BenchResult).
    const line = log.match(/\{"library".*$/gm)?.pop();
    if (line === undefined) throw new Error('no result line in the log');
    // A failed run logs a result too; its numbers are placeholders.
    const failure = /"error":"((?:[^"\\]|\\.)*)/.exec(line)?.[1];
    if (failure !== undefined) {
      throw new Error(`the benchmark failed in the app: ${failure}`);
    }
    const field = (name: string) => {
      const value = new RegExp(`"${name}":(-?\\d+(?:\\.\\d+)?)`).exec(
        line,
      )?.[1];
      if (value === undefined) throw new Error(`no ${name} in: ${line}`);
      return Number(value);
    };
    const directory = join(process.cwd(), '.e2e', 'bench');
    mkdirSync(directory, { recursive: true });
    writeFileSync(
      join(directory, `${fixture}-${library}.json`),
      `${JSON.stringify({
        fixture,
        library,
        source,
        timeToLoadMs: field('timeToLoadMs'),
        jsCallbacksDuringScroll: field('jsCallbacksDuringScroll'),
        peakFootprint: megabytes('phys_footprint_peak'),
        footprintAfterRun: megabytes('phys_footprint'),
      })}\n`,
    );
  },
);
