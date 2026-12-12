import { createRef, useRef, useState } from 'react';
import { Button, Text, View } from 'react-native';
import { fireEvent, render, screen } from '@testing-library/react-native';
import { PdfPageOverlay, PdfView } from 'react-native-better-pdf';
import * as mock from 'react-native-better-pdf/jest';

const { pdfError, pdfLoadEvent, pdfViewRef } = mock;

function Reader({ onLoad }) {
  const pdf = useRef(null);
  const [status, setStatus] = useState('loading');
  return (
    <View>
      <PdfView
        ref={pdf}
        testID="pdf"
        source={{ uri: 'https://example.com/a.pdf' }}
        onLoadStart={() => setStatus('loading')}
        onLoad={(event) => {
          onLoad?.(event);
          setStatus(`${event.pageCount} pages`);
        }}
        onError={(error) =>
          setStatus(
            error.page === undefined
              ? `${error.code} ${error.httpStatus ?? ''}`.trim()
              : `page ${error.page} failed`,
          )
        }
      >
        <PdfPageOverlay page={0} x={10} y={20} width={30} height={40}>
          <Text>Sign here</Text>
        </PdfPageOverlay>
      </PdfView>
      <Text>{status}</Text>
      <Button title="Next" onPress={() => pdf.current?.goToPage(1)} />
      <Button title="Retry" onPress={() => pdf.current?.reload()} />
    </View>
  );
}

test('the jest.mock factory and the /jest entry are the same instance', () => {
  expect(PdfView).toBe(mock.PdfView);
});

test('load reaches the app with a 1.1 event', async () => {
  const onLoad = jest.fn();
  await render(<Reader onLoad={onLoad} />);
  await fireEvent(
    screen.getByTestId('pdf'),
    'load',
    pdfLoadEvent({ sources: [{ pageCount: 2 }, { pageCount: 3 }] }),
  );
  expect(onLoad).toHaveBeenCalledWith({
    pageCount: 5,
    firstPageWidth: 612,
    firstPageHeight: 792,
    isStale: false,
    sources: [
      { pageCount: 2, firstPage: 0, isStale: false },
      { pageCount: 3, firstPage: 2, isStale: false },
    ],
  });
  expect(screen.getByText('5 pages')).toBeTruthy();
});

test('reload reaches the ref and loadStart the app', async () => {
  await render(<Reader />);
  await fireEvent(screen.getByTestId('pdf'), 'load', pdfLoadEvent());
  expect(screen.getByText('1 pages')).toBeTruthy();
  await fireEvent.press(screen.getByText('Retry'));
  expect(pdfViewRef.reload).toHaveBeenCalledTimes(1);
  await fireEvent(screen.getByTestId('pdf'), 'loadStart');
  expect(screen.getByText('loading')).toBeTruthy();
});

test('one source sets filePath', () => {
  expect(
    pdfLoadEvent({ sources: [{ filePath: '/a.pdf', isStale: true }] }),
  ).toEqual({
    pageCount: 1,
    firstPageWidth: 612,
    firstPageHeight: 792,
    filePath: '/a.pdf',
    isStale: true,
    sources: [
      { pageCount: 1, firstPage: 0, filePath: '/a.pdf', isStale: true },
    ],
  });
});

test('load and page errors reach the app', async () => {
  await render(<Reader />);
  await fireEvent(
    screen.getByTestId('pdf'),
    'error',
    pdfError({ code: 'http-error', httpStatus: 404 }),
  );
  expect(screen.getByText('http-error 404')).toBeTruthy();
  await fireEvent(
    screen.getByTestId('pdf'),
    'error',
    pdfError({ code: 'page-render-failed', page: 3 }),
  );
  expect(screen.getByText('page 3 failed')).toBeTruthy();
  expect(pdfError({ code: 'invalid-pdf' })).toEqual({
    code: 'invalid-pdf',
    message: 'Mock invalid-pdf',
    sourceIndex: 0,
  });
});

test('ref methods are jest.fn, also when the app owns the ref', async () => {
  const ref = createRef();
  await render(<PdfView ref={ref} />);
  expect(ref.current).toBe(pdfViewRef);
  ref.current.zoomTo(2, { animated: false });
  expect(pdfViewRef.zoomTo).toHaveBeenCalledWith(2, { animated: false });
  await expect(ref.current.print()).resolves.toEqual({ isSubmitted: false });
  await expect(ref.current.getOutline()).resolves.toEqual([]);
  await expect(ref.current.renderPage(0, { width: 306 })).resolves.toEqual({
    uri: 'file:///mock/page-0.png',
    width: 306,
    height: 396,
  });

  await render(<Reader />);
  await fireEvent.press(screen.getByText('Next'));
  expect(pdfViewRef.goToPage).toHaveBeenCalledWith(1);
});

test('a result can be changed per test', async () => {
  pdfViewRef.getFormFields.mockResolvedValueOnce([{ name: 'agree' }]);
  await expect(pdfViewRef.getFormFields()).resolves.toEqual([
    { name: 'agree' },
  ]);
  await expect(pdfViewRef.getFormFields()).resolves.toEqual([]);
});

test('children are rendered', async () => {
  await render(<Reader />);
  expect(screen.getByText('Sign here')).toBeTruthy();
});
