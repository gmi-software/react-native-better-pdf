// Programmatic navigation (goToPage, goToViewport), user scrolling in each
// layout, and the onPageChange / onViewportChange events they produce.

import type { App, Locator, Screen } from 'e2e';
import { expect, test } from '../support/fixtures';
import { measure } from '../support/pixels';
import {
  backToList,
  button,
  currentPage,
  expectEvent,
  expectViewport,
  hold,
  lastEvent,
  setLayout,
  settledViewport,
  viewportText,
  expectDrawn,
  expectPage,
  LOAD_TIMEOUT,
  openEntry,
  openFromList,
  openTab,
  readViewport,
  viewerPoint,
} from '../support/viewer';

/** Drags the content: `up` reveals what is below, `left` what is to the right. */
async function drag(screen: Screen, direction: 'up' | 'left', duration = 300) {
  const from =
    direction === 'up'
      ? await viewerPoint(screen, 0.5, 0.8)
      : await viewerPoint(screen, 0.85, 0.5);
  const to =
    direction === 'up'
      ? await viewerPoint(screen, 0.5, 0.2)
      : await viewerPoint(screen, 0.15, 0.5);
  await screen.swipe({ from, to, duration });
}

test('goToPage: Last, First, +10 and −10 report each page', async ({
  app,
  device,
  screen,
}) => {
  await openEntry({ app, device, screen }, 'fixture-medium');
  await expectPage(screen, 1, 100, LOAD_TIMEOUT);
  await button(screen, 'Last').tap();
  await expectPage(screen, 100, 100);
  await expectDrawn(app, screen, 'last-page');
  await button(screen, 'First').tap();
  await expectPage(screen, 1, 100);
  await button(screen, '+10').tap();
  await expectPage(screen, 11, 100);
  await button(screen, '+10').tap();
  await expectPage(screen, 21, 100);
  await button(screen, '−10').tap();
  await expectPage(screen, 11, 100);
  await expectDrawn(app, screen, 'page-11');
});

test('vertical scrolling moves through pages and keeps drawing them', async ({
  app,
  device,
  screen,
}) => {
  await openEntry({ app, device, screen }, 'fixture-medium');
  await expectPage(screen, 1, 100, LOAD_TIMEOUT);
  await expect
    .poll(
      async () => {
        await drag(screen, 'up', 150);
        return currentPage(screen);
      },
      { timeout: 30_000, intervals: [200] },
    )
    .toBeGreaterThanOrEqual(3);
  await expectDrawn(app, screen, 'after-scroll');
});

test('onViewportChange reports where a user scroll ended', async ({
  app,
  device,
  screen,
}) => {
  await openEntry({ app, device, screen }, 'fixture-medium');
  await expectPage(screen, 1, 100, LOAD_TIMEOUT);
  await expectViewport(screen, /^p 1 · /);
  // The event comes once the motion stops (iOS decelerates for a second or
  // more after a fling), and the page can change until then: after each
  // drag, wait for a new event before reading either.
  let centre = 1;
  for (let i = 0; i < 10 && centre < 3; i++) {
    const before = await viewportText(screen);
    await drag(screen, 'up', 150);
    await expect
      .poll(() => viewportText(screen), { timeout: 15_000 })
      .not.toBe(before);
    centre = await currentPage(screen);
  }
  expect(centre).toBeGreaterThanOrEqual(3);
  // The viewport's page is the one at the view's top-left, onPageChange's
  // the one at its centre: the same page or the one before it.
  const top = (await readViewport(screen))?.page;
  expect(top).toBeGreaterThanOrEqual(centre - 1);
  expect(top).toBeLessThanOrEqual(centre);
});

test('initialPage and initialScale apply on load', async ({
  app,
  device,
  screen,
}) => {
  await openEntry({ app, device, screen }, 'medium-page5-2x');
  await expectPage(screen, 5, 100, LOAD_TIMEOUT);
  await expect
    .poll(async () => (await readViewport(screen))?.scale, { timeout: 10_000 })
    .toBe(2);
  await expectDrawn(app, screen, 'initial-page-5');
});

/** A slow drag of the content (no fling), as fractions of the viewer's height. */
async function dragUp(
  screen: Screen,
  from: number,
  to: number,
  duration: number,
) {
  await screen.swipe({
    from: await viewerPoint(screen, 0.5, from),
    to: await viewerPoint(screen, 0.5, to),
    duration,
  });
}

