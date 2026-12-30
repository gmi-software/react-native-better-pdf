// PdfDocument, without a view (the Docs tab). The `metadata` fixture
// (METADATA in benchmarks/generate-fixtures.mjs): a UTF-16 title, an empty
// subject left out, a creator padded with spaces trimmed, dates with an
// offset and in UTC; page sizes, outline, a cover, thumbnails, and calls
// after close(). Each line the tab shows is its own text element.

import type { Screen } from 'e2e';
import { expect, test } from '../support/fixtures';
import { button, openTab } from '../support/viewer';

async function openDocument(screen: Screen, target: string) {
  // At the top of the tab.
  const row = button(screen, target);
  await screen.scrollUntilVisible(row, { direction: 'up' });
  await row.tap();
}

/** Taps a button under the cover image, off a small screen at first. */
async function tapBelowCover(screen: Screen, title: string) {
  await screen.scrollUntilVisible(button(screen, title));
  await button(screen, title).tap();
}

async function expectThumbnails(screen: Screen, count: number) {
  await tapBelowCover(screen, 'Thumbnails');
  await screen.scrollUntilVisible(
    screen.getByText(new RegExp(`^thumbnails: ${count} in \\d+ ms$`)),
    { timeout: 15_000 },
  );
}

/** Waits for the document to open and returns. */
async function expectOpened(screen: Screen, summary: string) {
  await expect(screen.getByTestId('doc-status')).toHaveText(
    /^opened in \d+ ms$/,
    { timeout: 30_000 },
  );
  await expect(screen.getByText(summary)).toBeVisible();
}

async function expectLines(screen: Screen, lines: (string | RegExp)[]) {
  for (const line of lines) {
    await expect(screen.getByText(line)).toBeVisible();
  }
}

const METADATA = [
  'title: Raport kwartalny — żółć',
  'author: Better PDF fixtures',
  'subject: -',
  'keywords: pdf, metadata, fixture',
  'creator: generate-fixtures.mjs',
  'producer: react-native-better-pdf',
  'created: 2026-03-15T07:30:00.000Z',
  'modified: 2026-09-30T12:00:00.000Z',
  'sizes: 595x842 595x842',
  'outline: 0 top-level, 0 in all',
  'cover: 300x425',
];

test('metadata, sizes, outline, cover and thumbnails; closed documents reject calls', async ({
  app,
  screen,
}) => {
  await app.open();
  await openTab(screen, 'Docs');
  await openDocument(screen, 'metadata');
  await expectOpened(screen, 'pages 2, stale no, file yes');
  await expectLines(screen, METADATA);
  await screen.scrollUntilVisible(screen.getByTestId('doc-cover-image'));
  await expectThumbnails(screen, 2);
  await tapBelowCover(screen, 'Close');
  await screen.scrollUntilVisible(
    screen.getByText('after close: closed: The document is closed'),
  );
});

test('the same document downloaded, from base64, and (Android) from a content pipe', async ({
  app,
  device,
  screen,
}) => {
  await app.open();
  await openTab(screen, 'Docs');
  await openDocument(screen, 'metadata (remote)');
  await expectOpened(screen, 'pages 2, stale no, file yes');
  await expectLines(screen, [
    'title: Raport kwartalny — żółć',
    'cover: 300x425',
  ]);
  await openDocument(screen, 'metadata (base64)');
  await expectOpened(screen, 'pages 2, stale no, file no');
  await expectLines(screen, [
    'title: Raport kwartalny — żółć',
    'sizes: 595x842 595x842',
    'cover: 300x425',
  ]);
  // content:// exists on Android only.
  if (device.unstable_raw.platform === 'android') {
    await openDocument(screen, 'metadata (content pipe)');
    await expectOpened(screen, 'pages 2, stale no, file no');
    await expectLines(screen, [
      'title: Raport kwartalny — żółć',
      'cover: 300x425',
    ]);
  }
});

test(
  'an encrypted document: password-required, invalid-password, then open',
  { tags: ['any-renderer'] },
  async ({ app, screen }) => {
    await app.open();
    await openTab(screen, 'Docs');
    await openDocument(screen, 'metadata-encrypted');
    const status = screen.getByTestId('doc-status');
    await expect(status).toHaveText('error: password-required', {
      timeout: 15_000,
    });
    await button(screen, 'Wrong password').tap();
    await expect(status).toHaveText('error: invalid-password', {
      timeout: 15_000,
    });
    await button(screen, 'Password').tap();
    await expectOpened(screen, 'pages 2, stale no, file yes');
    await expectLines(screen, [
      'title: Raport kwartalny — żółć',
      'created: 2026-03-15T07:30:00.000Z',
    ]);
    await expectLines(screen, ['sizes: 595x842 595x842', 'cover: 300x425']);
  },
);

test(
  'usePdfDocument: an error, a password, another source, reload and unmount',
  { tags: ['any-renderer'] },
  async ({ app, screen }) => {
    await app.open();
    await openTab(screen, 'Docs');
    await button(screen, 'Mount hook').tap();
    const hook = screen.getByTestId('doc-hook');
    await expect(hook).toHaveText(
      'hook: error password-required, title -, read 0',
      {
        timeout: 15_000,
      },
    );
    await button(screen, 'Unlock').tap();
    await expect(hook).toHaveText(
      'hook: ready 2 pages, title Raport kwartalny — żółć, read 1',
      { timeout: 15_000 },
    );
    await button(screen, 'Reload hook').tap();
    await expect(hook).toHaveText(
      'hook: ready 2 pages, title Raport kwartalny — żółć, read 2',
      { timeout: 15_000 },
    );
    await button(screen, 'Other file').tap();
    await expect(hook).toHaveText('hook: ready 7 pages, title none, read 3', {
      timeout: 15_000,
    });
    await button(screen, 'Unmount hook').tap();
    await expect(hook).not.toBeVisible();
  },
);

test('rotated and cropped pages, an outline, a bundled asset and a file that is not a PDF', async ({
  app,
  screen,
}) => {
  await app.open();
  await openTab(screen, 'Docs');
  await openDocument(screen, 'page-boxes');
  await expectOpened(screen, 'pages 7, stale no, file yes');
  await expectLines(screen, [
    'title: -',
    'created: -',
    'sizes: 612x792 842x595 500x600 792x400 300x400 595x842 500x300',
    'cover: 300x388',
  ]);
  await expectThumbnails(screen, 7);
  await openDocument(screen, 'outline');
  await expectOpened(screen, 'pages 12, stale no, file yes');
  await expectLines(screen, ['outline: 6 top-level, 10 in all']);
  // Twelve thumbnails requested at once.
  await expectThumbnails(screen, 12);
  await openDocument(screen, 'sample');
  await expectOpened(screen, 'pages 3, stale no, file yes');
  await expectLines(screen, ['sizes: 595x842 595x842 595x842']);
  await openDocument(screen, 'malformed-not-a-pdf');
  await expect(screen.getByTestId('doc-status')).toHaveText(
    'error: invalid-pdf',
    { timeout: 15_000 },
  );
});
