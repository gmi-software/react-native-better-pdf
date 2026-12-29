// Host-side commands the e2e device fixture has no method for. Every
// `device.unstable_raw` call and every adb / simctl call lives in this file,
// so an e2e upgrade that changes them has one place to fix.

import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { Device } from '@e2e-dev/mobile';
import type { Locator, Screen } from 'e2e';

/** The port the app asks for (FIXTURE_SERVER in example/documents.ts). */
const APP_FIXTURE_PORT = 8090;
/** Where the suite's server listens on the host (see e2e.config.ts). */
const HOST_FIXTURE_PORT = Number(
  process.env.E2E_FIXTURE_PORT ?? APP_FIXTURE_PORT,
);
const FIXTURE_SERVER = `http://127.0.0.1:${HOST_FIXTURE_PORT}`;

export const BUNDLE_ID = 'software.gmi.betterpdf.example';

/** The launch arguments e2e.config.ts gives the iOS target. */
export function iosLaunchArguments(): string[] {
  return ['-BetterPdfFixturePort', String(HOST_FIXTURE_PORT)];
}

function adbPath(): string {
  const sdk =
    process.env.ANDROID_HOME ??
    process.env.ANDROID_SDK_ROOT ??
    join(homedir(), 'Library/Android/sdk');
  const adb = join(sdk, 'platform-tools', 'adb');
  return existsSync(adb) ? adb : 'adb';
}

export function adb(device: Device, ...args: string[]): string {
  return execFileSync(
    adbPath(),
    ['-s', device.unstable_raw.deviceId, ...args],
    {
      encoding: 'utf8',
      timeout: 30_000,
    },
  );
}

const PORT_MAPPING = [`tcp:${APP_FIXTURE_PORT}`, `tcp:${HOST_FIXTURE_PORT}`];

/**
 * Lets the app reach the fixture server: an emulator's `localhost` is the
 * emulator itself. A simulator shares the Mac's network and needs nothing.
 */
export function prepareDevice(device: Device): void {
  if (device.unstable_raw.platform !== 'android') return;
  adb(device, 'reverse', ...PORT_MAPPING);
  // Android 14+ keyboards open a "Try out your stylus" sheet on the first
  // text input, which covers the search field.
  adb(
    device,
    'shell',
    'settings',
    'put',
    'secure',
    'stylus_handwriting_enabled',
    '0',
  );
  hideErrorDialogs(device);
}

/**
 * On a slow emulator the launcher stops responding after the boot, and its
 * "isn't responding" dialog covers the app for the whole run. Without dialogs,
 * Android restarts such an app.
 */
function hideErrorDialogs(device: Device): void {
  adb(device, 'shell', 'settings', 'put', 'global', 'hide_error_dialogs', '1');
  // One that already shows stays until its app stops.
  const windows = adb(device, 'shell', 'dumpsys', 'window', 'windows');
  const stuck = windows.matchAll(/Application Not Responding: ([\w.]+)/g);
  for (const [, name = ''] of stuck) {
    adb(device, 'shell', 'am', 'force-stop', name);
  }
}

/**
 * Sets the port mapping again if it is gone: the device drops it when its
 * adb connection breaks, and every later download would then fail.
 */
export function restorePortMapping(device: Device): void {
  if (device.unstable_raw.platform !== 'android') return;
  if (adb(device, 'reverse', '--list').includes(PORT_MAPPING.join(' '))) return;
  console.warn('The fixture server port mapping was lost; setting it again.');
  adb(device, 'reverse', ...PORT_MAPPING);
}

type Point = { x: number; y: number };

/**
 * Two-finger pinch at a screen point, in the units `boundingBox()` reports
 * (points on iOS, physical pixels on Android). e2e has no pinch API.
 *
 * iOS only in this suite: on Android the viewer ignores agent-device's
 * injected pinch (the same call zooms Google Maps on the same emulator), so
 * Android pinch is a manual check (E2E_TEST_MATRIX.md).
 */
export async function pinch(
  device: Device,
  scale: number,
  at: { x: number; y: number },
): Promise<void> {
  const { client, selection } = device.unstable_raw;
  await client.interactions.pinch({
    ...selection,
    scale,
    x: Math.round(at.x),
    y: Math.round(at.y),
  });
}

/**
 * A double tap the viewer's recognizer accepts. iOS: e2e's two taps, ~285 ms
 * apart. Android: two `input tap`s from one shell, ~100 ms apart; e2e's and
 * agent-device's double taps do not register as one there.
 */
export async function doubleTapAt(
  device: Device,
  screen: Screen,
  at: Point,
): Promise<void> {
  if (device.unstable_raw.platform === 'ios') {
    await screen.doubleTapAt(at);
    return;
  }
  const x = Math.round(at.x);
  const y = Math.round(at.y);
  adb(
    device,
    'shell',
    `input tap ${x} ${y} & sleep 0.1; input tap ${x} ${y}; wait`,
  );
}

/** Holds one finger at a point (`longPress` takes no position). */
export async function longPressAt(
  device: Device,
  at: Point,
  durationMs = 1500,
): Promise<void> {
  const { client, selection } = device.unstable_raw;
  await client.interactions.longPress({
    ...selection,
    x: Math.round(at.x),
    y: Math.round(at.y),
    durationMs,
  });
}

/** Asks the fixture server to drop every connection (`online` undoes it). */
export async function setFixtureServer(state: 'online' | 'offline') {
  const response = await fetch(`${FIXTURE_SERVER}/__control/${state}`);
  if (!response.ok) {
    throw new Error(`fixture server: /__control/${state} → ${response.status}`);
  }
}

