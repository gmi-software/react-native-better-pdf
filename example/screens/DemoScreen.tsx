import { File } from 'expo-file-system';
import { useEffect, useState } from 'react';
import {
  Image,
  PixelRatio,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { usePdfDocument, type PdfDocument } from 'react-native-better-pdf';
import {
  brand,
  SHOWCASE_DOCUMENTS,
  SHOWCASE_FEATURES,
  SHOWCASE_SCENES,
  type ShowcaseFeature,
} from './ShowcaseScreen';

const AGREEMENT = SHOWCASE_DOCUMENTS.agreement;
const COVER_PAGES = [0, 1, 4] as const;
/** Layout width a cover is rendered for; it is drawn narrower. */
const COVER_WIDTH = 120;

const remove = (uri: string) => {
  // The OS may have cleared the cache already.
  const file = new File(uri);
  if (file.exists) file.delete();
};

/** Images of COVER_PAGES (`PdfDocument.renderPage`), deleted on unmount. */
function useCovers(document: PdfDocument | undefined) {
  const [covers, setCovers] = useState<Record<number, string>>({});
  useEffect(() => {
    if (document === undefined) return;
    let isCurrent = true;
    const files: string[] = [];
    void (async () => {
      for (const page of COVER_PAGES) {
        // A page that fails, or a document closed meanwhile, leaves a blank cover.
        const image = await document
          .renderPage(page, {
            width: PixelRatio.getPixelSizeForLayoutSize(COVER_WIDTH),
            format: 'jpeg',
          })
          .catch(() => null);
        if (image == null) continue;
        if (!isCurrent) {
          remove(image.uri);
          return;
        }
        files.push(image.uri);
        setCovers((current) => ({ ...current, [page]: image.uri }));
      }
    })();
    return () => {
      isCurrent = false;
      files.forEach(remove);
    };
  }, [document]);
  return covers;
}

/** The scenes of ShowcaseScreen, to open by hand. */
export function DemoScreen({
  onOpen,
}: {
  onOpen: (feature: ShowcaseFeature) => void;
}) {
  const { document } = usePdfDocument(AGREEMENT.source);
  const covers = useCovers(document);
  const scenes = SHOWCASE_FEATURES.filter((feature) => feature !== 'reader');

  return (
    <ScrollView
      testID="demo"
      style={styles.screen}
      contentContainerStyle={styles.content}
    >
      <Pressable
        testID="demo-reader"
        accessibilityRole="button"
        accessibilityLabel="Open the reader"
        onPress={() => onOpen('reader')}
        style={({ pressed }) => [styles.hero, pressed && styles.heroPressed]}
      >
        <Text style={styles.eyebrow}>
          {document === undefined
            ? AGREEMENT.file
            : `${AGREEMENT.file} · ${document.pageCount} pages`}
        </Text>
        <Text style={styles.heroTitle}>Open the reader</Text>
        <Text style={styles.heroSummary}>{SHOWCASE_SCENES.reader.summary}</Text>
        <View style={styles.covers}>
          {COVER_PAGES.map((page, index) => (
            <View
              key={page}
              style={[styles.cover, index === 1 && styles.coverLifted]}
            >
              {covers[page] !== undefined && (
                <Image
                  source={{ uri: covers[page] }}
                  style={styles.fill}
                  resizeMode="cover"
                />
              )}
            </View>
          ))}
        </View>
      </Pressable>

      <Text style={styles.heading}>Scenes</Text>
      <Text style={styles.lead}>
        Each one opens a bundled document and plays a feature through the same
        calls your app would make.
      </Text>
      <View style={styles.list}>
        {scenes.map((feature, index) => {
          const scene = SHOWCASE_SCENES[feature];
          return (
            <Pressable
              key={feature}
              testID={`demo-${feature}`}
              accessibilityRole="button"
              accessibilityLabel={scene.title}
              onPress={() => onOpen(feature)}
              style={({ pressed }) => [
                styles.row,
                index > 0 && styles.rowLine,
                pressed && styles.rowPressed,
              ]}
            >
              <View style={styles.rowText}>
                <Text style={styles.rowTitle}>{scene.title}</Text>
                <Text style={styles.rowSummary}>{scene.summary}</Text>
                {scene.code != null && (
                  <Text numberOfLines={1} style={styles.code}>
                    {scene.code}
                  </Text>
                )}
              </View>
              <View style={styles.chevron} />
            </Pressable>
          );
        })}
      </View>
      <Text style={styles.footer}>
        react-native-better-pdf, built by GMI Software
      </Text>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  screen: { flex: 1, backgroundColor: brand.light },
  content: { padding: 16, paddingBottom: 32 },
  hero: {
    paddingTop: 20,
    paddingHorizontal: 20,
    borderRadius: 20,
    overflow: 'hidden',
    backgroundColor: brand.blue,
  },
  heroPressed: { opacity: 0.85 },
  eyebrow: {
    color: 'rgba(255, 255, 255, 0.72)',
    fontSize: 12,
    fontWeight: '600',
  },
  heroTitle: {
    marginTop: 6,
    color: brand.white,
    fontSize: 26,
    fontWeight: '700',
    letterSpacing: -0.6,
  },
  heroSummary: {
    marginTop: 4,
    color: 'rgba(255, 255, 255, 0.86)',
    fontSize: 14,
    lineHeight: 20,
  },
  // The pages run off the panel's bottom edge.
  covers: {
    height: 124,
    marginTop: 28,
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 12,
  },
  cover: {
    flex: 1,
    // A5, the agreement's page.
    aspectRatio: 148 / 210,
    marginTop: 12,
    borderRadius: 4,
    overflow: 'hidden',
    backgroundColor: brand.white,
  },
  coverLifted: { marginTop: 0 },
  heading: {
    marginTop: 28,
    color: brand.ink,
    fontSize: 20,
    fontWeight: '700',
    letterSpacing: -0.4,
  },
  lead: { marginTop: 4, color: brand.muted, fontSize: 14, lineHeight: 20 },
  list: {
    marginTop: 14,
    borderRadius: 16,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: brand.line,
    overflow: 'hidden',
    backgroundColor: brand.white,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 16,
    paddingVertical: 14,
  },
  rowLine: {
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: brand.line,
  },
  rowPressed: { backgroundColor: brand.light },
  rowText: { flex: 1, gap: 3 },
  rowTitle: { color: brand.ink, fontSize: 16, fontWeight: '600' },
  rowSummary: { color: brand.muted, fontSize: 13, lineHeight: 18 },
  code: {
    marginTop: 3,
    color: brand.blue,
    fontFamily: Platform.select({ ios: 'Menlo', default: 'monospace' }),
    fontSize: 12,
  },
  chevron: {
    width: 8,
    height: 8,
    borderTopWidth: 1.75,
    borderRightWidth: 1.75,
    borderColor: '#9AA3B2',
    transform: [{ rotate: '45deg' }],
  },
  footer: {
    marginTop: 24,
    color: brand.muted,
    fontSize: 12,
    textAlign: 'center',
  },
});
