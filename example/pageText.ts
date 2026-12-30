/**
 * A page's text on one line: its length, a hash of the whole text (so e2e
 * tests can compare it across platforms) and its start, with `\n` escaped.
 */
export function describePageText(page: number, text: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash = Math.imul(hash ^ text.charCodeAt(i), 0x01000193) >>> 0;
  }
  const start = JSON.stringify(text.slice(0, 24));
  return `text p${page + 1}: ${text.length} chars, ${hash.toString(16).padStart(8, '0')} ${start}`;
}
