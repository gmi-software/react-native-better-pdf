// The example's Viewer tab, as the tests see it. Locators use the testIDs in
// example/screens/ViewerScreen.tsx and the toolbar buttons' titles.

import type { Device } from '@e2e-dev/mobile';
import type { App, Locator, Screen } from 'e2e';
import { BUNDLE_ID, iosLaunchArguments } from './host';
import { expect } from 'e2e';
import { type Coverage, measure, pageFrame } from './pixels';

/** The first open of a fixture downloads it onto the device. */
export const LOAD_TIMEOUT = 60_000;

/** For the state after an action. One read of the screen can take over 5 s on a hosted macOS runner. */
const STATE_TIMEOUT = process.env.CI ? 45_000 : 15_000;

/** A toolbar button by its exact title ("Last", "2.5×", "‹ Back"). */
export function button(screen: Screen, title: string): Locator {
  return screen.getByRole('button', title);
}

/** "3 / 100" once a document is loaded, the entry's title before. */
export function pageLabel(screen: Screen): Locator {
  return screen.getByTestId('page-label');
}

/** onLoad's file, link presses, page taps, scale and selection events. */
export function lastEvent(screen: Screen): Locator {
  return screen.getByTestId('last-event');
}

/** "taps: 2": page taps since the entry was opened, also those a later event replaced on the event line. */
export function tapCount(screen: Screen): Locator {
  return screen.getByTestId('tap-count');
}

/** The `PdfError.code` of a failed load. */
export function errorCode(screen: Screen): Locator {
  return screen.getByTestId('error-code');
}

/** The box PdfView renders into (testID goes on its clipping view). */
export function pdfView(screen: Screen): Locator {
  return screen.getByTestId('pdf-view');
}

/**
 * Launches the app fresh on one of the example's links
 * (`betterpdfexample://<path>`). Android opens the link; iOS passes it as the
 * `-BetterPdfLink` launch argument, since a simulator asks "Open in …?" for a
 * link from outside (twice, with agent-device).
 */
export async function launchWithLink(
  { app, device }: { app: App; device: Device },
  path: string,
): Promise<void> {
  if (device.unstable_raw.platform === 'ios') {
    await device.openApp(BUNDLE_ID, {
      relaunch: true,
      launchArguments: [
        ...iosLaunchArguments(),
        '-BetterPdfLink',
        `betterpdfexample://${path}`,
      ],
    });
  } else {
    await app.open();
    await app.open(`/${path}`);
  }
}

/**
 * Launches the app fresh and opens the Viewer tab's entry with this id
 * (`DOCUMENTS` in example/documents.ts) through its `open?entry=<id>` link.
 * Opening from the list is covered in tests/lifecycle.e2e.ts.
 */
export async function openEntry(
  context: { app: App; device: Device; screen: Screen },
  id: string,
): Promise<void> {
  await launchWithLink(context, `open?entry=${id}`);
  // The viewer's toolbar replaces the list.
  await expect(button(context.screen, '‹ Back')).toBeVisible({
    timeout: STATE_TIMEOUT,
  });
}

/** Waits for `onPageChange` to report this page (1-based) of `count`. */
export async function expectPage(
  screen: Screen,
  page: number,
  count: number,
  timeout = STATE_TIMEOUT,
): Promise<void> {
  await expect(pageLabel(screen)).toHaveText(`${page} / ${count}`, { timeout });
}

/** The page the label shows (1-based); 0 before onLoad. */
export async function currentPage(screen: Screen): Promise<number> {
  const match = /^(\d+) \/ \d+$/.exec(
    (await pageLabel(screen).textContent())?.trim() ?? '',
  );
  return match ? Number(match[1]) : 0;
}

export interface ViewportStatus {
  page: number;
  y: number;
  scale: number;
  isAtEnd: boolean;
}

/** `onViewportChange`'s last event, from "p 3 · y 120 · 1.00x · end". */
export async function readViewport(
  screen: Screen,
): Promise<ViewportStatus | null> {
  const text =
    (await screen.getByTestId('viewport-status').textContent())?.trim() ?? '';
  const match = /^p (\d+) · y (-?\d+) · ([\d.]+)x( · end)?$/.exec(text);
  if (match == null) return null;
  return {
    page: Number(match[1]),
    y: Number(match[2]),
    scale: Number(match[3]),
    isAtEnd: match[4] !== undefined,
  };
}

/** The viewer's frame; fails when it has none. */
export async function viewerBox(screen: Screen) {
  const box = await pdfView(screen).boundingBox();
  if (box == null) throw new Error('the viewer has no frame');
  return box;
}

/** A point of the viewer, as fractions of its width and height. */
export async function viewerPoint(screen: Screen, fx: number, fy: number) {
  const box = await viewerBox(screen);
  return { x: box.x + box.width * fx, y: box.y + box.height * fy };
}

