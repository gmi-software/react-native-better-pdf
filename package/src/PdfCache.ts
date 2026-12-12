import { NitroModules } from 'react-native-nitro-modules';
import { abortable, abortReason, untilAborted } from './abort';
import { PdfDownloadError } from './PdfDownloadError';
import { PdfMethodError, withMethodErrors } from './PdfMethodError';
import type { NativePdfSource } from './types/NativePdfSource';
import type { PdfDownloadOptions } from './types/PdfDownloadOptions';
import { normalizeUriSource, type PdfUriSource } from './source';
import type { BetterPdfCache } from './specs/BetterPdfCache.nitro';
import type { PdfCacheEntry } from './types/PdfCacheEntry';
import type { PdfDownloadResult } from './types/PdfDownloadResult';

let nativeCache: BetterPdfCache | undefined;
let nextRequestId = 1;

function getNativeCache(): BetterPdfCache {
  if (nativeCache === undefined) {
    nativeCache =
      NitroModules.createHybridObject<BetterPdfCache>('BetterPdfCache');
  }
  return nativeCache;
}

/** `source` for the native reads; an invalid one is an `invalid-argument`. */
function readSource(source: PdfUriSource): Omit<NativePdfSource, 'base64'> {
  try {
    return normalizeUriSource(source);
  } catch (error) {
    throw new PdfMethodError(
      'invalid-argument',
      error instanceof Error ? error.message : 'Invalid URI source',
    );
  }
}

function unwrap(result: PdfDownloadResult): PdfCacheEntry {
  if (result.entry !== undefined) return result.entry;
  if (result.error !== undefined) throw new PdfDownloadError(result.error);
  throw new Error('The download ended without a result');
}

/**
 * The downloaded copies of remote documents, shared with every
 * `PdfView`: download documents ahead of time (e.g. for offline
 * reading), check which are available, and delete them.
 *
 * Every method takes the same {@linkcode PdfUriSource} you pass to
 * `PdfView`; copies are found by its `cacheKey`, or by `uri` and `headers`.
 * `download` rejects with a {@linkcode PdfDownloadError}, the other methods
 * with a {@linkcode PdfMethodError} (`'invalid-argument'` for an invalid
 * source).
 *
 * @example
 * ```ts
 * // "Download for offline reading", with progress and a cancel button.
 * const source = { uri, cache: 'persistent', cacheKey: documentId } as const;
 * const controller = new AbortController();
 * const entry = await PdfCache.download(source, {
 *   onProgress: ({ loadedBytes, totalBytes }) => setProgress(loadedBytes / (totalBytes ?? loadedBytes)),
 *   signal: controller.signal,
 * });
 *
 * // On sign-out.
 * await PdfCache.clear();
 * ```
 */
export const PdfCache = {
  /**
   * Makes sure a copy of `source` no older than its `maxAgeMs` is stored,
   * downloading it — or, for an older copy, asking the server whether it
   * changed — when needed, and resolves with it. Kept for as long as
   * `source.cache` says (default `'session'`; pass `'persistent'` for offline
   * reading). Resolves at once with a copy that is fresh enough. Joins a
   * download of the same copy already in progress, e.g. by a `PdfView`.
   *
   * Unlike `PdfView`, never falls back to an outdated copy: when the server
   * cannot be reached the promise rejects with a {@linkcode PdfDownloadError}
   * and the existing copy stays stored. It also rejects (`'network-error'`)
   * when `remove()` or `clear()` deletes the copy during the download.
   *
   * @throws {PdfDownloadError} when the download fails.
   */
  async download(
    source: PdfUriSource,
    options: PdfDownloadOptions = {},
  ): Promise<PdfCacheEntry> {
    const { onProgress, signal } = options;
    if (signal?.aborted) throw abortReason(signal);
    let normalized: Omit<NativePdfSource, 'base64'>;
    try {
      normalized = normalizeUriSource(source);
    } catch (error) {
      throw new PdfDownloadError({
        code: 'invalid-source',
        message: error instanceof Error ? error.message : 'Invalid URI source',
      });
    }
    const cache = getNativeCache();
    const requestId = nextRequestId;
    nextRequestId += 1;
    const result = cache.download(
      requestId,
      normalized,
      untilAborted(onProgress, signal),
    );
    return unwrap(
      await abortable(result, signal, () => cache.cancelDownload(requestId)),
    );
  },

  /**
   * The stored copy of `source`, or `undefined` when there is none — e.g. to
   * show which documents are available offline. Never uses the network and
   * never checks `maxAgeMs`: compare {@linkcode PdfCacheEntry.validatedAtMs}
   * yourself.
   *
   * @throws {PdfMethodError} `'invalid-argument'` for an invalid source.
   */
  getEntry(source: PdfUriSource): Promise<PdfCacheEntry | undefined> {
    return withMethodErrors(() =>
      getNativeCache().getEntry(readSource(source)),
    );
  },

  /**
   * Deletes the stored copy of `source`, whether session or persistent.
   * Resolves `false` when there was none. A `PdfView` showing the document
   * keeps showing it. A download of it in progress is not stored: views
   * already waiting for it still get its file, `download()` calls waiting
   * for it reject, and later requests download again.
   *
   * @throws {PdfMethodError} `'invalid-argument'` for an invalid source.
   */
  remove(source: PdfUriSource): Promise<boolean> {
    return withMethodErrors(() => getNativeCache().remove(readSource(source)));
  },

  /**
   * Deletes every stored copy, session and persistent — e.g. when the user
   * signs out. Open documents stay on screen. Downloads in progress are not
   * stored, as with `remove()`. Page images from `renderPage()` are not
   * affected.
   */
  clear(): Promise<void> {
    return withMethodErrors(() => getNativeCache().clear());
  },

  /** Total size of the stored copies in bytes. */
  getByteSize(): Promise<number> {
    return withMethodErrors(() => getNativeCache().getByteSize());
  },
};
