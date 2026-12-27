// The viewer across mounts, source changes, backgrounding and rotation. Each
// "open" in the example mounts a new PdfView; "‹ Back" unmounts it.

import { afterEach, describe, expect, test } from '../support/fixtures';
import { BUNDLE_ID, replaceText } from '../support/host';
import {
  backToList,
  button,
  expectEvent,
  expectDrawn,
  expectPage,
  LOAD_TIMEOUT,
  openEntry,
  openTab,
  pageLabel,
  readViewport,
  viewerBox,
} from '../support/viewer';

test('documents opened one after another each load fully', async ({
  app,
  screen,
}) => {
  const documents = [
    { id: 'bundled', pages: 3 },
    { id: 'fixture-outline', pages: 12 },
    { id: 'fixture-medium', pages: 100 },
    { id: 'fixture-links', pages: 3 },
  ];
  await app.open();
  for (const { id, pages } of documents) {
    const row = screen.getByTestId(`entry-${id}`);
    await screen.scrollUntilVisible(row, { timeout: 60_000 });
    await row.tap();
    await expectPage(screen, 1, pages, LOAD_TIMEOUT);
    await button(screen, 'Last').tap();
    await expectPage(screen, pages, pages);
    await button(screen, '‹ Back').tap();
  }
});

test('mounting and unmounting the viewer 10 times keeps it working', async ({
  app,
  screen,
}) => {
  await app.open();
  for (let cycle = 0; cycle < 10; cycle++) {
    await screen.getByTestId('entry-bundled').tap();
    await expectPage(screen, 1, 3, LOAD_TIMEOUT);
    await button(screen, '‹ Back').tap();
  }
  await screen.getByTestId('entry-bundled').tap();
  await expectPage(screen, 1, 3, LOAD_TIMEOUT);
  await expectDrawn(app, screen, 'after-10-mounts');
  // getStats() answers from the newest view, for its document. (It is not
  // a check that earlier views released their memory.)
  await button(screen, 'Stats').tap();
  await expect(screen.getByTestId('stats')).toContainText('pages 3');
});

test('an entry opened by a link stays closed when its tab comes back', async ({
  app,
  device,
  screen,
}) => {
  await openEntry({ app, device, screen }, 'bundled');
  await expectPage(screen, 1, 3, LOAD_TIMEOUT);
  await backToList(screen);
  // Leaving the tab unmounts it.
  await openTab(screen, 'Embedded');
  await expect(screen.getByTestId('embedded-pdf')).toBeVisible();
  await openTab(screen, 'Viewer');
  await expect(screen.getByTestId('entry-bundled')).toBeVisible();
  await expect(button(screen, '‹ Back')).toHaveCount(0);
});

test('swapping the source reloads once and keeps initialPage semantics', async ({
  app,
  device,
  screen,
}) => {
  await openEntry({ app, device, screen }, 'medium-page5-swap');
  await expectPage(screen, 5, 100, LOAD_TIMEOUT);
  const loads = screen.getByTestId('load-count');
  const order = screen.getByTestId('event-order');
  await expect(loads).toHaveText('loads: 1');
  // onLoadStart, then onLoad, then the first onPageChange.
  await expect(order).toHaveText('start, load, p5 s1');
  await button(screen, 'Swap').tap();
  await expect(loads).toHaveText('loads: 2', { timeout: LOAD_TIMEOUT });
  await expectPage(screen, 5, 12);
  await expect(order).toHaveText('start, load, p5 s1');
  await button(screen, 'Swap').tap();
  await expect(loads).toHaveText('loads: 3', { timeout: LOAD_TIMEOUT });
  await expectPage(screen, 5, 100);
  await expect(order).toHaveText('start, load, p5 s1');
});

