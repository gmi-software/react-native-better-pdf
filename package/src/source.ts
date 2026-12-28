import { isDevelopment } from './development';
import type { NativePdfSource } from './types/NativePdfSource';
import type { PdfCacheMode } from './types/PdfCacheMode';

/**
 * A document addressed by URI: `http(s)://` (downloaded natively), `file://`,
 * or `content://` on Android. The same object is accepted by `PdfView` and
 * by `PdfCache`, so both refer to the same downloaded copy.
 *
 * `cache`, `maxAgeMs` and `cacheKey` apply to `http(s)://` documents only.
 *
 * @example
 * ```ts
 * // Readable offline; checks for a newer version on every open when online.
 * const source: PdfUriSource = {
 *   uri: `https://example.com/documents/${id}.pdf`,
 *   headers: { Authorization: `Bearer ${token}` },
 *   cache: 'persistent',
 *   cacheKey: `document-${id}`,
 *   maxAgeMs: 0,
 * };
 * ```
 */
export interface PdfUriSource {
  /**
   * `http(s)://`, `file://`, or `content://` (Android). Plain `http://`
   * fails with `network-error` unless the app allows it (iOS App Transport
   * Security, Android's cleartext policy).
   */
  uri: string;
  /**
   * Request headers for `http(s)://` documents. Each name must be an HTTP
   * token (letters, digits and ``!#$%&'*+-.^_`|~``) and no value may contain
   * a line break or another control character (tab is fine); otherwise
   * loading fails with `invalid-source` before anything is sent. Keep values
   * ASCII (encode anything else yourself): Android sends other characters
   * as UTF-8, iOS as Latin-1 and cuts the value at the first character
   * outside it.
   *
   * They go to the URL's origin only: after a redirect to another scheme,
   * host or port (http to https included), the rest of the download is
   * sent without them.
   */
  headers?: Readonly<Record<string, string>> | undefined;
  /**
   * How long the downloaded copy is kept: for the app session, or across
   * launches for offline reading. While a copy is kept, opening the document
   * again does not download it (but see
   * {@linkcode PdfUriSource.maxAgeMs}). A persistent copy is also used when
   * `cache` is `'session'`. Default `'session'`.
   */
  cache?: PdfCacheMode | undefined;
  /**
   * How old, in milliseconds, a downloaded copy may be before it is checked
   * with the server again when the document is opened or downloaded. The
   * check is a conditional request (`ETag` / `Last-Modified`): an unchanged
   * document is not downloaded again. `0` checks on every open. When the
   * server cannot be reached (no connection, no answer within 10 seconds, or
   * a 5xx response), `PdfView` shows the old copy and reports
   * `isStale` in `onLoad`. Default: never checked again.
   */
  maxAgeMs?: number | undefined;
  /**
   * Identifies the downloaded copy instead of `uri` and `headers`. Set it
   * when they change between opens of the same document — signed URLs,
   * rotating access tokens — or the copy is not found again. Two sources
   * with the same `cacheKey` are the same document: `PdfView` does not
   * reload when only their `uri` or `headers` differ.
   */
  cacheKey?: string | undefined;
  /**
   * Opens a password-protected document. Takes precedence over
   * `PdfView`'s `password` prop and `PdfDocument.open`'s `password` option,
   * so each of several sources can have its own. `PdfCache` ignores it.
   */
  password?: string | undefined;
}

/** A document at an absolute path on the device. */
export interface PdfFileSource {
  /** Absolute path of the file. */
  filePath: string;
  /** As {@linkcode PdfUriSource.password}. */
  password?: string | undefined;
}

/**
 * A document as a base64 string, e.g. from pdfmake, pdf-lib or an API. Meant
 * for documents of up to a few MB; keep the string in state.
 */
export interface PdfBase64Source {
  /** Standard base64 without a `data:` prefix; whitespace and missing padding are fine. */
  base64: string;
  /** As {@linkcode PdfUriSource.password}. */
  password?: string | undefined;
}

/**
 * Where to load a PDF from.
 *
 * - {@linkcode PdfUriSource} — `http(s)://` (downloaded natively into the
 *   app's cache), `file://`, or `content://` on Android.
 * - {@linkcode PdfFileSource} — `{ filePath }`, an absolute path on the
 *   device.
 * - {@linkcode PdfBase64Source} — the document's bytes as a base64 string.
 * - `number` — a bundled asset, i.e. `require('./document.pdf')`.
 *   `pdf` is one of Metro's default asset extensions, so no config is needed.
 */
export type PdfSource = PdfUriSource | PdfFileSource | PdfBase64Source | number;

/** Resolves `require()` asset ids. Injected so this module stays pure. */
export type AssetResolver = (asset: number) => { uri: string } | null;

export type NormalizedSource = Omit<NativePdfSource, 'base64'> & {
  base64?: string;
};

