import { File } from 'expo-file-system';
import { StatusBar } from 'expo-status-bar';
import { useEffect, useRef, useState, type RefObject } from 'react';
import {
  BackHandler,
  Image,
  PixelRatio,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import {
  PdfPageOverlay,
  PdfView,
  type PdfFormField,
  type PdfFormFieldValue,
  type PdfSearchChangeEvent,
  type PdfSource,
  type PdfViewRef,
} from 'react-native-better-pdf';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { report } from '../launchArguments';
import { PageImages } from './PageImages';

export type ShowcaseFeature =
  'reader' | 'search' | 'forms' | 'overlays' | 'dark' | 'print';

export const SHOWCASE_FEATURES: readonly ShowcaseFeature[] = [
  'reader',
  'search',
  'forms',
  'overlays',
  'dark',
  'print',
];

/* eslint-disable @typescript-eslint/no-require-imports -- Metro assets */
const AGREEMENT = require('../assets/agreement.pdf') as number;
const KICKOFF_FORM = require('../assets/kickoff-form.pdf') as number;
/* eslint-enable @typescript-eslint/no-require-imports */

export type ShowcaseDocument = 'agreement' | 'form';

export const SHOWCASE_DOCUMENTS: Record<
  ShowcaseDocument,
  { source: PdfSource; title: string; file: string }
> = {
  agreement: {
    source: AGREEMENT,
    title: 'Software Development Agreement',
    file: 'agreement.pdf',
  },
  form: {
    source: KICKOFF_FORM,
    title: 'Project kickoff',
    file: 'kickoff-form.pdf',
  },
};

const SIGNATURE_PAGE = 4;
const QUERY = 'payment';

export const SHOWCASE_SCENES: Record<
  ShowcaseFeature,
  {
    title: string;
    summary: string;
    /** What the scene runs, shown under the pages while it plays. */
    code: string | null;
    document: ShowcaseDocument;
    /** The page the scene opens on. */
    page: number;
  }
> = {
  reader: {
    title: 'Reader',
    summary: 'Scroll, zoom, search and turn the pages dark yourself.',
    code: null,
    document: 'agreement',
    page: 0,
  },
  search: {
    title: 'Search',
    summary: 'Finds every match and steps through them.',
    code: `ref.search('${QUERY}')`,
    document: 'agreement',
    page: 0,
  },
  forms: {
    title: 'Forms',
    summary: 'Fills text fields, checkboxes, a radio group and a dropdown.',
    code: 'ref.setFormFieldValues({ … })',
    document: 'form',
    page: 0,
  },
  overlays: {
    title: 'Page overlays',
    summary: 'React views that scroll and zoom with the page.',
    code: `<PdfPageOverlay page={${SIGNATURE_PAGE}} x={96} y={362}>`,
    document: 'agreement',
    page: SIGNATURE_PAGE,
  },
  dark: {
    title: 'Dark pages',
    summary: 'Inverts lightness and keeps hues: white paper turns black.',
    code: 'colorScheme="dark"',
    document: 'agreement',
    page: 0,
  },
  print: {
    title: 'Print',
    summary: 'Opens the system print sheet.',
    code: 'ref.print()',
    document: 'agreement',
    page: 0,
  },
};

/** GMI Software's palette; the test screens keep the colours in `ui.tsx`. */
export const brand = {
  blue: '#0F52FF',
  ink: '#0A0E14',
  muted: '#4A5160',
  line: '#DADDE3',
  light: '#EEF0F2',
  white: '#FFFFFF',
};

const LIGHT = {
  bar: brand.white,
  canvas: brand.light,
  text: brand.ink,
  muted: brand.muted,
  line: brand.line,
  field: brand.light,
  raised: brand.white,
  caption: 'rgba(10, 14, 20, 0.92)',
  captionText: brand.white,
};
const DARK: typeof LIGHT = {
  bar: brand.ink,
  // Lighter than a dark page, which is black.
  canvas: '#1B212B',
  text: brand.white,
  muted: '#9AA3B2',
  line: '#2A3342',
  field: '#161C26',
  raised: '#2A3342',
  caption: 'rgba(255, 255, 255, 0.94)',
  captionText: brand.ink,
};
type Theme = typeof LIGHT;

const sleep = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

const CLOSED = new Error('The showcase was closed');

function isFilled(field: PdfFormField): boolean {
  switch (field.type) {
    case 'text':
      return field.value !== '';
    case 'checkbox':
      return field.isChecked;
    case 'radio':
    case 'combo-box':
      return field.value != null && field.value !== '';
    case 'list-box':
      return field.values.length > 0;
    default:
      return false;
  }
}

/**
 * A reader around one document that plays `feature` through the library's
 * public API once the document has loaded, for screen recordings
 * (`betterpdfexample://showcase?feature=search`). `reader` plays nothing.
 */
export function ShowcaseScreen({
  feature,
  onClose,
}: {
  feature: ShowcaseFeature;
  onClose: () => void;
}) {
  const scene = SHOWCASE_SCENES[feature];
  const document = SHOWCASE_DOCUMENTS[scene.document];
  const insets = useSafeAreaInsets();
  const pdf = useRef<PdfViewRef>(null);
  const [isDark, setDark] = useState(false);
  const [page, setPage] = useState(scene.page);
  const [pageCount, setPageCount] = useState(0);
  const [query, setQuery] = useState('');
  const [search, setSearch] = useState<PdfSearchChangeEvent | null>(null);
  const [form, setForm] = useState<{ filled: number; total: number }>();
  const theme = isDark ? DARK : LIGHT;

  const isOpen = useRef(true);
  const hasPlayed = useRef(false);
  useEffect(() => {
    isOpen.current = true;
    return () => {
      isOpen.current = false;
    };
  }, []);

  useEffect(() => {
    // Android's back closes the reader, not the app.
    const subscription = BackHandler.addEventListener(
      'hardwareBackPress',
      () => {
        onClose();
        return true;
      },
    );
    return () => subscription.remove();
  }, [onClose]);

  const countFields = async () => {
    const fields = ((await pdf.current?.getFormFields()) ?? []).filter(
      (field) => field.type !== 'push-button' && field.type !== 'signature',
    );
    if (!isOpen.current) return;
    setForm({ filled: fields.filter(isFilled).length, total: fields.length });
  };

  const play = async () => {
    const view = () => pdf.current;
    const pause = async (ms: number) => {
      await sleep(ms);
      if (!isOpen.current) throw CLOSED;
    };
    // Types a value into a form field one character at a time.
    const type = async (name: string, value: string) => {
      for (let length = 1; length <= value.length; length++) {
        await view()?.setFormFieldValues({ [name]: value.slice(0, length) });
        await pause(28);
      }
      await countFields();
    };
    if (feature === 'forms') await countFields();
    await pause(900);
    switch (feature) {
      case 'reader':
        break;
      case 'search':
        for (let length = 1; length <= QUERY.length; length++) {
          setQuery(QUERY.slice(0, length));
          await pause(70);
        }
        view()?.search(QUERY);
        for (let step = 0; step < 6; step++) {
          await pause(650);
          view()?.searchNext();
        }
        break;
      case 'forms': {
        await type('name', 'Anna Kowalska');
        await type('company', 'Acme Inc.');
        await type('email', 'anna@acme.com');
        // The radio's options are whatever the document names them; pick the second (Pro).
        const fields = (await view()?.getFormFields()) ?? [];
        const plan = fields.find((field) => field.name === 'plan');
        const steps: Record<string, PdfFormFieldValue>[] = [
          { ios: true },
          { android: true },
          ...(plan?.type === 'radio' && plan.options[1] != null
            ? [{ plan: plan.options[1] }]
            : []),
          { country: 'Germany' },
        ];
        for (const values of steps) {
          await view()?.setFormFieldValues(values);
          await countFields();
          await pause(220);
        }
        await type('launch', '1 March 2027');
        await view()?.setFormFieldValues({ nda: true });
        await countFields();
        await type('notes', 'Search and offline reading first.');
        const name = (await view()?.getFormFields())?.find(
          (field) => field.name === 'name',
        );
        report(`name: ${name?.type === 'text' ? name.value : ''}`);
        break;
      }
      case 'overlays':
        view()?.zoomTo(1.6);
        await pause(1500);
        view()?.zoomTo(1);
        await pause(1100);
        view()?.goToPage(0);
        break;
      case 'print':
        await view()?.print({ jobName: document.title });
        break;
      case 'dark':
        for (let step = 0; step < 3; step++) {
          setDark((dark) => !dark);
          await pause(1300);
        }
        break;
    }
  };

  const runSearch = (text: string) => {
    setQuery(text);
    if (text.trim() === '') pdf.current?.clearSearch();
    else pdf.current?.search(text);
  };

  const hasStrip = pageCount > 1;
  const pages = pageCount === 1 ? '1 page' : `${pageCount} pages`;

  return (
    <View style={[styles.fill, { backgroundColor: theme.canvas }]}>
      <StatusBar style={isDark ? 'light' : 'dark'} />
      <View
        style={[
          styles.bar,
          {
            paddingTop: insets.top + 6,
            backgroundColor: theme.bar,
            borderBottomColor: theme.line,
          },
        ]}
      >
        <View style={styles.titleRow}>
          <Pressable
            testID="showcase-close"
            accessibilityRole="button"
            accessibilityLabel="Close"
            hitSlop={8}
            onPress={onClose}
            style={({ pressed }) => [
              styles.round,
              { backgroundColor: theme.field },
              pressed && styles.pressed,
            ]}
          >
            <CloseIcon color={theme.text} />
          </Pressable>
          <View style={styles.titles}>
            <Text
              numberOfLines={1}
              style={[styles.title, { color: theme.text }]}
            >
              {document.title}
            </Text>
            <Text
              numberOfLines={1}
              style={[styles.subtitle, { color: theme.muted }]}
            >
              {pageCount > 0 ? `${document.file} · ${pages}` : document.file}
            </Text>
          </View>
          {pageCount > 0 && (
            <View style={[styles.pill, { backgroundColor: theme.field }]}>
              <Text
                testID="showcase-page"
                style={[styles.pillText, { color: theme.text }]}
              >
                {page + 1} / {pageCount}
              </Text>
            </View>
          )}
        </View>
        {(feature === 'search' || feature === 'reader') && (
          <View style={styles.tools}>
            <SearchField
              theme={theme}
              query={query}
              search={search}
              onChange={runSearch}
              onPrevious={() => pdf.current?.searchPrevious()}
              onNext={() => pdf.current?.searchNext()}
            />
            {feature === 'reader' && (
              <Pressable
                testID="showcase-dark"
                accessibilityRole="switch"
                accessibilityLabel="Dark pages"
                accessibilityState={{ checked: isDark }}
                onPress={() => setDark((dark) => !dark)}
                style={({ pressed }) => [
                  styles.round,
                  { backgroundColor: theme.field },
                  pressed && styles.pressed,
                ]}
              >
                <ContrastIcon color={theme.text} />
              </Pressable>
            )}
          </View>
        )}
        {feature === 'dark' && (
          <View style={styles.tools}>
            <Segments
              theme={theme}
              options={['Light', 'Dark']}
              selected={isDark ? 1 : 0}
              onSelect={(index) => setDark(index === 1)}
            />
          </View>
        )}
        {feature === 'forms' && form !== undefined && (
          <View style={styles.tools}>
            <View style={[styles.track, { backgroundColor: theme.field }]}>
              <View
                style={[
                  styles.trackFill,
                  { flex: form.filled },
                  form.filled === 0 && styles.hidden,
                ]}
              />
              <View style={{ flex: form.total - form.filled }} />
            </View>
            <Text
              testID="showcase-fields"
              style={[styles.count, { color: theme.muted }]}
            >
              {form.filled} of {form.total} fields filled
            </Text>
          </View>
        )}
        {feature === 'overlays' && (
          <View style={styles.tools}>
            <View style={styles.dot} />
            <Text style={[styles.note, { color: theme.muted }]}>
              4 React views placed on the pages in PDF points
            </Text>
          </View>
        )}
      </View>
      <View style={styles.fill}>
        <PdfView
          ref={pdf}
          source={document.source}
          style={[styles.fill, { backgroundColor: theme.canvas }]}
          initialPage={scene.page}
          colorScheme={isDark ? 'dark' : 'light'}
          onLoad={(event) => {
            setPageCount(event.pageCount);
            if (hasPlayed.current) return;
            hasPlayed.current = true;
            void play().catch((error: unknown) => {
              if (error !== CLOSED) throw error;
            });
          }}
          onPageChange={(event) => setPage(event.page)}
          onSearchChange={setSearch}
          onFormChange={() => void countFields()}
        >
          {feature === 'overlays' && <SignatureOverlays />}
        </PdfView>
        {scene.code != null && (
          <View
            pointerEvents="none"
            style={[
              styles.caption,
              {
                bottom: 12 + (hasStrip ? 0 : insets.bottom),
                backgroundColor: theme.caption,
              },
            ]}
          >
            <Text style={[styles.captionText, { color: theme.captionText }]}>
              {scene.code}
            </Text>
          </View>
        )}
      </View>
      {hasStrip && (
        <PageStrip
          pdf={pdf}
          pageCount={pageCount}
          page={page}
          theme={theme}
          inset={insets.bottom}
          onSelect={(index) => pdf.current?.goToPage(index)}
        />
      )}
    </View>
  );
}

function SearchField({
  theme,
  query,
  search,
  onChange,
  onPrevious,
  onNext,
}: {
  theme: Theme;
  query: string;
  search: PdfSearchChangeEvent | null;
  onChange: (text: string) => void;
  onPrevious: () => void;
  onNext: () => void;
}) {
  const hasMatches = query !== '' && search != null && search.matchCount > 0;
  let status = '';
  if (query !== '' && search != null && search.query !== '') {
    if (!search.isSupported) status = 'Not on this Android';
    else if (search.matchCount > 0) {
      status = `${(search.currentMatch ?? 0) + 1} of ${search.matchCount}`;
    } else if (search.isComplete) status = 'No matches';
  }
  return (
    <>
      <View style={[styles.field, { backgroundColor: theme.field }]}>
        <SearchIcon color={theme.muted} />
        <TextInput
          testID="showcase-query"
          value={query}
          onChangeText={onChange}
          placeholder="Search the document"
          placeholderTextColor={theme.muted}
          autoCapitalize="none"
          autoCorrect={false}
          returnKeyType="search"
          style={[styles.input, { color: theme.text }]}
        />
        {status !== '' && (
          <Text
            testID="showcase-matches"
            style={[styles.count, { color: theme.muted }]}
          >
            {status}
          </Text>
        )}
      </View>
      <Step
        theme={theme}
        label="Previous match"
        direction="up"
        disabled={!hasMatches}
        onPress={onPrevious}
      />
      <Step
        theme={theme}
        label="Next match"
        direction="down"
        disabled={!hasMatches}
        onPress={onNext}
      />
    </>
  );
}

function Step({
  theme,
  label,
  direction,
  disabled,
  onPress,
}: {
  theme: Theme;
  label: string;
  direction: 'up' | 'down';
  disabled: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [
        styles.round,
        { backgroundColor: theme.field },
        (pressed || disabled) && styles.pressed,
      ]}
    >
      <View
        style={[
          styles.chevron,
          { borderColor: theme.text },
          direction === 'up' ? styles.chevronUp : styles.chevronDown,
        ]}
      />
    </Pressable>
  );
}

