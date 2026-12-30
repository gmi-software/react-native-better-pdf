// Each failure surfaces as onError with a stable PdfError code, the app
// keeps running, and a protected document unlocks with its password.

import { afterEach, describe, expect, test } from '../support/fixtures';
import { appPid, setFixtureServer } from '../support/host';
import { measure } from '../support/pixels';
import {
  backToList,
  button,
  errorCode,
  expectDrawn,
  expectPage,
  LOAD_TIMEOUT,
  MIN_DETAIL,
  openEntry,
  openFromList,
  pdfView,
} from '../support/viewer';

const failures: { entry: string; code: string; message?: RegExp }[] = [
  { entry: 'missing-file', code: 'file-not-found' },
  { entry: 'remote-404', code: 'http-error' },
  { entry: 'fixture-malformed-not-a-pdf', code: 'invalid-pdf' },
  { entry: 'fixture-malformed-empty', code: 'invalid-pdf' },
  { entry: 'base64-not-a-pdf', code: 'invalid-pdf' },
  {
    entry: 'base64-invalid',
    code: 'invalid-source',
    message:
      /^The base64 source is not valid base64: unexpected character at index 12$/,
  },
  {
    entry: 'base64-data-uri',
    code: 'invalid-source',
    message:
      /^The base64 source is a data: URI; pass only the part after "base64,"$/,
  },
];

for (const { entry, code, message } of failures) {
  test(`${entry} fails with ${code}`, async ({ app, device, screen }) => {
    await openEntry({ app, device, screen }, entry);
    await expect(errorCode(screen)).toHaveText(code, { timeout: LOAD_TIMEOUT });
    if (message !== undefined) {
      await expect(screen.getByTestId('error-message')).toHaveText(message);
    }
    // Still responsive: back to the list.
    await button(screen, '‹ Back').tap();
    await expect(screen.getByTestId('entry-bundled')).toBeVisible();
  });
}

test('the drawn-page check fails on an error screen', async ({
  app,
  device,
  screen,
}) => {
  // Guards expectDrawn: without page content it must not pass.
  await openEntry({ app, device, screen }, 'missing-file');
  await expect(errorCode(screen)).toHaveText('file-not-found', {
    timeout: LOAD_TIMEOUT,
  });
  const { detail } = await measure(app, pdfView(screen), 'error-screen');
  expect(detail).toBeLessThan(MIN_DETAIL);
});

for (const { entry, pages } of [
  { entry: 'fixture-malformed-truncated', pages: '\\d+' },
  { entry: 'fixture-malformed-garbage-xref', pages: '3' },
]) {
  test(`${entry} is rejected or recovered, never a crash`, async ({
    app,
    device,
    screen,
  }) => {
    await openEntry({ app, device, screen }, entry);
    // PDFKit and PdfRenderer differ: either outcome is the documented one.
    await expect(
      errorCode(screen).or(screen.getByText(new RegExp(`^1 / ${pages}$`))),
    ).toBeVisible({ timeout: LOAD_TIMEOUT });
    if ((await errorCode(screen).count()) > 0) {
      await expect(errorCode(screen)).toHaveText('invalid-pdf');
    }
  });
}

test(
  'documents open after one that failed, in the same process',
  { tags: ['any-renderer'] },
  async ({ app, device, screen }) => {
    await openEntry({ app, device, screen }, 'fixture-malformed-empty');
    await expect(errorCode(screen)).toHaveText('invalid-pdf', {
      timeout: LOAD_TIMEOUT,
    });
    const pid = appPid(device);
    for (const { entry, pages } of [
      { entry: 'fixture-forms', pages: 2 },
      { entry: 'bundled', pages: 3 },
      { entry: 'fixture-forms', pages: 2 },
    ]) {
      await backToList(screen);
      await openFromList(screen, entry);
      await expectPage(screen, 1, pages);
    }
    expect(appPid(device)).toBe(pid);
  },
);

