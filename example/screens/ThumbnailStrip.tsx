import { File } from 'expo-file-system';
import { useEffect, useState, type RefObject } from 'react';
import {
  FlatList,
  Image,
  PixelRatio,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import type { PdfViewRef } from 'react-native-better-pdf';
import { colors } from '../ui';
import { PageImages } from './PageImages';

const WIDTH = 56;
const HEIGHT = 76;
const BORDER = 2;
const GAP = 6;

/**
 * Page images from the viewer on screen (`ref.renderPage`): one open
 * document for all of them, and plain `Image`s, so a tap reaches the
 * Pressable. Give it a new `key` for each loaded document.
 */
export function ThumbnailStrip({
  pdf,
  pageCount,
  currentPage,
  onSelect,
}: {
  pdf: RefObject<PdfViewRef | null>;
  pageCount: number;
  currentPage: number;
  onSelect: (page: number) => void;
}) {
  const [images] = useState(
    () =>
      new PageImages(
        async (page) => {
          const image = await pdf.current?.renderPage(page, {
            // Sharp on the device's screen; the image is contained in the cell.
            width: PixelRatio.getPixelSizeForLayoutSize(WIDTH - 2 * BORDER),
            format: 'jpeg',
          });
          return image?.uri;
        },
        (uri) => {
          // The OS may have cleared the cache already.
          const file = new File(uri);
          if (file.exists) file.delete();
        },
      ),
  );
  useEffect(() => () => images.clear(), [images]);

  return (
    <FlatList
      horizontal
      testID="thumbnails"
      style={styles.strip}
      contentContainerStyle={styles.content}
      showsHorizontalScrollIndicator={false}
      data={Array.from({ length: pageCount }, (_, page) => page)}
      keyExtractor={String}
      getItemLayout={(_, index) => ({
        length: WIDTH + GAP,
        offset: GAP + (WIDTH + GAP) * index,
        index,
      })}
      initialNumToRender={8}
      windowSize={3}
      extraData={currentPage}
      renderItem={({ item: page }) => (
        <Pressable
          testID={`thumb-${page + 1}`}
          accessibilityRole="button"
          accessibilityLabel={`Page ${page + 1}`}
          accessibilityState={{ selected: page === currentPage }}
          onPress={() => onSelect(page)}
          style={[styles.thumb, page === currentPage && styles.current]}
        >
          <Thumbnail images={images} page={page} />
          <View style={styles.badge} pointerEvents="none">
            <Text style={styles.badgeText}>{page + 1}</Text>
          </View>
        </Pressable>
      )}
    />
  );
}

function Thumbnail({ images, page }: { images: PageImages; page: number }) {
  const [uri, setUri] = useState<string>();
  useEffect(() => images.request(page, setUri), [images, page]);
  if (uri === undefined) return null;
  return <Image source={{ uri }} style={styles.image} resizeMode="contain" />;
}

const styles = StyleSheet.create({
  strip: { flexGrow: 0, backgroundColor: colors.card },
  content: { padding: GAP, gap: GAP },
  thumb: {
    width: WIDTH,
    height: HEIGHT,
    borderRadius: 4,
    borderWidth: BORDER,
    borderColor: 'transparent',
    overflow: 'hidden',
    backgroundColor: colors.canvas,
  },
  current: { borderColor: colors.accent },
  image: { flex: 1 },
  badge: {
    position: 'absolute',
    right: 2,
    bottom: 2,
    paddingHorizontal: 3,
    borderRadius: 3,
    backgroundColor: 'rgba(0,0,0,0.6)',
  },
  badgeText: { color: 'white', fontSize: 9, fontVariant: ['tabular-nums'] },
});
