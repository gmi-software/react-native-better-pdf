import {
  useEffect,
  useId,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type Ref,
  type RefObject,
} from 'react';
import {
  Image,
  StyleSheet,
  View,
  type ColorValue,
  type ViewProps,
} from 'react-native';
import {
  callback,
  getHostComponent,
  type HybridRef,
} from 'react-native-nitro-modules';
import BetterPdfViewConfig from '../nitrogen/generated/shared/json/BetterPdfViewConfig.json';
import {
  toFormField,
  toNativeFilePath,
  toNativeFormValues,
} from './formFields';
import { isDevelopment } from './development';
import { nativeColor } from './nativeColor';
import { PdfMethodError, withMethodErrors } from './PdfMethodError';
import { OverlayRegistryContext, type OverlayRegistry } from './PdfPageOverlay';
import { buildOutlineTree } from './outline';
import { defaultPrintJobName } from './printJobName';
import { toNativeSource } from './nativeSource';
import {
  inspectSources,
  sourceKey,
  type NormalizedSource,
  type PdfSource,
} from './source';
import type {
  PdfViewMethods,
  PdfViewProps as NativeProps,
} from './specs/BetterPdfView.nitro';
import type { NativeContentInset } from './types/NativeContentInset';
import type { NativePdfFormChangeEvent } from './types/NativePdfFormChangeEvent';
import type { NativePdfSource } from './types/NativePdfSource';
import type { PdfColorScheme } from './types/PdfColorScheme';
import type { PdfContentInset } from './types/PdfContentInset';
import type { PdfError, PdfLoadError, PdfPageError } from './types/PdfError';
import type { PdfErrorCode } from './types/PdfErrorCode';
import type { PdfExportOptions } from './types/PdfExportOptions';
import type { PdfExportResult } from './types/PdfExportResult';
import type { PdfFitPolicy } from './types/PdfFitPolicy';
import type { PdfFormChangeEvent } from './types/PdfFormChangeEvent';
import type { PdfFormField } from './types/PdfFormField';
import type { PdfFormFieldValue } from './types/PdfFormFieldValue';
import type { PdfInitialPosition } from './types/PdfInitialPosition';
import type { PdfLinkPressEvent } from './types/PdfLinkPressEvent';
import type { PdfLoadEvent } from './types/PdfLoadEvent';
import type { PdfLoadProgressEvent } from './types/PdfLoadProgressEvent';
import type { PdfOutlineItem } from './types/PdfOutlineItem';
import type { PdfOverlayPlacement } from './types/PdfOverlayPlacement';
import type { PdfPageChangeEvent } from './types/PdfPageChangeEvent';
import type { PdfPageImage } from './types/PdfPageImage';
import type { PdfPageSize } from './types/PdfPageSize';
import type { PdfPageTapEvent } from './types/PdfPageTapEvent';
import type { PdfPrintOptions } from './types/PdfPrintOptions';
import type { PdfPrintResult } from './types/PdfPrintResult';
import type { PdfRenderPageOptions } from './types/PdfRenderPageOptions';
import type { PdfScaleChangeEvent } from './types/PdfScaleChangeEvent';
import type { PdfSearchChangeEvent } from './types/PdfSearchChangeEvent';
import type { PdfSearchResult } from './types/PdfSearchResult';
import type { PdfSearchResultsOptions } from './types/PdfSearchResultsOptions';
import type { PdfSpreadMode } from './types/PdfSpreadMode';
import type { PdfTextSelectionChangeEvent } from './types/PdfTextSelectionChangeEvent';
import type { PdfViewport } from './types/PdfViewport';
import type { PdfViewportChangeEvent } from './types/PdfViewportChangeEvent';
import type { PdfViewStats } from './types/PdfViewStats';

const NativeBetterPdfView = getHostComponent<NativeProps, PdfViewMethods>(
  'BetterPdfView',
  () => BetterPdfViewConfig,
);

type NativeRef = HybridRef<NativeProps, PdfViewMethods>;

const warnedErrorCodes = new WeakMap<object, Set<PdfErrorCode>>();

// Without the error's message: messages can quote the source's URL, header
// names and their tokens.
function warnUnhandled(code: PdfErrorCode, failures: 'load' | 'page'): void {
  const handler = failures === 'page' ? 'onPageError or onError' : 'onError';
  console.warn(
    `[react-native-better-pdf] ${code}. Pass ${handler} to handle ${failures} failures; error.message says why.`,
  );
}

/**
 * In development, warns about a native error the app has no handler for,
 * once per `sources` and code.
 */
function warnUnhandledError(error: PdfError, sources: object): void {
  if (!isDevelopment()) return;
  const codes = warnedErrorCodes.get(sources) ?? new Set();
  if (codes.has(error.code)) return;
  warnedErrorCodes.set(sources, codes.add(error.code));
  warnUnhandled(error.code, error.page === undefined ? 'load' : 'page');
}

type NavigationMethod = 'goToPage' | 'zoomTo' | 'goToViewport' | 'search';

const POSITION_PROPS: Record<NavigationMethod, string | undefined> = {
  goToPage: 'initialPage',
  zoomTo: 'initialScale',
  goToViewport: 'initialViewport',
  search: undefined,
};

function warnNotLoaded(method: NavigationMethod): void {
  const prop = POSITION_PROPS[method];
  const hint =
    prop === undefined
      ? 'Call it from onLoad.'
      : `Use ${prop}, or call it from onLoad.`;
  console.warn(
    `[react-native-better-pdf] ${method}() was ignored: the document has not loaded yet. ${hint}`,
  );
}

/** `rgba(255, 214, 0, 0.4)` and `rgba(255, 140, 0, 0.6)` as ARGB. */
const DEFAULT_SEARCH_HIGHLIGHT_COLOR = 0x66ffd600;
const DEFAULT_SEARCH_CURRENT_HIGHLIGHT_COLOR = 0x99ff8c00;

export interface NavigationOptions {
  /** Default `true`. */
  animated?: boolean | undefined;
}

/**
 * `PdfView`'s methods. The promise methods reject with a
 * {@linkcode PdfMethodError}; match on its `code`.
 */
