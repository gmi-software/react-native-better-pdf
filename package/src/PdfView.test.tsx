import { afterEach, beforeEach, describe, expect, mock, test } from 'bun:test';
import {
  createRef,
  startTransition,
  Suspense,
  useEffect,
  type ReactNode,
} from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

// --- Native boundary mocks -------------------------------------------------

type HostProps = Record<string, unknown>;
const hostRenders: HostProps[] = [];
const boxRenders: HostProps[] = [];
const nativeCalls: string[] = [];

const stats: PdfViewStats = {
  pageCount: 3,
  residentPages: 1,
  cacheBytes: 0,
  cacheBudgetBytes: 0,
  cacheHits: 0,
  cacheMisses: 0,
  bitmapAllocations: 0,
  pagesRendered: 0,
  rendersCancelled: 0,
  meanRenderMs: -1,
  placeholderPages: 0,
  placeholderMs: 0,
  pageJumps: 0,
  lastPageJumpMs: -1,
};

const nativeCheckbox = {
  name: 'agree',
  type: 'checkbox',
  isReadOnly: false,
  isRequired: true,
  widgets: [{ page: 0, x: 200, y: 270, width: 20, height: 20 }],
  text: '',
  isChecked: false,
  options: [],
  selectedOptions: [],
  isMultiline: false,
  maxLength: 0,
  isMultiSelect: false,
  isEditable: false,
  isSigned: false,
};

const viewportEvent = {
  viewport: { page: 2, x: 0, y: 40, scale: 1.5 },
  firstVisiblePage: 2,
  lastVisiblePage: 3,
  isAtEnd: false,
};

const searchResult = {
  page: 3,
  rects: [{ x: 60, y: 57, width: 32, height: 9 }],
};

const nativeInstance = {
  goToPage: (page: number, animated: boolean) =>
    nativeCalls.push(`goToPage(${page}, ${animated})`),
  zoomTo: (scale: number, animated: boolean) =>
    nativeCalls.push(`zoomTo(${scale}, ${animated})`),
  getStats: () => stats,
  search: (query: string) => nativeCalls.push(`search(${query})`),
  searchNext: () => nativeCalls.push('searchNext()'),
  searchPrevious: () => nativeCalls.push('searchPrevious()'),
  clearSearch: () => nativeCalls.push('clearSearch()'),
  goToSearchResult: (index: number) =>
    nativeCalls.push(`goToSearchResult(${index})`),
  getSearchResults: (offset: number, limit: number) => {
    nativeCalls.push(`getSearchResults(${offset}, ${limit})`);
    return Promise.resolve([searchResult]);
  },
  reload: () => nativeCalls.push('reload()'),
  getPageSizes: () => Promise.resolve([{ width: 595, height: 842 }]),
  getViewport: () => Promise.resolve(viewportEvent),
  renderPage: (page: number, options: { width: number }) =>
    Promise.resolve({
      uri: `file:///page-${page}.png`,
      width: options.width,
      height: 2 * options.width,
    }),
  getPageText: (page: number) => {
    nativeCalls.push(`getPageText(${page})`);
    return Promise.resolve(`Text of page ${page}`);
  },
  print: (jobName: string) => {
    nativeCalls.push(`print(${jobName})`);
    return Promise.resolve({ isSubmitted: true });
  },
  goToViewport: (viewport: object) =>
    nativeCalls.push(`goToViewport(${JSON.stringify(viewport)})`),
  getFormFields: () =>
    Promise.resolve([{ ...nativeCheckbox, isChecked: true }]),
  setFormFieldValues: (values: object[]) => {
    nativeCalls.push(`setFormFieldValues(${JSON.stringify(values)})`);
    return Promise.resolve();
  },
  exportDocument: (filePath: string) => {
    nativeCalls.push(`exportDocument(${filePath})`);
    return Promise.resolve({ filePath: filePath || '/cache/form.pdf' });
  },
  getOutline: () =>
    Promise.resolve([
      { title: 'Chapter', page: 0, depth: 0 },
      { title: 'Section', page: 2, depth: 1 },
    ]),
};

function FakeHost(props: HostProps) {
  hostRenders.push(props);
  return null;
}

function FakeView({
  children,
  ...props
}: HostProps & { children?: ReactNode }) {
  boxRenders.push(props);
  return children;
}

mock.module('react-native', () => ({
  View: FakeView,
  StyleSheet: { create: <T,>(styles: T) => styles },
  Image: {
    resolveAssetSource: (asset: number) => ({ uri: `asset://${asset}` }),
  },
  // Like React Native: a number for plain colours, an object for
  // PlatformColor, null for invalid strings.
  processColor: (color: unknown) =>
    color === 'blue'
      ? 0xff0000ff
      : typeof color === 'object'
        ? { semantic: ['label'] }
        : null,
}));
// Module mocks are shared by all test files: export everything the package
// imports from Nitro (PdfCache.test.ts needs NitroModules).
mock.module('react-native-nitro-modules', () => ({
  callback: <T,>(f: T) => ({ f }),
  getHostComponent: () => FakeHost,
  NitroModules: {
    createHybridObject: () => {
      throw new Error('Not available in PdfView tests');
    },
    createNativeArrayBuffer: (size: number) => new ArrayBuffer(size),
  },
}));
mock.module(
  '../nitrogen/generated/shared/json/BetterPdfViewConfig.json',
  () => ({ default: {} }),
);

const { PdfView } = await import('./PdfView');
const { PdfPageOverlay } = await import('./PdfPageOverlay');
const { PdfMethodError } = await import('./PdfMethodError');
const { resetIgnoredKeyWarnings } = await import('./source');
import type { PdfViewRef } from './PdfView';
import type { PdfError, PdfPageError } from './types/PdfError';
import type { PdfViewStats } from './types/PdfViewStats';

// ---------------------------------------------------------------------------

const lastBox = () => {
  const props = boxRenders[boxRenders.length - 1];
  if (props == null) throw new Error('box not rendered');
  return props;
};

/** The text of a native source's base64 buffer; checks the rest is `{ uri: '', password }`. */
function base64Text(source: unknown, password = ''): string {
  const { base64, ...rest } = source as { base64: ArrayBuffer };
  expect(rest).toEqual({ uri: '', password });
  return new TextDecoder().decode(base64);
}

const lastHost = () => {
  const props = hostRenders[hostRenders.length - 1];
  if (props == null) throw new Error('host not rendered');
  return props;
};

/** The native sources of the last render. */
const lastSources = () => lastHost().sources as unknown[];

function render(element: React.ReactElement): ReactTestRenderer {
  let renderer: ReactTestRenderer | undefined;
  act(() => {
    renderer = create(element);
  });
  if (renderer == null) throw new Error('render failed');
  return renderer;
}

beforeEach(() => {
  hostRenders.length = 0;
  boxRenders.length = 0;
  nativeCalls.length = 0;
});

