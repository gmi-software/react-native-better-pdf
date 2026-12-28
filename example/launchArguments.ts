import { Platform, Settings } from 'react-native';

// Set by package/test/ios-runtimes/app.sh
// (`simctl launch … -BetterPdfLink <link> -BetterPdfReport <url>`) and by the
// e2e suite's iOS launches (`-BetterPdfLink <link>`).
// `simctl openurl` would stop at an "Open in" prompt.
const argument = (name: string): string | null => {
  const value = Platform.OS === 'ios' ? Settings.get(name) : null;
  return typeof value === 'string' ? value : null;
};

/** A link to handle as if the app had been opened with it. */
export const launchLink = argument('BetterPdfLink');

const reportUrl = argument('BetterPdfReport');

const REPORT_ATTEMPTS = 5;
const REPORT_TIMEOUT_MS = 5_000;
const REPORT_RETRY_DELAY_MS = 500;

let reports = 0;
let delivered: Promise<void> = Promise.resolve();

/** Tells the script that launched the app what it shows. */
export function report(line: string): void {
  if (reportUrl == null) return;
  // The number and the time let the script drop a repeated delivery and tell
  // a slow open from a slow delivery.
  const url = `${reportUrl}?n=${reports++}&at=${Date.now()}&line=${encodeURIComponent(line)}`;
  // One at a time, so the reports arrive in order.
  delivered = delivered.then(() => deliver(url));
}

async function deliver(url: string): Promise<void> {
  for (let attempt = 1; attempt <= REPORT_ATTEMPTS; attempt++) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), REPORT_TIMEOUT_MS);
    try {
      if ((await fetch(url, { signal: controller.signal })).ok) return;
    } catch {
      // Tried again; the script notices a number that never came.
    } finally {
      clearTimeout(timeout);
    }
    await new Promise((resolve) => setTimeout(resolve, REPORT_RETRY_DELAY_MS));
  }
}

// The app's code runs: from here on, time counts as the app's, not the launch's.
report('Started');