export interface PdfViewRef {
  /**
   * Scrolls so `page` (zero-based, rounded to the nearest page, clamped) is
   * at the top of the viewport. Ignored before
   * {@linkcode PdfViewProps.onLoad}, also while a new `source` loads; pass
   * {@linkcode PdfViewProps.initialPage} for the first page. `NaN` and
   * `±Infinity` are ignored.
   */
  goToPage(page: number, options?: NavigationOptions): void;
  /**
   * Zooms around the viewport center. Relative to the fitted page, clamped
   * to [minScale, maxScale]. Ignored before {@linkcode PdfViewProps.onLoad},
   * also while a new `source` loads; pass
   * {@linkcode PdfViewProps.initialScale} for the first zoom. `NaN` and
   * `±Infinity` are ignored.
   */
  zoomTo(scale: number, options?: NavigationOptions): void;
  /**
   * Jumps, without animation, to a position saved from
   * {@linkcode PdfViewProps.onViewportChange}: its page point at the view's
   * top-left corner, at its zoom. The page is rounded to the nearest page
   * and clamped to the document, and the position to the scrollable area.
   * Paged layouts settle on the page unless zoomed in. Ignored before
   * {@linkcode PdfViewProps.onLoad}, also while a new `source` loads (pass
   * {@linkcode PdfViewProps.initialViewport} for the first position), and
   * when a field is `NaN` or `±Infinity` or `scale` is not positive.
   */
  goToViewport(viewport: PdfViewport): void;
  /**
   * Where the viewport is now, as {@linkcode PdfViewProps.onViewportChange}
   * reports it — also while it moves, e.g. to save the position during
   * {@linkcode PdfViewProps.autoScrollSpeed} as often as the app wants.
   * Rejects before {@linkcode PdfViewProps.onLoad} and while the view has no
   * size.
   */
  getViewport(): Promise<PdfViewportChangeEvent>;
  /** Native diagnostics. `null` before the native view has mounted. */
  getStats(): PdfViewStats | null;
  /**
   * The document's table of contents (outline / bookmarks), or `[]` when it
   * has none. Read off the main thread on first call, then cached. Rejects
   * before {@linkcode PdfViewProps.onLoad} and, on Android, for documents
   * encrypted with certificates.
   */
  getOutline(): Promise<PdfOutlineItem[]>;
  /**
   * Every page's size as displayed (crop box, rotation applied) in PDF
   * points, indexed by zero-based page — e.g. to lay out overlays or
   * thumbnails of a document with mixed page sizes. Read off the main thread
   * on first call, then cached; cheap even for long documents (no page is
   * rendered). Rejects before {@linkcode PdfViewProps.onLoad}.
   */
  getPageSizes(): Promise<PdfPageSize[]>;
  /**
   * Renders zero-based `page` to a PNG or JPEG file — for thumbnails, share
   * previews or covers — on a white background, with the annotations the
   * viewer draws. Runs off the main thread on a separate renderer, so the
   * view keeps scrolling. Rejects before {@linkcode PdfViewProps.onLoad},
   * for a page outside the document, and for a `width` outside 1–4096 px.
   */
  renderPage(
    page: number,
    options: PdfRenderPageOptions,
  ): Promise<PdfPageImage>;
  /**
   * Zero-based `page`'s text in reading order — e.g. for text-to-speech,
   * indexing or copying a page — with line ends as `\n` and surrounding
   * blank space trimmed; `''` for a page without text (a scan). With
   * several sources the page counts across the document. Read off the main
   * thread, one page per call. Rejects before
   * {@linkcode PdfViewProps.onLoad}, for a page that is not a whole page of
   * the document (`'invalid-argument'`), and where search is unsupported
   * (`'not-supported'`: Android below 15 without SDK extension 13).
   */
  getPageText(page: number): Promise<string>;
  /**
   * Opens the system print dialog for the loaded document and resolves when
   * it closes, with whether the user printed (or saved as PDF). Prints the
   * document as loaded: unlocked when it was opened with a
   * {@linkcode PdfViewProps.password}, the downloaded copy of a remote
   * source. Rejects before {@linkcode PdfViewProps.onLoad}, while a print
   * dialog of this view is open, when the device cannot print or the app is
   * not in the foreground, on iOS when the document does not permit
   * printing or the copy is known to miss a change to a form field, and
   * with several sources.
   */
  print(options?: PdfPrintOptions): Promise<PdfPrintResult>;
  /**
   * Every form (AcroForm) field with its current value, filled in by the
   * reader or `setFormFieldValues`, in the document's field order; `[]`
   * without a form. Rejects before {@linkcode PdfViewProps.onLoad} and with
   * several sources.
   */
  getFormFields(): Promise<PdfFormField[]>;
  /**
   * Fills form fields in, by name: `{ name: 'Anna', agree: true }` (see
   * {@linkcode PdfFormFieldValue}). All or none: rejects without changing a
   * field for an unknown or read-only field, a value its type does not
   * take or an option it does not have. Does not send
   * {@linkcode PdfViewProps.onFormChange}. Rejects before
   * {@linkcode PdfViewProps.onLoad}, with several sources, and where
   * filling is unsupported (Android below 15 without SDK extension 13).
   */
  setFormFieldValues(
    values: Readonly<Record<string, PdfFormFieldValue>>,
  ): Promise<void>;
  /**
   * Writes the document as shown — its form filled in — to a new PDF file,
   * e.g. to share or upload it; the source file is never changed (a
   * `filePath` naming it, or a directory, is rejected). Keeps the
   * document's password protection: the password that opened it opens the
   * export, with the same permissions. On iOS a filled-in export gets an
   * owner password nobody knows, or, when the owner password opened the
   * document, opens with that password alone (see the forms guide). Rejects
   * before {@linkcode PdfViewProps.onLoad}, with several sources, and on iOS
   * with `io-error` when the file is known to miss a change to a field; a file
   * already at `filePath` then stays as it was.
   */
  exportDocument(options?: PdfExportOptions): Promise<PdfExportResult>;
  /**
   * Searches the document's text (case-insensitive), replacing any previous
   * search; `''` clears it. Results arrive through
   * {@linkcode PdfViewProps.onSearchChange} as pages are searched. All
   * matches are highlighted; the first match at or after the current page
   * becomes current and is scrolled into view. Ignored before
   * {@linkcode PdfViewProps.onLoad}, also while a new `source` loads: no
   * event, and the query is not kept; search from `onLoad` instead.
   */
  search(query: string): void;
  /** Makes the next match current (wrapping to the first) and scrolls it into view. */
  searchNext(): void;
  /** Makes the previous match current (wrapping to the last) and scrolls it into view. */
  searchPrevious(): void;
  /**
   * The search's matches in document order, e.g. for a list of results: the
   * page of each and where it is on it. `[]` without a search. While pages
   * are still searched it holds the matches found so far, and earlier pages
   * may come last, so a result's index is final once
   * {@linkcode PdfViewProps.onSearchChange} reports `isComplete`. A short
   * query can match many thousands of times: pass `limit` for what the list
   * shows. Rejects before {@linkcode PdfViewProps.onLoad}, for an `offset`
   * or `limit` that is not a whole number from 0 (`'invalid-argument'`), and
   * where search is unsupported (`'not-supported'`).
   */
  getSearchResults(
    options?: PdfSearchResultsOptions,
  ): Promise<PdfSearchResult[]>;
  /**
   * Makes the result at `index` of `getSearchResults()` current, as
   * `searchNext()` does, and scrolls it into view;
   * {@linkcode PdfViewProps.onSearchChange} reports it as `currentMatch`.
   * Ignored without such a result.
   */
  goToSearchResult(index: number): void;
  /** Ends the search and removes its highlights. */
  clearSearch(): void;
  /**
   * Loads the current `source` again, with its cache options, e.g. for a
   * Retry button after {@linkcode PdfViewProps.onError}: an equal `source`
   * does not reload by itself. Ends with {@linkcode PdfViewProps.onLoad} or
   * `onError`, and opens the document at `initialPage` / `initialScale` /
   * `initialViewport`. Also after a successful load, and during one (which
   * it replaces). Ignored without a source.
   */
  reload(): void;
}