test('a base64 source: equal copies do not reload, swaps do, and every feature works', async ({
  app,
  device,
  screen,
}) => {
  await openEntry({ app, device, screen }, 'base64');
  await expectPage(screen, 1, 12, LOAD_TIMEOUT);
  const loads = screen.getByTestId('load-count');
  await expect(loads).toHaveText('loads: 1');
  await expectEvent(screen, 'file: none');
  // An equal source in a new object, twice.
  await button(screen, 'Same').tap();
  await button(screen, 'Same').tap();
  // A round trip through the native view, so a reload would have started.
  await button(screen, 'Sizes').tap();
  await expectEvent(screen, /^sizes 12: /);
  await expect(loads).toHaveText('loads: 1');
  // Search and page images read the in-memory document.
  await button(screen, 'Find').tap();
  await replaceText(device, screen.getByTestId('search-input'), 'Page 7');
  await expect(screen.getByTestId('search-status')).toHaveText('1 / 1', {
    timeout: 15_000,
  });
  await expectPage(screen, 7, 12);
  await button(screen, 'Image').tap();
  await expectEvent(screen, /^image p7: 300x\d+ png \(\d+ ms\)$/);
  await button(screen, 'Find').tap();
  // Another base64 document, then back.
  await button(screen, 'Swap').tap();
  await expect(loads).toHaveText('loads: 2', { timeout: LOAD_TIMEOUT });
  await expectPage(screen, 1, 1);
  await button(screen, 'Swap').tap();
  await expect(loads).toHaveText('loads: 3', { timeout: LOAD_TIMEOUT });
  await expectPage(screen, 1, 12);
  await button(screen, 'Same').tap();
  await button(screen, 'Sizes').tap();
  await expectEvent(screen, /^sizes 12: /);
  await expect(loads).toHaveText('loads: 3');
});

test('the document survives the app going to the background', async ({
  app,
  device,
  screen,
}) => {
  await openEntry({ app, device, screen }, 'fixture-medium');
  await expectPage(screen, 1, 100, LOAD_TIMEOUT);
  await button(screen, '+10').tap();
  await expectPage(screen, 11, 100);
  await device.home();
  await new Promise((resolve) => setTimeout(resolve, 2_000));
  // Back to the running app, not a fresh launch.
  await device.openApp(BUNDLE_ID);
  await expectPage(screen, 11, 100, 15_000);
  await expectDrawn(app, screen, 'after-background');
  await button(screen, 'Last').tap();
  await expectPage(screen, 100, 100);
});

describe('rotation', () => {
  afterEach(async ({ device }) => {
    await device.setOrientation('portrait');
  });

  test('the page and its drawing survive rotating to landscape and back', async ({
    app,
    device,
    screen,
  }) => {
    await openEntry({ app, device, screen }, 'fixture-medium');
    await expectPage(screen, 1, 100, LOAD_TIMEOUT);
    await button(screen, '+10').tap();
    await expectPage(screen, 11, 100);
    await device.setOrientation('landscape-left');
    await expect
      .poll(async () => (await readViewport(screen))?.page, { timeout: 10_000 })
      .toBe(11);
    await expect(pageLabel(screen)).toHaveText('11 / 100');
    // Android: right after the rotation the viewer's frame in the tree does
    // not match the landscape screenshot (agent-device 0.21.39), so the pixel
    // check runs in landscape on iOS only, and after rotating back on both.
    if (device.unstable_raw.platform === 'ios') {
      // The landscape viewer is a short strip over the page's top margin:
      // bring the text body into it before checking the drawing. First make
      // sure the rotation happened: a simulator can ignore it, and a swipe
      // on the portrait viewer scrolls to the next page.
      await expect
        .poll(
          async () => {
            const { width, height } = await viewerBox(screen);
            return width > height;
          },
          { message: 'the viewer never turned landscape' },
        )
        .toBe(true);
      const box = await viewerBox(screen);
      await screen.swipe({
        from: { x: box.x + box.width / 2, y: box.y + box.height * 0.9 },
        to: { x: box.x + box.width / 2, y: box.y + box.height * 0.1 },
        duration: 600,
      });
      await expectDrawn(app, screen, 'landscape');
    }
    await device.setOrientation('portrait');
    await expectPage(screen, 11, 100);
    await expectDrawn(app, screen, 'portrait-again');
  });
});
