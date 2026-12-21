import { useEffect, useRef, useState } from 'react';
import { Modal, StyleSheet, Text, View } from 'react-native';
import {
  PdfView,
  type PdfLoadEvent,
  type PdfSource,
  type PdfViewportChangeEvent,
  type PdfViewRef,
} from 'react-native-better-pdf';
import { ensureFixture, FIXTURES, type FixtureName } from '../documents';
import { Button, colors } from '../ui';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const sample = require('../assets/sample.pdf');

const SPEEDS = [5, 20, 60, 200];
const LAYOUTS = ['Vertical', 'Horizontal', 'RTL', 'Paged'] as const;
const PAGE_SPACING = 8;
const INSET = { top: 40, bottom: 80 };

export interface AutoScrollRequest {
  id: number;
  fixture: FixtureName | undefined;
  speed: number;
  zoom: number;
}

/** `betterpdfexample://auto-scroll[?fixture=large][&speed=20][&zoom=2]` */
export function parseAutoScrollLink(
  url: string | null,
): AutoScrollRequest | null {
  const match = /^[a-z]+:\/\/auto-scroll(?:\?(.*))?$/.exec(url ?? '');
  if (match == null) return null;
  const params = new URLSearchParams(match[1] ?? '');
  return {
    id: Date.now(),
    fixture: FIXTURES.find((name) => name === params.get('fixture')),
    speed: Number(params.get('speed') ?? 60),
    zoom: Number(params.get('zoom') ?? 1),
  };
}

const next = <T,>(values: readonly T[], value: T): T =>
  values[(values.indexOf(value) + 1) % values.length]!;

function describe({ viewport, isAtEnd }: PdfViewportChangeEvent): string {
  const { page, x, y, scale } = viewport;
  return `p${page + 1} x${x.toFixed(1)} y${y.toFixed(1)} z${scale.toFixed(2)}${isAtEnd ? ' end' : ''}`;
}

/** `autoScrollSpeed` in every layout, at several speeds and zooms. */
export function AutoScrollScreen({
  fixture,
  speed: initialSpeed,
  zoom,
}: AutoScrollRequest) {
  const ref = useRef<PdfViewRef>(null);
  const [source, setSource] = useState<PdfSource | null>(
    fixture === undefined ? sample : null,
  );
  const [isPlaying, setIsPlaying] = useState(false);
  const [speed, setSpeed] = useState(initialSpeed);
  const [layout, setLayout] = useState<(typeof LAYOUTS)[number]>('Vertical');
  const [scalesWithZoom, setScalesWithZoom] = useState(true);
  const [hasInset, setHasInset] = useState(false);
  const [page, setPage] = useState(0);
  const [settled, setSettled] = useState<PdfViewportChangeEvent | null>(null);
  const [events, setEvents] = useState(0);
  const [asked, setAsked] = useState('');
  const [isCovered, setIsCovered] = useState(false);
  const loaded = useRef<PdfLoadEvent>(null);
  const width = useRef(0);
  const scale = settled?.viewport.scale ?? 1;

  useEffect(() => {
    if (fixture === undefined) return;
    void ensureFixture(fixture).then((file) => setSource({ uri: file.uri }));
  }, [fixture]);

  /** The speed in dp per second, for a vertical document of equal pages. */
  const measure = async () => {
    const document = loaded.current;
    if (ref.current == null || document == null) return;
    setAsked('');
    const fit = width.current / document.firstPageWidth;
    const slot = document.firstPageHeight * fit + PAGE_SPACING;
    const read = async () => {
      const { viewport } = await ref.current!.getViewport();
      const position =
        (viewport.page * slot + viewport.y * fit) * viewport.scale;
      return { position, at: performance.now() };
    };
    const start = await read();
    await new Promise((resolve) => setTimeout(resolve, 5000));
    const end = await read();
    const measured =
      ((end.position - start.position) / (end.at - start.at)) * 1000;
    setAsked(`Measured ${measured.toFixed(1)} dp/s`);
  };

  return (
    <View style={styles.fill}>
      <Modal
        visible={isCovered}
        presentationStyle="fullScreen"
        onRequestClose={() => setIsCovered(false)}
      >
        <View style={styles.cover}>
          <Button title="Uncover" onPress={() => setIsCovered(false)} />
        </View>
      </Modal>
      <View style={styles.row}>
        <Button
          title={isPlaying ? 'Pause' : 'Play'}
          selected={isPlaying}
          onPress={() => setIsPlaying(!isPlaying)}
        />
        <Button
          title={`${speed} dp/s`}
          onPress={() => setSpeed(next(SPEEDS, speed))}
        />
        <Button
          title={layout}
          onPress={() => setLayout(next(LAYOUTS, layout))}
        />
        <Button
          title={hasInset ? 'Inset on' : 'Inset off'}
          onPress={() => setHasInset(!hasInset)}
        />
      </View>
      <View style={styles.row}>
        <Button
          title={scale > 1.5 ? 'Zoom 1' : 'Zoom 2'}
          onPress={() => ref.current?.zoomTo(scale > 1.5 ? 1 : 2)}
        />
        <Button
          title={scalesWithZoom ? 'Scaled' : 'Unscaled'}
          onPress={() => setScalesWithZoom(!scalesWithZoom)}
        />
        <Button title="First" onPress={() => ref.current?.goToPage(0)} />
        <Button
          title="Last"
          onPress={() =>
            ref.current?.goToPage((loaded.current?.pageCount ?? 1) - 1)
          }
        />
        <Button
          title="Where"
          onPress={() =>
            void ref.current
              ?.getViewport()
              .then((event) => setAsked(`Now ${describe(event)}`))
          }
        />
        <Button title="Measure" onPress={() => void measure()} />
        <Button title="Cover" onPress={() => setIsCovered(true)} />
      </View>
      <Text testID="auto-scroll-page" style={styles.text}>
        {`Page ${page + 1} · ${events} events`}
      </Text>
      <Text testID="auto-scroll-settled" style={styles.text}>
        {settled == null ? 'No position' : `Reported ${describe(settled)}`}
      </Text>
      <Text testID="auto-scroll-asked" style={styles.text}>
        {asked}
      </Text>
      {source != null && (
        <PdfView
          ref={ref}
          source={source}
          initialScale={zoom}
          pageSpacing={PAGE_SPACING}
          horizontal={layout === 'Horizontal' || layout === 'RTL'}
          enableRTL={layout === 'RTL'}
          enablePaging={layout === 'Paged'}
          contentInset={hasInset ? INSET : undefined}
          autoScrollSpeed={isPlaying ? speed : 0}
          autoScrollScalesWithZoom={scalesWithZoom}
          onLoad={(event) => {
            loaded.current = event;
          }}
          onPageChange={(event) => setPage(event.page)}
          onViewportChange={(event) => {
            setSettled(event);
            setEvents((count) => count + 1);
          }}
          onLayout={(event) => {
            width.current = event.nativeEvent.layout.width;
          }}
          style={styles.pdf}
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  cover: { flex: 1, justifyContent: 'center' },
  row: { flexDirection: 'row', justifyContent: 'center' },
  text: { fontSize: 13, paddingHorizontal: 12, color: colors.text },
  pdf: { flex: 1, backgroundColor: colors.canvas },
});
