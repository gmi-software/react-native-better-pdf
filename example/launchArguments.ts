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

/** Tells the script that launched the app what it shows. */
export function report(line: string): void {
  if (reportUrl == null) return;
  fetch(`${reportUrl}?${encodeURIComponent(line)}`).catch(() => {});
}
