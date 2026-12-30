import { beforeEach, describe, expect, mock, test } from 'bun:test';
import type { NativePdfSource } from './types/NativePdfSource';
import type { PdfLoadProgressEvent } from './types/PdfLoadProgressEvent';
import type { PdfOpenResult } from './types/PdfOpenResult';

// --- Native boundary mock --------------------------------------------------

interface NativeDocument {
  source?: NativePdfSource;
  password?: string;
  onProgress?: (event: PdfLoadProgressEvent) => void;
  finishOpen: (result: PdfOpenResult) => void;
  failOpen: (error: Error) => void;
  closeCount: number;
  calls: string[];
  readError?: Error;
}

const natives: NativeDocument[] = [];

function createNativeDocument() {
  const state: NativeDocument = {
    finishOpen: () => {},
    failOpen: () => {},
    closeCount: 0,
    calls: [],
  };
  natives.push(state);
  const read = <T>(value: T) =>
    state.readError === undefined
      ? Promise.resolve(value)
      : Promise.reject(state.readError);
  return {
    open: (
      source: NativePdfSource,
      password?: string,
      onProgress?: (event: PdfLoadProgressEvent) => void,
    ) => {
      state.source = source;
      state.password = password;
      state.onProgress = onProgress;
      return new Promise<PdfOpenResult>((finish, fail) => {
        state.finishOpen = finish;
        state.failOpen = fail;
      });
    },
    getMetadata: () => {
      state.calls.push('getMetadata');
      return read({ title: 'Report', createdAtMs: 1 });
    },
    getPageSizes: () => {
      state.calls.push('getPageSizes');
      return read([{ width: 595, height: 842 }]);
    },
    getOutline: () => {
      state.calls.push('getOutline');
      return read([
        { title: 'Chapter', page: 0, depth: 0 },
        { title: 'Section', page: 1, depth: 1 },
      ]);
    },
    renderPage: (page: number, options: { width: number }) => {
      state.calls.push(`renderPage(${page}, ${options.width})`);
      return read({
        uri: `file:///page-${page}.png`,
        width: options.width,
        height: options.width,
      });
    },
    getPageText: (page: number) => {
      state.calls.push(`getPageText(${page})`);
      return read(`Text of page ${page}`);
    },
    close: () => {
      state.closeCount += 1;
    },
  };
}

// Module mocks are shared by all test files: export everything the package
// imports from React Native and Nitro.
mock.module('react-native', () => ({
  View: () => null,
  StyleSheet: { create: <T>(styles: T) => styles },
  Image: {
    resolveAssetSource: (asset: number) => ({ uri: `asset://${asset}` }),
  },
  processColor: () => null,
}));
mock.module('react-native-nitro-modules', () => ({
  callback: <T>(f: T) => f,
  getHostComponent: () => () => null,
  NitroModules: {
    createHybridObject: (name: string) => {
      if (name !== 'BetterPdfDocument') throw new Error(`Unexpected ${name}`);
      return createNativeDocument();
    },
    createNativeArrayBuffer: (size: number) => new ArrayBuffer(size),
  },
}));

const { PdfDocument } = await import('./PdfDocument');
const { PdfOpenError } = await import('./PdfOpenError');
const { PdfMethodError } = await import('./PdfMethodError');

// ---------------------------------------------------------------------------

const lastNative = () => {
  const native = natives[natives.length - 1];
  if (native == null) throw new Error('no native document');
  return native;
};

const opened = { pageCount: 3, filePath: '/caches/a.pdf', isStale: false };

async function openDocument() {
  const promise = PdfDocument.open({ uri: 'https://x.test/a.pdf' });
  lastNative().finishOpen({ document: opened });
  return promise;
}

beforeEach(() => {
  natives.length = 0;
});

