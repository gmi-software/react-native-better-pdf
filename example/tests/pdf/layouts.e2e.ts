// Layouts: horizontal and paged scrolling, right-to-left, facing pages,
// fitPolicy, pages of mixed sizes, a document shorter than the view, and
// minScale below 1 in a paged layout. Switching layouts keeps the reader's
// page; paging moves exactly one page per swipe along the layout's axis.

import type { Screen } from 'e2e';
import { expect, test } from '../support/fixtures';
import { measure } from '../support/pixels';
import {
  button,
  expectDrawn,
  expectEvent,
  expectPage,
  expectViewport,
  fling,
  hold,
  lastEvent,
  LOAD_TIMEOUT,
  openEntry,
  openTab,
  pdfView,
  setFit,
  setLayout,
  settledViewport,
  turnPage,
  viewerPoint,
} from '../support/viewer';

/** A slow drag (no fling) between two points of the viewer, as fractions. */
async function drag(
  screen: Screen,
  from: [number, number],
  to: [number, number],
  duration: number,
) {
  await screen.swipe({
    from: await viewerPoint(screen, ...from),
    to: await viewerPoint(screen, ...to),
    duration,
  });
}

test('switching layouts keeps the page; paging turns one page per swipe', async ({
  app,
  device,
  screen,
}) => {
  await openEntry({ app, device, screen }, 'fixture-medium');
  await expectPage(screen, 1, 100, LOAD_TIMEOUT);
  // Horizontal, continuous: a slow drag of 70% of the width.
  await setLayout(screen, 'Horizontal');
  await drag(screen, [0.85, 0.5], [0.15, 0.5], 1500);
  await expectPage(screen, 2, 100);
  await expectDrawn(app, screen, 'horizontal');
  // Paged (vertical): page kept, one fast swipe is one page.
  await setLayout(screen, 'Paged');
  await expectPage(screen, 2, 100);
  await turnPage(screen, 'up', 3, 100);
  await expectDrawn(app, screen, 'paged');
  // Paged H: each fast swipe is exactly one page.
  await setLayout(screen, 'Paged H');
  await expectPage(screen, 3, 100);
  await turnPage(screen, 'left', 4, 100);
  await turnPage(screen, 'left', 5, 100);
  await turnPage(screen, 'left', 6, 100);
  await expectDrawn(app, screen, 'paged-horizontal');
  // Back to vertical continuous, through the RTL and spread modes.
  await setLayout(screen, 'Vertical');
  await expectPage(screen, 6, 100);
  await button(screen, 'Last').tap();
  await expectPage(screen, 100, 100);
  await expectDrawn(app, screen, 'vertical-last');
});

test(
  'enableRTL, continuous: reading goes to the left (Android)',
  // PDFKit ignores displaysRTL in continuous layouts (docs/api-design.md);
  // iOS is covered by the paged test below.
  { platforms: ['android'] },
  async ({ app, device, screen }) => {
    await openEntry({ app, device, screen }, 'fixture-medium');
    await expectPage(screen, 1, 100, LOAD_TIMEOUT);
    await setLayout(screen, 'RTL');
    await expectPage(screen, 1, 100);
    // Forward is a drag to the right, back a drag to the left.
    await drag(screen, [0.15, 0.5], [0.85, 0.5], 1500);
    await expectPage(screen, 2, 100);
    await expectDrawn(app, screen, 'rtl-continuous');
    await drag(screen, [0.85, 0.5], [0.15, 0.5], 1500);
    await expectPage(screen, 1, 100);
  },
);

test('enableRTL, paged: each swipe to the right is one page forward', async ({
  app,
  device,
  screen,
}) => {
  await openEntry({ app, device, screen }, 'fixture-medium');
  await expectPage(screen, 1, 100, LOAD_TIMEOUT);
  await setLayout(screen, 'Paged RTL');
  await expectPage(screen, 1, 100);
  await turnPage(screen, 'right', 2, 100);
  await turnPage(screen, 'right', 3, 100);
  await turnPage(screen, 'right', 4, 100);
  await expectDrawn(app, screen, 'rtl-paged-4');
  await turnPage(screen, 'left', 3, 100);
  // Page numbers keep document order; navigation works mirrored.
  await button(screen, '+10').tap();
  await expectPage(screen, 13, 100);
  await button(screen, 'Last').tap();
  await expectPage(screen, 100, 100);
  await setLayout(screen, 'Vertical');
  await expectPage(screen, 100, 100);
});

test('facing pages: pairs and book spreads, resize, and the last page', async ({
  app,
  device,
  screen,
}) => {
  await openEntry({ app, device, screen }, 'fixture-medium');
  await expectPage(screen, 1, 100, LOAD_TIMEOUT);
  await setLayout(screen, 'Pairs');
  await expectPage(screen, 1, 100);
  // The label names the first page of the spread under the centre.
  // goToPage(20), the 21st page: pairs show 21–22.
  await button(screen, '+10').tap();
  await expectPage(screen, 11, 100);
  await button(screen, '+10').tap();
  await expectPage(screen, 21, 100);
  await expectDrawn(app, screen, 'pairs');
  // The same page in a book (cover alone) is the second of 20–21.
  await setLayout(screen, 'Book');
  await expectPage(screen, 20, 100);
  await expectDrawn(app, screen, 'book');
  // The view resizing (the search bar opens and closes) keeps the spread
  // at the top: page 20's top-left within two digits of it.
  await button(screen, 'Find').tap();
  await expectViewport(screen, /^p 20 · y -?\d{1,2} · /);
  await button(screen, 'Find').tap();
  await expectViewport(screen, /^p 20 · y -?\d{1,2} · /);
  await expectPage(screen, 20, 100);
  // One page per row again: the reader's page 21, not the spread's 20.
  await setLayout(screen, 'Vertical');
  await expectPage(screen, 21, 100);
  // At the end, the last page, not the first page of the last spread.
  await setLayout(screen, 'Pairs');
  await button(screen, 'Last').tap();
  await expectPage(screen, 100, 100);
});