function Segments({
  theme,
  options,
  selected,
  onSelect,
}: {
  theme: Theme;
  options: readonly string[];
  selected: number;
  onSelect: (index: number) => void;
}) {
  return (
    <View style={[styles.segments, { backgroundColor: theme.field }]}>
      {options.map((option, index) => (
        <Pressable
          key={option}
          accessibilityRole="button"
          accessibilityState={{ selected: index === selected }}
          onPress={() => onSelect(index)}
          style={[
            styles.segment,
            index === selected && { backgroundColor: theme.raised },
          ]}
        >
          <Text
            style={[
              styles.segmentText,
              { color: index === selected ? theme.text : theme.muted },
            ]}
          >
            {option}
          </Text>
        </Pressable>
      ))}
    </View>
  );
}

const THUMB_WIDTH = 42;
// A5, the agreement's page.
const THUMB_HEIGHT = 59;

/** Page images from the viewer on screen (`ref.renderPage`). */
function PageStrip({
  pdf,
  pageCount,
  page,
  theme,
  inset,
  onSelect,
}: {
  pdf: RefObject<PdfViewRef | null>;
  pageCount: number;
  page: number;
  theme: Theme;
  inset: number;
  onSelect: (page: number) => void;
}) {
  const [images] = useState(
    () =>
      new PageImages(
        async (index) => {
          const image = await pdf.current?.renderPage(index, {
            width: PixelRatio.getPixelSizeForLayoutSize(THUMB_WIDTH),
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
    <View
      style={[
        styles.strip,
        {
          paddingBottom: inset,
          backgroundColor: theme.bar,
          borderTopColor: theme.line,
        },
      ]}
    >
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={styles.stripContent}
      >
        {Array.from({ length: pageCount }, (_, index) => (
          <Pressable
            key={index}
            accessibilityRole="button"
            accessibilityLabel={`Page ${index + 1}`}
            accessibilityState={{ selected: index === page }}
            onPress={() => onSelect(index)}
            style={[
              styles.thumb,
              { borderColor: index === page ? brand.blue : 'transparent' },
            ]}
          >
            <View style={[styles.thumbPage, { borderColor: theme.line }]}>
              <Thumbnail images={images} page={index} />
            </View>
          </Pressable>
        ))}
      </ScrollView>
    </View>
  );
}

function Thumbnail({ images, page }: { images: PageImages; page: number }) {
  const [uri, setUri] = useState<string>();
  useEffect(() => images.request(page, setUri), [images, page]);
  if (uri === undefined) return null;
  return <Image source={{ uri }} style={styles.fill} resizeMode="cover" />;
}

function CloseIcon({ color }: { color: string }) {
  return (
    <View style={styles.icon}>
      <View
        style={[styles.stroke, styles.strokeDown, { backgroundColor: color }]}
      />
      <View
        style={[styles.stroke, styles.strokeUp, { backgroundColor: color }]}
      />
    </View>
  );
}

function SearchIcon({ color }: { color: string }) {
  return (
    <View style={styles.icon}>
      <View style={[styles.lens, { borderColor: color }]} />
      <View style={[styles.handle, { backgroundColor: color }]} />
    </View>
  );
}

function ContrastIcon({ color }: { color: string }) {
  return (
    <View style={[styles.contrast, { borderColor: color }]}>
      <View style={[styles.contrastHalf, { backgroundColor: color }]} />
    </View>
  );
}

/** React views placed on the agreement's pages (PDF points, A5 page). */
function SignatureOverlays() {
  return (
    <>
      <PdfPageOverlay page={0} x={300} y={64} width={80} height={22}>
        <View style={styles.badge}>
          <Text style={styles.badgeText}>Reviewed</Text>
        </View>
      </PdfPageOverlay>
      <PdfPageOverlay
        page={SIGNATURE_PAGE}
        x={186}
        y={286}
        width={150}
        height={42}
      >
        <View style={styles.comment}>
          <View style={styles.avatar}>
            <Text style={styles.avatarText}>A</Text>
          </View>
          <View style={styles.commentBody}>
            <Text style={styles.commentName}>Anna, Acme</Text>
            <Text style={styles.commentText}>Approved by legal</Text>
          </View>
        </View>
      </PdfPageOverlay>
      <PdfPageOverlay
        page={SIGNATURE_PAGE}
        x={96}
        y={362}
        width={118}
        height={30}
      >
        <View style={styles.flag}>
          <Text style={styles.flagText}>Sign here</Text>
          <View style={styles.flagTip} />
        </View>
      </PdfPageOverlay>
      <PdfPageOverlay
        page={SIGNATURE_PAGE}
        x={244}
        y={424}
        width={86}
        height={32}
      >
        <View style={styles.initials}>
          <Text style={styles.initialsText}>Initials</Text>
        </View>
      </PdfPageOverlay>
    </>
  );
}

const STROKE = 1.75;
const MONO = Platform.select({ ios: 'Menlo', default: 'monospace' });

const styles = StyleSheet.create({
  fill: { flex: 1 },
  hidden: { display: 'none' },
  pressed: { opacity: 0.4 },
  bar: {
    paddingHorizontal: 12,
    paddingBottom: 10,
    gap: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  titleRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  titles: { flex: 1 },
  title: { fontSize: 15, fontWeight: '600', letterSpacing: -0.2 },
  subtitle: { fontSize: 12, marginTop: 1 },
  round: {
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: 'center',
    justifyContent: 'center',
  },
  pill: { paddingHorizontal: 10, paddingVertical: 6, borderRadius: 14 },
  pillText: {
    fontSize: 12,
    fontWeight: '600',
    fontVariant: ['tabular-nums'],
  },
  tools: { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 36 },
  field: {
    flex: 1,
    height: 36,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 12,
    borderRadius: 18,
  },
  input: { flex: 1, height: 36, padding: 0, fontSize: 15 },
  count: { fontSize: 12, fontVariant: ['tabular-nums'] },
  note: { flex: 1, fontSize: 13 },
  dot: { width: 8, height: 8, borderRadius: 4, backgroundColor: brand.blue },
  track: {
    flex: 1,
    height: 6,
    flexDirection: 'row',
    borderRadius: 3,
    overflow: 'hidden',
  },
  trackFill: { backgroundColor: brand.blue, borderRadius: 3 },
  segments: { flex: 1, flexDirection: 'row', padding: 3, borderRadius: 18 },
  segment: {
    flex: 1,
    height: 30,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 15,
  },
  segmentText: { fontSize: 13, fontWeight: '600' },
  caption: {
    position: 'absolute',
    alignSelf: 'center',
    maxWidth: '92%',
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 10,
  },
  captionText: { fontFamily: MONO, fontSize: 12 },
  strip: { borderTopWidth: StyleSheet.hairlineWidth },
  stripContent: {
    flexGrow: 1,
    justifyContent: 'center',
    gap: 4,
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  thumb: { padding: 2, borderWidth: 2, borderRadius: 7 },
  thumbPage: {
    width: THUMB_WIDTH,
    height: THUMB_HEIGHT,
    borderRadius: 3,
    borderWidth: StyleSheet.hairlineWidth,
    overflow: 'hidden',
    backgroundColor: brand.white,
  },
  icon: { width: 16, height: 16 },
  stroke: {
    position: 'absolute',
    left: 0,
    top: (16 - STROKE) / 2,
    width: 16,
    height: STROKE,
    borderRadius: STROKE / 2,
  },
  strokeDown: { transform: [{ rotate: '45deg' }] },
  strokeUp: { transform: [{ rotate: '-45deg' }] },
  lens: {
    position: 'absolute',
    left: 1,
    top: 1,
    width: 11,
    height: 11,
    borderRadius: 5.5,
    borderWidth: STROKE,
  },
  handle: {
    position: 'absolute',
    left: 9.5,
    top: 11.5,
    width: 6,
    height: STROKE,
    borderRadius: STROKE / 2,
    transform: [{ rotate: '45deg' }],
  },
  chevron: {
    width: 9,
    height: 9,
    borderLeftWidth: STROKE,
    borderTopWidth: STROKE,
  },
  chevronUp: { marginTop: 4, transform: [{ rotate: '45deg' }] },
  chevronDown: { marginBottom: 4, transform: [{ rotate: '225deg' }] },
  contrast: {
    width: 16,
    height: 16,
    borderRadius: 8,
    borderWidth: STROKE,
    overflow: 'hidden',
  },
  contrastHalf: { width: 8 - STROKE, height: 16 },
  badge: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 11,
    backgroundColor: '#12B76A',
  },
  badgeText: { color: brand.white, fontWeight: '700', fontSize: 10 },
  comment: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 8,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: '#E3E6EB',
    backgroundColor: brand.white,
  },
  avatar: {
    width: 26,
    height: 26,
    borderRadius: 13,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: brand.blue,
  },
  avatarText: { color: brand.white, fontWeight: '700', fontSize: 13 },
  commentBody: { marginLeft: 8 },
  commentName: { color: '#6B7280', fontSize: 9, fontWeight: '600' },
  commentText: { color: '#1B1F27', fontSize: 12, fontWeight: '600' },
  flag: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 15,
    backgroundColor: brand.blue,
  },
  flagText: { color: brand.white, fontWeight: '700', fontSize: 13 },
  flagTip: {
    position: 'absolute',
    left: 18,
    bottom: -6,
    width: 12,
    height: 12,
    backgroundColor: brand.blue,
    transform: [{ rotate: '45deg' }],
  },
  initials: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 6,
    borderWidth: 1.5,
    borderStyle: 'dashed',
    borderColor: brand.blue,
    backgroundColor: 'rgba(15, 82, 255, 0.08)',
  },
  initialsText: { color: brand.blue, fontWeight: '700', fontSize: 11 },
});
