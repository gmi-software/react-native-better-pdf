// Touches on the document: links and page taps (placed from the fixtures'
// PDF geometry, not screen percentages), text selection, page overlays that
// follow their page, and scrollEnabled={false}.

import type { Screen } from 'e2e';
import { expect, test } from '../support/fixtures';
import { doubleTapAt, longPressAt, pressAndDrag } from '../support/host';
import {
  button,
  eventText,
  expectEvent,
  expectPage,
  expectViewport,
  fling,
  hold,
  lastEvent,
  launchWithLink,
  LOAD_TIMEOUT,
  openEntry,
  openTab,
  pagePoint,
  setLayout,
  tapCount,
  turnPage,
  viewerPoint,
} from '../support/viewer';

test(
  'links report URLs, jump to pages, and other taps are page taps',
  // Also on the legacy renderer: links come from the library's parser there.
  { tags: ['any-renderer'] },
  async ({ app, device, screen }) => {
    await openEntry({ app, device, screen }, 'fixture-links');
    await expectPage(screen, 1, 3, LOAD_TIMEOUT);
    // The links fixture's page 1 (595 × 842 pt): a URL link in the upper-left
    // quarter, a link to page 3 in the lower-left, plain page on the right.
    await screen.tapAt(await pagePoint(app, screen, 480, 420));
    await expectEvent(screen, /^tap: page 1 at (4[5-9]\d|5[0-5]\d), \d+ pt$/);
    await screen.tapAt(await pagePoint(app, screen, 150, 200));
    await expectEvent(screen, 'link: https://example.com/better-pdf');
    await screen.tapAt(await pagePoint(app, screen, 150, 640));
    await expectPage(screen, 3, 3);
    // Following a link to a page reports no link press.
    await expectEvent(screen, 'link: https://example.com/better-pdf');
    await button(screen, 'First').tap();
    await expectPage(screen, 1, 3);
  },
);

test(
  'a double tap on the page is a zoom, not two page taps (iOS)',
  // Android's double tap is checked through its zoom in zoom.e2e.ts; whether
  // its single taps are reported there is not part of the documented API.
  { platforms: ['ios'] },
  async ({ app, device, screen }) => {
    await openEntry({ app, device, screen }, 'fixture-links');
    await expectPage(screen, 1, 3, LOAD_TIMEOUT);
    const plain = await pagePoint(app, screen, 505, 340);
    // The count grows with a plain tap, so it would show a tap that a later
    // event replaced on the event line.
    await screen.tapAt(plain);
    await expect(tapCount(screen)).toHaveText('taps: 1');
    await doubleTapAt(device, screen, plain);
    await expectEvent(screen, /^scale: /);
    await hold(1_500);
    await expect(tapCount(screen)).toHaveText('taps: 1');
  },
);

test(
  'link kinds: Dest, named GoTo, and JavaScript (not a link)',
  // Also on the legacy renderer: links come from the library's parser there.
  { tags: ['any-renderer'] },
  async ({ app, device, screen }) => {
    // links-all page 1: /Dest to page 3 (upper left), a named GoTo to page 4
    // (lower left), a JavaScript action (upper right), plain page (lower right).
    await openEntry({ app, device, screen }, 'fixture-links-all');
    await expectPage(screen, 1, 5, LOAD_TIMEOUT);
    await screen.tapAt(await pagePoint(app, screen, 470, 250));
    await expectEvent(
      screen,
      /^tap: page 1 at (3[6-9]\d|4\d\d|5[0-8]\d), (\d{1,2}|[1-3]\d\d|4[01]\d) pt$/,
    );
    await screen.tapAt(await pagePoint(app, screen, 150, 250));
    // Page 3 is short: on a tall Android screen page 4 is at the centre, and
    // the label counts that one.
    if (device.unstable_raw.platform === 'ios') await expectPage(screen, 3, 5);
    else await expectViewport(screen, /^p 3 · y (0|-\d+) · 1\.00x/);
    await button(screen, 'First').tap();
    await expectPage(screen, 1, 5);
    await screen.tapAt(await pagePoint(app, screen, 150, 640));
    await expectPage(screen, 4, 5);
  },
);