describe('PdfDocument.open', () => {
  test('sends the normalized source and resolves with the document', async () => {
    const onProgress = () => {};
    const promise = PdfDocument.open(
      { uri: 'https://x.test/a.pdf', headers: { A: '1' }, cacheKey: 'a' },
      { password: 'secret', onProgress },
    );
    const native = lastNative();
    expect(native.source).toEqual({
      uri: 'https://x.test/a.pdf',
      headers: { A: '1' },
      cacheKey: 'a',
    });
    expect(native.password).toBe('secret');
    expect(native.onProgress).toBe(onProgress);
    native.finishOpen({ document: { pageCount: 7, isStale: true } });
    const document = await promise;
    expect(document.pageCount).toBe(7);
    expect(document.isStale).toBe(true);
    expect(document.filePath).toBeUndefined();
    expect(native.closeCount).toBe(0);
  });

  test('accepts every PdfView source form', async () => {
    void PdfDocument.open(42);
    expect(lastNative().source).toEqual({ uri: 'asset://42' });
    void PdfDocument.open({ filePath: '/docs/a.pdf' });
    expect(lastNative().source).toEqual({ uri: '/docs/a.pdf' });
    void PdfDocument.open({ base64: 'JVBERi0=' }, { password: 'secret' });
    const { base64, ...rest } = lastNative().source as NativePdfSource;
    expect(rest).toEqual({ uri: '' });
    expect(new TextDecoder().decode(base64)).toBe('JVBERi0=');
    expect(lastNative().password).toBe('secret');
  });

  test('treats undefined source fields and options like absent ones', () => {
    const sent = (open: () => unknown) => {
      void open();
      const { source, password, onProgress } = lastNative();
      return { source, password, onProgress };
    };
    const uri = 'https://x.test/a.pdf';
    expect(
      sent(() =>
        PdfDocument.open(
          {
            uri,
            headers: undefined,
            cache: undefined,
            maxAgeMs: undefined,
            cacheKey: undefined,
            password: undefined,
            filePath: undefined,
            base64: undefined,
          } as never,
          { password: undefined, onProgress: undefined, signal: undefined },
        ),
      ),
    ).toStrictEqual(sent(() => PdfDocument.open({ uri })));
    expect(sent(() => PdfDocument.open({ uri }, undefined))).toStrictEqual(
      sent(() => PdfDocument.open({ uri })),
    );
    expect(
      sent(() =>
        PdfDocument.open(
          { filePath: '/a.pdf', password: undefined },
          {
            password: 'option',
          },
        ),
      ),
    ).toStrictEqual(
      sent(() =>
        PdfDocument.open({ filePath: '/a.pdf' }, { password: 'option' }),
      ),
    );
  });

  test('rejects with PdfOpenError invalid-source for null, undefined and malformed values', async () => {
    for (const invalid of [
      null,
      undefined,
      'https://example.com/a.pdf',
      {},
      { uri: 42 },
    ]) {
      const error = await PdfDocument.open(invalid as never).catch(
        (e: unknown) => e,
      );
      expect(error).toBeInstanceOf(PdfOpenError);
      expect((error as InstanceType<typeof PdfOpenError>).code).toBe(
        'invalid-source',
      );
    }
  });

  test('rejects options of the wrong type before creating the native object', async () => {
    const error = await PdfDocument.open({
      uri: 'https://x.test/a.pdf',
      cacheKey: 42,
    } as never).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(PdfOpenError);
    expect(error).toMatchObject({
      code: 'invalid-source',
      message: 'source.cacheKey must be a string; got 42',
    });
    expect(natives).toEqual([]);
  });

  test("a source's own password takes precedence over the option", async () => {
    void PdfDocument.open(
      { uri: '/docs/a.pdf', password: 'own' },
      { password: 'option' },
    );
    expect(lastNative().password).toBe('own');
    expect(lastNative().source).toEqual({ uri: '/docs/a.pdf' });
    void PdfDocument.open({ filePath: '/docs/a.pdf', password: 'own' });
    expect(lastNative().password).toBe('own');
    void PdfDocument.open(42, { password: 'option' });
    expect(lastNative().password).toBe('option');
  });

  test('a failure rejects with a PdfOpenError and releases the native object', async () => {
    const promise = PdfDocument.open({ uri: '/docs/a.pdf' });
    lastNative().finishOpen({
      error: {
        code: 'http-error',
        message: 'HTTP 404',
        httpStatus: 404,
        nativeDescription: 'IOException: 404',
      },
    });
    const error = await promise.catch((e: unknown) => e);
    expect(error).toBeInstanceOf(PdfOpenError);
    expect(error).toMatchObject({
      name: 'PdfOpenError',
      code: 'http-error',
      message: 'HTTP 404',
      httpStatus: 404,
      nativeDescription: 'IOException: 404',
    });
    expect(lastNative().closeCount).toBe(1);
  });

  test('a native rejection is passed on and releases the native object', async () => {
    for (const signal of [undefined, new AbortController().signal]) {
      const promise = PdfDocument.open({ uri: '/docs/a.pdf' }, { signal });
      lastNative().failOpen(new Error('open() was already called'));
      const error = await promise.catch((e: unknown) => e);
      expect(error).toMatchObject({ message: 'open() was already called' });
      expect(lastNative().closeCount).toBe(1);
    }
  });

  test('an already aborted signal rejects without opening', async () => {
    const controller = new AbortController();
    controller.abort();
    const error = await PdfDocument.open(
      { uri: '/docs/a.pdf' },
      { signal: controller.signal },
    ).catch((e: unknown) => e);
    expect(error).toMatchObject({ name: 'AbortError' });
    expect(natives).toHaveLength(0);
  });

  test('an abort while opening closes the native object and rejects', async () => {
    const controller = new AbortController();
    const promise = PdfDocument.open(
      { uri: 'https://x.test/a.pdf' },
      { signal: controller.signal },
    );
    controller.abort();
    const error = await promise.catch((e: unknown) => e);
    expect(error).toMatchObject({ name: 'AbortError' });
    expect(lastNative().closeCount).toBe(1);
  });

  test('drops progress that arrives after an abort', async () => {
    const events: PdfLoadProgressEvent[] = [];
    const controller = new AbortController();
    const promise = PdfDocument.open(
      { uri: 'https://x.test/a.pdf' },
      { onProgress: (event) => events.push(event), signal: controller.signal },
    );
    lastNative().onProgress?.({ loadedBytes: 5, totalBytes: 10 });
    controller.abort();
    lastNative().onProgress?.({ loadedBytes: 8, totalBytes: 10 });
    await promise.catch(() => undefined);
    expect(events).toEqual([{ loadedBytes: 5, totalBytes: 10 }]);
  });

  test('with a signal, still resolves and maps failures', async () => {
    const controller = new AbortController();
    const success = PdfDocument.open(
      { uri: '/docs/a.pdf' },
      { signal: controller.signal },
    );
    lastNative().finishOpen({ document: opened });
    expect((await success).pageCount).toBe(3);

    const failure = PdfDocument.open(
      { uri: '/docs/b.pdf' },
      { signal: controller.signal },
    );
    lastNative().finishOpen({
      error: { code: 'password-required', message: 'Locked' },
    });
    const error = await failure.catch((e: unknown) => e);
    expect(error).toMatchObject({ code: 'password-required' });
    // A later abort does nothing.
    controller.abort();
    expect(natives[0]?.closeCount).toBe(0);
  });
});

