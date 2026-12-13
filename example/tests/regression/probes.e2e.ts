// Probes: measurements, not regression checks. Each records its numbers in
// .e2e/probes/<name>.json and the run log; the assertions only check that
// the measurement happened (and, for the render burst, the documented call
// order). Not part of the default run: `bun run e2e:probe`. The memory and
// thread samplers in benchmarks/ attach to the app's pid while one runs.

import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Device } from '@e2e-dev/mobile';
import type { Screen } from 'e2e';
import { describe, expect, test } from '../support/fixtures';
import { appPid } from '../support/host';
import {
  button,
  eventText,
  expectEvent,
  expectPage,
  openFromList,
  openTab,
  readStats,
  tapInView,
} from '../support/viewer';

function record(name: string, platform: string, values: unknown) {
  const directory = join(process.cwd(), '.e2e', 'probes');
  mkdirSync(directory, { recursive: true });
  const file = join(directory, `${name}-${platform}.json`);
  writeFileSync(file, `${JSON.stringify(values, null, 2)}\n`);
  console.log(`probe ${name} (${platform}): ${JSON.stringify(values)}`);
}

async function docsTiming(
  device: Device,
  screen: Screen,
  target: string,
  timeout: number,
) {
  await tapInView(device, screen, target);
  const reads = screen.getByText(/^reads: /);
  await expect(reads).toBeVisible({ timeout });
  return {
    status: (await screen.getByTestId('doc-status').textContent())?.trim(),
    reads: (await reads.textContent())?.trim(),
  };
}

describe('probes', { tags: ['probe'], timeout: 1_800_000 }, () => {
  test('PdfDocument open and read times (metadata, medium, extreme)', async ({
    app,
    device,
    screen,
  }) => {
    await app.open();
    await openTab(screen, 'Docs');
    // Warm-up: the first open copies each fixture onto the device.
    for (const [target, timeout] of [
      ['metadata', 15_000],
      ['medium', 120_000],
      ['extreme', 600_000],
    ] as const) {
      await docsTiming(device, screen, target, timeout);
    }
    const runs = [];
    for (let run = 0; run < 3; run++) {
      const metadata = await docsTiming(device, screen, 'metadata', 15_000);
      const medium = await docsTiming(device, screen, 'medium', 30_000);
      await tapInView(device, screen, 'Thumbnails');
      const thumbnails = screen.getByText(/^thumbnails: 12 in \d+ ms$/);
      // Below the cover on a phone.
      await screen.scrollUntilVisible(thumbnails, { timeout: 30_000 });
      // Read now: opening the next document clears the line.
      const thumbnailTime = (await thumbnails.textContent())?.trim();
      const extreme = await docsTiming(device, screen, 'extreme', 60_000);
      await tapInView(device, screen, 'Thumbnails');
      const scans = screen.getByText(/^thumbnails: 12 in \d+ ms$/);
      await screen.scrollUntilVisible(scans, { timeout: 60_000 });
      runs.push({
        metadata,
        medium,
        thumbnails: thumbnailTime,
        extreme,
        extremeThumbnails: (await scans.textContent())?.trim(),
      });
    }
    record('document-timing', device.unstable_raw.platform, runs);
  });

  test('outline of 1,000 entries, read twice (the second from the cache)', async ({
    app,
    device,
    screen,
  }) => {
    await app.open();
    await openFromList(screen, 'fixture-outline-large');
    await expectPage(screen, 1, 1000, 60_000);
    const reads = [];
    for (let run = 0; run < 2; run++) {
      await button(screen, 'TOC').tap();
      await expect(screen.getByText('Contents (1000)')).toBeVisible({
        timeout: 10_000,
      });
      await screen.getByText('Close').tap();
      await expectEvent(screen, /^outline: \d+ top-level in \d+ ms$/);
      reads.push(await eventText(screen));
    }
    record('outline-timing', device.unstable_raw.platform, reads);
  });

  test('200 renderPage calls at once resolve in call order', async ({
    app,
    device,
    screen,
  }) => {
    // As an <Image> list makes them (#24), with getPageSizes right after
    // the first. Android: run benchmarks/sample-android-threads.sh beside it.
    await app.open();
    console.log(`probe render-burst: app pid ${appPid(device)}`);
    await openFromList(screen, 'fixture-large');
    await expectPage(screen, 1, 500, 180_000);
    await button(screen, 'Image').longPress();
    await expectEvent(screen, 'burst 200: rendering', 5_000);
    await expectEvent(screen, /^burst 200: (in call|out of) order /, 300_000);
    const result = await eventText(screen);
    record('render-burst', device.unstable_raw.platform, result);
    expect(result).toMatch(/^burst 200: in call order /);
  });

  test('memory while ~200 distinct pages of a 1000-page scan render', async ({
    app,
    device,
    screen,
  }) => {
    // Run benchmarks/sample-android-memory.sh against the pid it logs to
    // separate the bounded bitmap cache from renderer-internal memory.
    await app.open();
    console.log(`probe memory-growth: app pid ${appPid(device)}`);
    await openFromList(screen, 'fixture-extreme');
    await expectPage(screen, 1, 1000, 180_000);
    for (let jump = 1; jump <= 20; jump++) {
      await button(screen, '+10').tap();
      await expectPage(screen, 1 + jump * 10, 1000, 15_000);
    }
    record(
      'memory-growth',
      device.unstable_raw.platform,
      await readStats(screen),
    );
  });
});
