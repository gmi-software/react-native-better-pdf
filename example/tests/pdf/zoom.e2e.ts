// Zoom from code (zoomTo), from gestures (double tap, pinch), its limits,
// and that zoomed pages are still drawn. onScaleChange fires once per
// settled zoom: the example counts the events ("scale: 2.50 (#1)").

import type { Screen } from 'e2e';
import { afterEach, describe, expect, test } from '../support/fixtures';
import { doubleTapAt, pinch } from '../support/host';
import {
  button,
  expectDrawn,
  expectEvent,
  fling,
  hold,
  readStats,
  setLayout,
  tapCount,
  turnPage,
  expectPage,
  lastEvent,
  LOAD_TIMEOUT,
  openEntry,
  readViewport,
  viewerPoint,
} from '../support/viewer';

async function expectScale(screen: Screen, scale: number) {
  await expect
    .poll(async () => (await readViewport(screen))?.scale, { timeout: 10_000 })
    .toBe(scale);
}

test('zoomTo zooms, reports one scale event, and resets to 1×', async ({
  app,
  device,
  screen,
}) => {
  await openEntry({ app, device, screen }, 'fixture-medium');
  await expectPage(screen, 1, 100, LOAD_TIMEOUT);
  await button(screen, '2.5×').tap();
  await expectScale(screen, 2.5);
  await expect(lastEvent(screen)).toHaveText('scale: 2.50 (#1)');
  await expectDrawn(app, screen, 'zoomed-2.5');
  await button(screen, '1×').tap();
  await expectScale(screen, 1);
  await expect(lastEvent(screen)).toHaveText('scale: 1.00 (#2)');
  await expectDrawn(app, screen, 'reset');
});

test('onPageChange keeps reporting the visible page after zoomTo', async ({
  app,
  device,
  screen,
}) => {
  // iOS: after zoomTo(2.5) at the top of page 1, onPageChange reports page
  // 21 while onViewportChange (and the screen) stay on page 1, and "+10"
  // then goes to page 31. Reproduced 7/7 on an iOS 26.5 simulator; Android
  // reports page 1.
  test.fail(
    device.unstable_raw.platform === 'ios',
    'iOS onPageChange reports a wrong page after zoomTo (E2E_TEST_MATRIX.md, known issues)',
  );
  await openEntry({ app, device, screen }, 'fixture-medium');
  await expectPage(screen, 1, 100, LOAD_TIMEOUT);
  await button(screen, '2.5×').tap();
  await expectScale(screen, 2.5);
  await expect.poll(async () => (await readViewport(screen))?.page).toBe(1);
  await expectPage(screen, 1, 100, 5_000);
  // Navigation while zoomed keeps the zoom.
  await button(screen, '+10').tap();
  await expectPage(screen, 11, 100);
  await expectScale(screen, 2.5);
  await expectDrawn(app, screen, 'zoomed-page-11');
});

test('zoom and page requested together, zoom first, both land', async ({
  app,
  device,
  screen,
}) => {
  await openEntry({ app, device, screen }, 'fixture-medium');
  await expectPage(screen, 1, 100, LOAD_TIMEOUT);
  // Long press on "+10": zoomTo(2.5) and goToPage(+10), both animated.
  await button(screen, '+10').longPress();
  await expectPage(screen, 11, 100);
  await expectScale(screen, 2.5);
  await expectEvent(screen, 'scale: 2.50 (#1)');
});

test('page and zoom requested together, page first, both land', async ({
  app,
  device,
  screen,
}) => {
  // iOS: the viewport lands (p 11 at 2.5×) but onPageChange reports page
  // 31, the zoomTo defect above (seen 1/1 on an iOS 26.5 simulator).
  test.fail(
    device.unstable_raw.platform === 'ios',
    'iOS onPageChange reports a wrong page after zoomTo (E2E_TEST_MATRIX.md, known issues)',
  );
  await openEntry({ app, device, screen }, 'fixture-medium');
  await expectPage(screen, 1, 100, LOAD_TIMEOUT);
  // Long press on "2.5×": goToPage(+10), then zoomTo(2.5).
  await button(screen, '2.5×').longPress();
  await expect
    .poll(async () => (await readViewport(screen))?.page, { timeout: 10_000 })
    .toBe(11);
  await expectScale(screen, 2.5);
  await expectEvent(screen, 'scale: 2.50 (#1)');
  await expectPage(screen, 11, 100);
});