/**
 * Asserts the viewer shows rendered page content, not the grey canvas, a
 * blank page, a spinner or an error (see support/pixels.ts). Polls, as tiles
 * arrive after the page events.
 */
export async function expectDrawn(
  app: App,
  screen: Screen,
  label: string,
): Promise<void> {
  let last: Coverage | null = null;
  await expect
    .poll(
      async () => {
        last = await measure(app, pdfView(screen), label);
        return last.detail > MIN_DETAIL;
      },
      {
        timeout: STATE_TIMEOUT,
        intervals: [1_000],
        message: `${label}: nothing drawn`,
      },
    )
    .toBe(true)
    .catch((error: unknown) => {
      throw new Error(
        `${String(error)}\nlast coverage: ${JSON.stringify(last)}`,
      );
    });
}

/** 2.5× the error card's detail, under half of the lightest drawn page's. */
export const MIN_DETAIL = 0.05;

/**
 * A point on the page shown at the top of the viewer, in PDF points from the
 * page's top-left, for a page `pageWidth` points wide at 1×. The page's frame
 * is read from a screenshot (page against the grey canvas): PDFKit fits the
 * widest page of a document to the view, so a portrait page next to a
 * landscape one is narrower than the view and centred.
 */
export async function pagePoint(
  app: App,
  screen: Screen,
  x: number,
  yFromTop: number,
  pageWidth = 595,
) {
  const frame = await pageFrame(app, pdfView(screen), 'page-frame');
  const scale = frame.width / pageWidth;
  return { x: frame.x + x * scale, y: frame.y + yFromTop * scale };
}

/** The layout button's titles, in the order a tap cycles through them. */
export const LAYOUTS = [
  'Vertical',
  'Horizontal',
  'Paged',
  'Paged H',
  'RTL',
  'Paged RTL',
  'Pairs',
  'Book',
] as const;
export type Layout = (typeof LAYOUTS)[number];

/** The fit button's titles, in cycle order. */
export const FITS = ['Fit auto', 'Fit W', 'Fit H', 'Fit P'] as const;
export type Fit = (typeof FITS)[number];

async function cycleTo<T extends string>(
  screen: Screen,
  titles: readonly T[],
  to: T,
): Promise<void> {
  let current: T | undefined;
  for (const title of titles) {
    if ((await button(screen, title).count()) > 0) current = title;
  }
  if (current === undefined) {
    throw new Error(`none of ${titles.join(', ')} is on screen`);
  }
  let index = titles.indexOf(current);
  while (titles[index] !== to) {
    await button(screen, titles[index]!).tap();
    index = (index + 1) % titles.length;
    await expect(button(screen, titles[index]!)).toBeVisible();
  }
}

/** Taps the layout button until it shows `to` (the screen keeps its page). */
export function setLayout(screen: Screen, to: Layout): Promise<void> {
  return cycleTo(screen, LAYOUTS, to);
}

/** Taps the fit button until it shows `to`. */
export function setFit(screen: Screen, to: Fit): Promise<void> {
  return cycleTo(screen, FITS, to);
}

/** Waits until onViewportChange's line ("p 3 · y 120 · 1.00x · end") matches. */
export async function expectViewport(
  screen: Screen,
  pattern: RegExp,
  timeout = STATE_TIMEOUT,
): Promise<void> {
  await expect(screen.getByTestId('viewport-status')).toHaveText(pattern, {
    timeout,
  });
}

/** The viewport line as shown. */
export async function viewportText(screen: Screen): Promise<string> {
  return (
    (await screen.getByTestId('viewport-status').textContent())?.trim() ?? ''
  );
}

/** Waits for the viewport line to settle: the same text twice, 1 s apart. */
export async function settledViewport(screen: Screen): Promise<string> {
  let previous = '';
  await expect
    .poll(
      async () => {
        const now = await viewportText(screen);
        const same = now === previous;
        previous = now;
        return same;
      },
      { timeout: STATE_TIMEOUT, intervals: [1_000] },
    )
    .toBe(true);
  return previous;
}

type Direction = 'up' | 'down' | 'left' | 'right';

/**
 * A fast swipe across the viewer that moves the content `direction`
 * (`up` shows what is below, `left` what is to the right).
 */
export async function fling(
  screen: Screen,
  direction: Direction,
  duration = 150,
): Promise<void> {
  const box = await viewerBox(screen);
  const at = (fx: number, fy: number) => ({
    x: box.x + box.width * fx,
    y: box.y + box.height * fy,
  });
  const path = {
    up: [at(0.5, 0.8), at(0.5, 0.3)],
    down: [at(0.5, 0.3), at(0.5, 0.8)],
    left: [at(0.85, 0.5), at(0.15, 0.5)],
    right: [at(0.15, 0.5), at(0.85, 0.5)],
  }[direction];
  await screen.swipe({ from: path[0]!, to: path[1]!, duration });
}