describe('PdfView', () => {
  test('keeps the native source identity when an equal inline source is re-rendered', () => {
    const renderer = render(
      <PdfView source={{ uri: 'file:///a.pdf', headers: { A: '1' } }} />,
    );
    const first = lastHost().sources;
    expect(first).toBeDefined();
    act(() =>
      renderer.update(
        <PdfView source={{ uri: 'file:///a.pdf', headers: { A: '1' } }} />,
      ),
    );
    expect(lastHost().sources).toBe(first);
  });

  test('sends new sources when the value changes', () => {
    const renderer = render(<PdfView source={{ uri: 'file:///a.pdf' }} />);
    const first = lastHost().sources;
    act(() => renderer.update(<PdfView source={{ uri: 'file:///b.pdf' }} />));
    expect(lastHost().sources).not.toBe(first);
    expect(lastHost().sources).toEqual([
      { uri: 'file:///b.pdf', password: '' },
    ]);
  });

  test('keeps the native source identity when the same base64 content is re-rendered', () => {
    const content = 'JVBERi0xLjQK';
    const renderer = render(<PdfView source={{ base64: content }} />);
    const first = lastHost().sources;
    expect(base64Text(lastSources()[0])).toBe(content);
    act(() => renderer.update(<PdfView source={{ base64: content }} />));
    expect(lastHost().sources).toBe(first);
    // Equal content built anew, e.g. by a parent that re-encodes.
    const rebuilt = ['JVBERi0', 'xLjQK'].join('');
    act(() => renderer.update(<PdfView source={{ base64: rebuilt }} />));
    expect(lastHost().sources).toBe(first);
  });

  test('sends new sources when the base64 content changes', () => {
    const renderer = render(<PdfView source={{ base64: 'JVBERi0xLjQK' }} />);
    const first = lastHost().sources;
    act(() => renderer.update(<PdfView source={{ base64: 'JVBERi0xLjcK' }} />));
    expect(lastHost().sources).not.toBe(first);
    expect(base64Text(lastSources()[0])).toBe('JVBERi0xLjcK');
  });

  test('sends new sources when a base64 source becomes a uri source', () => {
    const renderer = render(<PdfView source={{ base64: 'JVBERi0xLjQK' }} />);
    act(() => renderer.update(<PdfView source={{ uri: '' }} />));
    expect(lastHost().sources).toEqual([{ uri: '', password: '' }]);
  });

  test('sends base64 sources among several, each with its password', () => {
    const renderer = render(
      <PdfView
        source={[
          { uri: 'file:///a.pdf' },
          { base64: 'JVBERi0xLjQK', password: 'b' },
        ]}
        password="p"
      />,
    );
    const first = lastSources();
    expect(first[0]).toEqual({ uri: 'file:///a.pdf', password: 'p' });
    expect(base64Text(first[1], 'b')).toBe('JVBERi0xLjQK');
    act(() =>
      renderer.update(
        <PdfView
          source={[
            { uri: 'file:///a.pdf' },
            { base64: 'JVBERi0xLjcK', password: 'b' },
          ]}
          password="p"
        />,
      ),
    );
    expect(lastHost().sources).not.toBe(first);
    expect(base64Text(lastSources()[1], 'b')).toBe('JVBERi0xLjcK');
  });

  test('keeps a base64 source when another source in the list changes', () => {
    const cover = 'JVBERi0xLjQK';
    const signed = (sig: number) => [
      { base64: cover },
      { uri: `https://x.test/a.pdf?sig=${sig}`, cacheKey: 'doc' },
    ];
    const renderer = render(<PdfView source={signed(1)} />);
    const first = lastSources();
    act(() => renderer.update(<PdfView source={signed(2)} />));
    const next = lastSources();
    expect(next).not.toBe(first);
    expect(next[0]).toBe(first[0]);
    expect(next[1]).toEqual({
      uri: 'https://x.test/a.pdf?sig=2',
      cacheKey: 'doc',
      password: '',
    });
  });

  test('keeps the native sources of repeated and reordered sources', () => {
    const a = { base64: 'JVBERi0xLjQK' };
    const b = { uri: 'file:///b.pdf' };
    const renderer = render(<PdfView source={[{ ...b }, { ...b }, a]} />);
    const first = lastSources();
    act(() => renderer.update(<PdfView source={[{ ...b }, { ...b }, a]} />));
    expect(lastSources()).toBe(first);
    act(() => renderer.update(<PdfView source={[a, { ...b }]} />));
    expect(lastSources()[0]).toBe(first[2]);
    expect(lastSources()[1]).toBe(first[1]);
  });

  test('keeps the committed sources when a transition render is discarded', async () => {
    const a = [{ base64: 'JVBERi0xLjQK' }, { uri: 'file:///a.pdf' }];
    const b = [{ base64: 'JVBERi0xLjcK' }, { uri: 'file:///b.pdf' }];
    const never = new Promise<never>(() => {});
    function Suspend(): ReactNode {
      throw never;
    }
    const app = (source: typeof a, suspend = false) => (
      <Suspense fallback={null}>
        <PdfView source={source} />
        {suspend && <Suspend />}
      </Suspense>
    );
    // A concurrent root, which can throw a render away (the option is not in
    // the types).
    const concurrent = {
      createNodeMock: () => null,
      unstable_isConcurrent: true,
    };
    let renderer: ReactTestRenderer | undefined;
    await act(async () => {
      renderer = create(app(a), concurrent);
    });
    const first = lastSources();
    await act(async () => {
      startTransition(() => renderer?.update(app(b, true)));
    });
    // B was rendered, then thrown away: the transition suspended.
    expect(base64Text(lastSources()[0])).toBe('JVBERi0xLjcK');
    await act(async () => renderer?.update(app([...a])));
    expect(lastSources()).toBe(first);
    act(() => renderer?.unmount());
  });

  test('resolves require() assets', () => {
    render(<PdfView source={12} />);
    expect(lastHost().sources).toEqual([{ uri: 'asset://12', password: '' }]);
  });

  test('sends several sources in order, each with its password', () => {
    render(
      <PdfView
        source={[
          { uri: 'https://x.test/1.pdf' },
          { uri: 'https://x.test/2.pdf', password: 'own' },
          { filePath: '/data/3.pdf', password: '' },
          12,
        ]}
        password="shared"
      />,
    );
    expect(lastHost().sources).toEqual([
      { uri: 'https://x.test/1.pdf', password: 'shared' },
      { uri: 'https://x.test/2.pdf', password: 'own' },
      // An empty password of its own means "none", not "the prop's".
      { uri: '/data/3.pdf', password: '' },
      { uri: 'asset://12', password: 'shared' },
    ]);
  });

  test('keeps several sources identical while their values are, and not when one changes', () => {
    const sources = (second: string) => [
      { uri: 'file:///a.pdf' },
      { uri: second, cacheKey: 'b' },
    ];
    const renderer = render(<PdfView source={sources('file:///b.pdf')} />);
    const first = lastHost().sources;
    act(() => renderer.update(<PdfView source={sources('file:///b.pdf')} />));
    expect(lastHost().sources).toBe(first);
    act(() => renderer.update(<PdfView source={sources('file:///c.pdf')} />));
    expect(lastHost().sources).not.toBe(first);
    const second = lastHost().sources;
    act(() =>
      renderer.update(
        <PdfView source={sources('file:///c.pdf')} password="p" />,
      ),
    );
    expect(lastHost().sources).not.toBe(second);
  });

  test('a single source and a list of it send the same sources', () => {
    const renderer = render(<PdfView source={{ uri: 'file:///a.pdf' }} />);
    const single = lastHost().sources;
    act(() => renderer.update(<PdfView source={[{ uri: 'file:///a.pdf' }]} />));
    expect(lastHost().sources).toBe(single);
  });

  test('forwards link presses and page taps to the latest handlers through stable callbacks', () => {
    const received: string[] = [];
    const renderer = render(
      <PdfView
        source={{ uri: 'x' }}
        onLinkPress={(event) => received.push(`old link ${event.url}`)}
        onPageTap={(event) => received.push(`old tap ${event.page}`)}
      />,
    );
    const link = lastHost().onLinkPress as {
      f: (event: { url: string }) => void;
    };
    const tap = lastHost().onPageTap as {
      f: (event: { page: number; x: number; y: number }) => void;
    };
    act(() =>
      renderer.update(
        <PdfView
          source={{ uri: 'x' }}
          onLinkPress={(event) => received.push(`link ${event.url}`)}
          onPageTap={(event) =>
            received.push(`tap ${event.page} ${event.x} ${event.y}`)
          }
        />,
      ),
    );
    expect(lastHost().onLinkPress).toBe(link);
    expect(lastHost().onPageTap).toBe(tap);
    link.f({ url: 'https://example.com' });
    tap.f({ page: 2, x: 10, y: 20 });
    expect(received).toEqual(['link https://example.com', 'tap 2 10 20']);
  });

  test('forwards load progress through a stable callback', () => {
    const received: Array<[number, number | undefined]> = [];
    const renderer = render(
      <PdfView source={{ uri: 'x' }} onLoadProgress={() => {}} />,
    );
    const progress = lastHost().onLoadProgress as {
      f: (event: { loadedBytes: number; totalBytes?: number }) => void;
    };
    act(() =>
      renderer.update(
        <PdfView
          source={{ uri: 'x' }}
          onLoadProgress={(event) =>
            received.push([event.loadedBytes, event.totalBytes])
          }
        />,
      ),
    );
    expect(lastHost().onLoadProgress).toBe(progress);
    progress.f({ loadedBytes: 10, totalBytes: 100 });
    progress.f({ loadedBytes: 20 });
    expect(received).toEqual([
      [10, 100],
      [20, undefined],
    ]);
  });

  test('reload() reaches the native view once it is mounted', () => {
    const ref = createRef<PdfViewRef>();
    render(<PdfView ref={ref} source={{ uri: 'x' }} />);
    ref.current?.reload();
    expect(nativeCalls).toEqual([]);

    const hybridRef = lastHost().hybridRef as {
      f: (instance: typeof nativeInstance) => void;
    };
    hybridRef.f(nativeInstance);
    ref.current?.reload();
    expect(nativeCalls).toEqual(['reload()']);
  });

  test('forwards load starts through a stable callback', () => {
    const received: string[] = [];
    const renderer = render(
      <PdfView source={{ uri: 'x' }} onLoadStart={() => {}} />,
    );
    const start = lastHost().onLoadStart as { f: () => void };
    act(() =>
      renderer.update(
        <PdfView
          source={{ uri: 'x' }}
          onLoadStart={() => received.push('start')}
        />,
      ),
    );
    expect(lastHost().onLoadStart).toBe(start);
    start.f();
    expect(received).toEqual(['start']);
  });

  test('forwards load and page errors, typed apart by page', () => {
    const received: string[] = [];
    // Handlers typed with PdfError, written before the split, still compile.
    const untyped: (error: PdfError) => void = () => {};
    render(<PdfView source={{ uri: 'x' }} onError={untyped} />);
    render(
      <PdfView
        source={{ uri: 'x' }}
        onError={(error) => {
          if (error.page !== undefined) {
            const code: 'page-render-failed' | 'out-of-memory' = error.code;
            received.push(`${code} on page ${error.page + 1}`);
            return;
          }
          // @ts-expect-error A load failure is never page-render-failed.
          if (error.code === 'page-render-failed') return;
          received.push(`load ${error.code}`);
        }}
      />,
    );
    const onError = lastHost().onError as { f: (error: PdfError) => void };
    onError.f({ code: 'invalid-pdf', message: 'Not a PDF', sourceIndex: 0 });
    onError.f({ code: 'out-of-memory', message: 'Out of memory', page: 2 });
    expect(received).toEqual(['load invalid-pdf', 'out-of-memory on page 3']);
  });

  test('passes no native callback for events the app does not listen to', () => {
    render(<PdfView source={{ uri: 'x' }} onLoad={() => {}} />);
    expect(lastHost().onLoad).toBeDefined();
    expect(lastHost().onPageChange).toBeUndefined();
    expect(lastHost().onError).toBeUndefined();
    expect(lastHost().onLoadProgress).toBeUndefined();
    expect(lastHost().onLoadStart).toBeUndefined();
    expect(lastHost().onLinkPress).toBeUndefined();
    expect(lastHost().onPageTap).toBeUndefined();
    expect(lastHost().onScaleChange).toBeUndefined();
    expect(lastHost().onTextSelectionChange).toBeUndefined();
  });

  test('forwards text selection changes through a stable callback', () => {
    const texts: string[] = [];
    render(
      <PdfView
        source={{ uri: 'x' }}
        onTextSelectionChange={(event) => texts.push(event.text)}
      />,
    );
    const wrapped = lastHost().onTextSelectionChange as {
      f: (event: { text: string }) => void;
    };
    wrapped.f({ text: 'brown fox' });
    wrapped.f({ text: '' });
    expect(texts).toEqual(['brown fox', '']);
  });

  test('forwards scale changes through a stable callback', () => {
    const scales: number[] = [];
    render(
      <PdfView
        source={{ uri: 'x' }}
        onScaleChange={(event) => scales.push(event.scale)}
      />,
    );
    const wrapped = lastHost().onScaleChange as {
      f: (event: { scale: number }) => void;
    };
    wrapped.f({ scale: 2.5 });
    expect(scales).toEqual([2.5]);
  });

  test('keeps callback identity stable while calling the latest handler', () => {
    const calls: string[] = [];
    const renderer = render(
      <PdfView
        source={{ uri: 'x' }}
        onPageChange={() => calls.push('first')}
      />,
    );
    const wrapped = lastHost().onPageChange as { f: (event: unknown) => void };
    act(() =>
      renderer.update(
        <PdfView
          source={{ uri: 'x' }}
          onPageChange={() => calls.push('second')}
        />,
      ),
    );
    expect(lastHost().onPageChange).toBe(wrapped);
    wrapped.f({ page: 1, pageCount: 2 });
    expect(calls).toEqual(['second']);
  });

  test('never sends undefined for a prop that had a value', () => {
    // Fabric turns a removed prop into `null`, which Nitro rejects; the
    // wrapper must send a concrete value instead.
    const calls: string[] = [];
    const renderer = render(
      <PdfView
        source={{ uri: 'x' }}
        password="p"
        minScale={2}
        fitPolicy="height"
        spreadMode="pairs"
        horizontal
        enableTextSelection={false}
        autoScrollSpeed={20}
        autoScrollScalesWithZoom={false}
        searchHighlightColor="blue"
        onPageTap={() => calls.push('tap')}
      />,
    );
    const tap = lastHost().onPageTap as { f: (event: unknown) => void };
    act(() => renderer.update(<PdfView source={{ uri: 'x' }} />));
    expect(lastHost()).toMatchObject({
      sources: [{ uri: 'x', password: '' }],
      initialPosition: { page: 0, scale: 1 },
      minScale: 1,
      maxScale: 4,
      pageSpacing: 8,
      horizontal: false,
      enablePaging: false,
      fitPolicy: 'width',
      spreadMode: 'none',
      showsVerticalScrollIndicator: true,
      showsHorizontalScrollIndicator: true,
      singlePage: false,
      enableRTL: false,
      scrollEnabled: true,
      autoScrollSpeed: 0,
      autoScrollScalesWithZoom: true,
      enableDoubleTapZoom: true,
      pageAccessibilityLabel: 'Page {page} of {pageCount}',
      enableTextSelection: true,
      searchHighlightColor: 0x66ffd600,
      searchCurrentHighlightColor: 0x99ff8c00,
    });
    // Still subscribed, but the removed handler is no longer called.
    expect(lastHost().onPageTap).toBe(tap);
    tap.f({ page: 0, x: 1, y: 2 });
    expect(calls).toEqual([]);
  });

  test('renders explicit undefined props like absent ones', () => {
    const optionalProps = [
      'password',
      'initialPage',
      'initialScale',
      'initialViewport',
      'minScale',
      'maxScale',
      'pageSpacing',
      'horizontal',
      'enablePaging',
      'enableRTL',
      'singlePage',
      'fitPolicy',
      'spreadMode',
      'colorScheme',
      'contentInset',
      'enableDoubleTapZoom',
      'scrollEnabled',
      'autoScrollSpeed',
      'autoScrollScalesWithZoom',
      'pageAccessibilityLabel',
      'showsVerticalScrollIndicator',
      'showsHorizontalScrollIndicator',
      'enableTextSelection',
      'enableFormFilling',
      'searchHighlightColor',
      'searchCurrentHighlightColor',
      'onLoad',
      'onLoadProgress',
      'onError',
      'onPageError',
      'onPageChange',
      'onLinkPress',
      'onPageTap',
      'onScaleChange',
      'onTextSelectionChange',
      'onSearchChange',
      'onViewportChange',
      'onFormChange',
      'ref',
      'children',
    ];
    const undefinedProps = Object.fromEntries(
      optionalProps.map((name) => [name, undefined]),
    );
    // Callbacks and the overlay layer id are per instance.
    const comparable = (props: HostProps) =>
      Object.fromEntries(
        Object.entries(props)
          .filter(([name]) => name !== 'overlayLayerId')
          .map(([name, value]) => [
            name,
            typeof value === 'object' && value !== null && 'f' in value
              ? 'callback'
              : value,
          ]),
      );
    const source = {
      uri: 'https://x.test/a.pdf',
      headers: undefined,
      cache: undefined,
      maxAgeMs: undefined,
      cacheKey: undefined,
      password: undefined,
    };
    render(<PdfView source={{ uri: 'https://x.test/a.pdf' }} />);
    const absent = { host: comparable(lastHost()), box: lastBox() };
    render(<PdfView {...undefinedProps} source={source} />);
    expect({ host: comparable(lastHost()), box: lastBox() }).toStrictEqual(
      absent,
    );
  });

  test('treats undefined contentInset edges and scalesWithZoom like absent ones', () => {
    const page = { page: 0, x: 1, y: 2, width: 3, height: 4 };
    // The overlay id is per instance.
    const overlays = () =>
      (lastHost().overlays as { id: string }[]).map(
        ({ id: _id, ...rest }) => rest,
      );
    render(
      <PdfView source={{ uri: 'x' }} contentInset={{}}>
        <PdfPageOverlay {...page} />
      </PdfView>,
    );
    const absent = {
      contentInset: lastHost().contentInset,
      overlays: overlays(),
    };
    render(
      <PdfView
        source={{ uri: 'x' }}
        contentInset={{ top: undefined, bottom: undefined }}
      >
        <PdfPageOverlay {...page} scalesWithZoom={undefined} />
      </PdfView>,
    );
    expect({
      contentInset: lastHost().contentInset,
      overlays: overlays(),
    }).toStrictEqual(absent);
    expect(absent).toMatchObject({
      contentInset: { top: 0, bottom: 0 },
      overlays: [{ scalesWithZoom: true }],
    });
  });

  test('ref methods treat undefined options like absent ones', async () => {
    const ref = createRef<PdfViewRef>();
    render(<PdfView ref={ref} source={{ uri: 'https://x.test/a.pdf' }} />);
    (lastHost().hybridRef as { f: (instance: object) => void }).f(
      nativeInstance,
    );
    ref.current?.goToPage(3, { animated: undefined });
    ref.current?.goToPage(3, undefined);
    ref.current?.zoomTo(2, { animated: undefined });
    await ref.current?.print({ jobName: undefined });
    await ref.current?.print();
    await ref.current?.exportDocument({ filePath: undefined });
    await ref.current?.exportDocument();
    expect(nativeCalls).toEqual([
      'goToPage(3, true)',
      'goToPage(3, true)',
      'zoomTo(2, true)',
      'print(a.pdf)',
      'print(a.pdf)',
      'exportDocument()',
      'exportDocument()',
    ]);
  });

  test('sends search highlight colours as ARGB, falling back to the defaults', () => {
    render(
      <PdfView
        source={{ uri: 'x' }}
        searchHighlightColor="blue"
        searchCurrentHighlightColor="not-a-colour"
      />,
    );
    expect(lastHost()).toMatchObject({
      searchHighlightColor: 0xff0000ff,
      searchCurrentHighlightColor: 0x99ff8c00,
    });
    render(
      <PdfView
        source={{ uri: 'x' }}
        searchHighlightColor={{ semantic: ['label'] } as never}
      />,
    );
    expect(lastHost().searchHighlightColor).toBe(0x66ffd600);
  });

  test('defaults fitPolicy to the whole page in horizontal and paged layouts', () => {
    render(<PdfView source={{ uri: 'x' }} enablePaging />);
    expect(lastHost().fitPolicy).toBe('page');
    render(<PdfView source={{ uri: 'x' }} horizontal />);
    expect(lastHost().fitPolicy).toBe('page');
    render(<PdfView source={{ uri: 'x' }} singlePage />);
    expect(lastHost().fitPolicy).toBe('page');
  });

  test('forwards plain props', () => {
    render(
      <PdfView
        source={{ uri: 'x' }}
        initialPage={4}
        minScale={0.5}
        maxScale={6}
        pageSpacing={0}
        showsVerticalScrollIndicator={false}
        showsHorizontalScrollIndicator
        horizontal
        enablePaging
        fitPolicy="height"
        spreadMode="book"
        password="p"
        enableTextSelection={false}
      />,
    );
    expect(lastHost()).toMatchObject({
      initialPosition: { page: 4, scale: 1 },
      minScale: 0.5,
      maxScale: 6,
      pageSpacing: 0,
      showsVerticalScrollIndicator: false,
      showsHorizontalScrollIndicator: true,
      horizontal: true,
      enablePaging: true,
      fitPolicy: 'height',
      spreadMode: 'book',
      sources: [{ uri: 'x', password: 'p' }],
      enableTextSelection: false,
    });
  });

  test('puts style and view props on a clipping box the native view fills', () => {
    render(
      <PdfView
        source={{ uri: 'x' }}
        testID="pdf"
        style={{ flex: 1, borderRadius: 12 }}
      />,
    );
    expect(lastBox()).toMatchObject({
      testID: 'pdf',
      collapsable: false,
      style: [{ overflow: 'hidden' }, { flex: 1, borderRadius: 12 }],
    });
    expect(lastHost().style).toEqual({ flex: 1 });
    expect(lastHost().testID).toBeUndefined();
  });

  test("takes useColorScheme()'s values and sends light or dark", () => {
    const renderer = render(
      <PdfView source={{ uri: 'x' }} colorScheme="dark" />,
    );
    expect(lastHost().colorScheme).toBe('dark');
    act(() =>
      renderer.update(
        <PdfView source={{ uri: 'x' }} colorScheme="unspecified" />,
      ),
    );
    expect(lastHost().colorScheme).toBe('light');
    act(() =>
      renderer.update(<PdfView source={{ uri: 'x' }} colorScheme={null} />),
    );
    expect(lastHost().colorScheme).toBe('light');
    act(() => renderer.update(<PdfView source={{ uri: 'x' }} />));
    expect(lastHost().colorScheme).toBe('light');
  });

  test('ref methods default to animated and map options to native arguments', () => {
    const ref = createRef<PdfViewRef>();
    render(<PdfView ref={ref} source={{ uri: 'x' }} />);
    expect(ref.current?.getStats()).toBeNull();

    const hybridRef = lastHost().hybridRef as {
      f: (instance: typeof nativeInstance) => void;
    };
    hybridRef.f(nativeInstance);

    ref.current?.goToPage(3);
    ref.current?.goToPage(5, { animated: false });
    ref.current?.zoomTo(2);
    expect(nativeCalls).toEqual([
      'goToPage(3, true)',
      'goToPage(5, false)',
      'zoomTo(2, true)',
    ]);
    expect(ref.current?.getStats()).toBe(stats);
  });

  test('navigation ignores numbers that are not finite', () => {
    const ref = createRef<PdfViewRef>();
    render(<PdfView ref={ref} source={{ uri: 'x' }} />);
    const hybridRef = lastHost().hybridRef as {
      f: (instance: typeof nativeInstance) => void;
    };
    hybridRef.f(nativeInstance);

    const viewport = { page: 2, x: 0, y: 10, scale: 1 };
    for (const value of [NaN, Infinity, -Infinity]) {
      ref.current?.goToPage(value);
      ref.current?.zoomTo(value);
      ref.current?.goToViewport({ ...viewport, page: value });
      ref.current?.goToViewport({ ...viewport, x: value });
      ref.current?.goToViewport({ ...viewport, y: value });
      ref.current?.goToViewport({ ...viewport, scale: value });
    }
    ref.current?.goToViewport({ ...viewport, scale: 0 });
    expect(nativeCalls).toEqual([]);

    // Finite values outside the document are clamped natively.
    ref.current?.goToPage(1e20);
    ref.current?.goToPage(-1);
    ref.current?.goToViewport({ ...viewport, page: -1e20 });
    expect(nativeCalls).toEqual([
      'goToPage(100000000000000000000, true)',
      'goToPage(-1, true)',
      'goToViewport({"page":-100000000000000000000,"x":0,"y":10,"scale":1})',
    ]);
  });

  test('initialViewport takes precedence and keeps the native prop stable', () => {
    const viewport = { page: 7, x: -4, y: 120.5, scale: 2 };
    const renderer = render(
      <PdfView
        source={{ uri: 'x' }}
        initialPage={3}
        initialScale={1.5}
        initialViewport={viewport}
      />,
    );
    const position = lastHost().initialPosition;
    expect(position).toEqual({ page: 7, scale: 2, x: -4, y: 120.5 });
    act(() =>
      renderer.update(
        <PdfView
          source={{ uri: 'x' }}
          initialPage={3}
          initialScale={1.5}
          initialViewport={{ ...viewport }}
        />,
      ),
    );
    expect(lastHost().initialPosition).toBe(position);
    act(() =>
      renderer.update(
        <PdfView source={{ uri: 'x' }} initialPage={3} initialScale={1.5} />,
      ),
    );
    expect(lastHost().initialPosition).toEqual({ page: 3, scale: 1.5 });
  });

  test('goToViewport sends only the position fields', () => {
    const ref = createRef<PdfViewRef>();
    render(<PdfView ref={ref} source={{ uri: 'x' }} />);
    const hybridRef = lastHost().hybridRef as {
      f: (instance: typeof nativeInstance) => void;
    };
    hybridRef.f(nativeInstance);
    // e.g. a whole saved event spread into the viewport.
    const saved = { page: 2, x: 0, y: 10, scale: 1, isAtEnd: false };
    ref.current?.goToViewport(saved);
    expect(nativeCalls).toEqual([
      'goToViewport({"page":2,"x":0,"y":10,"scale":1})',
    ]);
  });

  test('forwards viewport changes through a stable callback', () => {
    const events: unknown[] = [];
    render(
      <PdfView
        source={{ uri: 'x' }}
        onViewportChange={(e) => events.push(e)}
      />,
    );
    const event = {
      viewport: { page: 1, x: 0, y: 3, scale: 1 },
      firstVisiblePage: 1,
      lastVisiblePage: 2,
      isAtEnd: false,
    };
    (lastHost().onViewportChange as { f: (e: unknown) => void }).f(event);
    expect(events).toEqual([event]);
  });

  test("print rejects before mount and names the job after the source's file", async () => {
    const ref = createRef<PdfViewRef>();
    render(
      <PdfView ref={ref} source={{ uri: 'https://x.test/files/q3.pdf?t=1' }} />,
    );
    await expect(ref.current!.print()).rejects.toThrow('not mounted');
    const hybridRef = lastHost().hybridRef as {
      f: (instance: typeof nativeInstance) => void;
    };
    hybridRef.f(nativeInstance);
    expect(await ref.current!.print()).toEqual({ isSubmitted: true });
    await ref.current!.print({ jobName: ' Invoice 7 ' });
    await ref.current!.print({ jobName: '  ' });
    expect(nativeCalls).toEqual([
      'print(q3.pdf)',
      'print(Invoice 7)',
      'print(q3.pdf)',
    ]);
  });

  test('getPageSizes rejects before mount and forwards after', async () => {
    const ref = createRef<PdfViewRef>();
    render(<PdfView ref={ref} source={{ uri: 'x' }} />);
    await expect(ref.current!.getPageSizes()).rejects.toThrow('not mounted');
    const hybridRef = lastHost().hybridRef as {
      f: (instance: typeof nativeInstance) => void;
    };
    hybridRef.f(nativeInstance);
    expect(await ref.current!.getPageSizes()).toEqual([
      { width: 595, height: 842 },
    ]);
  });

  test('autoScrollSpeed keeps fractions and turns off for anything not above 0', () => {
    const speedFor = (autoScrollSpeed: number) => {
      render(
        <PdfView source={{ uri: 'x' }} autoScrollSpeed={autoScrollSpeed} />,
      );
      return lastHost().autoScrollSpeed;
    };
    expect(speedFor(0.5)).toBe(0.5);
    for (const speed of [0, -10, NaN, Infinity, -Infinity]) {
      expect(speedFor(speed)).toBe(0);
    }
  });

  test('getViewport rejects before mount and forwards after', async () => {
    const ref = createRef<PdfViewRef>();
    render(<PdfView ref={ref} source={{ uri: 'x' }} />);
    await expect(ref.current!.getViewport()).rejects.toMatchObject({
      code: 'not-loaded',
    });
    const hybridRef = lastHost().hybridRef as {
      f: (instance: typeof nativeInstance) => void;
    };
    hybridRef.f(nativeInstance);
    expect(await ref.current!.getViewport()).toEqual(viewportEvent);
  });

  test('renderPage rejects before mount and forwards after', async () => {
    const ref = createRef<PdfViewRef>();
    render(<PdfView ref={ref} source={{ uri: 'x' }} />);
    await expect(ref.current!.renderPage(0, { width: 100 })).rejects.toThrow(
      'not mounted',
    );
    const hybridRef = lastHost().hybridRef as {
      f: (instance: typeof nativeInstance) => void;
    };
    hybridRef.f(nativeInstance);
    expect(await ref.current!.renderPage(3, { width: 100 })).toEqual({
      uri: 'file:///page-3.png',
      width: 100,
      height: 200,
    });
  });

  test('getPageText rejects before mount and forwards after', async () => {
    const ref = createRef<PdfViewRef>();
    render(<PdfView ref={ref} source={{ uri: 'x' }} />);
    await expect(ref.current!.getPageText(0)).rejects.toMatchObject({
      code: 'not-loaded',
    });
    const hybridRef = lastHost().hybridRef as {
      f: (instance: typeof nativeInstance) => void;
    };
    hybridRef.f(nativeInstance);
    nativeCalls.length = 0;
    expect(await ref.current!.getPageText(2)).toBe('Text of page 2');
    expect(nativeCalls).toEqual(['getPageText(2)']);
  });

  test('getSearchResults forwards its range and rejects one that is not whole numbers', async () => {
    const ref = createRef<PdfViewRef>();
    render(<PdfView ref={ref} source={{ uri: 'x' }} />);
    const view = ref.current!;
    (lastHost().hybridRef as { f: (instance: object) => void }).f(
      nativeInstance,
    );
    nativeCalls.length = 0;
    expect(await view.getSearchResults()).toEqual([searchResult]);
    await view.getSearchResults({ offset: 20, limit: 10 });
    await view.getSearchResults({ limit: 0 });
    expect(nativeCalls).toEqual([
      `getSearchResults(0, ${Number.MAX_SAFE_INTEGER})`,
      'getSearchResults(20, 10)',
      'getSearchResults(0, 0)',
    ]);
    nativeCalls.length = 0;
    for (const options of [
      { offset: -1 },
      { offset: 1.5 },
      { limit: NaN },
      { limit: Infinity },
      { limit: '5' as unknown as number },
    ]) {
      await expect(view.getSearchResults(options)).rejects.toMatchObject({
        code: 'invalid-argument',
      });
    }
    expect(nativeCalls).toEqual([]);
  });

  test('goToSearchResult ignores what is not an index', () => {
    const ref = createRef<PdfViewRef>();
    render(<PdfView ref={ref} source={{ uri: 'x' }} />);
    ref.current!.goToSearchResult(1);
    (lastHost().hybridRef as { f: (instance: object) => void }).f(
      nativeInstance,
    );
    nativeCalls.length = 0;
    for (const index of [2, -1, 0.5, NaN, Infinity, 1e300]) {
      ref.current!.goToSearchResult(index);
    }
    expect(nativeCalls).toEqual(['goToSearchResult(2)']);
  });

  test('search methods forward to the native view', () => {
    const ref = createRef<PdfViewRef>();
    const events: number[] = [];
    render(
      <PdfView
        ref={ref}
        source={{ uri: 'x' }}
        onSearchChange={(event) => events.push(event.matchCount)}
      />,
    );
    const hybridRef = lastHost().hybridRef as {
      f: (instance: typeof nativeInstance) => void;
    };
    hybridRef.f(nativeInstance);
    ref.current?.search('lorem');
    ref.current?.searchNext();
    ref.current?.searchPrevious();
    ref.current?.clearSearch();
    expect(nativeCalls).toEqual([
      'search(lorem)',
      'searchNext()',
      'searchPrevious()',
      'clearSearch()',
    ]);
    const wrapped = lastHost().onSearchChange as {
      f: (event: { matchCount: number }) => void;
    };
    wrapped.f({ matchCount: 3 });
    expect(events).toEqual([3]);
  });

  test('places PdfPageOverlays through native props, in the layer it names', () => {
    const overlays = (page: number, x: number, withPin = true) => (
      <PdfView source={{ uri: 'x' }}>
        <PdfPageOverlay page={page} x={x} y={20} width={100} height={40} />
        {withPin && (
          <PdfPageOverlay
            page={1}
            x={5}
            y={6}
            width={24}
            height={24}
            scalesWithZoom={false}
            style={{ left: 0, width: 10, opacity: 0.5 }}
          />
        )}
      </PdfView>
    );
    const renderer = render(overlays(0, 10));
    const layer = boxRenders.find(
      (props) => props.nativeID === lastHost().overlayLayerId,
    );
    expect(layer?.pointerEvents).toBe('box-none');
    const placed = lastHost().overlays as Array<{ id: string }>;
    expect(placed.map(({ id: _, ...placement }) => placement)).toEqual([
      { page: 0, x: 10, y: 20, width: 100, height: 40, scalesWithZoom: true },
      { page: 1, x: 5, y: 6, width: 24, height: 24, scalesWithZoom: false },
    ]);
    // Each placement names its view; the app's style cannot move or resize it.
    const pin = boxRenders.findLast(
      (props) => props.nativeID === placed[1]?.id,
    );
    expect(pin?.style).toEqual([
      { left: 0, width: 10, opacity: 0.5 },
      { position: 'absolute', left: -100000, top: 0 },
      { width: 24, height: 24 },
    ]);

    // Re-rendered unchanged: the same array, nothing new for native code.
    act(() => renderer.update(overlays(0, 10)));
    expect(lastHost().overlays).toBe(placed);

    act(() => renderer.update(overlays(2, 30)));
    expect(lastHost().overlays).toEqual([
      { ...placed[0], page: 2, x: 30 },
      placed[1],
    ]);

    act(() => renderer.update(overlays(2, 30, false)));
    expect(lastHost().overlays).toEqual([{ ...placed[0], page: 2, x: 30 }]);
  });

  test('PdfPageOverlay does not throw when source is null', () => {
    expect(() =>
      render(
        <PdfView source={null}>
          <PdfPageOverlay page={0} x={0} y={0} width={10} height={10} />
        </PdfView>,
      ),
    ).not.toThrow();
    expect(hostRenders).toHaveLength(0);
  });

  test('PdfPageOverlay does not throw for an invalid source and reports invalid-source', () => {
    const errors: unknown[] = [];
    expect(() =>
      render(
        <PdfView source={{} as never} onError={(error) => errors.push(error)}>
          <PdfPageOverlay page={0} x={0} y={0} width={10} height={10} />
        </PdfView>,
      ),
    ).not.toThrow();
    expect(hostRenders).toHaveLength(0);
    expect(errors).toEqual([
      {
        code: 'invalid-source',
        message:
          'source must be a require() result or an object with uri, filePath or base64; got {}',
        sourceIndex: 0,
      },
    ]);
  });

  test('an overlay mounted with a null source reaches native when a source arrives', () => {
    const overlay = (
      <PdfPageOverlay page={1} x={2} y={3} width={4} height={5} />
    );
    const renderer = render(<PdfView source={null}>{overlay}</PdfView>);
    expect(hostRenders).toHaveLength(0);

    act(() =>
      renderer.update(
        <PdfView source={{ uri: 'file:///a.pdf' }}>{overlay}</PdfView>,
      ),
    );
    const placed = lastHost().overlays as Array<{ id: string }>;
    expect(placed.map(({ id: _, ...placement }) => placement)).toEqual([
      { page: 1, x: 2, y: 3, width: 4, height: 5, scalesWithZoom: true },
    ]);
  });

  test('children do not remount when source changes from null to valid', () => {
    let mountCount = 0;
    function StatefulOverlay() {
      useEffect(() => {
        mountCount += 1;
      }, []);
      return <PdfPageOverlay page={0} x={0} y={0} width={10} height={10} />;
    }

    const renderer = render(
      <PdfView source={null}>
        <StatefulOverlay />
      </PdfView>,
    );
    expect(mountCount).toBe(1);

    act(() =>
      renderer.update(
        <PdfView source={{ uri: 'file:///a.pdf' }}>
          <StatefulOverlay />
        </PdfView>,
      ),
    );
    expect(mountCount).toBe(1);
  });

  test('sends no overlays and renders no layer without children', () => {
    render(<PdfView source={{ uri: 'x' }} />);
    expect(lastHost().overlays).toEqual([]);
    expect(boxRenders.some((props) => props.pointerEvents != null)).toBe(false);
  });

  test('PdfPageOverlay outside a PdfView throws', () => {
    const error = console.error;
    console.error = () => {};
    try {
      expect(() =>
        render(<PdfPageOverlay page={0} x={0} y={0} width={10} height={10} />),
      ).toThrow('PdfPageOverlay must be rendered inside a PdfView');
    } finally {
      console.error = error;
    }
  });

  test('sends contentInset as concrete, non-negative values, stable while unchanged', () => {
    const renderer = render(<PdfView source={{ uri: 'x' }} />);
    expect(lastHost().contentInset).toEqual({ top: 0, bottom: 0 });
    act(() =>
      renderer.update(
        <PdfView
          source={{ uri: 'x' }}
          contentInset={{ top: 80, bottom: 60 }}
        />,
      ),
    );
    const inset = lastHost().contentInset;
    expect(inset).toEqual({ top: 80, bottom: 60 });
    act(() =>
      renderer.update(
        <PdfView
          source={{ uri: 'x' }}
          contentInset={{ top: 80, bottom: 60 }}
        />,
      ),
    );
    expect(lastHost().contentInset).toBe(inset);
    act(() =>
      renderer.update(
        <PdfView
          source={{ uri: 'x' }}
          contentInset={{ top: -5, bottom: NaN }}
        />,
      ),
    );
    expect(lastHost().contentInset).toEqual({ top: 0, bottom: 0 });
  });

  test('form methods reject before mount and convert at the boundary after', async () => {
    const ref = createRef<PdfViewRef>();
    render(<PdfView ref={ref} source={{ uri: 'x' }} />);
    await expect(ref.current!.getFormFields()).rejects.toThrow('not mounted');
    const hybridRef = lastHost().hybridRef as {
      f: (instance: typeof nativeInstance) => void;
    };
    hybridRef.f(nativeInstance);
    expect(await ref.current!.getFormFields()).toEqual([
      {
        name: 'agree',
        type: 'checkbox',
        isChecked: true,
        isReadOnly: false,
        isRequired: true,
        widgets: [{ page: 0, x: 200, y: 270, width: 20, height: 20 }],
      },
    ]);
    await ref.current!.setFormFieldValues({ name: 'Anna', agree: true });
    expect(await ref.current!.exportDocument()).toEqual({
      filePath: '/cache/form.pdf',
    });
    await ref.current!.exportDocument({
      filePath: 'file:///tmp/my%20form.pdf',
    });
    expect(nativeCalls).toEqual([
      'setFormFieldValues([{"name":"name","text":"Anna"},{"name":"agree","isChecked":true}])',
      'exportDocument()',
      'exportDocument(/tmp/my form.pdf)',
    ]);
  });

  test('forwards form changes as typed fields, filling enabled by default', () => {
    const changes: unknown[] = [];
    render(
      <PdfView
        source={{ uri: 'x' }}
        onFormChange={(event) => changes.push(event.field)}
      />,
    );
    expect(lastHost().enableFormFilling).toBe(true);
    const wrapped = lastHost().onFormChange as {
      f: (event: { field: typeof nativeCheckbox }) => void;
    };
    wrapped.f({ field: nativeCheckbox });
    expect(changes).toEqual([
      {
        name: 'agree',
        type: 'checkbox',
        isChecked: false,
        isReadOnly: false,
        isRequired: true,
        widgets: nativeCheckbox.widgets,
      },
    ]);
  });

  test('getOutline rejects before mount and returns a tree after', async () => {
    const ref = createRef<PdfViewRef>();
    render(<PdfView ref={ref} source={{ uri: 'x' }} />);
    await expect(ref.current!.getOutline()).rejects.toThrow('not mounted');
    const hybridRef = lastHost().hybridRef as {
      f: (instance: typeof nativeInstance) => void;
    };
    hybridRef.f(nativeInstance);
    expect(await ref.current!.getOutline()).toEqual([
      {
        title: 'Chapter',
        page: 0,
        children: [{ title: 'Section', page: 2, children: [] }],
      },
    ]);
  });

  test('null and undefined render an empty box without native view and fire no events', () => {
    const events: string[] = [];
    render(
      <PdfView
        source={null}
        onLoad={() => events.push('load')}
        onError={() => events.push('error')}
      />,
    );
    expect(hostRenders.length).toBe(0);
    expect(boxRenders.length).toBeGreaterThan(0);
    expect(events).toEqual([]);

    hostRenders.length = 0;
    boxRenders.length = 0;
    render(
      <PdfView
        source={undefined}
        onLoad={() => events.push('load')}
        onError={() => events.push('error')}
      />,
    );
    expect(hostRenders.length).toBe(0);
    expect(boxRenders.length).toBeGreaterThan(0);
    expect(events).toEqual([]);
  });

  test('null -> source -> null mounts, updates native sources, and unmounts native view', () => {
    const renderer = render(<PdfView source={null} />);
    expect(hostRenders.length).toBe(0);

    act(() => renderer.update(<PdfView source={{ uri: 'file:///a.pdf' }} />));
    expect(hostRenders.length).toBe(1);
    expect(lastHost().sources).toEqual([
      { uri: 'file:///a.pdf', password: '' },
    ]);

    act(() => renderer.update(<PdfView source={null} />));
    const countAfterNull = hostRenders.length;
    act(() => renderer.update(<PdfView source={null} />));
    expect(hostRenders.length).toBe(countAfterNull);
  });

  test('malformed values call onError once with invalid-source and do not throw during render', () => {
    const stringErrors: unknown[] = [];
    render(
      <PdfView
        source={'https://example.com/a.pdf' as never}
        onError={(err) => stringErrors.push(err)}
      />,
    );
    expect(hostRenders.length).toBe(0);
    expect(stringErrors).toEqual([
      {
        code: 'invalid-source',
        message:
          'source must be a require() result or an object with uri, filePath or base64; got a string',
        sourceIndex: 0,
      },
    ]);

    const objErrors: unknown[] = [];
    render(
      <PdfView source={{} as never} onError={(err) => objErrors.push(err)} />,
    );
    expect(hostRenders.length).toBe(0);
    expect(objErrors).toEqual([
      {
        code: 'invalid-source',
        message:
          'source must be a require() result or an object with uri, filePath or base64; got {}',
        sourceIndex: 0,
      },
    ]);

    const uriNumberErrors: unknown[] = [];
    render(
      <PdfView
        source={{ uri: 42 } as never}
        onError={(err) => uriNumberErrors.push(err)}
      />,
    );
    expect(hostRenders.length).toBe(0);
    expect(uriNumberErrors).toEqual([
      {
        code: 'invalid-source',
        message:
          'source must be a require() result or an object with uri, filePath or base64; got { uri: 42 }',
        sourceIndex: 0,
      },
    ]);

    const listErrors: unknown[] = [];
    render(
      <PdfView
        source={[null as never]}
        onError={(err) => listErrors.push(err)}
      />,
    );
    expect(hostRenders.length).toBe(0);
    expect(listErrors).toEqual([
      {
        code: 'invalid-source',
        message:
          'source must be a require() result or an object with uri, filePath or base64; got null',
        sourceIndex: 0,
      },
    ]);
  });

  test('source options of the wrong type call onError once and send nothing to native', () => {
    const errors: unknown[] = [];
    render(
      <PdfView
        source={[
          { uri: 'https://x.test/a.pdf' },
          { uri: 'https://x.test/b.pdf', headers: { 'X-User': 7 } } as never,
        ]}
        onError={(err) => errors.push(err)}
      />,
    );
    expect(hostRenders.length).toBe(0);
    expect(errors).toEqual([
      {
        code: 'invalid-source',
        message: 'source.headers["X-User"] must be a string; got 7',
        sourceIndex: 1,
      },
    ]);
  });

  test('promise methods reject with coded PdfMethodErrors', async () => {
    const ref = createRef<PdfViewRef>();
    render(<PdfView ref={ref} source={{ uri: 'x' }} />);
    const view = ref.current!;
    const rejections = () =>
      Promise.all(
        [
          view.getOutline(),
          view.getPageSizes(),
          view.getViewport(),
          view.renderPage(0, { width: 100 }),
          view.getPageText(0),
          view.getSearchResults(),
          view.print(),
          view.getFormFields(),
          view.setFormFieldValues({ name: 'Anna' }),
          view.exportDocument(),
        ].map((call) => call.catch((error: unknown) => error)),
      );
    for (const error of await rejections()) {
      expect(error).toBeInstanceOf(PdfMethodError);
      expect(error).toMatchObject({ code: 'not-loaded' });
    }
    const raw =
      'com.margelo.nitro.betterpdf.PdfMethodException: [not-supported] Printing is not available with several sources\n\tat x.y(Z.kt:1)';
    const reject = () => Promise.reject(new Error(raw));
    (lastHost().hybridRef as { f: (instance: object) => void }).f({
      ...nativeInstance,
      getOutline: reject,
      getPageSizes: reject,
      getViewport: reject,
      renderPage: reject,
      getPageText: reject,
      getSearchResults: reject,
      print: reject,
      getFormFields: reject,
      setFormFieldValues: reject,
      exportDocument: reject,
    });
    for (const error of await rejections()) {
      expect(error).toMatchObject({
        code: 'not-supported',
        message: 'Printing is not available with several sources',
        nativeDescription: raw,
      });
    }

    await expect(
      view.setFormFieldValues({ age: 42 } as unknown as Record<string, string>),
    ).rejects.toMatchObject({ code: 'invalid-argument' });
  });

  test('getPageText maps a native page rejection', async () => {
    const ref = createRef<PdfViewRef>();
    render(<PdfView ref={ref} source={{ uri: 'x' }} />);
    const raw = '[invalid-argument] Page 1.5 is outside the document (0–2)';
    (lastHost().hybridRef as { f: (instance: object) => void }).f({
      ...nativeInstance,
      getPageText: () => Promise.reject(new Error(raw)),
    });
    await expect(ref.current!.getPageText(1.5)).rejects.toMatchObject({
      name: 'PdfMethodError',
      code: 'invalid-argument',
      message: 'Page 1.5 is outside the document (0–2)',
    });
  });
});