/** Mark (saves the viewport), and the viewport line it saved. */
async function mark(screen: Screen): Promise<string> {
  // After a drag the document can still be moving: save where it stops.
  const saved = await settledViewport(screen);
  await button(screen, 'Mark').tap();
  return saved;
}

test('goToViewport and initialViewport restore a position exactly (vertical)', async ({
  app,
  device,
  screen,
}) => {
  await openEntry({ app, device, screen }, 'fixture-outline');
  await expectPage(screen, 1, 12, LOAD_TIMEOUT);
  // One event after loading: the top of page 1 (y ≤ 0, the margin above it).
  await expectViewport(screen, /^p 1 · y (0|-\d+) · 1\.00x$/);
  await button(screen, '+10').tap();
  await expectPage(screen, 11, 12);
  await expectViewport(screen, /^p 11 · y (0|-\d+) · 1\.00x$/);
  // Zoomed in and scrolled into the page: not a page top.
  await button(screen, '2.5×').tap();
  await expectViewport(screen, /^p 11 · .* · 2\.50x$/);
  await dragUp(screen, 0.75, 0.5, 1500);
  await expectViewport(screen, /^p 11 · y [1-9]\d* · 2\.50x$/);
  const zoomed = await mark(screen);
  await button(screen, 'First').tap();
  await expectPage(screen, 1, 12);
  await expectViewport(screen, /^p 1 · /);
  await button(screen, 'Return').tap();
  await expectViewport(screen, new RegExp(`^${escape(zoomed)}$`));
  await expectPage(screen, 11, 12);
  // The top of the last page zoomed in is not the end. Scrolled as far as
  // it goes, the last page's bottom is on screen; the top-left corner may
  // then be on the page before (it depends on the screen's height).
  await button(screen, 'Last').tap();
  await expectPage(screen, 12, 12);
  await expectViewport(screen, /^p 12 · .* · 2\.50x$/);
  await button(screen, '1×').tap();
  await button(screen, 'Last').tap();
  await expectViewport(screen, /^p 1[12] · .* · 1\.00x/);
  await dragUp(screen, 0.75, 0.4, 800);
  // "Last" may have ended at the end already: read where the drag stopped.
  const end = await settledViewport(screen);
  expect(end).toMatch(/^p 1[12] · .* · 1\.00x · end$/);
  // initialViewport: "Resume" reopens where the reader left off.
  await backToList(screen);
  // The row sits far down the list.
  const resume = screen.getByRole('button', /^Resume p\. 1[12]$/);
  await screen.scrollUntilVisible(resume, { timeout: 60_000 });
  await resume.tap();
  await expectPage(screen, 12, 12, LOAD_TIMEOUT);
  await expectViewport(screen, new RegExp(`^${escape(end)}$`));
});

test('goToViewport restores positions in horizontal and paged layouts, zoom included', async ({
  app,
  device,
  screen,
}) => {
  await openEntry({ app, device, screen }, 'fixture-outline');
  await expectPage(screen, 1, 12, LOAD_TIMEOUT);
  await setLayout(screen, 'Horizontal');
  await button(screen, 'Last').tap();
  await expectPage(screen, 12, 12);
  await button(screen, '−10').tap();
  await expectViewport(screen, /^p [123] · /);
  const horizontal = await mark(screen);
  await button(screen, 'Last').tap();
  await expectViewport(screen, /^p 1[12] · .* · end$/);
  await button(screen, 'Return').tap();
  await expectViewport(screen, new RegExp(`^${escape(horizontal)}$`));
  await setLayout(screen, 'Paged');
  await button(screen, '+10').tap();
  await expectViewport(screen, /^p 1[12] · /);
  const paged = await mark(screen);
  await button(screen, 'First').tap();
  await expectViewport(screen, /^p 1 · /);
  await button(screen, 'Return').tap();
  await expectViewport(screen, new RegExp(`^${escape(paged)}$`));
  // Zoomed: the zoom comes back on the other page.
  await button(screen, '2.5×').tap();
  await expectViewport(screen, /^p 1[12] · .* · 2\.50x/);
  await button(screen, 'Mark').tap();
  await button(screen, 'First').tap();
  await expectViewport(screen, /^p 1 · /);
  await button(screen, 'Return').tap();
  await expectViewport(screen, /^p 1[12] · .* · 2\.50x/);
});

