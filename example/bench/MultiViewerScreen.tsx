import { useEffect, useRef, useState } from 'react';
import {
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  View,
  type LayoutChangeEvent,
} from 'react-native';
import {
  PdfView,
  type PdfViewRef,
  type PdfViewStats,
} from 'react-native-better-pdf';
import { ensureFixture, FIXTURES, type FixtureName } from '../documents';
import { colors } from '../ui';
import { LOG_PREFIX } from './scenario';

/**
 * How the mounted viewers are kept:
 * - `tabs` hides inactive ones with `display: 'none'` (a tab container that
 *   keeps every tab mounted);
 * - `pager` puts them side by side in a horizontal paging ScrollView, so the
 *   ones off screen stay attached and visible;
 * - `inset` is `pager` narrower than the window: the next page is inside the
 *   window, hidden only by the ScrollView's clipping;
 * - `stack` shows them all at once, one above the other.
 */
export type MultiContainer = 'tabs' | 'pager' | 'inset' | 'stack';

export const MULTI_CONTAINERS: readonly MultiContainer[] = [
  'tabs',
  'pager',
  'inset',
  'stack',
];

/**
 * `betterpdfexample://multi?viewers=3&container=tabs|pager|inset|stack&fixture=medium&run=1`
 * mounts several viewers at once (benchmarks/run-android-multi.mjs).
 */
export function parseMultiLink(url: string | null): MultiRequest | null {
  const match = url == null ? null : /^[a-z]+:\/\/multi\?(.*)$/.exec(url);
  if (match == null) return null;
  const params = new URLSearchParams(match[1]);
  const viewers = Number(params.get('viewers') ?? 3);
  const container = MULTI_CONTAINERS.find(
    (name) => name === (params.get('container') ?? 'tabs'),
  );
  const fixture = FIXTURES.find(
    (name) => name === (params.get('fixture') ?? 'medium'),
  );
  if (!Number.isSafeInteger(viewers) || viewers < 1) return null;
  if (container == null || fixture == null) return null;
  return {
    viewers,
    container,
    fixture,
    runId: Number(params.get('run') ?? Date.now()),
  };
}

export interface MultiRequest {
  viewers: number;
  container: MultiContainer;
  fixture: FixtureName;
  runId: number;
}

export interface MultiResult {
  viewers: number;
  container: MultiContainer;
  fixture: FixtureName;
  runId: number;
  /** Mount → the shown viewer holds a rendered page. */
  firstPageMs: number | null;
  /** Showing viewer 1 again after the others → it holds a rendered page; null with one viewer or `stack`. */
  switchFirstPageMs: number | null;
  /** Pages viewer 1 drew blank when it was shown again; one with a low-resolution copy is not blank. */
  switchBlankPages: number | null;
  /** Each viewer's stats once every viewer has been shown and viewer 0 is back. */
  stats: (PdfViewStats | null)[];
  error: string | null;
}

/** Pages each viewer jumps to while shown, so it renders and caches a few spots of the document. */
const VISIT_PAGES = [10, 30, 60];
const DWELL_MS = 1500;
/** Time the host samples memory with every viewer visited and viewer 0 shown. */
export const STEADY_MS = 6000;

const benchLog =
  Platform.OS === 'ios' && !__DEV__ ? console.error : console.log;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Resolves with the milliseconds until `viewer` reports a resident page; rejects after `timeoutMs`. */
function untilResident(
  viewer: () => PdfViewRef | null,
  startedAt: number,
  timeoutMs = 15_000,
): Promise<number> {
  return new Promise((resolve, reject) => {
    const tick = () => {
      const now = performance.now();
      if ((viewer()?.getStats()?.residentPages ?? 0) > 0) {
        resolve(Math.round(now - startedAt));
      } else if (now - startedAt > timeoutMs) {
        reject(new Error(`no page rendered within ${timeoutMs} ms`));
      } else {
        requestAnimationFrame(tick);
      }
    };
    tick();
  });
}

/** A viewer's load, settled by its first `onLoad` or `onError`. */
function newLoad() {
  let resolve!: () => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<void>((onLoaded, onFailed) => {
    resolve = onLoaded;
    reject = onFailed;
  });
  // A failure before the run gets to this viewer is not unhandled.
  promise.catch(() => {});
  return { promise, resolve, reject };
}

function report(result: MultiResult) {
  benchLog(`${LOG_PREFIX}_RESULT ${JSON.stringify(result)}`);
}

const failedResult = (request: MultiRequest, error: unknown): MultiResult => ({
  ...request,
  firstPageMs: null,
  switchFirstPageMs: null,
  switchBlankPages: null,
  stats: [],
  error: String(error),
});

/**
 * `viewers` viewers of one document, all mounted, one shown at a time
 * (all at once in `stack`).
 *
 * 1. Mount → the first viewer's first rendered page (`firstPageMs`).
 * 2. Each viewer in turn is shown and jumps to a few pages.
 * 3. Back to the first viewer; the host samples memory for `STEADY_MS`.
 * 4. Viewer 1 is shown again (`switchFirstPageMs`).
 */