describe('PdfView onPageError', () => {
  const globals = globalThis as { __DEV__?: boolean };
  const loadError: PdfError = { code: 'invalid-pdf', message: 'Not a PDF' };
  const pageError: PdfError = {
    code: 'page-render-failed',
    message: 'Rendering page 2 failed',
    page: 2,
  };
  const emitError = (error: PdfError) =>
    (lastHost().onError as { f: (error: PdfError) => void }).f(error);

  afterEach(() => {
    delete globals.__DEV__;
  });

  test('receives page failures instead of onError', () => {
    const errors: PdfError[] = [];
    const pageErrors: PdfPageError[] = [];
    render(
      <PdfView
        source={{ uri: 'x' }}
        onError={(error) => errors.push(error)}
        onPageError={(error) => pageErrors.push(error)}
      />,
    );
    emitError(loadError);
    emitError(pageError);
    expect(errors).toEqual([loadError]);
    expect(pageErrors).toEqual([pageError as PdfPageError]);
  });

  test('alone subscribes to native errors, and stays off the box', () => {
    render(<PdfView source={{ uri: 'x' }} onPageError={() => {}} />);
    expect(lastHost().onError).toBeDefined();
    expect(boxRenders.at(-1)).not.toHaveProperty('onPageError');
  });

  test('alone still warns in development about load failures only', () => {
    globals.__DEV__ = true;
    const warn = console.warn;
    const warnings: string[] = [];
    console.warn = (...args: unknown[]) => warnings.push(args.join(' '));
    try {
      const pageErrors: PdfPageError[] = [];
      render(
        <PdfView
          source={{ uri: 'x' }}
          onPageError={(error) => pageErrors.push(error)}
        />,
      );
      emitError(pageError);
      expect(warnings).toEqual([]);
      emitError(loadError);
      expect(warnings).toEqual([
        '[react-native-better-pdf] invalid-pdf. Pass onError to handle load failures; error.message says why.',
      ]);
      expect(pageErrors).toHaveLength(1);
    } finally {
      console.warn = warn;
    }
  });
});

