import { test as base } from '@e2e-dev/mobile';
import { androidRenderer, prepareDevice, resetFixtureServer } from './host';

/** iOS: PDFKit. Android: see androidRenderer in host.ts. */
export type Renderer = 'pdfkit' | 'modern' | 'legacy';

/**
 * The suite's `test`: `@e2e-dev/mobile`'s, plus
 * - `preparedDevice` (worker, auto): installs E2E_IOS_APP / E2E_ANDROID_APP
 *   when set (otherwise the installed build is tested), prepares the device
 *   (see prepareDevice), and checks its PDF renderer against
 *   E2E_ANDROID_RENDERER, so a run on the wrong Android image fails at once
 *   instead of half the suite failing one test at a time;
 * - `renderer`: the device's renderer, for the few tests whose outcome
 *   depends on it;
 * - `cleanServer` (auto): the fixture server online and sending real PDFs
 *   before every test, whatever the last one left.
 */
export const test = base.extend<
  { cleanServer: void },
  { preparedDevice: void; renderer: Renderer }
>({
  renderer: [
    async ({ device }, use) => {
      await use(
        device.unstable_raw.platform === 'ios'
          ? 'pdfkit'
          : androidRenderer(device),
      );
    },
    { scope: 'worker' },
  ],
  preparedDevice: [
    async ({ device, renderer }, use) => {
      const appPath =
        device.unstable_raw.platform === 'ios'
          ? process.env.E2E_IOS_APP
          : process.env.E2E_ANDROID_APP;
      if (appPath !== undefined && appPath !== '') await device.installApp();
      prepareDevice(device);
      if (renderer !== 'pdfkit') {
        const expected = process.env.E2E_ANDROID_RENDERER ?? 'modern';
        if (renderer !== expected) {
          throw new Error(
            `${device.unstable_raw.deviceId} has the ${renderer} PDF renderer, the run expects ${expected}. ` +
              (renderer === 'legacy'
                ? 'Use an Android 15+ emulator, or run the legacy suite: bun run e2e:android-legacy.'
                : 'The legacy suite needs Android 12–14 without SDK extension 13 (e.g. the API 34 image).'),
          );
        }
      }
      await use();
    },
    { scope: 'worker', auto: true },
  ],
  cleanServer: [
    // A fixture without dependencies (e2e reads the names from the pattern).
    // eslint-disable-next-line no-empty-pattern
    async ({}, use) => {
      await resetFixtureServer();
      await use();
    },
    { auto: true },
  ],
});

export { afterEach, beforeEach, describe } from '@e2e-dev/mobile';
export { expect } from 'e2e';
