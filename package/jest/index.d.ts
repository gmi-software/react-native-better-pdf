import type {
  PdfLoadedSource,
  PdfLoadError,
  PdfLoadEvent,
  PdfPageError,
  PdfViewRef,
} from '../lib/src/index';

export * from '../lib/src/index';

/**
 * The ref of every mounted mock `PdfView`; its methods are `jest.fn`s. Use
 * `jest.mocked(pdfViewRef.getOutline).mockResolvedValue(…)` to change a
 * result.
 */
export declare const pdfViewRef: PdfViewRef;

/**
 * An `onLoad` event: `firstPage` of each source, the total `pageCount`,
 * `isStale` and, for one source, `filePath` are derived from `sources`
 * (default: one page).
 */
export declare function pdfLoadEvent(
  event?: Partial<Omit<PdfLoadEvent, 'sources'>> & {
    sources?: Partial<PdfLoadedSource>[];
  },
): PdfLoadEvent;

/** An `onPageError` or `onError` argument for a page; `message` is filled in. */
export declare function pdfError(
  error: Omit<PdfPageError, 'message'> & { message?: string },
): PdfPageError;
/** An `onError` argument for a load failure; `message` and `sourceIndex: 0` are filled in. */
export declare function pdfError(
  error: Omit<PdfLoadError, 'message'> & { message?: string },
): PdfLoadError;
