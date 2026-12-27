// autoScrollSpeed, autoScrollScalesWithZoom and ref.getViewport on the
// example's auto-scroll screen (`betterpdfexample://auto-scroll`). "Measure"
// reads getViewport twice, 5 s apart, and prints the speed between them in
// dp per second; "Where" prints one read.

import type { Device } from '@e2e-dev/mobile';
import type { App, Locator, Screen } from 'e2e';
import { expect, test } from '../support/fixtures';
import { BUNDLE_ID, longPressAt } from '../support/host';
import {
  button,
  fling,
  hold,
  launchWithLink,
  LOAD_TIMEOUT,
  pagePoint,
  viewerPoint,
} from '../support/viewer';

interface Context {
  app: App;
  device: Device;
  screen: Screen;
}

/** "Page 3 · 5 events": onPageChange's page. */
const pageLine = (screen: Screen) => screen.getByTestId('auto-scroll-page');
/** "Reported p3 x0.0 y12.5 z1.00 end": onViewportChange's last event. */
const reported = (screen: Screen) => screen.getByTestId('auto-scroll-settled');
/** The last button's answer: "Measured 60.0 dp/s", "Now p3 …", "Tapped 120 dp down". */
const answer = (screen: Screen) => screen.getByTestId('auto-scroll-asked');

/** Opens the screen paused on page 1 (the bundled sample without `fixture`). */
async function openAutoScroll(
  context: Context,
  { fixture, speed = 60, zoom = 1 }: Partial<Record<string, string | number>>,
) {
  const query = [`speed=${speed}`, `zoom=${zoom}`];
  if (fixture !== undefined) query.push(`fixture=${fixture}`);
  await launchWithLink(context, `auto-scroll?${query.join('&')}`);
  await expect(reported(context.screen)).toHaveText(
    new RegExp(`^Reported p1 .* z${Number(zoom).toFixed(2)}$`),
    { timeout: LOAD_TIMEOUT },
  );
}

/**
 * "Measure" shows about this speed. The screen is left alone meanwhile: on
 * iOS every read of it blocks the main thread, which holds the scroll back.
 */
async function expectSpeed(screen: Screen, dpPerSecond: number) {
  await button(screen, 'Measure').tap();
  await hold(5_500);
  await expect(answer(screen)).toHaveText(/^Measured -?[\d.]+ dp\/s$/);
  const measured = Number(
    /-?[\d.]+/.exec((await answer(screen).textContent()) ?? '')?.[0],
  );
  if (dpPerSecond === 0) {
    expect(measured).toBe(0);
    return;
  }
  expect(measured).toBeGreaterThan(dpPerSecond * 0.8);
  expect(measured).toBeLessThan(dpPerSecond * 1.05);
}

/** Taps a button that changes its own title, and waits for the new one. */
async function toggle(screen: Screen, from: string, to: string) {
  await button(screen, from).tap();
  await expect(button(screen, to)).toBeVisible();
}

const play = (screen: Screen) => toggle(screen, 'Play', 'Pause');
const pause = (screen: Screen) => toggle(screen, 'Pause', 'Play');

const expectEnd = (line: Locator, timeout: number) =>
  expect(line).toHaveText(/^Reported .* end$/, { timeout });

test('auto-scroll moves at the asked speed, which grows with the zoom unless told not to', async ({
  app,
  device,
  screen,
}) => {
  await openAutoScroll({ app, device, screen }, { fixture: 'outline' });
  await play(screen);
  await expectSpeed(screen, 60);
  // onPageChange and onViewportChange report the pages on the way.
  await expect(pageLine(screen)).toHaveText(/^Page ([3-9]|1\d) · /, {
    timeout: 40_000,
  });
  await expect(reported(screen)).toHaveText(/^Reported p([2-9]|1\d) /);
  await button(screen, 'Zoom 2').tap();
  await expect(reported(screen)).toHaveText(/ z2\.00$/);
  await expectSpeed(screen, 120);
  await toggle(screen, 'Scaled', 'Unscaled');
  await expectSpeed(screen, 60);
  // Paused, it stays where it is.
  await pause(screen);
  await expectSpeed(screen, 0);
});

test('auto-scroll goes on after goToPage', async ({ app, device, screen }) => {
  // Slow, so the page stays for a while.
  await openAutoScroll(
    { app, device, screen },
    { fixture: 'outline', speed: 20 },
  );
  await play(screen);
  await button(screen, 'Last').tap();
  await expect(pageLine(screen)).toHaveText(/^Page 1[12] · /);
  await button(screen, 'First').tap();
  await expect(pageLine(screen)).toHaveText(/^Page 1 · /);
  await expectSpeed(screen, 20);
});

test('auto-scroll stops at the end and goes on when the reader scrolls back', async ({
  app,
  device,
  screen,
}) => {
  await openAutoScroll({ app, device, screen }, { speed: 5 });
  await button(screen, 'Last').tap();
  await expectEnd(reported(screen), 5_000);
  await play(screen);
  await fling(screen, 'down', 400);
  await expect(reported(screen)).not.toHaveText(/ end$/);
  await toggle(screen, '5 dp/s', '20 dp/s');
  await toggle(screen, '20 dp/s', '60 dp/s');
  await expectEnd(reported(screen), 40_000);
});

