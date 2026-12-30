import type { PdfDocument } from '../PdfDocument';
import type { PdfOpenOptions } from './PdfOpenOptions';
import type { usePdfDocument } from '../usePdfDocument';

/** Options of {@linkcode usePdfDocument}. */
export interface PdfDocumentHookOptions {
  /** Password of a protected document, unless the source has its own. */
  password?: string | undefined;
  /** As in `PdfDocument.open`'s options; the latest one is called. */
  onProgress?: PdfOpenOptions['onProgress'];
}

/** What {@linkcode usePdfDocument} returns, discriminated by `status`. */
export type PdfDocumentState = {
  /**
   * Opens the current source again, with its cache options: a retry after an
   * error. An open document is closed first.
   */
  reload: () => void;
} & (
  | {
      /** The source is `null` or `undefined`. */
      status: 'idle';
      document?: undefined;
      error?: undefined;
    }
  | { status: 'loading'; document?: undefined; error?: undefined }
  | {
      status: 'ready';
      /** Open while `status` is `'ready'`. The hook closes it: don't. */
      document: PdfDocument;
      error?: undefined;
    }
  | {
      status: 'error';
      document?: undefined;
      /** What `PdfDocument.open` rejected with: normally a `PdfOpenError`. */
      error: Error;
    }
);