describe('an unreachable server', () => {
  afterEach(async () => {
    await setFixtureServer('online');
  });

  test('fails with network-error', async ({ app, device, screen }) => {
    await setFixtureServer('offline');
    // A unique URL per open, so no cached copy can stand in.
    await openEntry({ app, device, screen }, 'remote-slow');
    await expect(errorCode(screen)).toHaveText('network-error', {
      timeout: LOAD_TIMEOUT,
    });
  });
});

for (const entry of ['fixture-encrypted', 'base64-encrypted']) {
  test(
    `${entry}: password-required, invalid-password, then unlocked`,
    { tags: ['any-renderer'] },
    async ({ app, device, screen }) => {
      await openEntry({ app, device, screen }, entry);
      await expect(errorCode(screen)).toHaveText('password-required', {
        timeout: LOAD_TIMEOUT,
      });
      await button(screen, 'Try wrong').tap();
      await expect(errorCode(screen)).toHaveText('invalid-password', {
        timeout: 15_000,
      });
      await button(screen, 'Try fixture').tap();
      await expectPage(screen, 1, 2, 15_000);
      await expectDrawn(app, screen, `${entry}-unlocked`);
    },
  );
}

test(
  'every new password loads again: onLoadStart, then onLoad or onError',
  { tags: ['any-renderer'] },
  async ({ app, device, screen }) => {
    await openEntry({ app, device, screen }, 'password-events');
    // "Try wrong" and "Try fixture" clear the list of load events.
    const order = screen.getByTestId('event-order');
    await expect(order).toHaveText('start, error', { timeout: LOAD_TIMEOUT });
    await expect(errorCode(screen)).toHaveText('password-required');
    await button(screen, 'Try wrong').tap();
    await expect(errorCode(screen)).toHaveText('invalid-password', {
      timeout: 15_000,
    });
    await expect(order).toHaveText('start, error');
    await button(screen, 'Try fixture').tap();
    await expectPage(screen, 1, 2, 15_000);
    await expect(order).toHaveText('start, load, p1 s1');
    await expect(screen.getByTestId('load-count')).toHaveText('loads: 1');
  },
);

test(
  'a protected document that stays locked breaks no document after it',
  { tags: ['any-renderer'] },
  async ({ app, device, screen }) => {
    await openEntry({ app, device, screen }, 'fixture-aes-encrypted');
    await expect(errorCode(screen)).toHaveText('password-required', {
      timeout: LOAD_TIMEOUT,
    });
    const pid = appPid(device);
    await button(screen, 'Try wrong').tap();
    await expect(errorCode(screen)).toHaveText('invalid-password', {
      timeout: 15_000,
    });
    await backToList(screen);
    await openFromList(screen, 'bundled');
    await expectPage(screen, 1, 3);
    await backToList(screen);
    await openFromList(screen, 'fixture-aes-encrypted');
    await expect(errorCode(screen)).toHaveText('password-required', {
      timeout: 15_000,
    });
    await button(screen, 'Try fixture').tap();
    await expectPage(screen, 1, 2, 15_000);
    await expectDrawn(app, screen, 'unlocked-after-failures');
    expect(appPid(device)).toBe(pid);
  },
);

test(
  'an unlocked document is replaced by another, and back',
  { tags: ['any-renderer'] },
  async ({ app, device, screen }) => {
    await openEntry({ app, device, screen }, 'base64-encrypted');
    await expect(errorCode(screen)).toHaveText('password-required', {
      timeout: LOAD_TIMEOUT,
    });
    const pid = appPid(device);
    await button(screen, 'Try fixture').tap();
    await expectPage(screen, 1, 2, 15_000);
    await button(screen, 'Swap').tap();
    await expectPage(screen, 1, 12, 15_000);
    // The password stays: the document opens at once.
    await button(screen, 'Swap').tap();
    await expectPage(screen, 1, 2, 15_000);
    await expectDrawn(app, screen, 'swapped-back');
    expect(appPid(device)).toBe(pid);
  },
);
