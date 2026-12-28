// Offline reading (the Offline tab): PdfCache downloads, cache options on a
// source (persistent and session copies, revalidation with a 304, the stored
// copy while the server is unreachable), removal, cancellation and clearing;
// and a stored copy that cannot be opened is never served again. The fixture
// server simulates losing the network (/__control/offline) and sends broken
// documents on request (/__control/damage).

import type { Device } from '@e2e-dev/mobile';
import type { Screen } from 'e2e';
import { beforeEach, expect, test } from '../support/fixtures';
import { damageNextDownloads } from '../support/host';
import {
  backToList,
  button,
  expectPage,
  LOAD_TIMEOUT,
  openEntry,
  openTab,
  relaunch,
  tapInView,
} from '../support/viewer';

const status = (screen: Screen, id: string) =>
  screen.getByTestId(`${id}-status`);
const SAVED_PERSISTENT = /^Saved \(persistent\) /;
const SAVED_SESSION = /^Saved \(session\) /;

/** The Offline tab with an empty cache and the server online. */
async function startOffline(device: Device, screen: Screen) {
  await openTab(screen, 'Offline');
  if ((await button(screen, 'Go online').count()) > 0) {
    await button(screen, 'Go online').tap();
  }
  await expect(screen.getByTestId('offline-server')).toHaveText(
    'Server online',
  );
  await clearAll(device, screen);
}

async function clearAll(device: Device, screen: Screen) {
  await tapInView(device, screen, 'Clear all');
  await expect(screen.getByTestId('offline-storage')).toHaveText(
    'Storage: 0.0 MB',
  );
  await expect(status(screen, 'report')).toHaveText('Not downloaded');
}

/** Opens an offline document and waits for its page count. */
async function openStored(
  device: Device,
  screen: Screen,
  title: string,
  pages: number,
) {
  await tapInView(device, screen, `Open ${title}`);
  await expect(screen.getByText(`1 / ${pages}`)).toBeVisible({
    timeout: 20_000,
  });
}

async function setServer(
  device: Device,
  screen: Screen,
  state: 'online' | 'offline',
) {
  await tapInView(
    device,
    screen,
    state === 'online' ? 'Go online' : 'Go offline',
  );
  await expect(screen.getByTestId('offline-server')).toHaveText(
    state === 'online' ? 'Server online' : 'Server offline',
  );
}

beforeEach(async ({ app, device, screen }) => {
  await app.open();
  await startOffline(device, screen);
});

test('PdfCache: persistent copies survive a restart, session copies do not', async ({
  device,
  screen,
}) => {
  await tapInView(device, screen, 'Download Report');
  await expect(status(screen, 'report')).toHaveText(SAVED_PERSISTENT, {
    timeout: 15_000,
  });
  // A session copy, made by opening the document.
  await openStored(device, screen, 'Brochure (session)', 5);
  await expect(screen.getByText('Downloaded')).toBeVisible();
  await backToList(screen);
  await expect(status(screen, 'brochure')).toHaveText(SAVED_SESSION);
  await relaunch(device);
  await openTab(screen, 'Offline');
  await expect(status(screen, 'report')).toHaveText(SAVED_PERSISTENT, {
    timeout: 10_000,
  });
  await expect(status(screen, 'brochure')).toHaveText('Not downloaded');
});

test('a stored copy is revalidated online (304) and opened offline as stale; Retry reloads', async ({
  device,
  screen,
}) => {
  await tapInView(device, screen, 'Download Report');
  await expect(status(screen, 'report')).toHaveText(SAVED_PERSISTENT, {
    timeout: 15_000,
  });
  // Online: confirmed unchanged, not downloaded again.
  await openStored(device, screen, 'Report', 10);
  await expect(screen.getByText('Opened from the stored copy')).toBeVisible();
  await expect(screen.getByTestId('offline-stale')).toHaveCount(0);
  await backToList(screen);
  // Offline: the stored copy opens, marked stale.
  await setServer(device, screen, 'offline');
  await openStored(device, screen, 'Report', 10);
  await expect(screen.getByTestId('offline-stale')).toBeVisible();
  await backToList(screen);
  // PdfCache.download never falls back to the stored copy.
  await tapInView(device, screen, 'Download Report');
  await expect(status(screen, 'report')).toHaveText('Failed: network-error', {
    timeout: 20_000,
  });
  // Without a stored copy, offline is an error.
  await tapInView(device, screen, 'Remove Report');
  await expect(status(screen, 'report')).toHaveText('Not downloaded');
  await tapInView(device, screen, 'Open Report');
  await expect(screen.getByText('network-error')).toBeVisible({
    timeout: 20_000,
  });
  // Back online, "Retry" loads the same source again (ref.reload()).
  await button(screen, 'Go online').tap();
  await expect(button(screen, 'Go online')).toHaveCount(0);
  await button(screen, 'Retry').tap();
  await expect(screen.getByText('1 / 10')).toBeVisible({ timeout: 20_000 });
  await expect(screen.getByText('Downloaded')).toBeVisible();
  await expect(screen.getByText('network-error')).toHaveCount(0);
  await backToList(screen);
  await expect(screen.getByTestId('offline-server')).toHaveText(
    'Server online',
  );
});