describe('PdfDocument reads', () => {
  test('pass through to the native document', async () => {
    const document = await openDocument();
    expect(await document.getMetadata()).toEqual({
      title: 'Report',
      createdAtMs: 1,
    });
    expect(await document.getPageSizes()).toEqual([
      { width: 595, height: 842 },
    ]);
    expect(await document.renderPage(1, { width: 300 })).toEqual({
      uri: 'file:///page-1.png',
      width: 300,
      height: 300,
    });
    expect(await document.getPageText(1)).toBe('Text of page 1');
    expect(lastNative().calls).toEqual([
      'getMetadata',
      'getPageSizes',
      'renderPage(1, 300)',
      'getPageText(1)',
    ]);
  });

  test('native rejections become coded PdfMethodErrors', async () => {
    const document = await openDocument();
    const raw =
      'java.lang.IllegalStateException: [invalid-pdf] The metadata could not be read: No trailer\n\tat x.y(Z.kt:1)';
    lastNative().readError = new Error(raw);
    for (const call of [
      () => document.getMetadata(),
      () => document.getPageSizes(),
      () => document.getOutline(),
      () => document.renderPage(0, { width: 100 }),
      () => document.getPageText(0),
    ]) {
      const error = await call().catch((e: unknown) => e);
      expect(error).toBeInstanceOf(PdfMethodError);
      expect(error).toMatchObject({
        code: 'invalid-pdf',
        message: 'The metadata could not be read: No trailer',
        nativeDescription: raw,
      });
    }
  });

  test('getPageText maps a native page rejection', async () => {
    const document = await openDocument();
    lastNative().readError = new Error(
      '[invalid-argument] Page -1 is outside the document (0–1)',
    );
    await expect(document.getPageText(-1)).rejects.toMatchObject({
      name: 'PdfMethodError',
      code: 'invalid-argument',
      message: 'Page -1 is outside the document (0–1)',
    });
  });

  test('getOutline rebuilds the tree', async () => {
    const document = await openDocument();
    expect(await document.getOutline()).toEqual([
      {
        title: 'Chapter',
        page: 0,
        children: [{ title: 'Section', page: 1, children: [] }],
      },
    ]);
  });
});

describe('PdfDocument.close', () => {
  test('closes the native document once; later calls reject', async () => {
    const document = await openDocument();
    document.close();
    document.close();
    expect(lastNative().closeCount).toBe(1);
    for (const call of [
      () => document.getMetadata(),
      () => document.getPageSizes(),
      () => document.getOutline(),
      () => document.renderPage(0, { width: 100 }),
      () => document.getPageText(0),
    ]) {
      const error = await call().catch((e: unknown) => e);
      expect(error).toBeInstanceOf(PdfMethodError);
      expect(error).toMatchObject({
        code: 'closed',
        message: 'The document is closed',
      });
    }
    expect(lastNative().calls).toEqual([]);
  });
});
