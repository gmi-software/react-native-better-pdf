import {
  afterAll,
  beforeEach,
  describe,
  expect,
  mock,
  spyOn,
  test,
} from 'bun:test';
import { StrictMode, useLayoutEffect } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import type { PdfDocumentState } from './types/PdfDocumentState';
import type { PdfOpenOptions } from './types/PdfOpenOptions';
import type { PdfSource } from './source';

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

// Module mocks are shared by all test files: export everything the package
// imports from React Native and Nitro.
mock.module('react-native', () => ({
  View: () => null,
  StyleSheet: { create: <T,>(styles: T) => styles },
  Image: {
    resolveAssetSource: (asset: number) => ({ uri: `asset://${asset}` }),
  },
  processColor: () => null,
}));
mock.module('react-native-nitro-modules', () => ({
  callback: <T,>(f: T) => f,
  getHostComponent: () => () => null,
  NitroModules: { createHybridObject: () => ({}) },
}));

const { PdfDocument } = await import('./PdfDocument');
const { PdfOpenError } = await import('./PdfOpenError');
const { usePdfDocument } = await import('./usePdfDocument');

interface FakeDocument {
  pageCount: number;
  isClosed: boolean;
  close: () => void;
}

interface Open {
  source: PdfSource;
  options: PdfOpenOptions;
  finish: () => Promise<FakeDocument>;
  fail: (error: unknown) => Promise<void>;
}

const opens: Open[] = [];

const open = spyOn(PdfDocument, 'open').mockImplementation(
  (source, options = {}) =>
    new Promise((resolve, reject) => {
      opens.push({
        source,
        options,
        finish: async () => {
          const document: FakeDocument = {
            pageCount: opens.length,
            isClosed: false,
            close: () => {
              document.isClosed = true;
            },
          };
          await act(async () => resolve(document as never));
          return document;
        },
        fail: (error) => act(async () => reject(error as Error)),
      });
    }),
);

afterAll(() => {
  open.mockRestore();
});

beforeEach(() => {
  opens.length = 0;
  states.length = 0;
});

/** The results of committed renders. */
const states: PdfDocumentState[] = [];
const state = () => states.at(-1)!;
const lastOpen = () => opens.at(-1)!;

function Probe({
  source,
  password,
  onProgress,
}: {
  source: PdfSource | null | undefined;
  password?: string;
  onProgress?: PdfOpenOptions['onProgress'];
}) {
  const result = usePdfDocument(source, { password, onProgress });
  useLayoutEffect(() => {
    states.push(result);
  });
  return null;
}

function render(element: React.ReactElement): ReactTestRenderer {
  let renderer!: ReactTestRenderer;
  act(() => {
    renderer = create(element);
  });
  return renderer;
}

const update = (renderer: ReactTestRenderer, element: React.ReactElement) =>
  act(() => renderer.update(element));

const invalidPdf = () =>
  new PdfOpenError({ code: 'invalid-pdf', message: 'Not a PDF' });

