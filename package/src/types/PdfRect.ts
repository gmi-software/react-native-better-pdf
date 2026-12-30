/**
 * A rectangle on a page in PDF points (1/72") from the top-left corner of
 * the page as displayed: `onPageTap`'s and `PdfPageOverlay`'s coordinates.
 */
export interface PdfRect {
  x: number;
  y: number;
  width: number;
  height: number;
}
