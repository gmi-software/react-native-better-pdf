# Navigation and reading position

## Links and taps

```tsx
<PdfView
  source={source}
  onLinkPress={({ url }) => {
    if (url.startsWith('https://')) Linking.openURL(url);
  }}
  onPageTap={({ page, x, y }) => toggleToolbar()}
/>
```

URL links are reported, never opened by the viewer. Links to other pages
are followed natively, to the point their destination names (a footnote,
a section heading), at the current zoom. iOS does this for `/XYZ`
destinations only and goes to the page for the other forms. `onPageTap` reports taps outside links in PDF points
from the top-left of the page as displayed.

## Reading position

Reopen a document where the reader left off, and know what they have read:

```tsx
const saved = storage.get(documentId); // a PdfViewport, or undefined

<PdfView
  source={source}
  initialViewport={saved}
  onViewportChange={({ viewport, isAtEnd }) => {
    storage.set(documentId, viewport);
    if (isAtEnd) markAsRead(documentId);
  }}
/>;
```

- A `PdfViewport` is `{ page, x, y, scale }`: the point of `page` (in PDF
  points from its top-left corner) at the view's top-left corner, and the
  zoom. PDF points do not depend on the screen, so a position survives
  rotation, another device or another layout mode. `x` / `y` are negative
  when the corner is in the margin or gap before the page.
- `onViewportChange` fires once after loading and then whenever the view
  stops moving (scroll, fling, zoom, page turn, rotation, `goToPage`…),
  only when the position changed. During [auto-scroll](#auto-scroll) it also
  fires with every new page. `firstVisiblePage` / `lastVisiblePage`
  give the pages on screen; `isAtEnd` is true while the end of the last
  page is on screen.
- `ref.getViewport()` (1.3.2+) asks for the same event at any time, also while
  the view moves, e.g. to save the position when the screen closes.
- `ref.goToViewport(viewport)` jumps back to a position without animation,
  e.g. for "back to where I was" after following a table-of-contents entry.
- A saved page outside the document (a shorter new version, a corrupted
  value) opens the nearest page from its top.
- Paged layouts (`enablePaging`, `singlePage`) restore the page and zoom;
  on iOS the position within a zoomed page is not restored.

## Auto-scroll

The document scrolls by itself, like a teleprompter: sheet music, lyrics, a
script (1.3.2+).

```tsx
function Teleprompter({ source }: { source: PdfSource }) {
  const [isPlaying, setIsPlaying] = useState(false);
  return (
    <>
      <PdfView
        source={source}
        style={{ flex: 1 }}
        autoScrollSpeed={isPlaying ? 20 : 0}
        onViewportChange={({ isAtEnd }) => {
          if (isAtEnd) setIsPlaying(false);
        }}
      />
      <Button
        title={isPlaying ? 'Pause' : 'Play'}
        onPress={() => setIsPlaying(!isPlaying)}
      />
    </>
  );
}
```

- **Speed** is in dp / pt per second and can change while it scrolls;
  fractions work. It grows with the zoom, so a page takes the same time at
  every zoom. For the same speed on screen at every zoom, pass
  `autoScrollScalesWithZoom={false}`.
- **Direction**: towards the end of the document, so down, or with
  `horizontal` to the right. With `enableRTL` Android scrolls to the left;
  iOS keeps continuous layouts left to right.
- **It waits** while the reader touches, scrolls or zooms the document,
  selects text or edits a form field, during `goToPage` and the other ref
  navigation, and while the view is off screen. Then it goes on from where
  the viewport is. It stops at the end of the document, and goes on when the
  reader scrolls back. With `scrollEnabled={false}` readers can still hold
  it with a finger.
- **Position**: `onViewportChange` fires with every new page and when it
  stops. For anything in between call `ref.getViewport()`, e.g. from a timer.
- **Paged layouts** (`enablePaging`, `singlePage`) ignore it. To turn pages
  by themselves, call `ref.goToPage(page + 1)` from a timer.
- **Your app's part**: a visible way to pause
  ([WCAG 2.2.2](https://www.w3.org/WAI/WCAG22/Understanding/pause-stop-hide.html)
  asks for one), not starting by itself, and keeping the screen on (e.g.
  `expo-keep-awake`).