test('a double tap zooms in and a second one zooms back out', async ({
  app,
  device,
  screen,
}) => {
  await openEntry({ app, device, screen }, 'fixture-medium');
  await expectPage(screen, 1, 100, LOAD_TIMEOUT);
  // Unzoomed, a tap at 85% of the A4 page's width reports x ≈ 505 pt.
  await screen.tapAt(await viewerPoint(screen, 0.85, 0.55));
  await expectEvent(screen, /^tap: page 1 at 50\d, \d+ pt$/);
  const center = await viewerPoint(screen, 0.5, 0.5);
  await doubleTapAt(device, screen, center);
  // Android zooms to 2×; PDFKit picks its own step (measured 1.70).
  await expectEvent(
    screen,
    device.unstable_raw.platform === 'android'
      ? 'scale: 2.00 (#1)'
      : /^scale: (1\.[5-9]|[2-9]\.)\d* \(#1\)$/,
  );
  // Neither of its taps was a page tap: still the one from above.
  await expect(tapCount(screen)).toHaveText('taps: 1');
  await expectDrawn(app, screen, 'double-tapped');
  // Zoomed, the same screen point is another page point.
  await screen.tapAt(await viewerPoint(screen, 0.85, 0.55));
  await expectEvent(screen, /^tap: page 1 at /);
  await expect(lastEvent(screen)).not.toHaveText(/^tap: page 1 at 50\d, /);
  await doubleTapAt(device, screen, center);
  await expectScale(screen, 1);
});

test('enableDoubleTapZoom={false}: both taps are page taps and nothing zooms', async ({
  app,
  device,
  screen,
}) => {
  await openEntry({ app, device, screen }, 'fixture-medium');
  await expectPage(screen, 1, 100, LOAD_TIMEOUT);
  // At 85% of an unzoomed A4 page's width a tap reports x ≈ 505 pt.
  await screen.tapAt(await viewerPoint(screen, 0.85, 0.55));
  await expectEvent(screen, /^tap: page 1 at 50\d, \d+ pt$/);
  await expect(tapCount(screen)).toHaveText('taps: 1');
  await button(screen, '2×tap on').tap();
  await expect(button(screen, '2×tap off')).toBeVisible();
  // Text selection off too: on iOS a double tap on text selects a word.
  await button(screen, 'Sel on').tap();
  await expect(button(screen, 'Sel off')).toBeVisible();
  await doubleTapAt(device, screen, await viewerPoint(screen, 0.5, 0.55));
  await expectEvent(screen, /^tap: page 1 at 29\d, \d+ pt$/);
  await expect(tapCount(screen)).toHaveText('taps: 3');
  // Long enough for the zoom animation a double tap would start.
  await hold(2_000);
  expect((await readViewport(screen))?.scale).toBe(1);
  await screen.tapAt(await viewerPoint(screen, 0.85, 0.55));
  await expectEvent(screen, /^tap: page 1 at 50\d, \d+ pt$/);
});

test('with minScale below 1, a double tap at 1× zooms in', async ({
  app,
  device,
  screen,
}) => {
  await openEntry({ app, device, screen }, 'medium-min-scale');
  await expectPage(screen, 1, 100, LOAD_TIMEOUT);
  await expectScale(screen, 1);
  await doubleTapAt(device, screen, await viewerPoint(screen, 0.5, 0.55));
  await expect
    .poll(async () => (await readViewport(screen))?.scale ?? 0, {
      timeout: 10_000,
    })
    .toBeGreaterThan(1.5);
  // Measured from the fitted page, not from minScale: Android's step is 2×.
  if (device.unstable_raw.platform === 'android') {
    await expectEvent(screen, 'scale: 2.00 (#1)');
  }
});

test('onScaleChange: one event per settled change, none for scrolls, repeats or rotation', async ({
  app,
  device,
  screen,
}) => {
  await openEntry({ app, device, screen }, 'fixture-medium');
  await expectPage(screen, 1, 100, LOAD_TIMEOUT);
  await expect(lastEvent(screen)).not.toHaveText(/^scale: /);
  // Animated zoomTo: exactly one event, after the animation.
  await button(screen, '2.5×').tap();
  await expectEvent(screen, 'scale: 2.50 (#1)');
  await hold(1_500);
  await expectEvent(screen, 'scale: 2.50 (#1)');
  // Scrolling while zoomed is not a zoom change.
  await fling(screen, 'up', 400);
  await hold(2_000);
  await expectEvent(screen, 'scale: 2.50 (#1)');
  // The same value again: no event.
  await button(screen, '2.5×').tap();
  await hold(1_500);
  await expectEvent(screen, 'scale: 2.50 (#1)');
  await button(screen, '1×').tap();
  await expectEvent(screen, 'scale: 1.00 (#2)');
  // A double tap zooms by the platform's own step (PDFKit measured 1.70,
  // Android 2×): one event once it settles.
  await doubleTapAt(device, screen, await viewerPoint(screen, 0.5, 0.55));
  await expectEvent(screen, /^scale: (1\.[1-9]|[2-9]\.)\d* \(#3\)$/);
  await hold(1_500);
  await expectEvent(screen, /^scale: .* \(#3\)$/);
});

describe('onScaleChange across pages of different sizes', () => {
  afterEach(async ({ device }) => {
    await device.setOrientation('portrait');
  });

  test('paging and rotating send nothing; zoomTo is relative to the page shown', async ({
    app,
    device,
    screen,
  }) => {
    await openEntry({ app, device, screen }, 'fixture-mixed-sizes');
    await expectPage(screen, 1, 5, LOAD_TIMEOUT);
    await setLayout(screen, 'Paged');
    // PDFKit's page view controller fits each page on its own: not a change.
    await turnPage(screen, 'up', 2, 5);
    await turnPage(screen, 'up', 3, 5);
    await turnPage(screen, 'up', 4, 5);
    await hold(1_500);
    await expect(lastEvent(screen)).not.toHaveText(/^scale: /);
    await device.setOrientation('landscape-left');
    await hold(1_500);
    await device.setOrientation('portrait');
    await hold(1_500);
    await expectPage(screen, 4, 5);
    await expect(lastEvent(screen)).not.toHaveText(/^scale: /);
    await button(screen, 'Last').tap();
    await expectPage(screen, 5, 5);
    await button(screen, '2.5×').tap();
    await expectEvent(screen, 'scale: 2.50 (#1)');
    // Rotating keeps that page's relative zoom and sends nothing.
    await device.setOrientation('landscape-left');
    await hold(1_500);
    await device.setOrientation('portrait');
    await hold(1_500);
    await expectEvent(screen, 'scale: 2.50 (#1)');
    await button(screen, '1×').tap();
    await expectEvent(screen, 'scale: 1.00 (#2)');
  });
});

test(
  'zoom tiles: plain taps on a zoomed page render nothing, a pan renders (Android)',
  // iOS has no render counter: getStats() reports n/a for it.
  { platforms: ['android'] },
  async ({ app, device, screen }) => {
    await openEntry({ app, device, screen }, 'fixture-medium');
    await expectPage(screen, 1, 100, LOAD_TIMEOUT);
    await button(screen, '2.5×').tap();
    await expectEvent(screen, 'scale: 2.50 (#1)');
    // The tile and the look-ahead pages finish.
    await hold(3_000);
    const before = rendered(await readStats(screen));
    // Spaced beyond the double-tap window.
    for (const [fx, fy] of [
      [0.5, 0.6],
      [0.4, 0.65],
      [0.6, 0.55],
    ] as const) {
      await screen.tapAt(await viewerPoint(screen, fx, fy));
      await hold(1_000);
    }
    await hold(2_000);
    expect(rendered(await readStats(screen))).toBe(before);
    // A pan changes the viewport: its tile renders.
    await screen.swipe({
      from: await viewerPoint(screen, 0.5, 0.7),
      to: await viewerPoint(screen, 0.5, 0.45),
      duration: 400,
    });
    await hold(3_000);
    expect(rendered(await readStats(screen))).toBeGreaterThan(before);
  },
);

/** "rendered 12" from the Stats text. */
function rendered(stats: string): number {
  const match = /rendered (\d+)/.exec(stats);
  if (match == null) throw new Error(`no render count in: ${stats}`);
  return Number(match[1]);
}

test(
  'pinch zooms between minScale and maxScale',
  { platforms: ['ios'] },
  async ({ app, device, screen }) => {
    await openEntry({ app, device, screen }, 'fixture-medium');
    await expectPage(screen, 1, 100, LOAD_TIMEOUT);
    const center = await viewerPoint(screen, 0.5, 0.5);
    await pinch(device, 2, center);
    await expect
      .poll(async () => (await readViewport(screen))?.scale ?? 0, {
        timeout: 10_000,
      })
      .toBeGreaterThan(1.3);
    await expectDrawn(app, screen, 'pinched-in');
    // Past maxScale (default 4): clamped.
    for (let i = 0; i < 3; i++) await pinch(device, 3, center);
    await expect
      .poll(async () => (await readViewport(screen))?.scale ?? 0, {
        timeout: 10_000,
      })
      .toBeGreaterThan(3);
    expect((await readViewport(screen))?.scale).toBeLessThanOrEqual(4);
    // Below minScale (default 1): back at 1×, not smaller.
    for (let i = 0; i < 3; i++) await pinch(device, 0.3, center);
    await expectScale(screen, 1);
  },
);

test(
  'minScale below 1 lets a pinch zoom out past fit',
  { platforms: ['ios'] },
  async ({ app, device, screen }) => {
    await openEntry({ app, device, screen }, 'medium-min-scale');
    await expectPage(screen, 1, 100, LOAD_TIMEOUT);
    await pinch(device, 0.3, await viewerPoint(screen, 0.5, 0.5));
    await expect
      .poll(async () => (await readViewport(screen))?.scale ?? 1, {
        timeout: 10_000,
      })
      .toBeLessThan(1);
    expect((await readViewport(screen))?.scale).toBeGreaterThanOrEqual(0.5);
  },
);
