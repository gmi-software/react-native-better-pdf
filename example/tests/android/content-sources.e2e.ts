// content:// sources (Android only), from the example's own provider
// (modules/content-fixtures): a seekable file, a pipe and part of a larger
// file open; a pipe the provider breaks fails with invalid-pdf; a stalled
// pipe reports progress and Swap replaces it; a broken source fails a set at
// once, although another's size query has not returned.

import { expect, test } from '../support/fixtures';
import {
  button,
  errorCode,
  expectEvent,
  expectPage,
  LOAD_TIMEOUT,
  openEntry,
} from '../support/viewer';

const COPY_FAILED = "The PDF could not be copied to the app's cache";

test(
  'a seekable file, a pipe and part of a file open; a broken pipe is invalid-pdf',
  { platforms: ['android'], tags: ['any-renderer'] },
  async ({ app, device, screen }) => {
    await openEntry({ app, device, screen }, 'content-file');
    await expectPage(screen, 1, 12, LOAD_TIMEOUT);
    await expectEvent(screen, 'file: none');
    await openEntry({ app, device, screen }, 'content-pipe');
    await expectPage(screen, 1, 12, LOAD_TIMEOUT);
    await expectEvent(screen, 'file: none');
    await button(screen, 'Image').tap();
    await expectEvent(screen, /^image p1: 300x\d+ png \(\d+ ms\)$/);
    await openEntry({ app, device, screen }, 'content-partial');
    await expectPage(screen, 1, 12, LOAD_TIMEOUT);
    await openEntry({ app, device, screen }, 'content-broken');
    await expect(errorCode(screen)).toHaveText('invalid-pdf', {
      timeout: LOAD_TIMEOUT,
    });
    await expect(screen.getByTestId('error-message')).toHaveText(COPY_FAILED);
  },
);

test(
  'a stalled pipe reports progress and a new source replaces it',
  { platforms: ['android'], tags: ['any-renderer'] },
  async ({ app, device, screen }) => {
    // 64 KiB of 3.1 MB arrive, then nothing for a minute.
    await openEntry({ app, device, screen }, 'content-stalled');
    await expect(
      screen.getByText(/^Downloading \d+% \(.* \/ 3\.1 MB\)$/),
    ).toBeVisible({ timeout: 15_000 });
    await button(screen, 'Swap').tap();
    await expectPage(screen, 1, 1, LOAD_TIMEOUT);
    await expect(screen.getByTestId('load-count')).toHaveText('loads: 1');
  },
);

test(
  'content sources as one set; a broken one fails the set without waiting',
  { platforms: ['android'], tags: ['any-renderer'] },
  async ({ app, device, screen }) => {
    await openEntry({ app, device, screen }, 'content-sources');
    await expectPage(screen, 1, 20, LOAD_TIMEOUT);
    await expectEvent(screen, 'sources: p1+3 p4+12 p16+5');
    // The broken source fails while the other waits a minute for its size.
    await openEntry({ app, device, screen }, 'content-failing-sources');
    await expect(errorCode(screen)).toHaveText('invalid-pdf', {
      timeout: 15_000,
    });
    await expect(screen.getByTestId('error-message')).toHaveText(COPY_FAILED);
  },
);