/** Describes an arbitrary runtime value without invoking unsafe serialization. */
function describeValue(value: unknown): string {
  if (value === null) return 'null';
  switch (typeof value) {
    case 'undefined':
      return 'undefined';
    case 'string':
      return 'a string';
    case 'number':
      return Number.isNaN(value) ? 'NaN' : String(value);
    case 'boolean':
      return String(value);
    case 'bigint':
      return `${value}n`;
    case 'symbol':
      return value.toString();
    case 'function':
      return 'a function';
    case 'object': {
      if (Array.isArray(value)) return 'an array';
      const name = Object.getPrototypeOf(value)?.constructor?.name;
      return typeof name === 'string' && name !== 'Object'
        ? `a ${name}`
        : 'an object';
    }
    default:
      return typeof value;
  }
}

/**
 * Describes the runtime shape of a source for a validation error.
 *
 * `normalizeUriSource` passes `uriOnly` because that helper accepts only URI
 * sources, while the other callers accept `uri`, `filePath`, or `base64`.
 */
function describeSourceType(source: unknown, uriOnly = false): string {
  if (source === null) return 'null';
  if (source === undefined) return 'undefined';
  if (Array.isArray(source)) return 'an array';
  const type = typeof source;
  if (type === 'string') return 'a string';
  if (type === 'number') return 'a number';
  if (type === 'boolean') return 'a boolean';
  if (type === 'object') {
    const obj = source as Record<string, unknown>;
    const keys = Object.keys(obj);
    if (keys.length === 0) return '{}';
    if ('uri' in obj && typeof obj.uri !== 'string') {
      return `{ uri: ${describeValue(obj.uri)} }`;
    }
    if ('filePath' in obj && typeof obj.filePath !== 'string') {
      return `{ filePath: ${describeValue(obj.filePath)} }`;
    }
    if ('base64' in obj && typeof obj.base64 !== 'string') {
      return `{ base64: ${describeValue(obj.base64)} }`;
    }
    if (uriOnly) {
      if (typeof obj.filePath === 'string') return 'an object with filePath';
      if (typeof obj.base64 === 'string') return 'an object with base64';
      return 'an object without uri';
    }
    return 'an object without uri, filePath or base64';
  }
  return type;
}

const invalidSourceMessage =
  'source must be a require() result or an object with uri, filePath or base64';

/** Keys that only `uri` sources use, in the order a warning names them. */
const uriOnlyKeys = ['headers', 'cache', 'maxAgeMs', 'cacheKey'] as const;

const warnedIgnoredKeys = new Set<string>();

/** Forgets which ignored keys were warned about (for tests). */
export function resetIgnoredKeyWarnings(): void {
  warnedIgnoredKeys.clear();
}

/**
 * In development, warns once per combination about keys `source` has that
 * its kind ignores. Names keys only: their values can hold tokens.
 */
function warnIgnoredKeys(
  source: Record<string, unknown>,
  kind: 'filePath' | 'base64',
): void {
  if (!isDevelopment()) return;
  // A getter that throws still names a key the source has.
  const read = (key: string): unknown => {
    try {
      return source[key];
    } catch {
      return true;
    }
  };
  const ignored = [
    ...(kind === 'filePath' ? ['base64', 'uri'] : ['uri']).filter(
      (key) => read(key) !== undefined,
    ),
    // `null` options are absent, as on uri sources.
    ...uriOnlyKeys.filter((key) => read(key) != null),
  ];
  if (ignored.length === 0) return;
  const combination = `${kind}:${ignored.join(',')}`;
  if (warnedIgnoredKeys.has(combination)) return;
  warnedIgnoredKeys.add(combination);
  console.warn(
    `[react-native-better-pdf] A source with ${kind} ignores ${ignored.join(', ')}. Pass one of uri, filePath or base64; headers, cache, maxAgeMs and cacheKey apply to uri sources only.`,
  );
}

/**
 * Validates and normalizes one runtime source value without throwing.
 * `filePath` wins over `base64`, which wins over `uri`; a key set to
 * `undefined` counts as absent.
 */
export function validateSourceItem(
  source: unknown,
  resolveAsset: AssetResolver,
): { ok: true; source: NormalizedSource } | { ok: false; error: string } {
  if (typeof source === 'number') {
    return { ok: true, source: { uri: resolveAsset(source)?.uri ?? '' } };
  }
  const invalid = () => ({
    ok: false as const,
    error: `${invalidSourceMessage}; got ${describeSourceType(source)}`,
  });
  if (source == null || typeof source !== 'object' || Array.isArray(source)) {
    return invalid();
  }
  const obj = source as Record<string, unknown>;
  // Read in order of precedence, so a key the source ignores is never read
  // outside development.
  const { filePath } = obj;
  if (filePath !== undefined) {
    if (typeof filePath !== 'string') return invalid();
    warnIgnoredKeys(obj, 'filePath');
    return { ok: true, source: { uri: filePath } };
  }
  const { base64 } = obj;
  if (base64 !== undefined) {
    if (typeof base64 !== 'string') return invalid();
    warnIgnoredKeys(obj, 'base64');
    return { ok: true, source: { uri: '', base64 } };
  }
  const { uri } = obj;
  if (typeof uri === 'string') return uriSourceResult(uri, obj);
  return invalid();
}

