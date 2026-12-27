import { useRef, useState } from 'react';
import { Modal, StyleSheet, Text, View } from 'react-native';
import {
  PdfPageOverlay,
  PdfView,
  type PdfViewRef,
} from 'react-native-better-pdf';
import { Button, colors } from '../ui';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const sample = require('../assets/sample.pdf');

const OVERLAYS = [0, 1].flatMap((page) =>
  [0, 1, 2, 3].map((index) => ({ page, index })),
);
// More than the viewer's own views, so every view it returns to React
// Native's recycle pool is handed out again.
const CELLS = Array.from({ length: 24 }, (_, index) => index + 1);

function Cells() {
  return (
    <View style={styles.cells}>
      {CELLS.map((cell) => (
        <View key={cell} collapsable={false} style={styles.cell}>
          <Text style={styles.cellText}>{`Cell ${cell}`}</Text>
        </View>
      ))}
    </View>
  );
}

type Shown = 'overlays' | 'cells-in-viewer' | 'cells-only';

/**
 * Replaces placed and hidden `PdfPageOverlay`s by plain views in one render,
 * with or without their `PdfView`: iOS builds the plain views from the
 * overlays' native views, so each cell shows only if those were given back
 * clean. `betterpdfexample://overlay-reuse`.
 */
export function OverlayReuseScreen() {
  const ref = useRef<PdfViewRef>(null);
  const [shown, setShown] = useState<Shown>('overlays');
  const [page, setPage] = useState(0);
  const [count, setCount] = useState(0);
  const [hasSource, setHasSource] = useState(true);
  const [isReversed, setReversed] = useState(false);
  const [isCovered, setCovered] = useState(false);
  return (
    <View style={styles.fill}>
      <Text style={styles.label}>{`${shown} ${page + 1} / ${count}`}</Text>
      <View style={styles.row}>
        <Button title="Overlays" onPress={() => setShown('overlays')} />
        <Button title="Swap" onPress={() => setShown('cells-in-viewer')} />
        <Button title="Close" onPress={() => setShown('cells-only')} />
        <Button title="Reverse" onPress={() => setReversed(!isReversed)} />
        <Button title="Source" onPress={() => setHasSource(!hasSource)} />
        <Button title="Cover" onPress={() => setCovered(true)} />
        <Button
          title="Last"
          onPress={() => ref.current?.goToPage(count - 1, { animated: false })}
        />
      </View>
      {shown === 'cells-only' && <Cells />}
      {shown !== 'cells-only' && (
        <PdfView
          ref={ref}
          source={hasSource ? sample : null}
          onLoad={(event) => setCount(event.pageCount)}
          onPageChange={(event) => setPage(event.page)}
          style={styles.pdf}
        >
          {shown === 'cells-in-viewer' && <Cells />}
          {shown === 'overlays' &&
            (isReversed ? OVERLAYS.toReversed() : OVERLAYS).map((overlay) => (
              <PdfPageOverlay
                key={`${overlay.page}-${overlay.index}`}
                page={overlay.page}
                x={60}
                y={80 + overlay.index * 60}
                width={200}
                height={40}
              >
                <Text style={styles.overlayText}>
                  {`Overlay ${overlay.page + 1}.${overlay.index + 1}`}
                </Text>
              </PdfPageOverlay>
            ))}
        </PdfView>
      )}
      <Modal visible={isCovered} onRequestClose={() => setCovered(false)}>
        <View style={styles.cover}>
          <Button title="Uncover" onPress={() => setCovered(false)} />
        </View>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1, padding: 12, gap: 8 },
  label: { fontSize: 15, color: colors.text },
  row: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  cells: { flexDirection: 'row', flexWrap: 'wrap', gap: 4 },
  cell: {
    width: 80,
    height: 28,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.card,
    borderWidth: 1,
    borderColor: colors.accent,
  },
  cellText: { fontSize: 13, color: colors.text },
  pdf: { flex: 1, backgroundColor: colors.canvas },
  overlayText: {
    flex: 1,
    backgroundColor: colors.accent,
    color: '#fff',
    fontSize: 16,
  },
  cover: { flex: 1, alignItems: 'center', justifyContent: 'center' },
});
