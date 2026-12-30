import {
  PdfCache,
  PdfCapabilities,
  PdfDocument,
  PdfDownloadError,
  PdfMethodError,
  PdfOpenError,
  usePdfDocument,
} from 'react-native-better-pdf';
import { pdfError } from 'react-native-better-pdf/jest';

async function openCover(uri) {
  try {
    const document = await PdfDocument.open({ uri });
    try {
      return {
        pageCount: document.pageCount,
        cover: await document.renderPage(0, { width: 300 }),
      };
    } finally {
      document.close();
    }
  } catch (error) {
    if (error instanceof PdfOpenError && error.code === 'password-required')
      return 'ask';
    throw error;
  }
}

test('PdfDocument.open resolves to a PdfDocument', async () => {
  await expect(openCover('https://example.com/a.pdf')).resolves.toEqual({
    pageCount: 1,
    cover: { uri: 'file:///mock/page-0.png', width: 300, height: 388 },
  });
  expect(PdfDocument.open).toHaveBeenCalledWith({
    uri: 'https://example.com/a.pdf',
  });
  expect(PdfDocument.prototype.close).toHaveBeenCalledTimes(1);
  await expect(PdfDocument.open({ uri: 'x' })).resolves.toBeInstanceOf(
    PdfDocument,
  );
});

test('a catch branch can be reached', async () => {
  PdfDocument.open.mockRejectedValueOnce(
    new PdfOpenError(pdfError({ code: 'password-required' })),
  );
  await expect(openCover('https://example.com/a.pdf')).resolves.toBe('ask');
});

test('usePdfDocument gives a stable open document, and other states on request', () => {
  const state = usePdfDocument({ uri: 'a' });
  expect(state).toMatchObject({ status: 'ready', document: { pageCount: 1 } });
  expect(state.document).toBeInstanceOf(PdfDocument);
  expect(usePdfDocument({ uri: 'a' })).toBe(state);
  expect(usePdfDocument(null).status).toBe('idle');
  usePdfDocument.mockReturnValueOnce({ status: 'loading', reload: jest.fn() });
  expect(usePdfDocument({ uri: 'a' }).status).toBe('loading');
});

test('the error classes keep their fields', () => {
  const open = new PdfOpenError(
    pdfError({
      code: 'http-error',
      httpStatus: 404,
      nativeDescription: 'HTTP 404',
    }),
  );
  expect(open).toBeInstanceOf(PdfOpenError);
  expect(open).toBeInstanceOf(Error);
  expect(open).toMatchObject({
    name: 'PdfOpenError',
    code: 'http-error',
    httpStatus: 404,
    nativeDescription: 'HTTP 404',
    message: 'Mock http-error',
  });

  const download = new PdfDownloadError(pdfError({ code: 'network-error' }));
  expect(download).toBeInstanceOf(PdfDownloadError);
  expect(download).toMatchObject({
    name: 'PdfDownloadError',
    code: 'network-error',
  });

  const method = new PdfMethodError('not-loaded', 'Not loaded', 'raw');
  expect(method).toBeInstanceOf(PdfMethodError);
  expect(method).toMatchObject({
    name: 'PdfMethodError',
    code: 'not-loaded',
    message: 'Not loaded',
    nativeDescription: 'raw',
  });
});

test('PdfCache methods are jest.fn', async () => {
  await expect(
    PdfCache.getEntry({ uri: 'https://example.com/a.pdf' }),
  ).resolves.toBeUndefined();
  await expect(
    PdfCache.download({
      uri: 'https://example.com/a.pdf',
      cache: 'persistent',
    }),
  ).resolves.toMatchObject({ cache: 'persistent' });
  PdfCache.download.mockRejectedValueOnce(
    new PdfDownloadError(pdfError({ code: 'http-error', httpStatus: 500 })),
  );
  await expect(
    PdfCache.download({ uri: 'https://example.com/a.pdf' }),
  ).rejects.toMatchObject({
    code: 'http-error',
    httpStatus: 500,
  });
  expect(PdfCache.download).toHaveBeenCalledTimes(2);
});

test('PdfCapabilities.get reports everything supported, and can be changed', () => {
  expect(PdfCapabilities.get()).toEqual({
    search: true,
    textSelection: true,
    formFilling: true,
    passwords: true,
  });
  PdfCapabilities.get.mockReturnValueOnce({
    search: false,
    textSelection: false,
    formFilling: false,
    passwords: false,
  });
  expect(PdfCapabilities.get().search).toBe(false);
  expect(PdfCapabilities.get().search).toBe(true);
});
