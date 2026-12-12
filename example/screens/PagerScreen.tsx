import { useRef, useState } from 'react';
import {
  ScrollView,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from 'react-native';
import { PdfView, type PdfViewRef } from 'react-native-better-pdf';
import { Button, colors } from '../ui';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const sample = require('../assets/sample.pdf');

function Page({
  label,
  width,
  horizontal = false,
  enablePaging = false,
}: {
  label: string;
  width: number;
  horizontal?: boolean;
  enablePaging?: boolean;
}) {
  const ref = useRef<PdfViewRef>(null);
  const [page, setPage] = useState(0);
  const [count, setCount] = useState(0);
  return (
    <View style={[styles.page, { width }]}>
      <View style={styles.row}>
        <Text testID={`pager-label-${label}`} style={styles.label}>
          {`${label} ${page + 1}/${count}`}
        </Text>
        <Button
          title="Last"
          onPress={() => ref.current?.goToPage(count - 1, { animated: false })}
        />
      </View>
      <PdfView
        ref={ref}
        source={sample}
        horizontal={horizontal}
        enablePaging={enablePaging}
        onLoad={(event) => setCount(event.pageCount)}
        onPageChange={(event) => setPage(event.page)}
        style={styles.pdf}
      />
    </View>
  );
}

/**
 * Viewers as pages of a horizontal paging ScrollView: a drag the document
 * can't scroll (across a fit-width page, past its last page) turns the
 * parent's page. `betterpdfexample://pager`.
 */
export function PagerScreen() {
  const { width } = useWindowDimensions();
  const [index, setIndex] = useState(0);
  return (
    <View style={styles.fill}>
      <Text testID="pager-index" style={styles.index}>
        {`Parent page ${index + 1} / 4`}
      </Text>
      <ScrollView
        horizontal
        pagingEnabled
        onScroll={(event) =>
          setIndex(Math.round(event.nativeEvent.contentOffset.x / width))
        }
        scrollEventThrottle={16}
        style={styles.fill}
      >
        <Page label="vertical" width={width} />
        <Page label="horizontal" width={width} horizontal />
        <Page label="paged" width={width} enablePaging />
        <View style={[styles.page, styles.end, { width }]}>
          <Text style={styles.label}>End page</Text>
        </View>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  index: { fontSize: 16, fontWeight: '700', padding: 8, color: colors.text },
  page: { padding: 12, gap: 8 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  label: { fontSize: 15, color: colors.text },
  pdf: { flex: 1, backgroundColor: colors.canvas },
  end: { alignItems: 'center', justifyContent: 'center' },
});
