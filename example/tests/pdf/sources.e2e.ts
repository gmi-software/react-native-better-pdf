// Several sources shown as one document (`source={[a, b, …]}`): page
// numbers count across the set, links, the outline, search, sizes and page
// images work on any source, and one failing source fails the whole load,
// naming it.

import { expect, test } from '../support/fixtures';
import { replaceText } from '../support/host';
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
  pagePoint,
  setLayout,
  turnPage,
} from '../support/viewer';

test('links, outline, paging, search, sizes and images span the sources', async ({
  app,
  device,
  screen,
}) => {
  await openEntry({ app, device, screen }, 'sources');
  // links (3) + outline (12) + mixed-sizes (5).
  await expectPage(screen, 1, 20, LOAD_TIMEOUT);
  await expectEvent(screen, 'sources: p1+3 p4+12 p16+5');
  // The first source's link to its page 3 (lower-left of page 1).
  await screen.tapAt(await pagePoint(app, screen, 150, 640));
  await expectPage(screen, 3, 20);
  await setLayout(screen, 'Paged H');
  await expectPage(screen, 3, 20);
  // Across the boundary into the second source.
  await turnPage(screen, 'left', 4, 20);
  await button(screen, 'Last').tap();
  await expectPage(screen, 20, 20);
  await expectDrawn(app, screen, 'sources-last');
  await button(screen, 'First').tap();
  await expectPage(screen, 1, 20);
  // The second source's outline points into that source.
  await button(screen, 'TOC').tap();
  await expect(screen.getByText('Contents (10)')).toBeVisible();
  await screen.getByRole('button', 'Last page').tap();
  await expectPage(screen, 15, 20);
  // "Page 7" of the outline fixture is page 10 of the set.
  await button(screen, 'Find').tap();
  await replaceText(device, screen.getByTestId('search-input'), 'Page 7');
  await expect(screen.getByTestId('search-status')).toHaveText('1 / 1', {
    timeout: 15_000,
  });
  await expectPage(screen, 10, 20);
  await button(screen, 'Find').tap();
  await button(screen, 'Sizes').tap();
  await expectEvent(
    screen,
    /^sizes 20: 595x842 595x842 595x842 595x842 .* \(\d+ ms\)$/,
  );
  await button(screen, 'Image').tap();
  await expectEvent(screen, /^image p10: 300x42[45] png \(\d+ ms\)$/);
  await screen.getByTestId('page-image').tap();
  await button(screen, 'Print').tap();
  await expectEvent(
    screen,
    'print: not-supported: Printing is not available with several sources',
  );
});

test('one missing source fails the set and names it', async ({
  app,
  device,
  screen,
}) => {
  await openEntry({ app, device, screen }, 'sources-missing');
  await expect(errorCode(screen)).toHaveText('http-error', {
    timeout: LOAD_TIMEOUT,
  });
  await expect(screen.getByText('source 2 of 2')).toBeVisible();
});

test('a protected source names itself and unlocks with its password', async ({
  app,
  device,
  screen,
}) => {
  await openEntry({ app, device, screen }, 'sources-locked');
  await expect(errorCode(screen)).toHaveText('password-required', {
    timeout: LOAD_TIMEOUT,
  });
  await expect(screen.getByText('source 2 of 2')).toBeVisible();
  await button(screen, 'Try fixture').tap();
  await expectPage(screen, 1, 5, 15_000);
});

test("a source's own password opens the set", async ({
  app,
  device,
  screen,
}) => {
  await openEntry({ app, device, screen }, 'sources-password');
  await expectPage(screen, 1, 5, LOAD_TIMEOUT);
  await button(screen, 'Last').tap();
  await expectPage(screen, 5, 5);
  await expectDrawn(app, screen, 'sources-password-last');
});

test('base64 sources: equal sources and new signed URLs do not reload; a new set does', async ({
  app,
  device,
  screen,
}) => {
  await openEntry({ app, device, screen }, 'sources-base64');
  await expectPage(screen, 1, 5, LOAD_TIMEOUT);
  await expectEvent(screen, 'sources: p1+2 p3+3');
  const loads = screen.getByTestId('load-count');
  const order = screen.getByTestId('event-order');
  await expect(loads).toHaveText('loads: 1');
  await expect(order).toHaveText('start, load, p1 s1');
  await button(screen, 'Same').tap();
  await button(screen, 'Same').tap();
  await button(screen, 'Last').tap();
  await expectPage(screen, 5, 5);
  await expect(loads).toHaveText('loads: 1');
  // A new signature on every cacheKey source: neither onLoadStart nor onLoad
  // ("Same" and "Rotate" clear the event list).
  await button(screen, 'Rotate').tap();
  await hold(5_000);
  await expect(loads).toHaveText('loads: 1');
  // An empty list renders no element.
  const listsLoad = async () =>
    (await order.count()) > 0 &&
    /start|load/.test((await order.textContent()) ?? '');
  expect(await listsLoad()).toBe(false);
  await expectPage(screen, 5, 5);
  await button(screen, 'Swap').tap();
  await expect(loads).toHaveText('loads: 2', { timeout: LOAD_TIMEOUT });
  await expectPage(screen, 1, 15);
  await expectEvent(screen, 'sources: p1+12 p13+3');
  await expect(order).toHaveText('start, load, p1 s1');
});

test('sources downloaded in parallel load after leaving a download midway', async ({
  app,
  device,
  screen,
}) => {
  await openEntry({ app, device, screen }, 'sources-remote');
  await expect(screen.getByText(/^Downloading /)).toBeVisible({
    timeout: 30_000,
  });
  // Unmounting mid-download cancels it; the next open starts again.
  await backToList(screen);
  await openFromList(screen, 'sources-remote');
  await expectPage(screen, 1, 103, 120_000);
  await expectEvent(screen, 'sources: p1+100 p101+3');
  await expectDrawn(app, screen, 'sources-remote');
});
