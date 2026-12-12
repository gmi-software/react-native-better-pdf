// Type-checked only (`npm run typecheck`): the /jest entry's types.
import type {
  PdfLoadError,
  PdfLoadEvent,
  PdfPageError,
  PdfViewRef,
} from 'react-native-better-pdf';
import {
  pdfError,
  pdfLoadEvent,
  pdfViewRef,
  PdfView,
} from 'react-native-better-pdf/jest';

const ref: PdfViewRef = pdfViewRef;
const view: typeof import('react-native-better-pdf').PdfView = PdfView;
const event: PdfLoadEvent = pdfLoadEvent({
  sources: [{ pageCount: 2 }, { filePath: '/a.pdf' }],
});
const loadError: PdfLoadError = pdfError({
  code: 'http-error',
  httpStatus: 404,
});
const pageError: PdfPageError = pdfError({
  code: 'page-render-failed',
  page: 3,
});

// @ts-expect-error a page error needs `page`
pdfError({ code: 'page-render-failed' });
// @ts-expect-error a load error has no `page`
const wrong: PdfLoadError = pdfError({ code: 'out-of-memory', page: 1 });

export { event, loadError, pageError, ref, view, wrong };
