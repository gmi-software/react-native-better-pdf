# Search

```tsx
const [search, setSearch] = useState<PdfSearchChangeEvent>();

<PdfView ref={pdf} source={source} onSearchChange={setSearch} />;

pdf.current?.search(query);   // new query: restarts; '' clears
pdf.current?.searchNext();    // or searchPrevious(); both wrap around

// "3 / 17", or "3 / 17…" while the rest of the document is searched
const label = search?.isSupported === false
  ? 'Search unavailable'
  : `${(search?.currentMatch ?? -1) + 1} / ${search?.matchCount ?? 0}${search?.isComplete ? '' : '…'}`;
```

- Search is native and runs in the background: matches are highlighted as
  pages are searched, starting at the current page, and the first match at
  or after it becomes current and is scrolled into view. Case-insensitive.
- `onSearchChange` fires at most 10 times per second while pages are
  searched, and immediately for the first match, `searchNext`/`searchPrevious`,
  completion and clearing. `currentMatch` counts matches in document order.
- Matches are highlighted in `searchHighlightColor` (translucent yellow)
  and the current one in `searchCurrentHighlightColor` (orange). Any React
  Native colour works except `PlatformColor` / `DynamicColorIOS`, which
  fall back to the defaults.
- Loading another document ends the search (with an event whose `query` is
  `''`).
- `search()` is ignored before `onLoad`, also while a new `source` loads:
  there is no event and the query is not kept. To search a document as it
  opens, call it from `onLoad`.
- Android searches with the platform renderer's text API (Android 15+, or
  12–14 with SDK extension 13); elsewhere the search ends at once with
  `isSupported: false`. To hide search UI before any search, check
  `PdfCapabilities.get().search` (1.3.2+); see
  [Device capabilities](../api.md#device-capabilities).
- `getSearchResults()` (1.4+) lists the matches; see
  [A list of results](#a-list-of-results).
- A page's whole text, e.g. for a snippet around a match, comes from
  `getPageText(page)` (1.4+); see
  [Page text](page-images-and-documents.md#page-text). It works on the same
  devices as search.

## A list of results

(1.4+)

```tsx
const [results, setResults] = useState<PdfSearchResult[]>([]);
const listed = useRef<string | null>(null);

const onSearchChange = async (event: PdfSearchChangeEvent) => {
  setSearch(event);
  if (!event.isSupported) return;
  // Once per search: searchNext() and goToSearchResult() send events too.
  const query = event.isComplete ? event.query : null;
  if (query === listed.current) return;
  listed.current = query;
  if (query === null) return;
  setResults((await pdf.current?.getSearchResults({ limit: 200 })) ?? []);
};

<PdfView ref={pdf} source={source} onSearchChange={onSearchChange} />;

{results.map((result, index) => (
  <Pressable key={index} onPress={() => pdf.current?.goToSearchResult(index)}>
    <Text>Page {result.page + 1}</Text>
  </Pressable>
))}
```

- `getSearchResults({ offset, limit })` returns matches in document order:
  each one's zero-based `page` and `rects`, where it is on the page, in PDF
  points from the page's top-left corner like `onPageTap`'s. A match that
  runs over several lines can have a rectangle for each.
- `goToSearchResult(index)` makes a result current and scrolls it into
  view, as `searchNext()` does. `index` counts all matches, so add the
  `offset` you asked with; `event.currentMatch` is the same index, for
  marking the current row.
- **Wait for `isComplete`.** While pages are searched the list holds the
  matches found so far. On Android the search starts at the reader's page,
  so earlier pages come last and move the indexes.
- **Pass a `limit`.** A one-letter query matches many thousands of times in
  a long document; `event.matchCount` tells how many there are in all.
- Without a search, or after `clearSearch()`, the list is empty. Where
  search is not supported the call rejects with `not-supported`.
