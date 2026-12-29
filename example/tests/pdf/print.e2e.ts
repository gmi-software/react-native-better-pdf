// Printing (ref.print): the system print dialog previews the document, and
// closing it without printing resolves isSubmitted: false. A protected
// document prints from its unlocked copy (a locked copy would not preview),
// a filled-in form on iOS from a copy with its values.
// Android also saves through the built-in "Save as PDF" printer, named after
// the source file, which resolves isSubmitted: true; a simulator has no
// printer to submit to.

import type { Device } from '@e2e-dev/mobile';
import type { Screen } from 'e2e';
import { expect, test } from '../support/fixtures';
import {
  backToList,
  button,
  errorCode,
  expectEvent,
  expectPage,
  hold,
  LOAD_TIMEOUT,
  openEntry,
} from '../support/viewer';

/** The system dialog's preview names the page count. */
async function expectPreview(screen: Screen, pages: number) {
  await expect(screen.getByText(`Page 1 of ${pages}`)).toBeVisible({
    timeout: 20_000,
  });
}

/** Closes the system dialog without printing. */
async function closeDialog(device: Device, screen: Screen) {
  if (device.unstable_raw.platform === 'ios') {
    // A tap while the sheet is still sliding in can be lost: tap again
    // until the sheet is gone.
    // iOS 27 names it Cancel.
    const close = screen.getByRole('button', /^(Close|Cancel)$/);
    await expect
      .poll(
        async () => {
          if ((await close.count()) > 0) await close.tap();
          return close.count();
        },
        { timeout: 15_000, intervals: [1_500] },
      )
      .toBe(0);
  } else if ((await screen.getByText('Cancel').count()) > 0) {
    // Android 17's print spooler has a Cancel button.
    await screen.getByText('Cancel').tap();
  } else {
    // Android 15's has none: back closes it.
    await device.back();
  }
  await expectEvent(screen, 'print: cancelled');
}

async function unlock(screen: Screen, pages: number, timeout = 15_000) {
  await expect(errorCode(screen)).toHaveText('password-required', {
    timeout: LOAD_TIMEOUT,
  });
  await button(screen, 'Try fixture').tap();
  await expectPage(screen, 1, pages, timeout);
}

test('the print dialog previews a document and closes as cancelled', async ({
  app,
  device,
  screen,
}) => {
  await openEntry({ app, device, screen }, 'bundled');
  await expectPage(screen, 1, 3, LOAD_TIMEOUT);
  await button(screen, 'Print').tap();
  await expectPreview(screen, 3);
  await closeDialog(device, screen);
});

test('a filled-in form prints from its written copy', async ({
  app,
  device,
  screen,
}) => {
  await openEntry({ app, device, screen }, 'fixture-forms');
  await expectPage(screen, 1, 2, LOAD_TIMEOUT);
  await button(screen, 'Fill').tap();
  await expectEvent(screen, 'fill: done');
  await button(screen, 'Print').tap();
  await expectPreview(screen, 2);
  await closeDialog(device, screen);
});

for (const entry of ['fixture-encrypted', 'fixture-aes-encrypted']) {
  test(
    `${entry} prints from its unlocked copy`,
    { tags: ['any-renderer'] },
    async ({ app, device, screen }) => {
      await openEntry({ app, device, screen }, entry);
      await unlock(screen, 2);
      await button(screen, 'Print').tap();
      await expectPreview(screen, 2);
      await closeDialog(device, screen);
    },
  );
}

test(
  'Save as PDF submits the job under the source file name (Android)',
  { platforms: ['android'] },
  async ({ app, device, screen }) => {
    await openEntry({ app, device, screen }, 'fixture-encrypted');
    await unlock(screen, 2);
    await button(screen, 'Print').tap();
    await expectPreview(screen, 2);
    await screen
      .getByTestId('com.android.printspooler:id/destination_spinner')
      .tap();
    await screen.getByText('Save as PDF').tap();
    await screen.getByText('Save to PDF').tap();
    // The file picker proposes the job name, the source's file name, in its
    // name field (its list may show copies saved by earlier runs).
    await expect(screen.getByDisplayValue(/^encrypted.*\.pdf$/)).toBeVisible({
      timeout: 10_000,
    });
    await screen.getByText('SAVE').tap();
    await expectEvent(screen, 'print: submitted', 15_000);
  },
);

test(
  'leaving while the print copy is prepared opens no dialog over the list (iOS)',
  // iOS writes an unlocked copy first (6–10 s for 500 scanned pages; on
  // iOS 27 under 1 s, so on a busy machine the dialog can open first);
  // Android prints from the open document at once.
  { platforms: ['ios'] },
  async ({ app, device, screen }) => {
    await openEntry({ app, device, screen }, 'fixture-scanned-encrypted');
    await unlock(screen, 500, 60_000);
    await button(screen, 'Print').tap();
    await backToList(screen);
    await expect(screen.getByTestId('entry-bundled')).toBeVisible();
    await hold(20_000);
    await expect(screen.getByText('Page 1 of 500')).toHaveCount(0);
    await expect(screen.getByTestId('entry-bundled')).toBeVisible();
  },
);
