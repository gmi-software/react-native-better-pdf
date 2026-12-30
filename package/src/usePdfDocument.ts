import {
  useCallback,
  useEffect,
  useInsertionEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { Image } from 'react-native';
import { PdfDocument } from './PdfDocument';
import {
  sourceKey,
  sourcePassword,
  validateSourceItem,
  type NormalizedSource,
  type PdfSource,
} from './source';
import type {
  PdfDocumentHookOptions,
  PdfDocumentState,
} from './types/PdfDocumentState';

/** One opening of a source; a new object opens again. */
interface OpenRequest {
  source: PdfSource;
  password: string | undefined;
  /** Equal for sources that are the same document, as in `PdfView`. */
  identity: string;
  /** Every field of the source. */
  key: string;
  base64: string | undefined;
}

interface Outcome {
  request: OpenRequest;
  document?: PdfDocument;
  error?: Error;
}

/** Like the native views: a `cacheKey` stands for the `uri` and `headers`. */
function identityOf(source: NormalizedSource): string {
  const { uri, headers, cacheKey, password } = source;
  return sourceKey(
    cacheKey === undefined
      ? { uri, headers, password }
      : { uri: '', cacheKey, password },
  );
}

function toRequest(source: PdfSource, password?: string): OpenRequest {
  const validation = validateSourceItem(source, Image.resolveAssetSource);
  if (!validation.ok) {
    // `PdfDocument.open` rejects it.
    const key = `invalid:${validation.error}`;
    return { source, password, identity: key, key, base64: undefined };
  }
  const normalized = {
    ...validation.source,
    password: sourcePassword(source) ?? password,
  };
  return {
    source,
    password,
    identity: identityOf(normalized),
    key: sourceKey(normalized),
    base64: normalized.base64,
  };
}

/**
 * Opens `source` as a {@linkcode PdfDocument} for as long as the component is
 * mounted, and closes it on unmount and when `source` changes to another
 * document or `password` changes. An inline `source` object is fine: sources
 * are compared by value. `null` and `undefined` open nothing.
 *
 * Several components that need one document should share it from their
 * parent: each hook opens its own.
 *
 * @example
 * ```tsx
 * const { document, status, error, reload } = usePdfDocument({ uri });
 * if (status === 'error') return <Retry error={error} onPress={reload} />;
 * return <Text>{document?.pageCount ?? '…'}</Text>;
 * ```
 */
export function usePdfDocument(
  source: PdfSource | null | undefined,
  options: PdfDocumentHookOptions = {},
): PdfDocumentState {
  const { password, onProgress } = options;
  const next = source == null ? null : toRequest(source, password);
  const [request, setRequest] = useState(next);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const current = outcome?.request === request ? outcome : null;

  const isSameDocument =
    next?.identity === request?.identity && next?.base64 === request?.base64;
  // After an error any change opens again, e.g. a new token under the same
  // `cacheKey`.
  const isRetry = current?.error !== undefined && next?.key !== request?.key;
  if (!isSameDocument || isRetry) setRequest(next);

  const latest = useRef({ next, onProgress });
  // Before every layout effect, also a child's, which may call `reload`.
  useInsertionEffect(() => {
    latest.current = { next, onProgress };
  });

  useEffect(() => {
    if (request === null) return;
    const abort = new AbortController();
    let opened: PdfDocument | undefined;
    PdfDocument.open(request.source, {
      password: request.password,
      signal: abort.signal,
      onProgress: (event) => latest.current.onProgress?.(event),
    }).then(
      (document) => {
        if (abort.signal.aborted) {
          document.close();
          return;
        }
        opened = document;
        setOutcome({ request, document });
      },
      (reason: unknown) => {
        if (abort.signal.aborted) return;
        const error =
          reason instanceof Error ? reason : new Error(String(reason));
        setOutcome({ request, error });
      },
    );
    return () => {
      abort.abort();
      opened?.close();
      // React can run this effect again for the same request (Strict Mode,
      // a hidden `Activity`): don't show the closed document until then.
      setOutcome(null);
    };
  }, [request]);

  const reload = useCallback(() => {
    const { next } = latest.current;
    setRequest(next === null ? null : { ...next });
  }, []);

  return useMemo<PdfDocumentState>(() => {
    if (request === null) return { status: 'idle', reload };
    if (current?.document !== undefined) {
      return { status: 'ready', document: current.document, reload };
    }
    if (current?.error !== undefined) {
      return { status: 'error', error: current.error, reload };
    }
    return { status: 'loading', reload };
  }, [request, current, reload]);
}