test(
  'links to a point inside a page land there (link-destinations)',
  // Also on the legacy renderer: links come from the library's parser there.
  { tags: ['any-renderer'] },
  async ({ app, device, screen }) => {
    // link-destinations page 1, every area to page 3: upper left /XYZ 100 500
    // (342 pt down), lower left /FitH 300 (542), upper right a name for
    // /XYZ null 600 null (242), lower right /Fit (the top). PDFKit honours
    // /XYZ with both coordinates only and centres the page for the others.
    await openEntry({ app, device, screen }, 'fixture-link-destinations');
    await expectPage(screen, 1, 7, LOAD_TIMEOUT);
    const ios = device.unstable_raw.platform === 'ios';
    const areas = [
      { at: [150, 200], viewport: /^p 3 · y 3[34]\d · 1\.00x/, onIos: true },
      { at: [150, 640], viewport: /^p 3 · y 5[34]\d · 1\.00x/, onIos: false },
      { at: [480, 200], viewport: /^p 3 · y 2[34]\d · 1\.00x/, onIos: false },
      { at: [480, 640], viewport: /^p 3 · y (0|-\d+) · 1\.00x/, onIos: false },
    ] as const;
    for (const { at, viewport, onIos } of areas) {
      await screen.tapAt(await pagePoint(app, screen, at[0], at[1]));
      if (!ios || onIos) await expectViewport(screen, viewport, 5_000);
      else await expectPage(screen, 3, 7, 5_000);
      await button(screen, 'First').tap();
      await expectPage(screen, 1, 7);
    }
  },
);

/** The heading "Page 1" in the bundled sample's top-left corner. */
const HEADING = { x: 62, y: 54 } as const;

