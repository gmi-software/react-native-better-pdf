// Every source kind loads natively, reports its page count through onLoad,
// and is drawn on screen.

import { expect, test } from '../support/fixtures';
import {
  backToList,
  button,
  expectDrawn,
  expectPage,
  lastEvent,
  errorCode,
  LOAD_TIMEOUT,
  openEntry,
  openFromList,
} from '../support/viewer';

test('a bundled asset loads, reports 3 pages and is drawn', async ({
  app,
  device,
  screen,
}) => {
  await openEntry({ app, device, screen }, 'bundled');
  await expectPage(screen, 1, 3, LOAD_TIMEOUT);
  // onLoad's filePath: the asset copied out of the bundle.
  await expect(lastEvent(screen)).toHaveText(/^file: .*sample.*\.pdf$/);
  await expectDrawn(app, screen, 'bundled');
  await button(screen, 'Last').tap();
  await expectPage(screen, 3, 3);
  await button(screen, 'First').tap();
  await expectPage(screen, 1, 3);
});

test('a local file with text and photos loads (100 pages)', async ({
  app,
  device,
  screen,
}) => {
  await openEntry({ app, device, screen }, 'fixture-medium');
  await expectPage(screen, 1, 100, LOAD_TIMEOUT);
  await expect(lastEvent(screen)).toHaveText(/^file: fixtures\/medium\.pdf$/);
  await expectDrawn(app, screen, 'medium');
});

test('a large scanned document loads (500 image pages)', async ({
  app,
  device,
  screen,
}) => {
  await openEntry({ app, device, screen }, 'fixture-large');
  await expectPage(screen, 1, 500, 120_000);
  await expectDrawn(app, screen, 'large');
});

test('a remote PDF downloads natively from the fixture server', async ({
  app,
  device,
  screen,
}) => {
  await openEntry({ app, device, screen }, 'remote');
  await expectPage(screen, 1, 100, LOAD_TIMEOUT);
  // A download lands in the library's cache (a session copy), not at the URL.
  await expect(lastEvent(screen)).toHaveText(/^file: session\/[0-9a-f]+\.pdf$/);
  await expectDrawn(app, screen, 'remote');
});

test('a throttled download reports progress before it loads', async ({
  app,
  device,
  screen,
}) => {
  await openEntry({ app, device, screen }, 'remote-slow');
  // 4 MB/s: the overlay shows onLoadProgress while the bytes arrive.
  await expect(
    screen.getByText(/^Downloading \d+% \([\d.]+ \/ 19\.1 MB\)$/),
  ).toBeVisible({
    timeout: 30_000,
  });
  await expectPage(screen, 1, 100, LOAD_TIMEOUT);
  await expect(screen.getByText(/^Downloading /)).toHaveCount(0);
});

test('a base64 source loads without a file', async ({
  app,
  device,
  screen,
}) => {
  await openEntry({ app, device, screen }, 'base64');
  await expectPage(screen, 1, 12, LOAD_TIMEOUT);
  await expect(lastEvent(screen)).toHaveText('file: none');
  await expectDrawn(app, screen, 'base64');
});

test('pages of different sizes load and report their sizes', async ({
  app,
  device,
  screen,
}) => {
  await openEntry({ app, device, screen }, 'fixture-page-boxes');
  await expectPage(screen, 1, 7, LOAD_TIMEOUT);
  await screen.getByRole('button', 'Sizes').tap();
  // CropBox sizes in points, rotation applied (portrait, landscape, …).
  await expect(lastEvent(screen)).toHaveText(
    /^sizes 7: 612x792 842x595 500x600 792x400 300x400 595x842 500x300 \(\d+ ms\)$/,
  );
});

test('redirects keep headers on the same origin, drop them across origins, and a loop fails', async ({
  app,
  device,
  screen,
}) => {
  // The fixture server answers 401 / 403 when the target sees the wrong
  // headers, so a load proves the policy.
  await openEntry({ app, device, screen }, 'remote-redirect');
  await expectPage(screen, 1, 100, LOAD_TIMEOUT);
  await openEntry({ app, device, screen }, 'remote-redirect-other-origin');
  await expectPage(screen, 1, 100, LOAD_TIMEOUT);
  await openEntry({ app, device, screen }, 'remote-redirect-loop');
  await expect(errorCode(screen)).toHaveText('network-error', {
    timeout: 30_000,
  });
  await expect(screen.getByTestId('error-message')).toContainText(
    'more than 10 redirects',
  );
});

test("downloads send the cookies the app's fetch received, as fetch would", async ({
  app,
  device,
  screen,
}) => {
  // Each entry signs in or out with fetch first, then opens a URL that needs
  // the session cookie; a unique query per open keeps stored copies out.
  await openEntry({ app, device, screen }, 'remote-cookie-signed-out');
  await expect(errorCode(screen)).toHaveText('http-error', {
    timeout: LOAD_TIMEOUT,
  });
  await backToList(screen);
  await openFromList(screen, 'remote-cookie');
  await expectPage(screen, 1, 100, LOAD_TIMEOUT);
  await backToList(screen);
  await openFromList(screen, 'remote-cookie-signed-out');
  await expect(errorCode(screen)).toHaveText('http-error', {
    timeout: LOAD_TIMEOUT,
  });
});