test('initialPage + initialScale: page taps report page points at 2×', async ({
  app,
  device,
  screen,
}) => {
  await openEntry({ app, device, screen }, 'medium-page5-2x');
  await expectPage(screen, 5, 100, LOAD_TIMEOUT);
  await expectEvent(screen, 'file: fixtures/medium.pdf');
  // The initial zoom is not reported as a change.
  await hold(1_500);
  await expect(lastEvent(screen)).not.toHaveText(/^scale: /);
  // At 2× with the page centred, the view's centre is the middle of the A4
  // page (x ≈ 297 pt) and 85% of its width x ≈ 297 + 0.35 × 595 / 2 ≈ 401.
  await screen.tapAt(await viewerPoint(screen, 0.5, 0.55));
  await expectEvent(screen, /^tap: page 5 at (29\d|30[0-2]), \d+ pt$/);
  await screen.tapAt(await viewerPoint(screen, 0.85, 0.55));
  await expectEvent(screen, /^tap: page 5 at (39[5-9]|40\d), \d+ pt$/);
});

test('navigation called from onLoad while the view has zero width lands', async ({
  app,
  device,
  screen,
}) => {
  await openEntry({ app, device, screen }, 'medium-zero-width-page');
  await expectPage(screen, 11, 100, LOAD_TIMEOUT);
  await expectViewport(screen, /^p 11 · y (0|-\d+) · 1\.00x$/);
  await openEntry({ app, device, screen }, 'medium-zero-width-viewport');
  await expectViewport(
    screen,
    /^p 11 · y (9[89]|10[0-2]) · 2\.00x$/,
    LOAD_TIMEOUT,
  );
  await expectPage(screen, 11, 100);
  await expectEvent(screen, 'scale: 2.00 (#1)');
});

test('page images as a thumbnail strip take taps, scroll, and follow the document', async ({
  app,
  device,
  screen,
}) => {
  await openEntry({ app, device, screen }, 'fixture-medium');
  await expectPage(screen, 1, 100, LOAD_TIMEOUT);
  await button(screen, 'Thumbs off').tap();
  await expectThumbnail(app, screen, 5);
  await screen.getByTestId('thumb-5').tap();
  await expectPage(screen, 5, 100);
  const twelfth = screen.getByTestId('thumb-12');
  await expect(twelfth).not.toBeInViewport();
  await screen
    .getByTestId('thumbnails')
    .scrollUntilVisible(twelfth, { direction: 'right', timeout: 30_000 });
  await expectThumbnail(app, screen, 12);
  await twelfth.tap();
  await expectPage(screen, 12, 100);
  // Closed and opened again: rendered anew, the first files are deleted.
  await button(screen, 'Thumbs on').tap();
  await expect(screen.getByTestId('thumbnails')).toBeHidden();
  await button(screen, 'Thumbs off').tap();
  await expectThumbnail(app, screen, 1);
  // Another document while the strip is open.
  await backToList(screen);
  await openFromList(screen, 'fixture-forms');
  await expectPage(screen, 1, 2, LOAD_TIMEOUT);
  await expectThumbnail(app, screen, 2);
  await expect(screen.getByTestId('thumb-3')).toBeHidden();
});

test('a singlePage preview passes taps and drags to what it sits in', async ({
  app,
  screen,
}) => {
  await app.open();
  await openTab(screen, 'Embedded');
  const preview = screen.getByTestId('preview');
  await screen.scrollUntilVisible(screen.getByText('Preview taps: 0'), {
    timeout: 30_000,
  });
  await preview.tap();
  await expect(screen.getByText('Preview taps: 1')).toBeVisible();
  // A drag that starts on the preview scrolls the form.
  const before = await boxOf(preview);
  const from = {
    x: before.x + before.width / 2,
    y: before.y + before.height / 4,
  };
  await screen.swipe({
    from,
    to: { x: from.x, y: from.y + 150 },
    duration: 500,
  });
  await expect
    .poll(async () => (await boxOf(preview)).y)
    .toBeGreaterThan(before.y + 50);
  await screen.scrollUntilVisible(screen.getByText('Preview taps: 1'), {
    timeout: 30_000,
  });
});

/** The strip's cell for `page` shows an image, not its grey background. */
async function expectThumbnail(app: App, screen: Screen, page: number) {
  await expect
    .poll(
      async () =>
        (
          await measure(
            app,
            screen.getByTestId(`thumb-${page}`),
            `thumb-${page}`,
            screen.getByTestId('thumbnails'),
          )
        ).paper,
      { timeout: 15_000, intervals: [500] },
    )
    .toBeGreaterThan(0.15);
}

async function boxOf(locator: Locator) {
  const box = await locator.boundingBox();
  if (box == null) throw new Error('no frame');
  return box;
}

/** A literal string as a RegExp source. */
function escape(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