export interface PdfViewProps extends ViewProps {
  /**
   * The document, or several shown as one: their pages follow in this
   * order, and every page number (events, `initialPage`, `ref` methods)
   * counts across all of them. {@linkcode PdfViewProps.onLoad} tells where
   * each source's pages are. With several sources the view is for reading:
   * forms cannot be filled in, and `print`, `exportDocument`,
   * `getFormFields` and `setFormFieldValues` reject.
   */
  source?: PdfSource | readonly PdfSource[] | null | undefined;
  /**
   * Opens password-protected documents: every source without a `password`
   * of its own, including bundled assets.
   */
  password?: string | undefined;
  /**
   * Zero-based page shown when a document finishes loading, rounded to the
   * nearest page. Default `0`.
   */
  initialPage?: number | undefined;
  /**
   * Zoom applied once when a document finishes loading, relative to the
   * fitted page and clamped to [`minScale`, `maxScale`]; like
   * {@linkcode PdfViewProps.initialPage}, later changes have no effect (use
   * `ref.zoomTo()`). Not reported through
   * {@linkcode PdfViewProps.onScaleChange}. Default `1`.
   */
  initialScale?: number | undefined;
  /**
   * Position shown when a document finishes loading, e.g. where the reader
   * left off (from {@linkcode PdfViewProps.onViewportChange}). Takes
   * precedence over {@linkcode PdfViewProps.initialPage} and
   * {@linkcode PdfViewProps.initialScale}; like them, later changes have no
   * effect (use `ref.goToViewport()`).
   */
  initialViewport?: PdfViewport | undefined;
  /** Relative to the fitted page (see {@linkcode PdfViewProps.fitPolicy}). Default `1`. */
  minScale?: number | undefined;
  /** Relative to the fitted page (see {@linkcode PdfViewProps.fitPolicy}). Default `4`. */
  maxScale?: number | undefined;
  /**
   * Gap between pages in dp / pt; negative, `NaN` and infinite values are the
   * default. Default `8`.
   */
  pageSpacing?: number | undefined;
  /**
   * Lay pages out left to right and scroll horizontally. Default `false`.
   */
  horizontal?: boolean | undefined;
  /**
   * Show one page at a time: swipes snap to the previous or next page. A
   * page longer than the view scrolls freely before moving on (Android; iOS
   * fits each page whole, see {@linkcode PdfViewProps.fitPolicy}). While zoomed
   * in, panning is free; zooming back out snaps to a page again. Swipes
   * follow {@linkcode PdfViewProps.horizontal}: vertical by default.
   * Default `false`.
   */
  enablePaging?: boolean | undefined;
  /**
   * Right-to-left reading order for horizontal layouts (Arabic, Hebrew,
   * manga): the first page is on the right and reading continues to the
   * left, with or without {@linkcode PdfViewProps.enablePaging}. Page
   * numbers keep document order. No effect on vertical layouts or
   * {@linkcode PdfViewProps.singlePage}. Default `false`.
   *
   * iOS: PDFKit honours right-to-left only with
   * {@linkcode PdfViewProps.enablePaging}; a continuous horizontal layout
   * stays left to right.
   */
  enableRTL?: boolean | undefined;
  /**
   * Show only one page, as a static image — for a preview. For thumbnails,
   * show page images ({@linkcode PdfViewRef.renderPage}) instead of a view each.
   * The page is {@linkcode PdfViewProps.initialPage}; `ref.goToPage()`
   * switches it. The view ignores touches, so it can sit inside a
   * `Pressable` or a scrolling list: no scrolling, zooming,
   * {@linkcode PdfViewProps.onPageTap} or {@linkcode PdfViewProps.onLinkPress}.
   * Other pages are never rendered. Takes precedence over
   * {@linkcode PdfViewProps.horizontal} and
   * {@linkcode PdfViewProps.enablePaging}. Default `false`.
   */
  singlePage?: boolean | undefined;
  /**
   * How pages are scaled to the view at zoom `1`; `minScale`, `maxScale` and
   * `zoomTo` are relative to this fit. Default `'width'` for the vertical
   * continuous layout, `'page'` with {@linkcode PdfViewProps.horizontal},
   * {@linkcode PdfViewProps.enablePaging} or
   * {@linkcode PdfViewProps.singlePage}.
   *
   * Android fits every page individually. iOS (PDFKit) applies one scale to
   * the whole continuous document: `'width'` fits the widest page when
   * scrolling vertically; otherwise the first page is fitted. With
   * {@linkcode PdfViewProps.enablePaging}, iOS fits each page whole whatever
   * this says, and zoom is relative to the page shown.
   */
  fitPolicy?: PdfFitPolicy | undefined;
  /**
   * Shows facing pages side by side, e.g. on a tablet in landscape (pass it
   * from `useWindowDimensions()` to switch with the orientation): each page
   * fits half the view's width, and a page without a partner (the cover in
   * `'book'`, an odd page at the end) is centred. Vertical continuous
   * layouts only: ignored with {@linkcode PdfViewProps.horizontal},
   * {@linkcode PdfViewProps.enablePaging} and
   * {@linkcode PdfViewProps.singlePage}. Default `'none'`.
   *
   * {@linkcode PdfViewProps.onPageChange} reports the first page of the
   * spread under the viewport centre, or the last page once scrolled to the
   * end.
   */
  spreadMode?: PdfSpreadMode | undefined;
  /**
   * Shows pages in dark colours for reading in the dark: lightness
   * inverted, hues kept (white paper turns black, black text white, a red
   * heading stays red; photos are inverted too). The area around pages is
   * the view's `backgroundColor`. Page images (`renderPage`) and printing
   * keep the document's colours. On iOS annotations keep their own colours
   * (PDFKit draws them apart from the page); highlights, underlines and
   * strike-outs are lightened onto the dark page.
   *
   * Takes `useColorScheme()`'s value as it is, to follow the system:
   * anything but `'dark'` (also `'unspecified'` and `null`) shows the
   * document's colours. Default `'light'`.
   */
  colorScheme?: PdfColorScheme | 'unspecified' | null | undefined;
  /**
   * Space in dp / pt kept clear at the top and bottom, e.g. for a
   * translucent header or toolbar over the viewer: pages scroll under it,
   * but at rest the first page starts below `top` and the document ends
   * above `bottom`. Pages, positions (`goToPage`, `initialViewport`,
   * {@linkcode PdfViewProps.onViewportChange}), the current page and the
   * end of the document all refer to the area between the insets, and
   * `fitPolicy` `'height'` / `'page'` fit pages into it. Not scaled by zoom.
   * Vertical continuous layouts only (facing pages included): ignored with
   * {@linkcode PdfViewProps.horizontal}, {@linkcode PdfViewProps.enablePaging}
   * and {@linkcode PdfViewProps.singlePage}. Default none.
   */
  contentInset?: PdfContentInset | undefined;
  /**
   * Double tap toggles zoom (Android: fitted page ↔ 2×; iOS: PDFKit's own
   * zoom step, e.g. 1.7× for an A4 page on an iPhone). When `false`,
   * double taps do nothing and {@linkcode PdfViewProps.onPageTap} fires
   * right away instead of after the double-tap window (~300 ms). Pinch zoom
   * and `zoomTo()` are unaffected. Default `true`.
   */
  enableDoubleTapZoom?: boolean | undefined;
  /**
   * When `false`, dragging does not scroll the document: the drag goes to
   * parent views instead (e.g. a surrounding `ScrollView` scrolls). Pinch
   * and double-tap zoom, {@linkcode PdfViewProps.onPageTap},
   * {@linkcode PdfViewProps.onLinkPress} and `ref.goToPage()` / `zoomTo()`
   * keep working. Same name and default as React Native's `ScrollView`.
   * Default `true`.
   */
  scrollEnabled?: boolean | undefined;
  /**
   * Scrolls the document by itself towards its end, in dp / pt per second,
   * like a teleprompter: down, with {@linkcode PdfViewProps.horizontal} to
   * the right, and with {@linkcode PdfViewProps.enableRTL} on Android to the
   * left. `0` stops it; negative, `NaN` and infinite values count as `0`.
   * Default `0`.
   *
   * It waits while the reader touches, scrolls or zooms the document,
   * selects text or edits a form field, during `ref` navigation, and while
   * the view is off screen, then goes on from where the viewport is. It
   * stops at the end of the document (`isAtEnd` of
   * {@linkcode PdfViewProps.onViewportChange}) and goes on when the reader
   * scrolls back. Works with {@linkcode PdfViewProps.scrollEnabled} `false`.
   *
   * Continuous layouts only: no effect with
   * {@linkcode PdfViewProps.enablePaging} and
   * {@linkcode PdfViewProps.singlePage}.
   */
  autoScrollSpeed?: number | undefined;
  /**
   * Whether {@linkcode PdfViewProps.autoScrollSpeed} grows with the zoom, so
   * a page takes the same time at every zoom: at zoom `2` it scrolls twice
   * as fast. When `false` it moves at the same speed on screen at every
   * zoom. Default `true`.
   */
  autoScrollScalesWithZoom?: boolean | undefined;
  /**
   * How screen readers (VoiceOver, TalkBack) name a page, e.g. when it comes
   * into view: `{page}` is replaced by the 1-based page number and
   * `{pageCount}` by the number of pages. Localise it for your app's
   * language. Default `'Page {page} of {pageCount}'`.
   */
  pageAccessibilityLabel?: string | undefined;
  /** Show the vertical scroll indicator while scrolling. Default `true`. */
  showsVerticalScrollIndicator?: boolean | undefined;
  /**
   * Show the horizontal scroll indicator while scrolling a page that is
   * zoomed wider than the view. Default `true`.
   */
  showsHorizontalScrollIndicator?: boolean | undefined;
  /**
   * Let the user select text, as in a read-only text field: a long press
   * selects a word, handles adjust the selection and the system menu offers
   * Copy and Select all. `false` turns selection off entirely. Default
   * `true`.
   *
   * iOS uses PDFKit's selection, which can span pages. Android draws its
   * own in the app theme's colours; a selection stays on one page, and
   * copying ends it. Android: needs Android 15+, or Android 12–14 with SDK
   * extension 13; other devices ignore long presses.
   */
  enableTextSelection?: boolean | undefined;
  /**
   * Form fields (text fields, checkboxes, radio buttons, choices) can be
   * filled in by touch; `false` shows them as they are. Read and set values
   * with `ref.getFormFields()` / `ref.setFormFieldValues()` either way.
   * Android: needs Android 15+, or Android 12–14 with SDK extension 13;
   * other devices do not draw form fields either.
   * Default `true`.
   */
  enableFormFilling?: boolean | undefined;
  /**
   * Background of every search match. Use a translucent colour so the text
   * stays readable. `PlatformColor` and `DynamicColorIOS` are not supported
   * (the default is used). Default `'rgba(255, 214, 0, 0.4)'` (yellow).
   */
  searchHighlightColor?: ColorValue | undefined;
  /**
   * Background of the current search match (the one `searchNext()` /
   * `searchPrevious()` moved to), drawn instead of
   * {@linkcode PdfViewProps.searchHighlightColor}. Default
   * `'rgba(255, 140, 0, 0.6)'` (orange).
   */
  searchCurrentHighlightColor?: ColorValue | undefined;
  /**
   * A load starts: on mount, when `source` changes to another document or
   * its `password` changes, and on `reload()`. Each one ends with
   * {@linkcode PdfViewProps.onLoad} or `onError`, unless another load
   * replaces it. Not sent for an `invalid-source` found before loading, nor
   * when a changed `source` is the same document (only cache options, or
   * the `uri` or headers of an unchanged `cacheKey`, differ) unless the last
   * load failed.
   */
  onLoadStart?: (() => void) | undefined;
  onLoad?: ((event: PdfLoadEvent) => void) | undefined;
  /**
   * Download progress of a remote document (on Android also the copy of a
   * `content://` document its provider streams), at most every 100 ms plus
   * once on completion (before {@linkcode PdfViewProps.onLoad}). Not called
   * for local files, or when a downloaded copy is used or confirmed
   * unchanged by the server (see `PdfUriSource.cache` and `maxAgeMs`).
   */
  onLoadProgress?: ((event: PdfLoadProgressEvent) => void) | undefined;
  /**
   * The document could not be loaded, or (Android only) one of its pages
   * could not be rendered. `error.page !== undefined` tells them apart.
   *
   * - {@linkcode PdfLoadError}, without `page`: the load failed and nothing
   *   is shown.
   * - {@linkcode PdfPageError}, with `page`, Android only, unless
   *   {@linkcode PdfViewProps.onPageError} takes it: it comes after
   *   {@linkcode PdfViewProps.onLoad}, and the document stays open.
   *   `page-render-failed`: the page stays blank until the document is
   *   loaded again (e.g. `ref.reload()`); each page is reported once.
   *   `out-of-memory`: the viewer frees memory and tries the page again
   *   later; reported once per document.
   *
   * Without it, development builds print a warning naming the code instead.
   */
  onError?: ((error: PdfLoadError | PdfPageError) => void) | undefined;
  /**
   * One page could not be rendered (Android only); the document stays open.
   * With this handler page failures no longer reach
   * {@linkcode PdfViewProps.onError}, which then reports load failures only.
   */
  onPageError?: ((error: PdfPageError) => void) | undefined;
  onPageChange?: ((event: PdfPageChangeEvent) => void) | undefined;
  /**
   * The user tapped a link to a URL. Links to other pages of the document
   * are followed natively and not reported here. The viewer never opens URLs
   * itself — without this handler, URL links do nothing.
   */
  onLinkPress?: ((event: PdfLinkPressEvent) => void) | undefined;
  /**
   * The user tapped a page outside of any link. Delivered after the
   * double-tap-to-zoom window has passed.
   */
  onPageTap?: ((event: PdfPageTapEvent) => void) | undefined;
  /**
   * The zoom settled at a new value — once per change, after a pinch or
   * double-tap ends or `ref.zoomTo()` finishes; never during a gesture.
   * Not called when the value is unchanged (e.g. rotation keeps the relative
   * zoom).
   */
  onScaleChange?: ((event: PdfScaleChangeEvent) => void) | undefined;
  /**
   * The text selection settled at different text — after a long press, a
   * handle drag or Select all ends, never while a handle moves — or was
   * cleared (`text` is `''`), e.g. by a tap elsewhere or loading another
   * document.
   */
  onTextSelectionChange?:
    ((event: PdfTextSelectionChangeEvent) => void) | undefined;
  /**
   * The search started with `ref.search()` changed: more matches found, the
   * current match moved, or it completed or was cleared. At most 10 events
   * per second while searching, plus one on completion.
   */
  onSearchChange?: ((event: PdfSearchChangeEvent) => void) | undefined;
  /**
   * The viewport settled at a new position: once after loading, then after
   * each scroll, fling, zoom, page turn, rotation or `ref` navigation ends —
   * never while it moves. {@linkcode PdfViewProps.autoScrollSpeed} reports
   * whenever the current page changes and when it stops; for a position in
   * between, call `ref.getViewport()`. Save `event.viewport` to reopen the
   * document where the reader left off; `isAtEnd` tells that the end was
   * reached.
   */
  onViewportChange?: ((event: PdfViewportChangeEvent) => void) | undefined;
  /**
   * The reader changed a form field: at once for a checkbox, radio button
   * or choice, when editing ends for text — never per keystroke. Not sent
   * for `ref.setFormFieldValues()`.
   */
  onFormChange?: ((event: PdfFormChangeEvent) => void) | undefined;
  ref?: Ref<PdfViewRef> | undefined;
}

