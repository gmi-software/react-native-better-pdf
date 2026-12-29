// Viewers as pages of a horizontal paging ScrollView (the example's
// `betterpdfexample://pager`): a drag the document can't scroll turns the
// parent's page, one it can stays with it. And on Android, a finger held
// still past the long-press timeout and then dragged still scrolls.

import type { Device } from '@e2e-dev/mobile';
import type { App, Screen } from 'e2e';
import { expect, test } from '../support/fixtures';
import { androidSdk, holdAndDrag } from '../support/host';
import {
  button,
  expectDrawn,
  expectEvent,
  expectPage,
  hold,
  LOAD_TIMEOUT,
  launchWithLink,
  openEntry,
  pageLabel,
} from '../support/viewer';

const parentPage = (screen: Screen) => screen.getByTestId('pager-index');
const label = (screen: Screen, name: string) =>
  screen.getByTestId(`pager-label-${name}`);

async function openPager(context: {
  app: App;
  device: Device;
  screen: Screen;
}) {
  await launchWithLink(context, 'pager');
  await expect(label(context.screen, 'vertical')).toHaveText('vertical 1/3', {
    timeout: 30_000,
  });
  await expect(parentPage(context.screen)).toHaveText('Parent page 1 / 4');
}

/** A swipe across the screen's middle; fractions of the screen. */
async function swipe(
  device: Device,
  screen: Screen,
  from: [number, number],
  to: [number, number],
  duration = 300,
) {
  const { width, height } = await device.viewport();
  await screen.swipe({
    from: { x: width * from[0], y: height * from[1] },
    to: { x: width * to[0], y: height * to[1] },
    duration,
  });
}

test('a drag the document cannot scroll turns the parent pager', async ({
  app,
  device,
  screen,
}) => {
  await openPager({ app, device, screen });
  const left = () => swipe(device, screen, [0.85, 0.5], [0.15, 0.5]);
  // Across an unzoomed vertical document: the parent's drag.
  await left();
  await expect(parentPage(screen)).toHaveText('Parent page 2 / 4', {
    timeout: 5_000,
  });
  // Along a horizontal document: its own drags until its last page's end,
  // then the parent's.
  await expect(label(screen, 'horizontal')).toHaveText('horizontal 1/3', {
    timeout: 10_000,
  });
  await left();
  await expect(label(screen, 'horizontal')).not.toHaveText('horizontal 1/3');
  await expect(parentPage(screen)).toHaveText('Parent page 2 / 4');
  for (let i = 0; i < 6; i++) {
    const text = (await parentPage(screen).textContent())?.trim();
    if (text === 'Parent page 3 / 4') break;
    await left();
    await hold(1_000);
  }
  await expect(parentPage(screen)).toHaveText('Parent page 3 / 4', {
    timeout: 5_000,
  });
  // A paged vertical document: vertical swipes turn its pages, horizontal
  // ones the parent's.
  await expect(label(screen, 'paged')).toHaveText('paged 1/3', {
    timeout: 10_000,
  });
  await swipe(device, screen, [0.5, 0.75], [0.5, 0.3], 250);
  await expect(label(screen, 'paged')).toHaveText('paged 2/3', {
    timeout: 5_000,
  });
  await expect(parentPage(screen)).toHaveText('Parent page 3 / 4');
  await left();
  await expect(parentPage(screen)).toHaveText('Parent page 4 / 4', {
    timeout: 5_000,
  });
});

test(
  'a drag after a held press scrolls, with text selection on and off (Android)',
  { platforms: ['android'] },
  async ({ app, device, screen }) => {
    // Selection on, on text: the press selects a word, then the drag scrolls
    // the document under it. Checked with the finger still down, so the drag
    // alone moved it, not a fling.
    await openEntry({ app, device, screen }, 'fixture-medium');
    await expectPage(screen, 1, 100, LOAD_TIMEOUT);
    let release = holdAndDrag(device, { x: 0.5, y: 0.85 }, { x: 0.5, y: 0.15 });
    try {
      await expect(pageLabel(screen)).not.toHaveText('1 / 100', {
        timeout: 5_000,
      });
    } finally {
      release();
    }
    await expectEvent(screen, /^selection #1: ".+"$/);
    // Selection off.
    await openEntry({ app, device, screen }, 'fixture-medium');
    await expectPage(screen, 1, 100, LOAD_TIMEOUT);
    await button(screen, 'Sel on').tap();
    await expect(button(screen, 'Sel off')).toBeVisible();
    release = holdAndDrag(device, { x: 0.5, y: 0.85 }, { x: 0.5, y: 0.15 });
    try {
      await expect(pageLabel(screen)).not.toHaveText('1 / 100', {
        timeout: 5_000,
      });
    } finally {
      release();
    }
  },
);

test(
  'a sideways drag after a held press on text still turns the pager (Android)',
  { platforms: ['android'] },
  async ({ app, device, screen }) => {
    await openPager({ app, device, screen });
    // The parent counts the page once it is past half way.
    const release = holdAndDrag(
      device,
      { x: 0.85, y: 0.46 },
      { x: 0.05, y: 0.46 },
    );
    try {
      await expect(parentPage(screen)).toHaveText('Parent page 2 / 4', {
        timeout: 5_000,
      });
    } finally {
      release();
    }
  },
);

for (const { container, comesBackBlank } of [
  { container: 'pager', comesBackBlank: false },
  // Hidden only by the ScrollView's clipping, inside the window.
  { container: 'inset', comesBackBlank: false },
  // React Native detaches the viewer when its tab hides.
  { container: 'tabs', comesBackBlank: true },
]) {
  test(
    `viewers out of sight keep no pages: ${container} (Android)`,
    { platforms: ['android'], tags: ['any-renderer'] },
    async ({ app, device, screen }) => {
      await launchWithLink(
        { app, device },
        `multi?viewers=3&container=${container}&fixture=medium`,
      );
      const status = screen.getByTestId('multi-status');
      // Each viewer was shown and jumped around; the first is shown again.
      await expect(status).toHaveText(/pages [1-9]\d*\/0\/0 /, {
        timeout: LOAD_TIMEOUT + 60_000,
      });
      // Then the second comes back, from a low-resolution copy where one is
      // kept (Android 8 and newer), and draws its page.
      const isBlank = comesBackBlank || androidSdk(device) < 26;
      await expect(status).toHaveText(
        isBlank ? /blank on return [1-9]\d*$/ : /blank on return 0$/,
      );
      await expectDrawn(app, screen, `${container}-second-viewer`);
    },
  );
}