describe('usePdfDocument', () => {
  test('opens the source, gives the document, and closes it on unmount', async () => {
    const renderer = render(<Probe source={{ uri: 'a' }} password="secret" />);
    expect(state().status).toBe('loading');
    expect(lastOpen().source).toEqual({ uri: 'a' });
    expect(lastOpen().options.password).toBe('secret');
    const document = await lastOpen().finish();
    expect(state()).toMatchObject({ status: 'ready' });
    expect(state().document).toBe(document as never);
    expect(document.isClosed).toBe(false);
    act(() => renderer.unmount());
    expect(document.isClosed).toBe(true);
    expect(opens).toHaveLength(1);
  });

  test('an equal inline source neither opens again nor changes the result', async () => {
    const source = () => ({ uri: 'a', headers: { A: '1', B: '2' } });
    const renderer = render(<Probe source={source()} />);
    await lastOpen().finish();
    const ready = state();
    update(renderer, <Probe source={source()} />);
    update(
      renderer,
      <Probe source={{ headers: { B: '2', A: '1' }, uri: 'a' }} />,
    );
    expect(opens).toHaveLength(1);
    expect(state()).toBe(ready);
  });

  test('another source closes the document and never shows it as the new one', async () => {
    const renderer = render(<Probe source={{ uri: 'a' }} />);
    const first = await lastOpen().finish();
    states.length = 0;
    update(renderer, <Probe source={{ uri: 'b' }} />);
    expect(first.isClosed).toBe(true);
    expect(opens).toHaveLength(2);
    expect(states.map(({ status }) => status)).not.toContain('ready');
    const second = await lastOpen().finish();
    expect(state().document).toBe(second as never);
    expect(second.isClosed).toBe(false);
  });

  test('a document that opens after its source was replaced is closed', async () => {
    const renderer = render(<Probe source={{ uri: 'a' }} />);
    const late = opens[0]!;
    update(renderer, <Probe source={{ uri: 'b' }} />);
    expect(late.options.signal?.aborted).toBe(true);
    const document = await late.finish();
    expect(document.isClosed).toBe(true);
    expect(state().status).toBe('loading');
  });

  test('a failure of a replaced source is ignored', async () => {
    const renderer = render(<Probe source={{ uri: 'a' }} />);
    const late = opens[0]!;
    update(renderer, <Probe source={{ uri: 'b' }} />);
    await late.fail(invalidPdf());
    expect(state().status).toBe('loading');
  });

  test('Strict Mode leaves one open document', async () => {
    const renderer = render(
      <StrictMode>
        <Probe source={{ uri: 'a' }} />
      </StrictMode>,
    );
    expect(opens).toHaveLength(2);
    const documents = [await opens[0]!.finish(), await opens[1]!.finish()];
    expect(documents.map((document) => document.isClosed)).toEqual([
      true,
      false,
    ]);
    expect(state().document).toBe(documents[1] as never);
    act(() => renderer.unmount());
    expect(documents[1]!.isClosed).toBe(true);
  });

  test('null and undefined open nothing, and close what was open', async () => {
    const renderer = render(<Probe source={null} />);
    expect(state().status).toBe('idle');
    act(() => state().reload());
    update(renderer, <Probe source={undefined} />);
    expect(opens).toHaveLength(0);
    update(renderer, <Probe source={{ uri: 'a' }} />);
    const document = await lastOpen().finish();
    update(renderer, <Probe source={null} />);
    expect(state().status).toBe('idle');
    expect(document.isClosed).toBe(true);
  });

  test('reports the error, and reload opens again', async () => {
    render(<Probe source={{ uri: 'a' }} />);
    const error = invalidPdf();
    await lastOpen().fail(error);
    expect(state()).toMatchObject({ status: 'error', error });
    act(() => state().reload());
    expect(state().status).toBe('loading');
    expect(opens).toHaveLength(2);
    const document = await lastOpen().finish();
    act(() => state().reload());
    expect(document.isClosed).toBe(true);
    expect(opens).toHaveLength(3);
  });

  test('a changed password opens again; the source’s own wins', async () => {
    const renderer = render(<Probe source={{ uri: 'a' }} />);
    await lastOpen().fail(
      new PdfOpenError({ code: 'password-required', message: '' }),
    );
    update(renderer, <Probe source={{ uri: 'a' }} password="one" />);
    expect(opens).toHaveLength(2);
    expect(lastOpen().options.password).toBe('one');
    await lastOpen().finish();
    const own = { uri: 'a', password: 'one' };
    update(renderer, <Probe source={own} password="two" />);
    expect(opens).toHaveLength(2);
  });

  test('a new URL under the same cacheKey opens again only after an error', async () => {
    const signed = (token: string) => ({
      uri: `https://x.test/a.pdf?token=${token}`,
      headers: { Authorization: token },
      cacheKey: 'a',
    });
    const renderer = render(<Probe source={signed('1')} />);
    await lastOpen().finish();
    update(renderer, <Probe source={signed('2')} />);
    expect(opens).toHaveLength(1);
    // reload uses the newest URL.
    act(() => state().reload());
    expect(lastOpen().source).toEqual(signed('2'));
    await lastOpen().fail(
      new PdfOpenError({ code: 'http-error', message: '', httpStatus: 403 }),
    );
    expect(opens).toHaveLength(2);
    update(renderer, <Probe source={signed('3')} />);
    expect(opens).toHaveLength(3);
    expect(lastOpen().source).toEqual(signed('3'));
    expect(state().status).toBe('loading');
  });

  test('reload from a child’s layout effect opens the source of that render', async () => {
    function Child({ uri, reload }: { uri: string; reload: () => void }) {
      useLayoutEffect(() => {
        if (uri === 'b') reload();
      }, [uri, reload]);
      return null;
    }
    function Parent({ uri }: { uri: string }) {
      const { reload } = usePdfDocument({ uri, cacheKey: 'document' });
      return <Child uri={uri} reload={reload} />;
    }
    const renderer = render(<Parent uri="a" />);
    await lastOpen().finish();
    update(renderer, <Parent uri="b" />);
    expect(opens).toHaveLength(2);
    expect(lastOpen().source).toEqual({ uri: 'b', cacheKey: 'document' });
  });

  test('base64 sources are compared by their text', async () => {
    const renderer = render(<Probe source={{ base64: 'QQ==' }} />);
    await lastOpen().finish();
    update(renderer, <Probe source={{ base64: 'QQ==' }} />);
    expect(opens).toHaveLength(1);
    update(renderer, <Probe source={{ base64: 'Qg==' }} />);
    expect(opens).toHaveLength(2);
  });

  test('a malformed source is opened once, for its error', async () => {
    const renderer = render(<Probe source={{} as never} />);
    await lastOpen().fail(
      new PdfOpenError({ code: 'invalid-source', message: 'source must be…' }),
    );
    update(renderer, <Probe source={{} as never} />);
    expect(opens).toHaveLength(1);
    expect(state().status).toBe('error');
  });

  test('progress reaches the latest handler', () => {
    const received: string[] = [];
    const renderer = render(
      <Probe source={{ uri: 'a' }} onProgress={() => received.push('old')} />,
    );
    update(
      renderer,
      <Probe source={{ uri: 'a' }} onProgress={() => received.push('new')} />,
    );
    lastOpen().options.onProgress?.({ loadedBytes: 1 });
    expect(received).toEqual(['new']);
  });
});
