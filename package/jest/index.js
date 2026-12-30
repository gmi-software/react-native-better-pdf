// A Jest mock of react-native-better-pdf. Plain CommonJS so that it loads
// under any preset without a transform; see docs/guides/testing.md.
'use strict';

const React = require('react');
const { View } = require('react-native');

class PdfOpenError extends Error {
  constructor(error) {
    super(error.message);
    this.name = 'PdfOpenError';
    this.code = error.code;
    if (error.httpStatus !== undefined) this.httpStatus = error.httpStatus;
    if (error.nativeDescription !== undefined) {
      this.nativeDescription = error.nativeDescription;
    }
  }
}

class PdfDownloadError extends Error {
  constructor(error) {
    super(error.message);
    this.name = 'PdfDownloadError';
    this.code = error.code;
    if (error.httpStatus !== undefined) this.httpStatus = error.httpStatus;
    if (error.nativeDescription !== undefined) {
      this.nativeDescription = error.nativeDescription;
    }
  }
}

class PdfMethodError extends Error {
  constructor(code, message, nativeDescription) {
    super(message);
    this.name = 'PdfMethodError';
    this.code = code;
    if (nativeDescription !== undefined) {
      this.nativeDescription = nativeDescription;
    }
  }
}

// Pages are US Letter: 612 x 792 points.
async function renderPage(page, options) {
  const extension = options?.format === 'jpeg' ? 'jpg' : 'png';
  return {
    uri: `file:///mock/page-${page}.${extension}`,
    width: options.width,
    height: Math.round((options.width * 792) / 612),
  };
}

// Shared by every mounted PdfView.
const pdfViewRef = {
  goToPage: jest.fn(),
  zoomTo: jest.fn(),
  goToViewport: jest.fn(),
  getViewport: jest.fn(async () => ({
    viewport: { page: 0, x: 0, y: 0, scale: 1 },
    firstVisiblePage: 0,
    lastVisiblePage: 0,
    isAtEnd: false,
  })),
  getStats: jest.fn(() => null),
  getOutline: jest.fn(async () => []),
  getPageSizes: jest.fn(async () => []),
  renderPage: jest.fn(renderPage),
  getPageText: jest.fn(async () => ''),
  print: jest.fn(async () => ({ isSubmitted: false })),
  getFormFields: jest.fn(async () => []),
  setFormFieldValues: jest.fn(async () => {}),
  exportDocument: jest.fn(async (options) => ({
    filePath: options?.filePath ?? '/mock/export.pdf',
  })),
  search: jest.fn(),
  searchNext: jest.fn(),
  searchPrevious: jest.fn(),
  getSearchResults: jest.fn(async () => []),
  goToSearchResult: jest.fn(),
  clearSearch: jest.fn(),
  reload: jest.fn(),
};

const PdfView = React.forwardRef(function PdfView(props, ref) {
  React.useImperativeHandle(ref, () => pdfViewRef, []);
  return React.createElement(View, props);
});

function PdfPageOverlay(props) {
  return React.createElement(View, props);
}

const PdfCache = {
  download: jest.fn(async (source) => ({
    filePath: '/mock/cache/document.pdf',
    byteSize: 0,
    cache: source.cache ?? 'session',
    validatedAtMs: Date.now(),
  })),
  getEntry: jest.fn(async () => undefined),
  remove: jest.fn(async () => false),
  clear: jest.fn(async () => {}),
  getByteSize: jest.fn(async () => 0),
};

// Everything supported, as on iOS.
const supported = Object.freeze({
  search: true,
  textSelection: true,
  formFilling: true,
  passwords: true,
});

const PdfCapabilities = {
  get: jest.fn(() => supported),
};

class PdfDocument {
  constructor(opened = {}) {
    this.pageCount = opened.pageCount ?? 1;
    if (opened.filePath !== undefined) this.filePath = opened.filePath;
    this.isStale = opened.isStale ?? false;
  }
}
PdfDocument.open = jest.fn(async () => new PdfDocument());
PdfDocument.prototype.getMetadata = jest.fn(async () => ({}));
PdfDocument.prototype.getPageSizes = jest.fn(async function () {
  return Array.from({ length: this.pageCount }, () => ({
    width: 612,
    height: 792,
  }));
});
PdfDocument.prototype.getOutline = jest.fn(async () => []);
PdfDocument.prototype.renderPage = jest.fn(renderPage);
PdfDocument.prototype.getPageText = jest.fn(async () => '');
PdfDocument.prototype.close = jest.fn();

const idle = Object.freeze({ status: 'idle', reload: jest.fn() });
const ready = Object.freeze({
  status: 'ready',
  document: new PdfDocument(),
  reload: jest.fn(),
});
const usePdfDocument = jest.fn((source) => (source == null ? idle : ready));

function pdfLoadEvent(event = {}) {
  const { sources: given, ...overrides } = event;
  let firstPage = 0;
  const sources = (given ?? [{}]).map((source) => {
    const loaded = {
      pageCount: 1,
      firstPage,
      isStale: false,
      ...source,
    };
    firstPage = loaded.firstPage + loaded.pageCount;
    return loaded;
  });
  const derived = {
    pageCount: sources.reduce((sum, source) => sum + source.pageCount, 0),
    firstPageWidth: 612,
    firstPageHeight: 792,
    isStale: sources.some((source) => source.isStale),
    sources,
  };
  if (sources.length === 1 && sources[0].filePath !== undefined) {
    derived.filePath = sources[0].filePath;
  }
  return { ...derived, ...overrides };
}

function pdfError(error) {
  const defaults = { message: `Mock ${error.code}` };
  if (error.page === undefined) defaults.sourceIndex = 0;
  return { ...defaults, ...error };
}

module.exports = {
  PdfView,
  PdfPageOverlay,
  PdfCache,
  PdfCapabilities,
  PdfDocument,
  PdfDownloadError,
  PdfMethodError,
  PdfOpenError,
  usePdfDocument,
  pdfViewRef,
  pdfLoadEvent,
  pdfError,
};