test('auto-scroll reaches the end of a horizontal and a right-to-left document, and of an inset one', async ({
  app,
  device,
  screen,
}) => {
  await openAutoScroll({ app, device, screen }, { speed: 200 });
  // On iOS a continuous layout stays left to right with enableRTL.
  for (const [from, to] of [
    ['Vertical', 'Horizontal'],
    ['Horizontal', 'RTL'],
  ] as const) {
    await toggle(screen, from, to);
    await button(screen, 'First').tap();
    await expect(reported(screen)).toHaveText(/^Reported p1 .* z1\.00$/);
    await play(screen);
    await expectEnd(reported(screen), 40_000);
    await pause(screen);
  }
  await toggle(screen, 'RTL', 'Paged');
  await toggle(screen, 'Paged', 'Vertical');
  // To the end of the area between the insets.
  await toggle(screen, 'Inset off', 'Inset on');
  await button(screen, 'First').tap();
  await expect(reported(screen)).toHaveText(/^Reported p1 .* z1\.00$/);
  await play(screen);
  await expectEnd(reported(screen), 40_000);
});

test('auto-scroll does nothing in a paged layout', async ({
  app,
  device,
  screen,
}) => {
  await openAutoScroll({ app, device, screen }, {});
  await toggle(screen, 'Vertical', 'Horizontal');
  await toggle(screen, 'Horizontal', 'RTL');
  await toggle(screen, 'RTL', 'Paged');
  await button(screen, 'First').tap();
  await expect(pageLine(screen)).toHaveText(/^Page 1 · /);
  const where = async () => {
    await button(screen, 'Where').tap();
    await hold(500);
    await expect(answer(screen)).toHaveText(/^Now p1 /);
    return answer(screen).textContent();
  };
  const before = await where();
  await play(screen);
  await hold(4_000);
  expect(await where()).toBe(before);
});

test('auto-scroll waits while text is selected', async ({
  app,
  device,
  screen,
}) => {
  await openAutoScroll(
    { app, device, screen },
    { fixture: 'outline', speed: 20, zoom: 4 },
  );
  await play(screen);
  // The text moves under the finger: a press between two lines selects
  // nothing, so press until the edit menu shows.
  const point = await viewerPoint(screen, 0.5, 0.5);
  const copy = screen.getByText('Copy');
  for (let press = 0; press < 4 && (await copy.count()) === 0; press++) {
    await longPressAt(device, point);
    await hold(1_000);
  }
  await expect(copy).toBeVisible();
  await expectSpeed(screen, 0);
  await screen.tapAt(await viewerPoint(screen, 0.5, 0.85));
  // iOS drops a button tap sent while its edit menu is still closing.
  await expect(answer(screen)).toHaveText(/^Tapped /);
  await hold(1_000);
  await expectSpeed(screen, 80);
});

test('auto-scroll waits while a form field is edited', async ({
  app,
  device,
  screen,
}) => {
  await openAutoScroll(
    { app, device, screen },
    { fixture: 'forms', speed: 20 },
  );
  // The `name` field and the page's empty right margin.
  const field = await pagePoint(app, screen, 350, 79);
  const margin = await pagePoint(app, screen, 570, 200);
  await screen.tapAt(field);
  await hold(1_000);
  await play(screen);
  await expectSpeed(screen, 0);
  await screen.tapAt(margin);
  await expectSpeed(screen, 20);
});

test('auto-scroll goes on after the background and a full-screen modal', async ({
  app,
  device,
  screen,
}) => {
  await openAutoScroll({ app, device, screen }, { fixture: 'outline' });
  await play(screen);
  await device.home();
  await hold(1_000);
  // Back to the running app, not a fresh launch.
  await device.openApp(BUNDLE_ID);
  await expect(button(screen, 'Pause')).toBeVisible({ timeout: 15_000 });
  await expectSpeed(screen, 60);
  await button(screen, 'Cover').tap();
  await button(screen, 'Uncover').tap();
  await expect(button(screen, 'Uncover')).toHaveCount(0);
  await expectSpeed(screen, 60);
});

test('auto-scroll waits while no part of the viewer shows in a parent scroll view', async ({
  app,
  device,
  screen,
}) => {
  await openAutoScroll({ app, device, screen }, { fixture: 'outline' });
  await play(screen);
  await toggle(screen, 'Shown', 'Half');
  await expectSpeed(screen, 60);
  await toggle(screen, 'Half', 'Gone');
  await expectSpeed(screen, 0);
  await toggle(screen, 'Gone', 'Shown');
  await expectSpeed(screen, 60);
  // Moved out and back by a transform alone, without a scroll or a layout.
  await toggle(screen, 'In place', 'Moved');
  await expectSpeed(screen, 0);
  await toggle(screen, 'Moved', 'In place');
  await expectSpeed(screen, 60);
});

test('a page tap during auto-scroll is placed where the finger was', async ({
  app,
  device,
  screen,
}) => {
  await openAutoScroll(
    { app, device, screen },
    { fixture: 'outline', speed: 200 },
  );
  const point = await viewerPoint(screen, 0.5, 0.5);
  const tapped = async () => {
    await screen.tapAt(point);
    await expect(answer(screen)).toHaveText(/^Tapped \d+ dp down$/);
    return Number(/\d+/.exec((await answer(screen).textContent()) ?? '')?.[0]);
  };
  await play(screen);
  const moving = await tapped();
  await pause(screen);
  // Replaces the first tap's answer.
  await button(screen, 'Where').tap();
  await expect(answer(screen)).toHaveText(/^Now /);
  expect(Math.abs((await tapped()) - moving)).toBeLessThanOrEqual(3);
});
