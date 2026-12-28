// The smoke suite: does the example open, move and release documents on this
// device? A few minutes, on both Android renderers: API 35 (the default) and
// API 34 (`E2E_ANDROID_RENDERER=legacy`), where passwords, search and forms
// must say they are unsupported. Run with `bun run e2e:android-smoke`; the
// default suite covers the same ground in depth and leaves this one out.

import type { Screen } from 'e2e';
import { describe, expect, test } from '../support/fixtures';
import { appPid, replaceText } from '../support/host';
import {
  backToList,
  button,
  errorCode,
  expectDrawn,
  expectEvent,
  expectPage,
  fling,
  LOAD_TIMEOUT,
  openEntry,
  openFromList,
  readViewport,
} from '../support/viewer';

async function expectScale(screen: Screen, scale: number) {
  await expect
    .poll(async () => (await readViewport(screen))?.scale)
    .toBe(scale);
}

describe('smoke', { tags: ['smoke'] }, () => {
  test('a document opens, is drawn, scrolls and zooms', async ({
    app,
    device,
    screen,
  }) => {
    await openEntry({ app, device, screen }, 'fixture-medium');
    await expectPage(screen, 1, 100, LOAD_TIMEOUT);
    await expectDrawn(app, screen, 'opened');
    await fling(screen, 'up');
    await expect
      .poll(async () => (await readViewport(screen))?.y ?? 0)
      .toBeGreaterThan(0);
    await button(screen, 'Last').tap();
    await expectPage(screen, 100, 100);
    await expectDrawn(app, screen, 'last-page');
    await button(screen, '2.5×').tap();
    await expectScale(screen, 2.5);
    await expectDrawn(app, screen, 'zoomed');
    await button(screen, '1×').tap();
    await expectScale(screen, 1);
  });

  test('search finds matches, or says it is unsupported', async ({
    app,
    device,
    renderer,
    screen,
  }) => {
    await openEntry({ app, device, screen }, 'fixture-outline');
    await expectPage(screen, 1, 12, LOAD_TIMEOUT);
    await button(screen, 'Find').tap();
    await replaceText(device, screen.getByTestId('search-input'), 'Page 7');
    await expect(screen.getByTestId('search-status')).toHaveText(
      renderer === 'legacy' ? 'n/a' : '1 / 1',
      { timeout: 30_000 },
    );
    if (renderer !== 'legacy') await expectPage(screen, 7, 12);
  });

  test('a protected document unlocks, or says it is unsupported', async ({
    app,
    device,
    renderer,
    screen,
  }) => {
    await openEntry({ app, device, screen }, 'fixture-encrypted');
    if (renderer === 'legacy') {
      await expect(errorCode(screen)).toHaveText('unsupported-pdf', {
        timeout: LOAD_TIMEOUT,
      });
      return;
    }
    await expect(errorCode(screen)).toHaveText('password-required', {
      timeout: LOAD_TIMEOUT,
    });
    await button(screen, 'Try wrong').tap();
    await expect(errorCode(screen)).toHaveText('invalid-password');
    await button(screen, 'Try fixture').tap();
    await expectPage(screen, 1, 2);
    await expectDrawn(app, screen, 'unlocked');
  });

  test('a form fills in and exports, or says it is unsupported', async ({
    app,
    device,
    renderer,
    screen,
  }) => {
    await openEntry({ app, device, screen }, 'fixture-forms');
    await expectPage(screen, 1, 2, LOAD_TIMEOUT);
    // Read from the file on every device.
    await button(screen, 'Fields').tap();
    await expectEvent(screen, /^fields 13: name= .* plan=basic /);
    await button(screen, 'Fill').tap();
    if (renderer === 'legacy') {
      await expectEvent(screen, /^fill: not-supported: /);
      return;
    }
    await expectEvent(screen, 'fill: done');
    await button(screen, 'Export').tap();
    await expectEvent(screen, 'export: forms.pdf');
    await button(screen, 'Open').tap();
    await expectPage(screen, 1, 2, LOAD_TIMEOUT);
    await button(screen, 'Fields').tap();
    await expectEvent(
      screen,
      /^fields 13: (?=.*name=Ewa )(?=.*agree=on )(?=.*plan=pro )(?=.*country=France )/,
    );
  });

  test('documents are replaced, closed and opened again in one process', async ({
    app,
    device,
    screen,
  }) => {
    await openEntry({ app, device, screen }, 'medium-page5-swap');
    await expectPage(screen, 5, 100, LOAD_TIMEOUT);
    const pid = appPid(device);
    await button(screen, 'Swap').tap();
    await expectPage(screen, 5, 12, LOAD_TIMEOUT);
    await expectDrawn(app, screen, 'replaced');
    await button(screen, 'Swap').tap();
    await expectPage(screen, 5, 100, LOAD_TIMEOUT);
    await backToList(screen);
    await openFromList(screen, 'medium-page5-swap');
    await expectPage(screen, 5, 100, LOAD_TIMEOUT);
    await expectDrawn(app, screen, 'opened-again');
    expect(appPid(device)).toBe(pid);
  });
});
