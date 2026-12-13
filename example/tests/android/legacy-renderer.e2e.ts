// Android devices without PdfRenderer's newer API: Android 12–14 without SDK
// extension 13 (the API 34 emulator image has extension 7), and older. Run
// with `bun run e2e:android-legacy` on such a device: E2E_ANDROID_RENDERER
// tells the suite to expect it (support/fixtures.ts). It runs these tests
// and those tagged any-renderer (links, content:// sources); every other
// test needs the newer renderer.

import { describe, expect, test } from '../support/fixtures';
import {
  button,
  errorCode,
  expectEvent,
  expectPage,
  LOAD_TIMEOUT,
  openEntry,
  pagePoint,
  setLayout,
  turnPage,
} from '../support/viewer';

describe('legacy PDF renderer', { tags: ['legacy-renderer'] }, () => {
  test(
    'password-protected documents report unsupported-pdf with the reason',
    { platforms: ['android'] },
    async ({ app, device, renderer, screen }) => {
      test.skip(renderer !== 'legacy', 'needs the legacy renderer');
      await openEntry({ app, device, screen }, 'fixture-encrypted');
      await expect(errorCode(screen)).toHaveText('unsupported-pdf', {
        timeout: LOAD_TIMEOUT,
      });
      await expect(screen.getByTestId('error-message')).toHaveText(
        'Password-protected PDFs require Android 15, or Android 12–14 with the updated PDF module (SDK extension 13)',
      );
    },
  );

  test(
    'search reports isSupported: false and the document stays usable',
    { platforms: ['android'] },
    async ({ app, device, renderer, screen }) => {
      test.skip(renderer !== 'legacy', 'needs the legacy renderer');
      await openEntry({ app, device, screen }, 'bundled');
      await expectPage(screen, 1, 3, LOAD_TIMEOUT);
      await button(screen, 'Find').tap();
      const input = screen.getByTestId('search-input');
      const status = screen.getByTestId('search-status');
      await input.tap();
      await input.pressSequentially('a');
      await expect(status).toHaveText('n/a');
      await input.pressSequentially('b');
      await expect(status).toHaveText('n/a');
      await button(screen, 'Find').tap();
      await button(screen, 'Last').tap();
      await expectPage(screen, 3, 3);
    },
  );

  test(
    'base64 loads and renders; an encrypted base64 is unsupported-pdf',
    { platforms: ['android'] },
    async ({ app, device, renderer, screen }) => {
      test.skip(renderer !== 'legacy', 'needs the legacy renderer');
      await openEntry({ app, device, screen }, 'base64');
      await expectPage(screen, 1, 12, LOAD_TIMEOUT);
      await expectEvent(screen, 'file: none');
      await button(screen, 'Image').tap();
      await expectEvent(screen, /^image p1: 300x\d+ png \(\d+ ms\)$/);
      await openEntry({ app, device, screen }, 'base64-encrypted');
      await expect(errorCode(screen)).toHaveText('unsupported-pdf', {
        timeout: LOAD_TIMEOUT,
      });
    },
  );

  test(
    "several sources: each source's links, outline, sizes and images; a protected source fails the set",
    { platforms: ['android'] },
    async ({ app, device, renderer, screen }) => {
      test.skip(renderer !== 'legacy', 'needs the legacy renderer');
      await openEntry({ app, device, screen }, 'sources');
      await expectPage(screen, 1, 20, LOAD_TIMEOUT);
      await expectEvent(screen, 'sources: p1+3 p4+12 p16+5');
      // The first source's link to its page 3, read from the file.
      await screen.tapAt(await pagePoint(app, screen, 150, 640));
      await expectPage(screen, 3, 20);
      await setLayout(screen, 'Paged H');
      await turnPage(screen, 'left', 4, 20);
      await button(screen, 'TOC').tap();
      await expect(screen.getByText('Contents (10)')).toBeVisible();
      await screen.getByRole('button', 'Last page').tap();
      await expectPage(screen, 15, 20);
      await button(screen, 'Sizes').tap();
      await expectEvent(
        screen,
        /^sizes 20: 595x842 595x842 595x842 595x842 .* \(\d+ ms\)$/,
      );
      await button(screen, 'Image').tap();
      await expectEvent(screen, /^image p15: 300x42[45] png \(\d+ ms\)$/);
      await screen.getByTestId('page-image').tap();
      await openEntry({ app, device, screen }, 'sources-password');
      await expect(errorCode(screen)).toHaveText('unsupported-pdf', {
        timeout: LOAD_TIMEOUT,
      });
      await expect(screen.getByText('source 2 of 2')).toBeVisible();
    },
  );
});
