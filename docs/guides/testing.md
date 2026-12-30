# Testing with Jest

The library can't load in Jest: Nitro looks up its native module when it is
imported, and Jest has no native binary. Under `@react-native/jest-preset`
the import fails even earlier, because the package's `react-native` entry
is TypeScript the preset doesn't transform. Use the mock that ships with
the package (1.3.2+) instead:

```js
// jest.setup.js, listed in the app's `setupFiles`
jest.mock('react-native-better-pdf', () => require('react-native-better-pdf/jest'));
```

The mock is plain JavaScript, so it loads under `@react-native/jest-preset`
and `jest-expo` without `transformIgnorePatterns` changes.

## What the mock does

- **`PdfView`** renders a `View` with every prop it receives, and its
  `children`. `testID` finds it, and `fireEvent` calls its `on…` props.
- **The ref:** every `PdfView` gets the same object, `pdfViewRef`, whose
  methods are `jest.fn`s. The promise methods resolve with empty results:
  `[]`, `{ isSubmitted: false }`, an image `uri` from `renderPage`, a
  `filePath` from `exportDocument`. `getStats` returns `null`, and
  `reload` does nothing: fire `loadStart` and `load` yourself.
- **`PdfPageOverlay`** renders a `View`.
- **`PdfCache`:** its methods are `jest.fn`s. `download` resolves with an
  entry, `getEntry` with `undefined`.
- **`PdfCapabilities.get`** is a `jest.fn` that reports every feature as
  supported, as on iOS. Use `mockReturnValue` to test an Android device
  without search or form filling.
- **`PdfDocument.open`** is a `jest.fn` that resolves with a one-page
  `PdfDocument`. Its methods are `jest.fn`s on `PdfDocument.prototype`.
- **`usePdfDocument`** (1.4+) is a `jest.fn` that returns the same open
  one-page document at once, and `idle` without a source. Use
  `mockReturnValue({ status: 'loading', reload: jest.fn() })` for the other
  states.
- **`PdfOpenError`, `PdfDownloadError`, `PdfMethodError`** are the real
  classes: same constructors, same `code`, `httpStatus` and
  `nativeDescription`, and `instanceof` works.

Nothing is rendered: tests check what the app does with the viewer's
events and methods, not the document.

## Load and error events

`pdfLoadEvent` and `pdfError` build the events, so tests don't write them
by hand:

```tsx
import { fireEvent, render, screen } from '@testing-library/react-native';
import { pdfError, pdfLoadEvent } from 'react-native-better-pdf/jest';

test('shows the page count', async () => {
  await render(<Reader />); // renders <PdfView testID="pdf" onLoad={…} />
  await fireEvent(
    screen.getByTestId('pdf'),
    'load',
    pdfLoadEvent({ sources: [{ pageCount: 2 }, { pageCount: 3 }] }),
  );
  expect(screen.getByText('5 pages')).toBeTruthy();
});

test('shows a missing document', async () => {
  await render(<Reader />);
  await fireEvent(
    screen.getByTestId('pdf'),
    'error',
    pdfError({ code: 'http-error', httpStatus: 404 }),
  );
  expect(screen.getByText('Document not found')).toBeTruthy();
});
```

- `pdfLoadEvent` fills in each source's `firstPage`, the total
  `pageCount`, `isStale` (any source's) and, for one source, `filePath`.
  Without `sources` it is one page. Pages are US Letter
  (`firstPageWidth: 612`, `firstPageHeight: 792`). Any field you pass
  wins.
- `pdfError` fills in `message` and, for a load failure, `sourceIndex: 0`.
  Pass `page` for a page failure (`page-render-failed`).

## Ref methods

Check calls on `pdfViewRef`, also when the screen owns the ref:

```tsx
import { pdfViewRef } from 'react-native-better-pdf/jest';

test('Next goes to the next page', async () => {
  await render(<Reader />);
  await fireEvent.press(screen.getByText('Next'));
  expect(pdfViewRef.goToPage).toHaveBeenCalledWith(1);
});

test('lists the chapters', async () => {
  jest.mocked(pdfViewRef.getOutline).mockResolvedValueOnce([
    { title: 'Intro', page: 0, children: [] },
  ]);
  // …
});
```

## Failures

Reject with the library's error classes to test `catch` branches:

```ts
import { PdfDocument, PdfMethodError, PdfOpenError } from 'react-native-better-pdf';
import { pdfError, pdfViewRef } from 'react-native-better-pdf/jest';

jest.mocked(PdfDocument.open).mockRejectedValueOnce(
  new PdfOpenError(pdfError({ code: 'password-required' })),
);
jest.mocked(pdfViewRef.print).mockRejectedValueOnce(
  new PdfMethodError('busy', 'A print dialog is open'),
);
```

## Notes

- All views share `pdfViewRef`, so with two `PdfView`s on a screen the
  calls of both land on it.
- Jest's `clearMocks` and `restoreMocks` keep the default results.
  `resetMocks` removes them: the methods then return `undefined`, so set
  the results each test needs.
- `jest.mock('react-native-better-pdf')` without the factory doesn't work:
  Jest loads the real module to build an automock, and it fails the same
  way.
