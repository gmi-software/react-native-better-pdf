// Stress: the largest documents opened and closed again and again, rapid
// gestures, and documents closed while their work is in flight (the
// "Already closed" crash class reported against react-native-pdf: #830,
// #882, #976, #959, #989, #987, #1041), PdfDocument included. All in one app process, navigating
// through the list: the process id at the end proves nothing crashed and
// restarted. Slow (extreme.pdf is 414 MB), so not part of the default run:
// `bun run e2e:stress`.

import { describe, expect, test } from '../support/fixtures';
import { appPid, replaceText } from '../support/host';
import {
  backToList,
  button,
  expectDrawn,
  expectPage,
  fling,
  openFromList,
  openTab,
  tapInView,
} from '../support/viewer';

const BIG_LOAD = 180_000;

describe('stress', { tags: ['stress'], timeout: 1_800_000 }, () => {
  test('the largest documents opened and closed 10 times release their resources', async ({
    app,
    device,
    screen,
  }) => {
    await app.open();
    const pid = appPid(device);
    expect(pid).not.toBeNull();
    for (let round = 0; round < 10; round++) {
      await openFromList(screen, 'fixture-extreme');
      await expectPage(screen, 1, 1000, BIG_LOAD);
      await fling(screen, 'up', 100);
      await button(screen, '+10').tap();
      await backToList(screen);
      await openFromList(screen, 'fixture-large');
      await expectPage(screen, 1, 500, BIG_LOAD);
      await button(screen, 'Last').tap();
      await expectPage(screen, 500, 500);
      await backToList(screen);
    }
    expect(appPid(device)).toBe(pid);
  });

  test('rapid flings, direction changes, jumps and zooms on a 1000-page scan', async ({
    app,
    device,
    screen,
  }) => {
    await app.open();
    const pid = appPid(device);
    await openFromList(screen, 'fixture-extreme');
    await expectPage(screen, 1, 1000, BIG_LOAD);
    for (let round = 0; round < 15; round++) {
      await fling(screen, 'up', 80);
      await fling(screen, 'up', 80);
      await fling(screen, 'down', 80);
      await button(screen, '+10').tap();
      await button(screen, '2.5×').tap();
      await button(screen, '−10').tap();
      await button(screen, '1×').tap();
    }
    await button(screen, 'Last').tap();
    await expectPage(screen, 1000, 1000, 15_000);
    await button(screen, 'First').tap();
    await expectPage(screen, 1, 1000, 15_000);
    await expectDrawn(app, screen, 'after-rapid');
    expect(appPid(device)).toBe(pid);
  });

  test('closing documents while renders, searches, images, downloads and outlines run', async ({
    app,
    device,
    screen,
  }) => {
    await app.open();
    const pid = appPid(device);
    for (let round = 0; round < 5; round++) {
      // Renders in flight.
      await openFromList(screen, 'fixture-extreme');
      await expectPage(screen, 1, 1000, BIG_LOAD);
      await fling(screen, 'up', 80);
      await fling(screen, 'up', 80);
      await backToList(screen);
      // A search in flight.
      await openFromList(screen, 'fixture-large');
      await expectPage(screen, 1, 500, BIG_LOAD);
      await button(screen, 'Find').tap();
      await replaceText(device, screen.getByTestId('search-input'), 'lorem');
      await backToList(screen);
      // A page image in flight.
      await openFromList(screen, 'fixture-medium');
      await expectPage(screen, 1, 100, 60_000);
      await button(screen, 'Image').tap();
      await backToList(screen);
      // A download in flight.
      await openFromList(screen, 'remote-slow');
      await backToList(screen);
      // The outline of 1,000 entries being read.
      await openFromList(screen, 'fixture-outline-large');
      await expectPage(screen, 1, 1000, 60_000);
      await button(screen, 'TOC').tap();
      await backToList(screen);
      // A form fill and an export in flight.
      await openFromList(screen, 'fixture-forms');
      await expectPage(screen, 1, 2, 30_000);
      await button(screen, 'Fill').tap();
      await button(screen, 'Export').tap();
      await backToList(screen);
    }
    // PdfDocument (no view): closed while it renders page images.
    await openTab(screen, 'Docs');
    for (let round = 0; round < 3; round++) {
      await tapInView(device, screen, 'extreme');
      await expect(screen.getByTestId('doc-status')).toHaveText(
        /^opened in \d+ ms$/,
        { timeout: 120_000 },
      );
      await tapInView(device, screen, 'Thumbnails');
      await tapInView(device, screen, 'Close');
      const closed = screen.getByText(
        'after close: closed: The document is closed',
      );
      await screen.scrollUntilVisible(closed, { timeout: 30_000 });
    }
    // Still working after it all.
    await openTab(screen, 'Viewer');
    await openFromList(screen, 'bundled');
    await expectPage(screen, 1, 3, 60_000);
    expect(appPid(device)).toBe(pid);
  });
});