/** The next `count` documents the server sends (within 30 s) are not PDFs. */
export async function damageNextDownloads(count = 1): Promise<void> {
  const response = await fetch(
    `${FIXTURE_SERVER}/__control/damage?count=${count}`,
  );
  if (!response.ok) {
    throw new Error(`fixture server: /__control/damage → ${response.status}`);
  }
}

/** Puts the fixture server back as a test expects to find it. */
export async function resetFixtureServer(): Promise<void> {
  await setFixtureServer('online');
  // A count of 0 ends a damage window an earlier test left open.
  await damageNextDownloads(0);
}

/**
 * Which PDF renderer an Android device has. `modern`: Android 15, or 12–14
 * with SDK extension 13 (PdfRenderer's text, links, search, passwords and
 * forms). `legacy`: anything older. iOS always has PDFKit.
 */
export function androidRenderer(device: Device): 'modern' | 'legacy' {
  const sdk = Number(adb(device, 'shell', 'getprop', 'ro.build.version.sdk'));
  if (sdk >= 35) return 'modern';
  if (sdk < 31) return 'legacy';
  const extension = Number(
    adb(device, 'shell', 'getprop', 'build.version.extensions.s').trim() || 0,
  );
  return extension >= 13 ? 'modern' : 'legacy';
}

/** The app's process id, or null when it is not running. */
export function appPid(device: Device): number | null {
  if (device.unstable_raw.platform === 'android') {
    const out = adb(device, 'shell', `pidof ${BUNDLE_ID} || true`).trim();
    return out === '' ? null : Number(out.split(/\s+/)[0]);
  }
  const list = execFileSync(
    'xcrun',
    ['simctl', 'spawn', device.unstable_raw.deviceId, 'launchctl', 'list'],
    { encoding: 'utf8', timeout: 30_000 },
  );
  const line = list.split('\n').find((row) => row.includes(BUNDLE_ID));
  const pid = Number(line?.trim().split(/\s+/)[0]);
  return Number.isInteger(pid) && pid > 0 ? pid : null;
}

/** Types into whatever has focus, such as a PDF form field the tree lacks. */
export async function typeText(device: Device, text: string): Promise<void> {
  const { client, selection } = device.unstable_raw;
  await client.interactions.type({ ...selection, text });
}

/** Presses the keyboard's return key. */
export async function pressEnter(device: Device): Promise<void> {
  const { client, selection } = device.unstable_raw;
  await client.command.keyboard({ ...selection, action: 'enter' });
}

/**
 * One finger down at `from`, held, then moved to `to` and lifted: a drag
 * that starts as a long press (extends a text selection).
 */
export async function pressAndDrag(
  device: Device,
  from: Point,
  to: Point,
  { holdMs = 0, durationMs = 1500 } = {},
): Promise<void> {
  const { client, selection } = device.unstable_raw;
  await client.interactions.pan({
    ...selection,
    x: Math.round(from.x),
    y: Math.round(from.y),
    dx: Math.round(to.x - from.x),
    dy: Math.round(to.y - from.y),
    holdMs,
    durationMs,
  });
}

/** The Android API level (`ro.build.version.sdk`). */
export function androidSdk(device: Device): number {
  return Number(adb(device, 'shell', 'getprop', 'ro.build.version.sdk'));
}

/**
 * Replaces a text field's contents. Android: `fill`. iOS: a tap, then
 * backspaces and the text typed at the keyboard. agent-device's iOS `fill`
 * and `clear` lose the example's search field once it holds text (the
 * search it starts updates the views around it): "No focused text input".
 */
export async function replaceText(
  device: Device,
  field: Locator,
  text: string,
): Promise<void> {
  if (device.unstable_raw.platform === 'android') {
    await field.fill(text);
    return;
  }
  const current = (await field.inputValue()) ?? '';
  await field.tap();
  await typeText(device, '\b'.repeat(current.length) + text);
}

/** The size touches are given in: an override (`wm size`) wins over the panel's. */
function androidDisplaySize(device: Device): { width: number; height: number } {
  const out = adb(device, 'shell', 'wm', 'size');
  const size =
    /Override size: (\d+)x(\d+)/.exec(out) ??
    /Physical size: (\d+)x(\d+)/.exec(out);
  if (size == null) throw new Error(`wm size: ${out}`);
  return { width: Number(size[1]), height: Number(size[2]) };
}

/**
 * Android: a finger down at `from`, held still for `holdSeconds` (past the
 * long-press timeout), then moved to `to` in ten steps, and left down.
 * Positions are fractions of the screen. Returns the release; call it in a
 * `finally`, as a finger left down holds the device's touch state. No e2e or
 * agent-device gesture holds before a drag and keeps the finger down for an
 * assertion, so adb sends the touches.
 */
export function holdAndDrag(
  device: Device,
  from: Point,
  to: Point,
  holdSeconds = 1.2,
): () => void {
  const { width, height } = androidDisplaySize(device);
  const x0 = Math.round(width * from.x);
  const y0 = Math.round(height * from.y);
  const x1 = Math.round(width * to.x);
  const y1 = Math.round(height * to.y);
  const moves = Array.from({ length: 10 }, (_, i) => {
    const t = (i + 1) / 10;
    return `input motionevent MOVE ${Math.round(x0 + (x1 - x0) * t)} ${Math.round(y0 + (y1 - y0) * t)}`;
  });
  let down = true;
  const release = () => {
    if (!down) return;
    down = false;
    adb(device, 'shell', 'input', 'motionevent', 'UP', String(x1), String(y1));
  };
  try {
    adb(
      device,
      'shell',
      [
        `input motionevent DOWN ${x0} ${y0}`,
        `sleep ${holdSeconds}`,
        ...moves,
      ].join('; '),
    );
  } catch (error) {
    release();
    throw error;
  }
  return release;
}