test("fitPolicy: 'page' shrinks a tall page, 'width' and 'height' fit it to an edge", async ({
  app,
  device,
  screen,
}) => {
  // mixed-sizes page 3 is a 226 × 3000 pt receipt.
  await openEntry({ app, device, screen }, 'fixture-mixed-sizes');
  await expectPage(screen, 1, 5, LOAD_TIMEOUT);
  await setLayout(screen, 'Paged');
  await turnPage(screen, 'up', 2, 5);
  await turnPage(screen, 'up', 3, 5);
  // 'page' (the paged default): a narrow strip; a tap beside it hits no page.
  await screen.tapAt(await viewerPoint(screen, 0.1, 0.55));
  await hold(1_500);
  await expect(lastEvent(screen)).not.toHaveText(/^tap: /);
  await screen.tapAt(await viewerPoint(screen, 0.5, 0.55));
  await expectEvent(screen, /^tap: page 3 at \d+, \d+ pt$/);
  // 'width': the receipt is much longer than the view.
  await setFit(screen, 'Fit W');
  await expectPage(screen, 3, 5);
  if (device.unstable_raw.platform === 'android') {
    // The receipt fills the view's width: its top (blank paper; the text is
    // in its last 842 pt) covers the view, where 'page' left canvas beside
    // a strip. Android scrolls within the long page before moving on.
    // PDFKit's page view controller fits each page whole whatever the
    // policy: on iOS it stays a narrow strip.
    await expect
      .poll(
        async () => (await measure(app, pdfView(screen), 'fit-width')).paper,
        { timeout: 10_000, intervals: [1_000] },
      )
      .toBeGreaterThan(0.9);
    await fling(screen, 'up', 200);
    await hold(1_000);
    await expectPage(screen, 3, 5);
  }
  await button(screen, 'Last').tap();
  await expectPage(screen, 5, 5);
  // 'height' in the vertical layout: the square page is wider than the view.
  await setLayout(screen, 'Vertical');
  await setFit(screen, 'Fit H');
  await expectPage(screen, 5, 5);
  await expectDrawn(app, screen, 'fit-height-square');
  await button(screen, 'First').tap();
  await expectPage(screen, 1, 5);
  // Removing the prop (Fabric sends null) goes back to the default.
  await setFit(screen, 'Fit auto');
  await expectPage(screen, 1, 5);
  await expectDrawn(app, screen, 'fit-default');
});

test('pages of mixed sizes are laid out at their own aspect ratio', async ({
  app,
  device,
  screen,
}) => {
  // Sizes are estimated from page 1 and corrected as pages render.
  await openEntry({ app, device, screen }, 'fixture-mixed-sizes');
  await expectPage(screen, 1, 5, LOAD_TIMEOUT);
  await fling(screen, 'up', 400);
  await expectDrawn(app, screen, 'mixed-landscape');
  await button(screen, 'Last').tap();
  await expectPage(screen, 5, 5);
  await expectDrawn(app, screen, 'mixed-last');
  await button(screen, 'First').tap();
  await expectPage(screen, 1, 5);
  await expectDrawn(app, screen, 'mixed-first');
});

test('a document shorter than the view starts at the top, also after zooming', async ({
  app,
  device,
  screen,
}) => {
  // single-page: one landscape page. The view's top edge is half the page
  // spacing above it (≈ 9 pt at fit-width); centred, y would be ≈ −260.
  await openEntry({ app, device, screen }, 'fixture-single-page');
  await expectPage(screen, 1, 1, LOAD_TIMEOUT);
  await expectViewport(screen, /^p 1 · y -\d · 1\.00x/);
  await button(screen, '2.5×').tap();
  await expectEvent(screen, 'scale: 2.50 (#1)');
  await button(screen, '1×').tap();
  await expectEvent(screen, 'scale: 1.00 (#2)');
  await expectViewport(screen, /^p 1 · y -\d · 1\.00x/);
  await expectDrawn(app, screen, 'short-document');
  // The Embedded screen's rounded card clips the document and still draws it.
  await openTab(screen, 'Embedded');
  const card = screen.getByTestId('embedded-pdf');
  await expect(card).toBeVisible({ timeout: LOAD_TIMEOUT });
  await expect
    .poll(async () => (await measure(app, card, 'embedded-card')).detail, {
      timeout: 15_000,
      intervals: [1_000],
    })
    .toBeGreaterThan(0.05);
});

test('minScale below 1: a paged layout at 1× still snaps to the page', async ({
  app,
  device,
  screen,
}) => {
  await openEntry({ app, device, screen }, 'medium-min-scale');
  await expectPage(screen, 1, 100, LOAD_TIMEOUT);
  await setLayout(screen, 'Paged');
  // A layout change resets the zoom to minScale; the check is at 1×.
  await button(screen, '1×').tap();
  await button(screen, 'First').tap();
  await expectPage(screen, 1, 100);
  await expectViewport(screen, /^p 1 · .* · 1\.00x$/);
  // A quarter-page drag released settles back where it was; without the
  // snap each drag would leave the page where the finger lifted.
  await drag(screen, [0.5, 0.65], [0.5, 0.5], 1500);
  const first = await settledViewport(screen);
  await drag(screen, [0.5, 0.65], [0.5, 0.5], 1500);
  expect(await settledViewport(screen)).toBe(first);
  await expectPage(screen, 1, 100);
});