/**
 * The native shape of a URI source, or why its options are invalid: Nitro's
 * converters throw on a value of the wrong type. Reads each option once and
 * copies `headers`, so neither a getter nor later mutation of the caller's
 * object can change what was checked. `null` options are absent.
 */
function uriSourceResult(
  uri: string,
  source: Record<string, unknown>,
):
  | { ok: true; source: Omit<NativePdfSource, 'base64'> }
  | { ok: false; error: string } {
  const { headers, cache, maxAgeMs, cacheKey } = source;
  const normalized: Omit<NativePdfSource, 'base64'> = { uri };
  if (headers != null) {
    const prototype =
      typeof headers === 'object' ? Object.getPrototypeOf(headers) : undefined;
    if (prototype !== Object.prototype && prototype !== null) {
      return {
        ok: false,
        error: `source.headers must be an object of strings; got ${describeValue(headers)}`,
      };
    }
    const copy: Record<string, string> = {};
    for (const [name, value] of Object.entries(headers as object)) {
      if (typeof value !== 'string') {
        return {
          ok: false,
          error: `source.headers[${JSON.stringify(name)}] must be a string; got ${describeValue(value)}`,
        };
      }
      copy[name] = value;
    }
    normalized.headers = copy;
  }
  if (cache != null) {
    if (cache !== 'session' && cache !== 'persistent') {
      return {
        ok: false,
        error: `source.cache must be 'session' or 'persistent'; got ${describeValue(cache)}`,
      };
    }
    normalized.cache = cache;
  }
  if (maxAgeMs != null) {
    if (
      typeof maxAgeMs !== 'number' ||
      !Number.isFinite(maxAgeMs) ||
      maxAgeMs < 0
    ) {
      return {
        ok: false,
        error: `source.maxAgeMs must be a finite number of at least 0; got ${describeValue(maxAgeMs)}`,
      };
    }
    normalized.maxAgeMs = maxAgeMs;
  }
  if (cacheKey != null) {
    if (typeof cacheKey !== 'string') {
      return {
        ok: false,
        error: `source.cacheKey must be a string; got ${describeValue(cacheKey)}`,
      };
    }
    normalized.cacheKey = cacheKey;
  }
  return { ok: true, source: normalized };
}

/** The native shape of a URI source; throws when it is invalid. */
export function normalizeUriSource(
  source: PdfUriSource,
): Omit<NativePdfSource, 'base64'> {
  const uri = (source as { uri?: unknown } | null | undefined)?.uri;
  if (source == null || typeof source !== 'object' || typeof uri !== 'string') {
    throw new Error(
      `source must be an object with uri; got ${describeSourceType(source, true)}`,
    );
  }
  const result = uriSourceResult(
    uri,
    source as unknown as Record<string, unknown>,
  );
  if (!result.ok) throw new Error(result.error);
  return result.source;
}

/** The source's own password, if it has one (bundled assets cannot). */
export function sourcePassword(source: unknown): string | undefined {
  if (source != null && typeof source === 'object' && 'password' in source) {
    const pwd = (source as { password?: unknown }).password;
    return typeof pwd === 'string' ? pwd : undefined;
  }
  return undefined;
}

export type SourceInspection =
  | { status: 'empty' }
  | { status: 'valid'; sources: NormalizedSource[] }
  | { status: 'invalid'; message: string; sourceIndex?: number };

/**
 * Validates and inspects `source`, detecting whether it is empty (null/undefined),
 * valid, or malformed with an explanatory message.
 */
export function inspectSources(
  source: unknown,
  password: string | undefined,
  resolveAsset: AssetResolver,
): SourceInspection {
  if (source == null) {
    return { status: 'empty' };
  }
  const isList = Array.isArray(source);
  const items = isList ? source : [source];
  if (items.length === 0) {
    return { status: 'valid', sources: [] };
  }
  const normalized: NormalizedSource[] = [];
  for (let index = 0; index < items.length; index++) {
    const item = items[index];
    const validation = validateSourceItem(item, resolveAsset);
    if (!validation.ok) {
      return {
        status: 'invalid',
        message: validation.error,
        sourceIndex: index,
      };
    }
    normalized.push({
      ...validation.source,
      password: sourcePassword(item) ?? password ?? '',
    });
  }
  return { status: 'valid', sources: normalized };
}

/**
 * Value identity of a normalized source. Equal keys mean equal values, so
 * the native view never receives the same source twice. (Whether a changed
 * source reloads the document is decided natively: a changed `uri` or
 * `headers` does not when the `cacheKey` is the same.)
 */
export function sourceKey(source: NormalizedSource): string {
  const headers = Object.keys(source.headers ?? {})
    .sort()
    .map((name) => [name, source.headers?.[name]]);
  return JSON.stringify([
    source.uri,
    headers,
    source.cache ?? null,
    source.maxAgeMs ?? null,
    source.cacheKey ?? null,
    source.base64 !== undefined,
    source.password ?? null,
  ]);
}
