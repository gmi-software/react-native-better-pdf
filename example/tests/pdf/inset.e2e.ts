// contentInset: translucent bars over the document (the Inset entries: 80
// dp / pt at the top, 60 at the bottom) that pages scroll under. The
// viewport line reports the page point at the top-left of the area between
// the bars, so a page's top there reads as y within one digit of 0 (the
// page margin).

import { expect, test } from '../support/fixtures';
import type { Screen } from 'e2e';
import {
  button,
  expectDrawn,
  expectEvent,
  expectPage,
  expectViewport,
  hold,
  LOAD_TIMEOUT,
  openEntry,
  setFit,
  setLayout,
  viewerPoint,
  viewportText,
} from '../support/viewer';

/** Drags the content up until the viewport reports the end, 9 drags at most. */
async function scrollToEnd(screen: Screen, from = 0.75, to = 0.45) {
  await expect
    .poll(
      async () => {
        await screen.swipe({
          from: await viewerPoint(screen, 0.5, from),
          to: await viewerPoint(screen, 0.5, to),
          duration: 400,
        });
        await hold(800);
        return viewportText(screen);
      },
      { timeout: 30_000, intervals: [100] },
    )
    .toMatch(/^p 100 · .* · end$/);
}

test('pages start below the top bar after load, goToPage and zoom; the end stays above the bottom bar', async ({
  app,
  device,
  screen,
}) => {
  await openEntry({ app, device, screen }, 'medium-inset');
  await expectPage(screen, 1, 100, LOAD_TIMEOUT);
  await expectViewport(screen, /^p 1 · y -?\d · 1\.00x$/);
  await expectDrawn(app, screen, 'inset-start');
  await button(screen, '+10').tap();
  await expectPage(screen, 11, 100);
  await expectViewport(screen, /^p 11 · y -?\d · 1\.00x$/);
  await button(screen, '2.5×').tap();
  await expectEvent(screen, 'scale: 2.50 (#1)');
  await button(screen, '1×').tap();
  await expectEvent(screen, 'scale: 1.00 (#2)');
  await expectViewport(screen, /^p 11 · y -?\d · 1\.00x$/);
  await button(screen, 'Last').tap();
  await expectPage(screen, 100, 100);
  await scrollToEnd(screen);
  await button(screen, 'First').tap();
  await expectPage(screen, 1, 100);
  // Facing pages scroll under the bars the same way; rows of facing pages
  // have their own margin (two digits on Android).
  await setLayout(screen, 'Pairs');
  await expectViewport(screen, /^p 1 · y -?\d{1,2} · 1\.00x$/);
  await setLayout(screen, 'Vertical');
  // A page fitted by height fits between the bars.
  await setFit(screen, 'Fit H');
  await expectViewport(screen, /^p 1 · y -?\d{1,2} · 1\.00x$/);
  await expectDrawn(app, screen, 'inset-fit-height');
});

test('an inset set from onLoad moves the first page below the new header', async ({
  app,
  device,
  screen,
}) => {
  // iOS: the page top stays under the header (viewport y 118 = the 80 pt
  // bar at fit-width), seen 1/1 on an iOS 26.5 simulator; Android was fixed
  // in #106 (E2E_TEST_MATRIX.md, known issues).
  test.fail(
    device.unstable_raw.platform === 'ios',
    'iOS keeps the first page under an inset set after load',
  );
  await openEntry({ app, device, screen }, 'medium-inset-after-load');
  await expect(screen.getByText('Header')).toBeVisible({
    timeout: LOAD_TIMEOUT,
  });
  // Left under the header, the area's top would be well into the page
  // (y of two digits or more).
  await hold(3_000);
  await expectViewport(screen, /^p 1 · y -?\d · 1\.00x$/);
});

test('initialPage on the last page with an inset starts at its top', async ({
  app,
  device,
  screen,
}) => {
  await openEntry({ app, device, screen }, 'medium-inset-last');
  await expectPage(screen, 100, 100, LOAD_TIMEOUT);
  await expectViewport(screen, /^p 100 · y -?\d · 1\.00x$/);
  await expectDrawn(app, screen, 'inset-last-page');
});

test('a bottom bar taller than the room left: the last page still starts at its top and scrolls to its end', async ({
  app,
  device,
  screen,
}) => {
  // No top bar, a 400 dp / pt bottom bar. On iOS, PDFKit's go(to:) ignores
  // insets and landed near the document's end (p 100 · y 592) until the
  // page was realigned.
  await openEntry({ app, device, screen }, 'medium-inset-tall-last');
  await expectPage(screen, 100, 100, LOAD_TIMEOUT);
  await expectViewport(screen, /^p 100 · y -?\d · 1\.00x$/);
  await scrollToEnd(screen, 0.45, 0.25);
});