test('text selection: a long press selects a word, a drag extends it, a tap clears it', async ({
  app,
  device,
  screen,
}) => {
  await openEntry({ app, device, screen }, 'bundled');
  await expectPage(screen, 1, 3, LOAD_TIMEOUT);
  // Every point is placed before the first selection: Android's edit menu
  // is nearly the canvas's colour and would hide the page's edge.
  const point = (x: number, y: number) => pagePoint(app, screen, x, y);
  const heading = await point(HEADING.x, HEADING.y);
  // The selection's end handle, dragged into the first line of text.
  // Android's handles hang below the text, iOS's beside it.
  const [handle, lineOne] =
    device.unstable_raw.platform === 'android'
      ? [await point(107, 74), await point(238, 113)]
      : [await point(100, 62), await point(260, 82)];
  const elsewhere = await point(400, 500);
  await longPressAt(device, heading);
  await expectEvent(screen, 'selection #1: "Page"');
  // The platform's edit menu offers Copy.
  await expect(screen.getByText('Copy')).toBeVisible();
  if (device.unstable_raw.platform === 'android') {
    // agent-device's pan does not move Android's handle; a timed swipe does.
    await screen.swipe({ from: handle, to: lineOne, duration: 2000 });
  } else {
    await pressAndDrag(device, handle, lineOne, { durationMs: 2000 });
  }
  await expectEvent(screen, /^selection #2: "Page 1 reprehenderit/);
  // A tap elsewhere clears the selection and is a page tap.
  await screen.tapAt(elsewhere);
  await expectEvent(screen, /^tap: page 1 at /);
  await longPressAt(device, heading);
  await expectEvent(screen, 'selection #4: "Page"');
  // enableTextSelection={false} clears the selection, once.
  await button(screen, 'Sel on').tap();
  await expectEvent(screen, 'selection #5: ""');
  await longPressAt(device, heading);
  await expectNoSelection(screen);
  // Paged layouts honour it too.
  await setLayout(screen, 'Paged');
  const pagedHeading = await point(HEADING.x, HEADING.y);
  await longPressAt(device, pagedHeading);
  await expectNoSelection(screen);
  // On again: a long press in the paged layout selects a word.
  await button(screen, 'Sel off').tap();
  await expect(button(screen, 'Sel on')).toBeVisible();
  // A known line first, so the press's own event is told from older ones.
  await button(screen, 'Sizes').tap();
  await expectEvent(screen, /^sizes 3: /);
  // PDFKit's paged view can take the first long press after the prop
  // changes as a tap (iOS 26.5 simulator, 1 run of 4): one more press.
  await longPressAt(device, pagedHeading);
  await expect(lastEvent(screen)).not.toHaveText(/^sizes 3: /);
  if ((await eventText(screen)).startsWith('tap: ')) {
    await longPressAt(device, pagedHeading);
  }
  await expectEvent(screen, 'selection #6: "Page"');
});

/**
 * After a long press with selection off: no new selection and no edit
 * menu. The press may be reported as a page tap (PDFKit does, sometimes).
 */
async function expectNoSelection(screen: Screen) {
  await hold(1_500);
  // Still the empty selection #5 (or a tap): no word selected since.
  await expect(lastEvent(screen)).not.toHaveText(/^selection #\d+: "[^"]/);
  await expect(lastEvent(screen)).not.toHaveText(/^selection #6/);
  await expect(screen.getByText('Copy')).toHaveCount(0);
}

async function tapOverlay(screen: Screen, id: string, event: string) {
  await screen.getByTestId(`overlay-${id}`).tap();
  await expectEvent(screen, `overlay: ${event}`);
}

/** Zoomed in, a drag that brings the page's top-left corner into view. */
async function panToTopLeft(screen: Screen) {
  await screen.swipe({
    from: await viewerPoint(screen, 0.1, 0.3),
    to: await viewerPoint(screen, 0.9, 0.9),
    duration: 1000,
  });
  await hold(1_000);
}

test('page overlays sit on their page and follow it through scrolls, zoom and layouts', async ({
  app,
  device,
  screen,
}) => {
  // The Overlays entry: a "Sign here" field (scales with the page) and a pin
  // (keeps its size) on page 1, a note on page 3 of `medium`.
  await openEntry({ app, device, screen }, 'medium-overlays');
  await expectPage(screen, 1, 100, LOAD_TIMEOUT);
  const sign = screen.getByTestId('overlay-sign');
  await expect(sign).toBeVisible();
  // PdfPageOverlay page={0} x={50} y={110}: placed in page coordinates.
  const box = await sign.boundingBox();
  const expected = await pagePoint(app, screen, 50, 110);
  expect(Math.abs((box?.x ?? 0) - expected.x)).toBeLessThan(box!.width * 0.1);
  expect(Math.abs((box?.y ?? 0) - expected.y)).toBeLessThan(box!.height);
  await tapOverlay(screen, 'sign', 'sign here');
  await tapOverlay(screen, 'pin', 'pin');
  // Page 3 is off screen: its note is not shown.
  const note = screen.getByTestId('overlay-note');
  await expect(note).not.toBeInViewport();
  await screen
    .getByTestId('pdf-view')
    .scrollUntilVisible(note, { timeout: 30_000 });
  await tapOverlay(screen, 'note', 'page 3 note');
  // Far away, nothing shows; back at the start, page 1's overlays do.
  await button(screen, 'Last').tap();
  await expectPage(screen, 100, 100);
  for (const id of ['sign', 'pin', 'note']) {
    await expect(screen.getByTestId(`overlay-${id}`)).not.toBeInViewport();
  }
  await button(screen, 'First').tap();
  await expectPage(screen, 1, 100);
  await tapOverlay(screen, 'sign', 'sign here');
  // The viewer resizing (the search bar opens) moves the page and them.
  await button(screen, 'Find').tap();
  await tapOverlay(screen, 'pin', 'pin');
  await button(screen, 'Find').tap();
  // Zoomed in, panned to the page's top-left: the field grew with the page.
  await button(screen, '2.5×').tap();
  await expectEvent(screen, 'scale: 2.50 (#1)');
  await panToTopLeft(screen);
  const zoomed = await sign.boundingBox();
  expect(zoomed!.width).toBeGreaterThan(box!.width * 2);
  await tapOverlay(screen, 'sign', 'sign here');
  await button(screen, '1×').tap();
  // Paged: PDFKit zooms each page in its own scroll view on iOS.
  await setLayout(screen, 'Paged');
  await tapOverlay(screen, 'pin', 'pin');
  await button(screen, '2.5×').tap();
  await expectEvent(screen, /^scale: 2\.50 /);
  await panToTopLeft(screen);
  await tapOverlay(screen, 'sign', 'sign here');
  await button(screen, '1×').tap();
  // Right to left, then facing pages: page 1 sits elsewhere, they follow.
  await setLayout(screen, 'RTL');
  await tapOverlay(screen, 'pin', 'pin');
  await tapOverlay(screen, 'sign', 'sign here');
  await setLayout(screen, 'Pairs');
  await tapOverlay(screen, 'pin', 'pin');
  await tapOverlay(screen, 'sign', 'sign here');
});

/** All 24 plain views of the overlay-reuse screen, each on screen. */
async function expectCells(screen: Screen) {
  await expect(screen.getByText(/^Cell \d+$/, { visible: true })).toHaveCount(
    24,
  );
  for (let cell = 1; cell <= 24; cell++) {
    await expect(screen.getByText(`Cell ${cell}`)).toBeInViewport();
  }
}

test('plain views rendered in place of page overlays all show', async ({
  app,
  device,
  screen,
}) => {
  // iOS recycles a removed view at once: a plain view made from an overlay
  // that kept its transform, or stayed hidden, would be missing (#136). The
  // bundled sample has four overlays on page 1 and four on page 2.
  const overlay = (id: string) => screen.getByText(`Overlay ${id}`);
  const status = (text: string) => screen.getByText(text);
  const expectFirstPageOverlays = async () => {
    for (const id of ['1.1', '1.2', '1.3', '1.4']) {
      await expect(overlay(id)).toBeInViewport();
    }
  };
  await launchWithLink({ app, device }, 'overlay-reuse');
  await expect(status('overlays 1 / 3')).toBeVisible({ timeout: LOAD_TIMEOUT });
  await expectFirstPageOverlays();
  // A full-screen modal takes the viewer out of its window; its overlays are
  // back on their pages afterwards.
  await button(screen, 'Cover').tap();
  await button(screen, 'Uncover').tap();
  await expect(button(screen, 'Uncover')).toHaveCount(0);
  await expectFirstPageOverlays();
  // Reordered overlays leave the layer and return to it in one mount.
  await button(screen, 'Reverse').tap();
  await hold(1_000);
  await expectFirstPageOverlays();
  // Without a source the document goes, and its overlays with it.
  await button(screen, 'Source').tap();
  await expect(overlay('1.1')).not.toBeInViewport();
  await expect(overlay('1.4')).not.toBeInViewport();
  await button(screen, 'Source').tap();
  await expectFirstPageOverlays();
  // The overlays go, the viewer stays.
  await button(screen, 'Swap').tap();
  await expect(status('cells-in-viewer 1 / 3')).toBeVisible();
  await expectCells(screen);
  // The viewer goes with its overlays.
  await button(screen, 'Overlays').tap();
  await expectFirstPageOverlays();
  await button(screen, 'Close').tap();
  await expect(status('cells-only 1 / 3')).toBeVisible();
  await expectCells(screen);
  // The other pages' overlays placed, the first page's hidden.
  await button(screen, 'Overlays').tap();
  await expectFirstPageOverlays();
  await button(screen, 'Last').tap();
  await expect(status('overlays 3 / 3')).toBeVisible();
  await expect(overlay('1.1')).not.toBeInViewport();
  await button(screen, 'Swap').tap();
  await expect(status('cells-in-viewer 3 / 3')).toBeVisible();
  await expectCells(screen);
});

test('scrollEnabled={false}: drags do nothing, code and taps still work', async ({
  app,
  device,
  screen,
}) => {
  await openEntry({ app, device, screen }, 'fixture-medium');
  await expectPage(screen, 1, 100, LOAD_TIMEOUT);
  await button(screen, 'Drag on').tap();
  await expect(button(screen, 'Drag off')).toBeVisible();
  for (let i = 0; i < 3; i++) await fling(screen, 'up');
  await hold(1_500);
  await expectPage(screen, 1, 100);
  await button(screen, '+10').tap();
  await expectPage(screen, 11, 100);
  await screen.tapAt(await viewerPoint(screen, 0.5, 0.6));
  await expectEvent(screen, /^tap: page 11 at /);
  // Paged: no page turns either.
  await setLayout(screen, 'Paged');
  await fling(screen, 'up');
  await hold(1_500);
  await expectPage(screen, 11, 100);
  // A page reached after the prop was set, zoomed in: a drag does not pan.
  await button(screen, '+10').tap();
  await expectPage(screen, 21, 100);
  await button(screen, '2.5×').tap();
  await expectEvent(screen, /^scale: 2\.50 /);
  const point = await viewerPoint(screen, 0.5, 0.6);
  await screen.tapAt(point);
  await expectEvent(screen, /^tap: page 21 at /);
  await expect(tapCount(screen)).toHaveText('taps: 2');
  const before = await eventText(screen);
  await screen.swipe({
    from: await viewerPoint(screen, 0.5, 0.75),
    to: await viewerPoint(screen, 0.5, 0.35),
    duration: 300,
  });
  await hold(1_500);
  // The same point still hits the same page point.
  await screen.tapAt(point);
  await expect(tapCount(screen)).toHaveText('taps: 3');
  expect(await eventText(screen)).toBe(before);
  await button(screen, '1×').tap();
  // On again: dragging turns the page.
  await button(screen, 'Drag off').tap();
  await expect(button(screen, 'Drag on')).toBeVisible();
  await turnPage(screen, 'up', 22, 100);
});

test('scrollEnabled={false} inside a ScrollView: the drag scrolls the parent', async ({
  app,
  screen,
}) => {
  await app.open();
  await openTab(screen, 'Embedded');
  const pdf = screen.getByTestId('embedded-pdf');
  await expect(button(screen, 'Inner scroll off')).toBeVisible();
  await expect(screen.getByText('Document page 1')).toBeVisible({
    timeout: LOAD_TIMEOUT,
  });
  await expect(screen.getByText('End of form')).not.toBeInViewport();
  // Control: with inner scrolling on, the same drag scrolls the document.
  await button(screen, 'Inner scroll off').tap();
  await expect(button(screen, 'Inner scroll on')).toBeVisible();
  await expect
    .poll(
      async () => {
        await pdf.swipe({ direction: 'down' });
        return screen.getByText('Document page 1').count();
      },
      { timeout: 20_000, intervals: [500] },
    )
    .toBe(0);
  await expect(screen.getByText('End of form')).not.toBeInViewport();
  // Off: the drag scrolls the form.
  await button(screen, 'Inner scroll on').tap();
  await expect(button(screen, 'Inner scroll off')).toBeVisible();
  await pdf.swipe({ direction: 'down' });
  await expect(screen.getByText('End of form')).toBeInViewport({
    timeout: 5_000,
  });
});