type Handlers = Pick<
  PdfViewProps,
  | 'onLoadStart'
  | 'onLoad'
  | 'onLoadProgress'
  | 'onError'
  | 'onPageError'
  | 'onPageChange'
  | 'onLinkPress'
  | 'onPageTap'
  | 'onScaleChange'
  | 'onTextSelectionChange'
  | 'onSearchChange'
  | 'onViewportChange'
  | 'onFormChange'
>;

/**
 * The native initial position, stable while its values are unchanged
 * (Nitro diffs props by identity).
 */
function useInitialPosition(
  initialPage: number | undefined,
  initialScale: number | undefined,
  initialViewport: PdfViewport | undefined,
): PdfInitialPosition {
  const page = initialViewport?.page ?? initialPage ?? 0;
  const scale = initialViewport?.scale ?? initialScale ?? 1;
  const x = initialViewport?.x;
  const y = initialViewport?.y;
  return useMemo(
    () =>
      x === undefined || y === undefined
        ? { page, scale }
        : { page, scale, x, y },
    [page, scale, x, y],
  );
}

function toNativeSpeed(speed: number | undefined): number {
  return speed !== undefined && Number.isFinite(speed) && speed > 0 ? speed : 0;
}

const EMPTY_NORMALIZED_SOURCES: readonly NormalizedSource[] = [];