describe('PdfView without onError', () => {
  const globals = globalThis as { __DEV__?: boolean };
  const warn = console.warn;
  let warnings: string[] = [];

  beforeEach(() => {
    warnings = [];
    console.warn = (...args: unknown[]) => warnings.push(args.join(' '));
  });

  afterEach(() => {
    console.warn = warn;
    delete globals.__DEV__;
  });

  const emitError = (error: PdfError) =>
    (lastHost().onError as { f: (error: PdfError) => void }).f(error);

  test('warns in development about a load failure, once per source and code', () => {
    globals.__DEV__ = true;
    const renderer = render(<PdfView source={{ uri: 'file:///a.pdf' }} />);
    const missing = {
      code: 'file-not-found',
      message: 'No file at /a.pdf',
    } as const;
    emitError({ ...missing, sourceIndex: 0 });
    emitError({ ...missing, sourceIndex: 0 });
    expect(warnings).toEqual([
      '[react-native-better-pdf] file-not-found. Pass onError to handle load failures; error.message says why.',
    ]);

    emitError({ code: 'invalid-pdf', message: 'Not a PDF', sourceIndex: 0 });
    act(() => renderer.update(<PdfView source={{ uri: 'file:///a.pdf' }} />));
    emitError({ ...missing, sourceIndex: 0 });
    expect(warnings).toHaveLength(2);
    expect(warnings[1]).toStartWith('[react-native-better-pdf] invalid-pdf.');

    act(() => renderer.update(<PdfView source={{ uri: 'file:///b.pdf' }} />));
    emitError({ code: 'file-not-found', message: 'No file at /b.pdf' });
    expect(warnings).toHaveLength(3);
    expect(warnings[2]).toStartWith(
      '[react-native-better-pdf] file-not-found.',
    );
  });

  test('warns in development about page failures once per document, not per page', () => {
    globals.__DEV__ = true;
    render(<PdfView source={{ uri: 'file:///a.pdf' }} />);
    emitError({
      code: 'page-render-failed',
      message: 'Rendering page 1 failed',
      page: 1,
    });
    emitError({
      code: 'page-render-failed',
      message: 'Rendering page 4 failed',
      page: 4,
    });
    expect(warnings).toEqual([
      '[react-native-better-pdf] page-render-failed. Pass onPageError or onError to handle page failures; error.message says why.',
    ]);
  });

  test('leaves native messages, which can hold source URLs and their tokens, out of the warning', () => {
    globals.__DEV__ = true;
    const errors: PdfError[] = [];
    const renderer = render(<PdfView source={{ uri: 'https://x.test/a' }} />);
    const secretMessages: PdfError[] = [
      {
        code: 'http-error',
        message:
          'Downloading https://cdn.x.test/a.pdf?X-Amz-Signature=secret failed with HTTP 500',
        httpStatus: 500,
      },
      {
        code: 'invalid-source',
        message: 'Unsupported PDF source: "ftp://x.test/a b.pdf?token=secret"',
      },
      {
        code: 'network-error',
        message: 'Downloading https://user:secret@x.test/a.pdf failed',
      },
      {
        code: 'file-not-found',
        message: 'No file at /data/secret-token/a.pdf',
      },
    ];
    secretMessages.forEach(emitError);
    expect(warnings).toEqual(
      secretMessages.map(
        ({ code }) =>
          `[react-native-better-pdf] ${code}. Pass onError to handle load failures; error.message says why.`,
      ),
    );

    act(() =>
      renderer.update(
        <PdfView
          source={{ uri: 'https://x.test/a' }}
          onError={(error) => errors.push(error)}
        />,
      ),
    );
    secretMessages.forEach(emitError);
    expect(errors).toEqual(secretMessages);
  });

  test('warns in development about an invalid source once, without its message', () => {
    globals.__DEV__ = true;
    // The message quotes header names, which can be anything.
    const source = {
      uri: 'https://x.test/a.pdf',
      headers: { 'https://user:secret@x.test/a.pdf?token=secret': undefined },
    } as never;
    const renderer = render(<PdfView source={source} />);
    act(() => renderer.update(<PdfView source={source} />));
    expect(warnings).toEqual([
      '[react-native-better-pdf] invalid-source. Pass onError to handle load failures; error.message says why.',
    ]);
  });

  test('warns in development once the app removes its onError', () => {
    globals.__DEV__ = true;
    const errors: PdfError[] = [];
    const renderer = render(
      <PdfView
        source={{ uri: 'file:///a.pdf' }}
        onError={(error) => errors.push(error)}
      />,
    );
    const failure = { code: 'invalid-pdf', message: 'Not a PDF' } as const;
    emitError(failure);
    expect(errors).toEqual([failure]);
    expect(warnings).toEqual([]);

    act(() => renderer.update(<PdfView source={{ uri: 'file:///a.pdf' }} />));
    emitError(failure);
    expect(errors).toHaveLength(1);
    expect(warnings).toHaveLength(1);
  });

  test('does not warn when the app passes onError', () => {
    globals.__DEV__ = true;
    const errors: PdfError[] = [];
    render(<PdfView source={{} as never} onError={(e) => errors.push(e)} />);
    render(
      <PdfView
        source={{ uri: 'file:///a.pdf' }}
        onError={(e) => errors.push(e)}
      />,
    );
    emitError({ code: 'file-not-found', message: 'No file at /a.pdf' });
    expect(errors.map((error) => error.code)).toEqual([
      'invalid-source',
      'file-not-found',
    ]);
    expect(warnings).toEqual([]);
  });

  test('release builds neither subscribe to onError nor warn', () => {
    globals.__DEV__ = false;
    render(<PdfView source={{ uri: 'file:///a.pdf' }} />);
    expect(lastHost().onError).toBeUndefined();
    render(<PdfView source={{} as never} />);

    // Subscribed for a handler the app then removed.
    const renderer = render(
      <PdfView source={{ uri: 'file:///a.pdf' }} onError={() => {}} />,
    );
    act(() => renderer.update(<PdfView source={{ uri: 'file:///a.pdf' }} />));
    emitError({ code: 'file-not-found', message: 'No file at /a.pdf' });
    expect(warnings).toEqual([]);
  });
});