export function MultiViewerScreen({ request }: { request: MultiRequest }) {
  const [uri, setUri] = useState<string | null>(null);
  const [shown, setShown] = useState(0);
  const [{ width, height }, setSize] = useState({ width: 0, height: 0 });
  const [status, setStatus] = useState('Preparing…');
  const refs = useRef<(PdfViewRef | null)[]>([]);
  const pager = useRef<ScrollView>(null);
  const loads = useRef<Map<number, ReturnType<typeof newLoad>>>(new Map());
  const mountedAt = useRef(0);

  const show = (index: number) => {
    setShown(index);
    pager.current?.scrollTo({ x: index * width, animated: false });
  };

  const load = (index: number) => {
    const existing = loads.current.get(index);
    if (existing != null) return existing;
    const created = newLoad();
    loads.current.set(index, created);
    return created;
  };

  useEffect(() => {
    ensureFixture(request.fixture)
      .then((file) => {
        mountedAt.current = performance.now();
        setUri(file.uri);
      })
      .catch((error) => {
        report(failedResult(request, error));
        setStatus(String(error));
      });
  }, [request]);

  const ready = uri != null && width > 0;
  useEffect(() => {
    if (!ready) return;
    let cancelled = false;
    const run = async (): Promise<MultiResult> => {
      const viewer = (index: number) => () => refs.current[index] ?? null;
      await load(0).promise;
      benchLog(
        `${LOG_PREFIX}_LOADED ${Math.round(performance.now() - mountedAt.current)}`,
      );
      const firstPageMs = await untilResident(viewer(0), mountedAt.current);
      benchLog(`${LOG_PREFIX}_FIRST_PAGE ${firstPageMs}`);
      for (let index = 0; index < request.viewers; index++) {
        if (cancelled) throw new Error('unmounted');
        show(index);
        await load(index).promise;
        await untilResident(viewer(index), performance.now());
        for (const page of VISIT_PAGES) {
          refs.current[index]?.goToPage(page, { animated: false });
          await sleep(DWELL_MS);
        }
      }
      show(0);
      await sleep(1000);
      benchLog(`${LOG_PREFIX}_STEADY_START ${STEADY_MS}`);
      await sleep(STEADY_MS);
      const stats = refs.current
        .slice(0, request.viewers)
        .map((ref) => ref?.getStats() ?? null);
      benchLog(`${LOG_PREFIX}_STEADY_END`);
      let switchFirstPageMs: number | null = null;
      let switchBlankPages: number | null = null;
      if (request.viewers > 1 && request.container !== 'stack') {
        const blankPages = () =>
          refs.current[1]?.getStats()?.placeholderPages ?? 0;
        const before = blankPages();
        const switchedAt = performance.now();
        show(1);
        switchFirstPageMs = await untilResident(viewer(1), switchedAt);
        // The frame that draws the page.
        await sleep(500);
        switchBlankPages = blankPages() - before;
      }
      return {
        ...request,
        firstPageMs,
        switchFirstPageMs,
        switchBlankPages,
        stats,
        error: null,
      };
    };
    run()
      .catch((error) => failedResult(request, error))
      .then((result) => {
        if (cancelled) return;
        report(result);
        setStatus(
          result.error ??
            `pages ${result.stats.map((stats) => stats?.residentPages ?? '–').join('/')} · blank on return ${result.switchBlankPages}`,
        );
      });
    return () => {
      cancelled = true;
    };
    // One run per mount; `show` and `load` only read refs and `width`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, request]);

  const viewers = ready
    ? Array.from({ length: request.viewers }, (_, index) => (
        <PdfView
          key={index}
          ref={(ref) => {
            refs.current[index] = ref;
          }}
          style={styles.fill}
          source={{ uri }}
          pageSpacing={8}
          onLoad={() => load(index).resolve()}
          onError={(error) =>
            load(index).reject(new Error(`viewer ${index}: ${error.code}`))
          }
        />
      ))
    : [];

  return (
    <View style={styles.fill}>
      <Text testID="multi-status" style={styles.status}>
        {`${request.container} × ${request.viewers} · viewer ${shown + 1} · ${status}`}
      </Text>
      <View
        testID="pdf-view"
        style={[styles.fill, request.container === 'inset' && styles.inset]}
        onLayout={(event: LayoutChangeEvent) =>
          // Unrounded: pages narrower than the pager leave a sliver of the next one on screen.
          setSize({
            width: event.nativeEvent.layout.width,
            height: event.nativeEvent.layout.height,
          })
        }
      >
        {request.container === 'stack' ? (
          viewers.map((element, index) => (
            <View key={index} style={styles.fill}>
              {element}
            </View>
          ))
        ) : request.container === 'tabs' ? (
          viewers.map((element, index) => (
            <View
              key={index}
              style={[styles.fill, index !== shown && styles.hidden]}
            >
              {element}
            </View>
          ))
        ) : (
          <ScrollView
            ref={pager}
            horizontal
            pagingEnabled
            scrollEnabled={false}
            style={styles.fill}
          >
            {viewers.map((element, index) => (
              <View key={index} style={{ width, height }}>
                {element}
              </View>
            ))}
          </ScrollView>
        )}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1, backgroundColor: '#E4E4E7' },
  hidden: { display: 'none' },
  inset: { marginHorizontal: 48 },
  status: { color: colors.muted, fontSize: 13, padding: 8 },
});