interface StableSources {
  keys: readonly string[];
  base64: readonly (string | undefined)[];
  value: NativePdfSource[];
}

/**
 * The native sources for `sources`, reusing `previous`'s native object (and
 * base64 buffer) for every source whose key and base64 text are unchanged.
 * Returns `previous` itself when nothing changed.
 */
function reuseSources(
  sources: readonly NormalizedSource[],
  previous: StableSources | null,
): StableSources {
  const keys = sources.map(sourceKey);
  const base64 = sources.map((source) => source.base64);
  if (previous == null) {
    return { keys, base64, value: sources.map(toNativeSource) };
  }
  const matches = (index: number, at: number) =>
    previous.keys[at] === keys[index] &&
    Object.is(previous.base64[at], base64[index]);
  const value = sources.map((source, index) => {
    // The same index first, so duplicate sources keep their own objects.
    const at = matches(index, index)
      ? index
      : previous.keys.findIndex((_, i) => matches(index, i));
    return at === -1 ? toNativeSource(source) : previous.value[at]!;
  });
  if (
    previous.value.length === value.length &&
    value.every((item, index) => item === previous.value[index])
  ) {
    return previous;
  }
  return { keys, base64, value };
}

/**
 * Keeps the native sources prop referentially stable while its value is
 * unchanged, and each source's native object while that source is unchanged.
 * Nitro diffs props by JS identity, and both platforms compare base64
 * sources by buffer: a new buffer reloads the document.
 */
