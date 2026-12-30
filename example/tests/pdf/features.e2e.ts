// The documented features beyond loading and moving: search, the outline,
// page images and sizes, annotations, dark pages and what screen readers get.

import type { Device } from '@e2e-dev/mobile';
import type { Screen } from 'e2e';
import { expect, test } from '../support/fixtures';
import { androidSdk, replaceText, typeText } from '../support/host';
import { type Colour, colourCounts, measure } from '../support/pixels';
import {
  backToList,
  button,
  errorCode,
  expectDrawn,
  expectEvent,
  expectPage,
  hold,
  LOAD_TIMEOUT,
  openEntry,
  openFromList,
  pdfView,
} from '../support/viewer';

/** Replaces the search field's text (a new query replaces the search). */
async function search(device: Device, screen: Screen, query: string) {
  await replaceText(device, screen.getByTestId('search-input'), query);
}

test('search finds matches, steps and wraps through them, and reports none', async ({
  app,
  device,
  screen,
}) => {
  // Every page of `outline` starts with "Page N" and the filler never says
  // "page": "Page 1" is on pages 1, 10, 11 and 12, "Page 7" only on 7.
  await openEntry({ app, device, screen }, 'fixture-outline');
  await expectPage(screen, 1, 12, LOAD_TIMEOUT);
  await button(screen, 'Find').tap();
  const status = screen.getByTestId('search-status');
  await search(device, screen, 'Page 1');
  // The first match at or after the current page becomes current.
  await expect(status).toHaveText('1 / 4', { timeout: 15_000 });
  await expectPage(screen, 1, 12);
  // Custom highlight colours apply to the shown matches at once.
  await button(screen, 'Yellow').tap();
  await expect(button(screen, 'Blue')).toBeVisible();
  await expectDrawn(app, screen, 'search-blue');
  await button(screen, 'Blue').tap();
  await expect(button(screen, 'Yellow')).toBeVisible();
  await button(screen, 'Next').tap();
  await expect(status).toHaveText('2 / 4');
  await expectPage(screen, 10, 12);
  await button(screen, 'Prev').tap();
  await expect(status).toHaveText('1 / 4');
  await expectPage(screen, 1, 12);
  // Wraps backwards to the last match.
  await button(screen, 'Prev').tap();
  await expect(status).toHaveText('4 / 4');
  await expectPage(screen, 12, 12);
  // A new query replaces the search; matching ignores case.
  await search(device, screen, 'pAGE 7');
  await expect(status).toHaveText('1 / 1', { timeout: 15_000 });
  await expectPage(screen, 7, 12);
  await search(device, screen, 'zzzzqq');
  await expect(status).toHaveText('0 / 0', { timeout: 15_000 });
});

test("getSearchResults lists the matches; goToSearchResult moves to one's page", async ({
  app,
  device,
  screen,
}) => {
  await openEntry({ app, device, screen }, 'fixture-outline');
  await expectPage(screen, 1, 12, LOAD_TIMEOUT);
  await button(screen, 'Find').tap();
  const status = screen.getByTestId('search-status');
  const summary = screen.getByTestId('search-results');
  await button(screen, 'List').tap();
  await expect(summary).toHaveText(/^0 results/);
  await search(device, screen, 'Page 1');
  await expect(status).toHaveText('1 / 4', { timeout: 15_000 });
  await button(screen, 'List').tap();
  await expect(summary).toHaveText(/^4 results/);
  // The rest of the row is off a phone's screen.
  for (const [index, page] of [1, 10].entries()) {
    await expect(
      screen.getByRole(
        'button',
        new RegExp(`^${index + 1}: p${page} \\d+,\\d+$`),
      ),
    ).toHaveCount(1);
  }
  await screen.getByRole('button', /^2: p10 /).tap();
  await expect(status).toHaveText('2 / 4');
  await expectPage(screen, 10, 12);
  await button(screen, 'Next').tap();
  await expect(status).toHaveText('3 / 4');
});