/**
 * One page turn in a paged layout. A swipe the device drops (the page did
 * not move) is sent again, twice at most; a swipe that turns past `page`
 * still fails, as the page asked for never shows.
 */
export async function turnPage(
  screen: Screen,
  direction: Direction,
  page: number,
  count: number,
): Promise<void> {
  const before = await currentPage(screen);
  for (let attempt = 0; attempt < 3; attempt++) {
    await fling(screen, direction);
    try {
      await expectPage(screen, page, count, 5_000);
      return;
    } catch (error) {
      if ((await currentPage(screen)) !== before) throw error;
    }
  }
  await expectPage(screen, page, count, 1_000);
}

/** The Stats overlay's text (getStats()), closed again after reading. */
export async function readStats(screen: Screen): Promise<string> {
  await button(screen, 'Stats').tap();
  const stats = screen.getByTestId('stats');
  await expect(stats).toBeVisible();
  const text = (await stats.textContent()) ?? '';
  await stats.tap();
  await expect(stats).toHaveCount(0);
  return text;
}

/**
 * From the Viewer tab's list, opens the entry with this id in the running
 * app (no relaunch), scrolling the list to it.
 */
export async function openFromList(screen: Screen, id: string): Promise<void> {
  const row = screen.getByTestId(`entry-${id}`);
  // The list has ~70 rows: long strides down first, short ones back up
  // if a stride carried the row past the screen.
  try {
    await screen.scrollUntilVisible(row, { momentum: 'fast', timeout: 60_000 });
  } catch {
    await screen.scrollUntilVisible(row, { direction: 'up', timeout: 60_000 });
  }
  await row.tap();
  await expect(button(screen, '‹ Back')).toBeVisible({
    timeout: STATE_TIMEOUT,
  });
}

/** Back from the viewer to the list. */
export async function backToList(screen: Screen): Promise<void> {
  await button(screen, '‹ Back').tap();
  await expect(button(screen, '‹ Back')).toHaveCount(0);
}

/** A tab of the example's tab bar: Viewer, Embedded, Offline, Docs, Bench, Demo. */
export async function openTab(
  screen: Screen,
  tab: 'Viewer' | 'Embedded' | 'Offline' | 'Docs' | 'Demo',
): Promise<void> {
  await button(screen, tab).tap();
}

/** The last-event line, once it matches. */
export async function expectEvent(
  screen: Screen,
  pattern: RegExp | string,
  timeout = STATE_TIMEOUT,
): Promise<void> {
  await expect(lastEvent(screen)).toHaveText(pattern, { timeout });
}

/** The last-event line as shown. */
export async function eventText(screen: Screen): Promise<string> {
  return (await lastEvent(screen).textContent())?.trim() ?? '';
}

/** Waits a fixed time for something that must not happen (no event to wait on). */
export function hold(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Ends the app's process and starts it again on its first tab. App data
 * stays: persistent cache copies survive, session copies do not.
 */
export async function relaunch(device: Device): Promise<void> {
  await device.openApp(BUNDLE_ID, {
    relaunch: true,
    launchArguments:
      device.unstable_raw.platform === 'ios' ? iosLaunchArguments() : [],
  });
}

/**
 * Scrolls until a button is wholly on screen, then taps it (lists taller
 * than the screen). Wholly: a button cut off at the screen's edge counts as
 * visible, and a tap at its centre would miss it. The band excludes the
 * tab bar at the top.
 */
export async function tapInView(
  device: Device,
  screen: Screen,
  title: string,
): Promise<void> {
  const target = button(screen, title);
  const { height } = await device.viewport();
  let lastY: number | undefined;
  let unmoved = 0;
  for (let attempt = 0; attempt < 16; attempt++) {
    const box = (await target.count()) > 0 ? await target.boundingBox() : null;
    // Two swipes that move nothing: the list ends here, outside the band.
    unmoved = box != null && box.y === lastY ? unmoved + 1 : 0;
    lastY = box?.y;
    if (unmoved === 2) {
      // A tap while the list still bounces back only stops it.
      await hold(500);
      break;
    }
    if (
      box != null &&
      box.y >= height * 0.15 &&
      box.y + box.height <= height * 0.9
    ) {
      break;
    }
    // Off screen: below first, then above. On screen but cut off: towards it.
    const direction =
      box != null
        ? box.y < height * 0.15
          ? 'up'
          : 'down'
        : attempt < 6
          ? 'down'
          : 'up';
    await screen.swipe({ direction });
  }
  await target.tap();
}