describe('PdfView with contradictory sources', () => {
  const globals = globalThis as { __DEV__?: boolean };
  const warn = console.warn;
  let warnings: string[] = [];

  beforeEach(() => {
    warnings = [];
    console.warn = (...args: unknown[]) => warnings.push(args.join(' '));
    resetIgnoredKeyWarnings();
  });

  afterEach(() => {
    console.warn = warn;
    delete globals.__DEV__;
  });

  test('warns in development once per combination of ignored keys, not per render', () => {
    globals.__DEV__ = true;
    const renderer = render(
      <PdfView source={{ filePath: '/a.pdf', cache: 'persistent' }} />,
    );
    act(() =>
      renderer.update(
        <PdfView source={{ filePath: '/b.pdf', cache: 'session' }} />,
      ),
    );
    act(() =>
      renderer.update(
        <PdfView
          source={[
            { filePath: '/a.pdf', cache: 'persistent' },
            { uri: 'https://x.test/a.pdf', filePath: '/a.pdf' },
          ]}
        />,
      ),
    );
    expect(lastSources()).toEqual([
      { uri: '/a.pdf', password: '' },
      { uri: '/a.pdf', password: '' },
    ]);
    expect(warnings).toEqual([
      expect.stringContaining('A source with filePath ignores cache.'),
      expect.stringContaining('A source with filePath ignores uri.'),
    ]);
  });

  test('release builds do not warn', () => {
    globals.__DEV__ = false;
    render(<PdfView source={{ filePath: '/a.pdf', cache: 'persistent' }} />);
    expect(warnings).toEqual([]);
  });
});

