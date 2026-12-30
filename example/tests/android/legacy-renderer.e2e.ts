// Android devices without PdfRenderer's newer API: Android 12–14 without SDK
// extension 13 (the API 34 emulator image has extension 7), and older. Run
// with `bun run e2e:android-legacy` on such a device: E2E_ANDROID_RENDERER
// tells the suite to expect it (support/fixtures.ts). It runs these tests
// and those tagged any-renderer (links, passwords, content:// sources);
// every other test needs the newer renderer.

import { describe, expect, test } from '../support/fixtures';
import { colourCounts } from '../support/pixels';
import {
  button,
  errorCode,
  expectDrawn,
  expectEvent,
  expectPage,
  LOAD_TIMEOUT,
  openEntry,
  pagePoint,
  pdfView,
  setLayout,
  turnPage,
} from '../support/viewer';

describe('legacy PDF renderer', { tags: ['legacy-renderer'] }, () => {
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
      await button(screen, 'List').tap();
      await expect(screen.getByTestId('search-results')).toHaveText(
        /^results: not-supported: Search requires Android 15/,
      );
      await button(screen, 'Find').tap();
      await button(screen, 'Text').tap();
      await expectEvent(
        screen,
        /^text: not-supported: Page text requires Android 15/,
      );
      await button(screen, 'Last').tap();
      await expectPage(screen, 3, 3);
    },
  );

  test(
    'base64 loads and renders',
    { platforms: ['android'] },
    async ({ app, device, renderer, screen }) => {
      test.skip(renderer !== 'legacy', 'needs the legacy renderer');
      await openEntry({ app, device, screen }, 'base64');
      await expectPage(screen, 1, 12, LOAD_TIMEOUT);
      await expectEvent(screen, 'file: none');
      await button(screen, 'Image').tap();
      await expectEvent(screen, /^image p1: 300x\d+ png \(\d+ ms\)$/);
    },
  );

  test(
    "several sources: each source's links, outline, sizes and images; a protected one with its password",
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
      await expectPage(screen, 1, 5, LOAD_TIMEOUT);
      await button(screen, 'Last').tap();
      await expectPage(screen, 5, 5);
      await expectDrawn(app, screen, 'legacy-sources-password-last');
    },
  );

  test(
    'annotations stay drawn zoomed in, and draw on a protected form',
    { platforms: ['android'] },
    async ({ app, device, renderer, screen }) => {
      test.skip(renderer !== 'legacy', 'needs the legacy renderer');
      const coloured = async (label: string) => {
        const counts = await colourCounts(app, pdfView(screen), label);
        return Object.values(counts).reduce((sum, count) => sum + count, 0);
      };
      await openEntry({ app, device, screen }, 'fixture-annotations');
      await expectPage(screen, 1, 1, LOAD_TIMEOUT);
      await expect
        .poll(() => coloured('fitted'), { timeout: 15_000 })
        .toBeGreaterThan(MIN_COLOURED);
      const fitted = await coloured('fitted');
      // The page's image has them too.
      await button(screen, 'Image').tap();
      const image = screen.getByTestId('page-image');
      await expect
        .poll(
          async () => {
            const counts = await colourCounts(
              app,
              image,
              'page-image',
              pdfView(screen),
            );
            return Object.entries(counts).filter(([, count]) => count === 0);
          },
          { timeout: 15_000 },
        )
        .toEqual([]);
      await image.tap();
      await button(screen, '2.5×').tap();
      // Closer, what is still on screen covers more of it.
      await expect
        .poll(() => coloured('zoomed'), { timeout: 15_000 })
        .toBeGreaterThan(fitted);
      await openEntry({ app, device, screen }, 'fixture-forms-encrypted');
      await expect(errorCode(screen)).toHaveText('password-required', {
        timeout: LOAD_TIMEOUT,
      });
      await button(screen, 'Try fixture').tap();
      await expectPage(screen, 1, 2, 15_000);
      // The red square above the form.
      await expect
        .poll(() => coloured('protected-form'), { timeout: 15_000 })
        .toBeGreaterThan(MIN_COLOURED / 10);
    },
  );
});

/** Coloured pixels of the `annotations` page, fitted: thousands when drawn, none otherwise. */
const MIN_COLOURED = 1_000;