test("getPageText reads the shown page's text", async ({
  app,
  device,
  screen,
}) => {
  await openEntry({ app, device, screen }, 'bundled');
  await expectPage(screen, 1, 3, LOAD_TIMEOUT);
  await button(screen, 'Text').tap();
  // The same text, but PDFKit leaves out the ends of two lines that run off
  // the page.
  const isIos = device.unstable_raw.platform === 'ios';
  await expectEvent(
    screen,
    isIos
      ? 'text p1: 6020 chars, d281c252 "Page 1\\nreprehenderit lor"'
      : 'text p1: 6034 chars, c3f94bba "Page 1\\nreprehenderit lor"',
  );
  await button(screen, 'Last').tap();
  await expectPage(screen, 3, 3);
  await button(screen, 'Text').tap();
  await expectEvent(screen, /^text p3: 60\d\d chars, [\da-f]{8} "Page 3\\n/);
});

test('a search on a long document, cleared and retyped, leaves the reader where they are', async ({
  app,
  device,
  screen,
}) => {
  // Each read of the iOS screen has PDFKit join the text of every page, on
  // the main thread: over 15 s for 1,000 pages on a CI runner.
  const isIos = device.unstable_raw.platform === 'ios';
  const count = isIos ? 100 : 1000;
  await openEntry(
    { app, device, screen },
    isIos ? 'fixture-medium' : 'fixture-outline-large',
  );
  await expectPage(screen, 1, count, LOAD_TIMEOUT);
  await button(screen, 'Last').tap();
  await expectPage(screen, count, count);
  await button(screen, 'Find').tap();
  const input = screen.getByTestId('search-input');
  // Cleared mid-search: nothing moves.
  await replaceText(device, input, 'l');
  await replaceText(device, input, '');
  await hold(2_000);
  await expectPage(screen, count, count);
  // Typed letter by letter, each letter a new search.
  for (const letter of 'lorem') await typeText(device, letter);
  await expect(screen.getByTestId('search-status')).toHaveText(
    /^\d+ \/ [1-9]\d*$/,
    { timeout: 60_000 },
  );
  await expectPage(screen, count, count);
});

test('the outline lists every entry and each kind of destination jumps to its page', async ({
  app,
  device,
  screen,
}) => {
  await openEntry({ app, device, screen }, 'fixture-outline');
  await expectPage(screen, 1, 12, LOAD_TIMEOUT);
  const open = async () => {
    await button(screen, 'TOC').tap();
    await expect(screen.getByText('Contents (10)')).toBeVisible();
  };
  await open();
  // Nesting, and titles in other scripts, arrive intact.
  await expect(screen.getByText('• Introduction — overview')).toBeVisible();
  await expect(
    screen.getByRole('button', 'Rozdział 1: Zażółć gęślą jaźń'),
  ).toBeVisible();
  await expect(screen.getByRole('button', 'الفصل الثاني')).toBeVisible();
  const jumps: [string, number][] = [
    ['Głęboko', 6],
    ['1.1 Named (name tree)', 4],
    ['1.3 Named dictionary', 7],
    ['الفصل الثاني', 8],
    ['Last page', 12],
  ];
  // A name from the catalog's /Dests: PDFKit does not resolve it.
  if (device.unstable_raw.platform === 'android') {
    jumps.push(['1.2 Named (catalog Dests)', 5]);
  }
  for (const [title, page] of jumps) {
    await screen.getByRole('button', title).tap();
    await expectPage(screen, page, 12);
    await open();
  }
  // An entry without a destination does nothing; the panel stays.
  await screen.getByRole('button', 'No destination').tap();
  await expect(screen.getByText('Contents (10)')).toBeVisible();
  await screen.getByText('Close').tap();
  // The same outline from compressed object streams.
  await backToList(screen);
  await openFromList(screen, 'fixture-outline-compressed');
  await expectPage(screen, 1, 12, LOAD_TIMEOUT);
  await open();
  await screen.getByRole('button', 'Głęboko').tap();
  await expectPage(screen, 6, 12);
  // A document without one.
  await backToList(screen);
  await openFromList(screen, 'bundled');
  await expectPage(screen, 1, 3, LOAD_TIMEOUT);
  await button(screen, 'TOC').tap();
  await expect(screen.getByText('This document has no outline.')).toBeVisible();
  await screen.getByText('Close').tap();
});

test('renderPage and getPageSizes: crop boxes and rotation, PNG and JPEG', async ({
  app,
  device,
  screen,
}) => {
  await openEntry({ app, device, screen }, 'fixture-page-boxes');
  await expectPage(screen, 1, 7, LOAD_TIMEOUT);
  await button(screen, 'Sizes').tap();
  // CropBox sizes in points, rotation applied (portrait, landscape, …).
  await expectEvent(screen, PAGE_BOX_SIZES);
  await button(screen, 'Image').tap();
  // Page 1 is 612 × 792 pt: 300 px wide is 388 px tall. The first is a PNG.
  await expectEvent(screen, /^image p1: 300x388 png \(\d+ ms\)$/);
  const image = screen.getByTestId('page-image');
  await expect(image).toBeVisible();
  await image.tap();
  await expect(image).toHaveCount(0);
  // Android: the first goToPage(6) on this fixture reports page 6 (see the
  // test above).
  await button(screen, 'Last').tap();
  if (device.unstable_raw.platform === 'android') {
    await expectPage(screen, 6, 7);
    await button(screen, 'Last').tap();
  }
  await expectPage(screen, 7, 7);
  await button(screen, 'Image').tap();
  // Page 7 is 500 × 300 pt; the second render is a JPEG.
  await expectEvent(screen, /^image p7: 300x180 jpg \(\d+ ms\)$/);
});

test('the first goToPage(last) on page-boxes lands on its short last page', async ({
  app,
  device,
  screen,
}) => {
  // Android: the first goToPage(6) reports page 6 of 7; a second call
  // reports 7. Android lays pages out from the first page's size and
  // corrects each as it renders (docs/limitations.md), so the first jump
  // across pages of other sizes stops short (E2E_TEST_MATRIX.md, known issues).
  test.fail(
    device.unstable_raw.platform === 'android',
    'Android: the first goToPage(last) on page-boxes stops on page 6 (docs/limitations.md)',
  );
  await openEntry({ app, device, screen }, 'fixture-page-boxes');
  await expectPage(screen, 1, 7, LOAD_TIMEOUT);
  await button(screen, 'Last').tap();
  await expectPage(screen, 7, 7);
});

test(
  'renderPage and getPageSizes on a password-protected copy',
  { tags: ['any-renderer'] },
  async ({ app, device, screen }) => {
    // Android reads encrypted documents through another code path.
    await openEntry({ app, device, screen }, 'fixture-page-boxes-encrypted');
    await expect(errorCode(screen)).toHaveText('password-required', {
      timeout: LOAD_TIMEOUT,
    });
    await button(screen, 'Try fixture').tap();
    await expectPage(screen, 1, 7, 15_000);
    await button(screen, 'Sizes').tap();
    await expectEvent(screen, PAGE_BOX_SIZES);
    await button(screen, 'Image').tap();
    await expectEvent(screen, /^image p1: 300x388 png \(\d+ ms\)$/);
  },
);

const PAGE_BOX_SIZES =
  /^sizes 7: 612x792 842x595 500x600 792x400 300x400 595x842 500x300 \(\d+ ms\)$/;

test(
  'annotations render per the documented platform matrix',
  { tags: ['any-renderer'] },
  async ({ app, device, renderer, screen }) => {
    // The `annotations` fixture: one annotation of each kind, each in its own
    // colour. docs/api-design.md "Annotations": iOS draws every kind, and so
    // does Android before 15, where the library draws them; Android 15–16
    // draws form fields, highlight, FreeText and Text, 17+ also Stamp;
    // shapes, lines and ink (red, orange, green here) never.
    await openEntry({ app, device, screen }, 'fixture-annotations');
    await expectPage(screen, 1, 1, LOAD_TIMEOUT);
    const present: Colour[] = ['yellow', 'blue'];
    const absent: Colour[] = [];
    if (device.unstable_raw.platform === 'ios' || renderer === 'legacy') {
      present.push('red', 'orange', 'green', 'purple');
    } else {
      absent.push('red', 'orange', 'green');
      (androidSdk(device) >= 37 ? present : absent).push('purple');
    }
    let counts: Record<Colour, number> | null = null;
    await expect
      .poll(
        async () => {
          counts = await colourCounts(app, pdfView(screen), 'annotations');
          return present.filter((colour) => counts![colour] < MIN_PIXELS);
        },
        { timeout: 15_000, intervals: [1_000] },
      )
      .toEqual([]);
    for (const colour of absent) {
      expect(counts![colour], `${colour} should not be drawn`).toBeLessThan(
        MIN_PIXELS / 10,
      );
    }
  },
);

/** Pixels of a colour that make an annotation drawn: iOS screenshots are in points, where the blue line and text measured 185. */
const MIN_PIXELS = 60;

test('colorScheme="dark" draws dark pages', async ({ app, screen }) => {
  await app.open();
  await button(screen, 'Embedded').tap();
  const pdf = screen.getByTestId('embedded-pdf');
  await expect(pdf).toBeVisible({ timeout: LOAD_TIMEOUT });
  await expect
    .poll(async () => (await measure(app, pdf, 'light')).paper, {
      timeout: 15_000,
      intervals: [1_000],
    })
    .toBeGreaterThan(0.4);
  await button(screen, 'Dark off').tap();
  await expect(button(screen, 'Dark on')).toBeVisible();
  // Inverted: the paper is gone and most of the page is dark.
  await expect
    .poll(async () => (await measure(app, pdf, 'dark')).paper, {
      timeout: 15_000,
      intervals: [1_000],
    })
    .toBeLessThan(0.05);
  expect((await measure(app, pdf, 'dark-ink')).ink).toBeGreaterThan(0.4);
  // And back, while the document stays shown.
  await button(screen, 'Dark on').tap();
  await expect(button(screen, 'Dark off')).toBeVisible();
  await expect
    .poll(async () => (await measure(app, pdf, 'light-again')).paper, {
      timeout: 15_000,
      intervals: [1_000],
    })
    .toBeGreaterThan(0.4);
  await expect(screen.getByText('Document page 1')).toBeVisible();
});

test(
  'screen readers get each page as one element with its label (Android)',
  { platforms: ['android'] },
  async ({ app, device, screen }) => {
    await openEntry({ app, device, screen }, 'fixture-medium');
    await expectPage(screen, 1, 100, LOAD_TIMEOUT);
    await expect(
      screen.getByLabel(/^Page 1 of 100\s[\s\S]*reprehenderit lorem commodo/),
    ).toBeVisible();
    await button(screen, 'Last').tap();
    await expectPage(screen, 100, 100);
    await expect(screen.getByLabel(/^Page 100 of 100\s/)).toBeVisible();
    // pageAccessibilityLabel: the Embedded screen's Polish label.
    await button(screen, 'Embedded').tap();
    await expect(screen.getByLabel(/^Strona 1 z 3\s/)).toBeVisible({
      timeout: LOAD_TIMEOUT,
    });
  },
);

test(
  "screen readers get PDFKit's text elements (iOS)",
  { platforms: ['ios'] },
  async ({ app, device, screen }) => {
    await openEntry({ app, device, screen }, 'bundled');
    await expectPage(screen, 1, 3, LOAD_TIMEOUT);
    await expect(screen.getByText('Page 1')).toBeVisible();
    await expect(
      screen.getByText(/^reprehenderit lorem commodo est est magna/),
    ).toBeVisible();
  },
);

test(
  'PdfCapabilities.get() matches the renderer, before any document opens',
  // The legacy suite runs it too: there only passwords is true.
  { tags: ['any-renderer'] },
  async ({ app, renderer, screen }) => {
    await app.open();
    const value = renderer === 'legacy' ? 'false' : 'true';
    await expect(screen.getByTestId('capabilities')).toHaveText(
      `search: ${value} · textSelection: ${value} · formFilling: ${value} · passwords: true`,
      { timeout: 10_000 },
    );
  },
);