describe('PdfView navigation before load', () => {
  const globals = globalThis as { __DEV__?: boolean };
  const warn = console.warn;
  let warnings: string[] = [];

  beforeEach(() => {
    warnings = [];
    console.warn = (...args: unknown[]) => warnings.push(args.join(' '));
  });

  afterEach(() => {
    console.warn = warn;
    delete globals.__DEV__;
  });

  const loadEvent = {
    pageCount: 3,
    firstPageWidth: 595,
    firstPageHeight: 842,
    isStale: false,
    sources: [{ pageCount: 3, firstPage: 0, isStale: false }],
  };
  const emitLoad = () =>
    (lastHost().onLoad as { f: (event: typeof loadEvent) => void }).f(
      loadEvent,
    );
  const emitLoadStart = () => (lastHost().onLoadStart as { f: () => void }).f();
  const viewport = { page: 1, x: 0, y: 0, scale: 1 };

  function mounted(element: React.ReactElement) {
    const renderer = render(element);
    const hybridRef = lastHost().hybridRef as {
      f: (instance: typeof nativeInstance) => void;
    };
    hybridRef.f(nativeInstance);
    return renderer;
  }

  const navigate = (view: PdfViewRef | null) => {
    view?.goToPage(1);
    view?.zoomTo(2);
    view?.goToViewport(viewport);
    view?.search('lorem');
  };

  test('warns in development once per method, and still forwards the call', () => {
    globals.__DEV__ = true;
    const ref = createRef<PdfViewRef>();
    mounted(<PdfView ref={ref} source={{ uri: 'file:///a.pdf' }} />);
    navigate(ref.current);
    navigate(ref.current);
    expect(warnings).toEqual([
      '[react-native-better-pdf] goToPage() was ignored: the document has not loaded yet. Use initialPage, or call it from onLoad.',
      '[react-native-better-pdf] zoomTo() was ignored: the document has not loaded yet. Use initialScale, or call it from onLoad.',
      '[react-native-better-pdf] goToViewport() was ignored: the document has not loaded yet. Use initialViewport, or call it from onLoad.',
      '[react-native-better-pdf] search() was ignored: the document has not loaded yet. Call it from onLoad.',
    ]);
    expect(nativeCalls).toHaveLength(8);
  });

  test('warns once per view', () => {
    globals.__DEV__ = true;
    const first = createRef<PdfViewRef>();
    const second = createRef<PdfViewRef>();
    mounted(<PdfView ref={first} source={{ uri: 'file:///a.pdf' }} />);
    mounted(<PdfView ref={second} source={{ uri: 'file:///b.pdf' }} />);
    first.current?.goToPage(1);
    second.current?.goToPage(1);
    second.current?.goToPage(2);
    expect(warnings).toHaveLength(2);
  });

  test('does not warn after onLoad, also from the onLoad handler', () => {
    globals.__DEV__ = true;
    const ref = createRef<PdfViewRef>();
    mounted(
      <PdfView
        ref={ref}
        source={{ uri: 'file:///a.pdf' }}
        onLoad={() => navigate(ref.current)}
      />,
    );
    emitLoadStart();
    emitLoad();
    navigate(ref.current);
    // A page error leaves the document open.
    (lastHost().onError as { f: (error: PdfError) => void }).f({
      code: 'page-render-failed',
      message: 'Rendering page 2 failed',
      page: 1,
    });
    navigate(ref.current);
    expect(warnings.filter((w) => w.includes('was ignored'))).toEqual([]);
  });

  test('warns again while a new load runs, after reload() or a source change', () => {
    globals.__DEV__ = true;
    const ref = createRef<PdfViewRef>();
    mounted(<PdfView ref={ref} source={{ uri: 'file:///a.pdf' }} />);
    emitLoadStart();
    emitLoad();
    ref.current?.reload();
    ref.current?.goToPage(1);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toStartWith('[react-native-better-pdf] goToPage()');

    emitLoadStart();
    emitLoad();
    emitLoadStart();
    ref.current?.zoomTo(2);
    expect(warnings).toHaveLength(2);
    expect(warnings[1]).toStartWith('[react-native-better-pdf] zoomTo()');
  });

  test('warns for a view whose source was removed and brought back', () => {
    globals.__DEV__ = true;
    const ref = createRef<PdfViewRef>();
    const renderer = mounted(
      <PdfView ref={ref} source={{ uri: 'file:///a.pdf' }} />,
    );
    emitLoadStart();
    emitLoad();
    act(() => renderer.update(<PdfView ref={ref} source={null} />));
    act(() =>
      renderer.update(<PdfView ref={ref} source={{ uri: 'file:///b.pdf' }} />),
    );
    ref.current?.goToPage(1);
    expect(warnings).toHaveLength(1);
  });

  test('does not warn for clearing a search', () => {
    globals.__DEV__ = true;
    const ref = createRef<PdfViewRef>();
    mounted(<PdfView ref={ref} source={{ uri: 'file:///a.pdf' }} />);
    ref.current?.search('');
    ref.current?.clearSearch();
    ref.current?.searchNext();
    expect(warnings).toEqual([]);
  });

  test('development builds subscribe to the load events without handlers', () => {
    globals.__DEV__ = true;
    render(<PdfView source={{ uri: 'file:///a.pdf' }} />);
    expect(lastHost().onLoad).toBeDefined();
    expect(lastHost().onLoadStart).toBeDefined();
  });

  test('release builds neither subscribe to the load events nor warn', () => {
    globals.__DEV__ = false;
    const ref = createRef<PdfViewRef>();
    mounted(<PdfView ref={ref} source={{ uri: 'file:///a.pdf' }} />);
    expect(lastHost().onLoad).toBeUndefined();
    expect(lastHost().onLoadStart).toBeUndefined();
    navigate(ref.current);
    expect(warnings).toEqual([]);
    expect(nativeCalls).toHaveLength(4);
  });
});