function useStableSources(
  sources: readonly NormalizedSource[],
): NativePdfSource[] {
  const committed = useRef<StableSources | null>(null);
  // Read during render but written on commit only, so a render that never
  // commits (a suspended transition) cannot replace the committed buffers.
  // eslint-disable-next-line react-hooks/refs
  const next = reuseSources(sources, committed.current);
  useLayoutEffect(() => {
    committed.current = next;
  }, [next]);
  return next.value;
}

/**
 * A native, virtualized PDF viewer. Scrolling, zooming, rendering and
 * caching all happen natively; JS only sends configuration and receives
 * load / page-change / error events.
 *
 * `style` and the other {@linkcode ViewProps} apply to the viewer's box, which
 * clips the document (`overflow: 'hidden'`): `borderRadius` rounds it on both
 * platforms, e.g. for a card. Clipping hides an iOS shadow; draw one on a
 * surrounding view.
 */
export function PdfView({
  source,
  password,
  initialPage,
  initialScale,
  initialViewport,
  minScale,
  maxScale,
  pageSpacing,
  horizontal,
  enablePaging,
  enableRTL,
  singlePage,
  fitPolicy,
  spreadMode,
  colorScheme,
  contentInset,
  enableDoubleTapZoom,
  scrollEnabled,
  autoScrollSpeed,
  autoScrollScalesWithZoom,
  pageAccessibilityLabel,
  showsVerticalScrollIndicator,
  showsHorizontalScrollIndicator,
  enableTextSelection,
  enableFormFilling,
  searchHighlightColor,
  searchCurrentHighlightColor,
  onLoadStart,
  onLoad,
  onLoadProgress,
  onError,
  onPageError,
  onPageChange,
  onLinkPress,
  onPageTap,
  onScaleChange,
  onTextSelectionChange,
  onSearchChange,
  onViewportChange,
  onFormChange,
  ref,
  style,
  children,
  ...viewProps
}: PdfViewProps) {
  const inspection = inspectSources(source, password, Image.resolveAssetSource);
  const validSources =
    inspection.status === 'valid'
      ? inspection.sources
      : EMPTY_NORMALIZED_SOURCES;
  const nativeSources = useStableSources(validSources);
  const nativeContentInset = useContentInset(contentInset);
  const { overlays, overlayRegistry } = useOverlays();
  const overlayLayerId = `pdf-overlays${useId()}`;
  // For print's default job name; read when called, like the handlers.
  const latestSources = useRef(nativeSources);
  useLayoutEffect(() => {
    latestSources.current = nativeSources;
  });
  const initialPosition = useInitialPosition(
    initialPage,
    initialScale,
    initialViewport,
  );

  // Callbacks read the latest handler through a ref so the wrapped functions
  // handed to native never change identity after mount.
  const renderedHandlers: Handlers = {
    onLoadStart,
    onLoad,
    onLoadProgress,
    onError,
    onPageError,
    onPageChange,
    onLinkPress,
    onPageTap,
    onScaleChange,
    onTextSelectionChange,
    onSearchChange,
    onViewportChange,
    onFormChange,
  };
  const handlers = useRef(renderedHandlers);
  useLayoutEffect(() => {
    handlers.current = renderedHandlers;
  });
  // Development only: the navigation methods warn until onLoad.
  const isLoaded = useRef(false);
  const warnedMethods = useRef<Set<NavigationMethod> | null>(null);
  const warnBeforeLoad = (method: NavigationMethod) => {
    if (!isDevelopment() || isLoaded.current) return;
    warnedMethods.current ??= new Set();
    if (warnedMethods.current.has(method)) return;
    warnedMethods.current.add(method);
    warnNotLoaded(method);
  };
  // Nitro's `callback()` only wraps a function and never calls it; the
  // compiler cannot tell, so it reports the ref reads inside as render reads.
  /* eslint-disable react-hooks/refs, react-hooks/preserve-manual-memoization */
  const nativeCallbacks = useMemo(
    () => ({
      onLoadStart: callback(() => {
        isLoaded.current = false;
        handlers.current.onLoadStart?.();
      }),
      // Before the handler, which may navigate.
      onLoad: callback((event: PdfLoadEvent) => {
        isLoaded.current = true;
        handlers.current.onLoad?.(event);
      }),
      onLoadProgress: callback((event: PdfLoadProgressEvent) =>
        handlers.current.onLoadProgress?.(event),
      ),
      // Native sets `page` only for page failures.
      onError: callback((error: PdfError) => {
        const { onError, onPageError } = handlers.current;
        if (error.page !== undefined && onPageError !== undefined) {
          onPageError(error as PdfPageError);
        } else if (onError === undefined) {
          warnUnhandledError(error, latestSources.current);
        } else {
          onError(error as PdfLoadError | PdfPageError);
        }
      }),
      onPageChange: callback((event: PdfPageChangeEvent) =>
        handlers.current.onPageChange?.(event),
      ),
      onLinkPress: callback((event: PdfLinkPressEvent) =>
        handlers.current.onLinkPress?.(event),
      ),
      onPageTap: callback((event: PdfPageTapEvent) =>
        handlers.current.onPageTap?.(event),
      ),
      onScaleChange: callback((event: PdfScaleChangeEvent) =>
        handlers.current.onScaleChange?.(event),
      ),
      onTextSelectionChange: callback((event: PdfTextSelectionChangeEvent) =>
        handlers.current.onTextSelectionChange?.(event),
      ),
      onSearchChange: callback((event: PdfSearchChangeEvent) =>
        handlers.current.onSearchChange?.(event),
      ),
      onViewportChange: callback((event: PdfViewportChangeEvent) =>
        handlers.current.onViewportChange?.(event),
      ),
      onFormChange: callback((event: NativePdfFormChangeEvent) =>
        handlers.current.onFormChange?.({ field: toFormField(event.field) }),
      ),
    }),
    [],
  );

  const nativeRef = useRef<NativeRef | null>(null);
  const hybridRef = useMemo(
    () =>
      callback((instance: NativeRef) => {
        nativeRef.current = instance;
      }),
    [],
  );
  /* eslint-enable react-hooks/refs, react-hooks/preserve-manual-memoization */

  useImperativeHandle(
    ref,
    () => ({
      // Non-finite numbers are dropped here so both platforms ignore them
      // the same way.
      goToPage(page, options) {
        if (!Number.isFinite(page)) return;
        warnBeforeLoad('goToPage');
        nativeRef.current?.goToPage(page, options?.animated ?? true);
      },
      zoomTo(scale, options) {
        if (!Number.isFinite(scale)) return;
        warnBeforeLoad('zoomTo');
        nativeRef.current?.zoomTo(scale, options?.animated ?? true);
      },
      getOutline() {
        return withNativeView(nativeRef, async (native) =>
          buildOutlineTree(await native.getOutline()),
        );
      },
      goToViewport(viewport) {
        const { page, x, y, scale } = viewport;
        if (![page, x, y, scale].every(Number.isFinite) || scale <= 0) return;
        warnBeforeLoad('goToViewport');
        nativeRef.current?.goToViewport({ page, x, y, scale });
      },
      getViewport() {
        return withNativeView(nativeRef, (native) => native.getViewport());
      },
      getPageSizes() {
        return withNativeView(nativeRef, (native) => native.getPageSizes());
      },
      renderPage(page, options) {
        return withNativeView(nativeRef, (native) =>
          native.renderPage(page, options),
        );
      },
      getPageText(page) {
        return withNativeView(nativeRef, (native) => native.getPageText(page));
      },
      print(options) {
        return withNativeView(nativeRef, (native) => {
          const jobName = options?.jobName?.trim() ?? '';
          const [first] = latestSources.current;
          if (jobName !== '') return native.print(jobName);
          return native.print(
            first == null ? 'Document' : defaultPrintJobName(first),
          );
        });
      },
      getFormFields() {
        return withNativeView(nativeRef, async (native) =>
          (await native.getFormFields()).map(toFormField),
        );
      },
      setFormFieldValues(values) {
        return withNativeView(nativeRef, (native) =>
          native.setFormFieldValues(toNativeFormValues(values)),
        );
      },
      exportDocument(options) {
        return withNativeView(nativeRef, (native) =>
          native.exportDocument(toNativeFilePath(options?.filePath)),
        );
      },
      getStats() {
        return nativeRef.current?.getStats() ?? null;
      },
      search(query) {
        if (query !== '') warnBeforeLoad('search');
        nativeRef.current?.search(query);
      },
      searchNext() {
        nativeRef.current?.searchNext();
      },
      searchPrevious() {
        nativeRef.current?.searchPrevious();
      },
      getSearchResults(options) {
        return withNativeView(nativeRef, (native) => {
          const { offset = 0, limit = Number.MAX_SAFE_INTEGER } = options ?? {};
          for (const [name, value] of Object.entries({ offset, limit })) {
            if (Number.isSafeInteger(value) && value >= 0) continue;
            throw new PdfMethodError(
              'invalid-argument',
              `${name} must be a whole number from 0; got ${value}`,
            );
          }
          return native.getSearchResults(offset, limit);
        });
      },
      goToSearchResult(index) {
        if (!Number.isSafeInteger(index) || index < 0) return;
        nativeRef.current?.goToSearchResult(index);
      },
      clearSearch() {
        nativeRef.current?.clearSearch();
      },
      reload() {
        const native = nativeRef.current;
        if (native == null) return;
        // Native code drops the document before the next main-thread task.
        isLoaded.current = false;
        native.reload();
      },
    }),
    [],
  );

  // Only subscribe to events the app listens to, so native skips the JS hop
  // entirely for the others. Once subscribed, an event stays subscribed (the
  // handler ref makes a removed handler a no-op): unsubscribing would send
  // `null`, which Nitro rejects. That takes reading the set during render.
  // In development `onError` is always subscribed, to warn when it is
  // missing, and the load events, to warn about navigation before onLoad.
  const subscribed = useRef(
    new Set<keyof typeof nativeCallbacks>(
      isDevelopment() ? ['onError', 'onLoadStart', 'onLoad'] : [],
    ),
  );
  const subscription = <K extends keyof typeof nativeCallbacks>(
    name: K,
    handler: unknown = renderedHandlers[name],
  ) => {
    if (handler !== undefined) subscribed.current.add(name);
    return subscribed.current.has(name) ? nativeCallbacks[name] : undefined;
  };

  const isInvalidSource = inspection.status === 'invalid';
  const invalidMessage = isInvalidSource ? inspection.message : undefined;
  const invalidSourceIndex = isInvalidSource
    ? inspection.sourceIndex
    : undefined;
  const invalidSourceKey = isInvalidSource
    ? JSON.stringify([invalidMessage, invalidSourceIndex])
    : null;
  const reportedInvalidSource = useRef<string | null>(null);

  useEffect(() => {
    if (invalidSourceKey === null) {
      reportedInvalidSource.current = null;
      return;
    }
    if (reportedInvalidSource.current === invalidSourceKey) return;
    reportedInvalidSource.current = invalidSourceKey;
    const onError = handlers.current.onError;
    if (onError !== undefined) {
      onError({
        code: 'invalid-source',
        message: invalidMessage!,
        sourceIndex: invalidSourceIndex,
      });
    } else if (isDevelopment()) {
      warnUnhandled('invalid-source', 'load');
    }
  }, [invalidMessage, invalidSourceIndex, invalidSourceKey]);

  useEffect(() => {
    if (inspection.status !== 'valid') {
      nativeRef.current = null;
      isLoaded.current = false;
    }
  }, [inspection.status]);

  // The native view fills a plain View that takes the app's style: Android
  // ignores `borderRadius` on custom native views, and clipping a scrolling
  // native view to rounded corners is what `overflow: 'hidden'` does on both
  // platforms. `collapsable={false}`: the box must exist (clip, testID).
  return (
    <View {...viewProps} style={[styles.box, style]} collapsable={false}>
      {inspection.status === 'valid' && (
        <NativeBetterPdfView
          style={styles.fill}
          sources={nativeSources}
          // Every optional prop is sent as a concrete value: when a prop is
          // removed, Fabric sends `null`, which Nitro's optional converters reject.
          initialPosition={initialPosition}
          minScale={minScale ?? 1}
          maxScale={maxScale ?? 4}
          pageSpacing={pageSpacing ?? 8}
          horizontal={horizontal ?? false}
          enablePaging={enablePaging ?? false}
          enableRTL={enableRTL ?? false}
          singlePage={singlePage ?? false}
          fitPolicy={
            fitPolicy ??
            (horizontal === true || enablePaging === true || singlePage === true
              ? 'page'
              : 'width')
          }
          spreadMode={spreadMode ?? 'none'}
          colorScheme={colorScheme === 'dark' ? 'dark' : 'light'}
          contentInset={nativeContentInset}
          enableDoubleTapZoom={enableDoubleTapZoom ?? true}
          scrollEnabled={scrollEnabled ?? true}
          autoScrollSpeed={toNativeSpeed(autoScrollSpeed)}
          autoScrollScalesWithZoom={autoScrollScalesWithZoom ?? true}
          pageAccessibilityLabel={
            pageAccessibilityLabel ?? 'Page {page} of {pageCount}'
          }
          showsVerticalScrollIndicator={showsVerticalScrollIndicator ?? true}
          showsHorizontalScrollIndicator={
            showsHorizontalScrollIndicator ?? true
          }
          enableTextSelection={enableTextSelection ?? true}
          enableFormFilling={enableFormFilling ?? true}
          searchHighlightColor={nativeColor(
            searchHighlightColor,
            DEFAULT_SEARCH_HIGHLIGHT_COLOR,
          )}
          searchCurrentHighlightColor={nativeColor(
            searchCurrentHighlightColor,
            DEFAULT_SEARCH_CURRENT_HIGHLIGHT_COLOR,
          )}
          // `subscription` reads its set during render (see above).
          /* eslint-disable react-hooks/refs */
          onLoadStart={subscription('onLoadStart')}
          onLoad={subscription('onLoad')}
          onLoadProgress={subscription('onLoadProgress')}
          onError={subscription('onError', onError ?? onPageError)}
          onPageChange={subscription('onPageChange')}
          onLinkPress={subscription('onLinkPress')}
          onPageTap={subscription('onPageTap')}
          onScaleChange={subscription('onScaleChange')}
          onTextSelectionChange={subscription('onTextSelectionChange')}
          onSearchChange={subscription('onSearchChange')}
          onViewportChange={subscription('onViewportChange')}
          onFormChange={subscription('onFormChange')}
          /* eslint-enable react-hooks/refs */
          overlayLayerId={overlayLayerId}
          overlays={overlays}
          hybridRef={hybridRef}
        />
      )}
      {children != null && (
        // Above the document, passing touches through between overlays;
        // native code moves the PdfPageOverlays in it with their pages.
        <OverlayRegistryContext.Provider value={overlayRegistry}>
          <View
            nativeID={overlayLayerId}
            collapsable={false}
            pointerEvents="box-none"
            style={StyleSheet.absoluteFill}
          >
            {children}
          </View>
        </OverlayRegistryContext.Provider>
      )}
    </View>
  );
}