test('a cancelled download stores nothing; Clear all removes every copy', async ({
  device,
  screen,
}) => {
  await tapInView(device, screen, 'Download Manual (slow)');
  await expect(status(screen, 'manual')).toHaveText(/^Downloading \d+%$/, {
    timeout: 10_000,
  });
  await tapInView(device, screen, 'Cancel Manual (slow)');
  await expect(status(screen, 'manual')).toHaveText('Failed: cancelled');
  await tapInView(device, screen, 'Remove Manual (slow)');
  await expect(status(screen, 'manual')).toHaveText('Not downloaded');
  await tapInView(device, screen, 'Download Report');
  await expect(status(screen, 'report')).toHaveText(SAVED_PERSISTENT, {
    timeout: 15_000,
  });
  await clearAll(device, screen);
});

test('an unopenable downloaded copy is not served again (PdfView, PdfDocument)', async ({
  app,
  device,
  screen,
}) => {
  // PdfView: the open that downloads the broken copy fails; the next one
  // downloads again.
  await damageNextDownloads(1);
  await openEntry({ app, device, screen }, 'remote');
  await expect(screen.getByTestId('error-code')).toHaveText('invalid-pdf', {
    timeout: LOAD_TIMEOUT,
  });
  await backToList(screen);
  await screen.getByTestId('entry-remote').tap();
  await expectPage(screen, 1, 100, LOAD_TIMEOUT);
  await backToList(screen);
  // PdfDocument.open, the same.
  await openTab(screen, 'Docs');
  await damageNextDownloads(1);
  await button(screen, 'metadata (remote)').tap();
  const docStatus = screen.getByTestId('doc-status');
  await expect(docStatus).toHaveText('error: invalid-pdf', { timeout: 15_000 });
  await button(screen, 'metadata (remote)').tap();
  await expect(docStatus).toHaveText(/^opened in \d+ ms$/, { timeout: 15_000 });
  await expect(screen.getByText('pages 2, stale no, file yes')).toBeVisible();
});

test('an unopenable stored copy is replaced within the open, or removed when offline', async ({
  device,
  screen,
}) => {
  // Stored broken, then a 304 after a restart: replaced within the open.
  await damageNextDownloads(1);
  await tapInView(device, screen, 'Download Report');
  await expect(status(screen, 'report')).toHaveText(SAVED_PERSISTENT, {
    timeout: 15_000,
  });
  await relaunch(device);
  await openTab(screen, 'Offline');
  await expect(status(screen, 'report')).toHaveText(SAVED_PERSISTENT, {
    timeout: 10_000,
  });
  await openStored(device, screen, 'Report', 10);
  await expect(screen.getByText('Downloaded')).toBeVisible();
  await expect(screen.getByTestId('offline-stale')).toHaveCount(0);
  await backToList(screen);
  // PdfDocument.open with a broken stored copy ("Metadata" here is the Docs
  // tab's "metadata (remote)").
  await clearAll(device, screen);
  await damageNextDownloads(1);
  await tapInView(device, screen, 'Download Metadata');
  await expect(status(screen, 'metadata')).toHaveText(SAVED_SESSION, {
    timeout: 15_000,
  });
  await openTab(screen, 'Docs');
  await button(screen, 'metadata (remote)').tap();
  await expect(screen.getByTestId('doc-status')).toHaveText(
    /^opened in \d+ ms$/,
    { timeout: 15_000 },
  );
  await expect(screen.getByText('pages 2, stale no, file yes')).toBeVisible();
  // Offline with a broken stored copy: removed, so the open fails as
  // without one, and works again online.
  await openTab(screen, 'Offline');
  await clearAll(device, screen);
  await damageNextDownloads(1);
  await tapInView(device, screen, 'Download Report');
  await expect(status(screen, 'report')).toHaveText(SAVED_PERSISTENT, {
    timeout: 15_000,
  });
  await setServer(device, screen, 'offline');
  await tapInView(device, screen, 'Open Report');
  await expect(screen.getByText('network-error')).toBeVisible({
    timeout: 30_000,
  });
  await backToList(screen);
  await expect(status(screen, 'report')).toHaveText('Not downloaded');
  await setServer(device, screen, 'online');
  await openStored(device, screen, 'Report', 10);
  await backToList(screen);
});

test('a stored copy that needs a password is kept', async ({
  device,
  screen,
}) => {
  await tapInView(device, screen, 'Open Locked');
  // Android 12–14 without SDK extension 13 cannot open it at all.
  await expect(
    screen
      .getByText('password-required')
      .or(screen.getByText('unsupported-pdf')),
  ).toBeVisible({ timeout: 15_000 });
  await backToList(screen);
  await screen.scrollUntilVisible(status(screen, 'locked'));
  await expect(status(screen, 'locked')).toHaveText(SAVED_SESSION);
});