/**
 * The native content inset: concrete, non-negative values (Fabric sends
 * `null` for a removed prop, which Nitro rejects), stable while they are
 * unchanged (Nitro diffs props by identity).
 */
function useContentInset(
  inset: PdfContentInset | undefined,
): NativeContentInset {
  const top = clearance(inset?.top);
  const bottom = clearance(inset?.bottom);
  return useMemo(() => ({ top, bottom }), [top, bottom]);
}

function clearance(value: number | undefined): number {
  return value != null && Number.isFinite(value) && value > 0 ? value : 0;
}

/** `use` with the mounted native view; rejects with a `PdfMethodError`. */
function withNativeView<T>(
  ref: RefObject<NativeRef | null>,
  use: (native: NativeRef) => T | Promise<T>,
): Promise<T> {
  return withMethodErrors(() => {
    const native = ref.current;
    if (native == null) {
      throw new PdfMethodError('not-loaded', 'The PDF view is not mounted');
    }
    return use(native);
  });
}

/** The placements of the `PdfPageOverlay`s rendered inside a `PdfView`. */
function useOverlays(): {
  overlays: PdfOverlayPlacement[];
  overlayRegistry: OverlayRegistry;
} {
  const placements = useRef(new Map<string, PdfOverlayPlacement>());
  const [overlays, setOverlays] = useState<PdfOverlayPlacement[]>([]);
  const overlayRegistry = useMemo<OverlayRegistry>(
    () => ({
      set(placement) {
        const previous = placements.current.get(placement.id);
        if (previous != null && samePlacement(previous, placement)) return;
        placements.current.set(placement.id, placement);
        setOverlays([...placements.current.values()]);
      },
      remove(id) {
        if (placements.current.delete(id)) {
          setOverlays([...placements.current.values()]);
        }
      },
    }),
    [],
  );
  return { overlays, overlayRegistry };
}

function samePlacement(a: PdfOverlayPlacement, b: PdfOverlayPlacement) {
  return (
    a.page === b.page &&
    a.x === b.x &&
    a.y === b.y &&
    a.width === b.width &&
    a.height === b.height &&
    a.scalesWithZoom === b.scalesWithZoom
  );
}

const styles = StyleSheet.create({
  box: { overflow: 'hidden' },
  fill: { flex: 1 },
});
