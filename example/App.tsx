import { StatusBar } from 'expo-status-bar';
import { useEffect, useState } from 'react';
import { Linking, ScrollView, StyleSheet } from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { MAX_SCALE, type Library } from './bench/BenchViewer';
import { MultiViewerScreen, parseMultiLink } from './bench/MultiViewerScreen';
import { FIXTURES, type FixtureName } from './documents';
import { launchLink } from './launchArguments';
import {
  AutoScrollScreen,
  parseAutoScrollLink,
} from './screens/AutoScrollScreen';
import { BenchmarkScreen, type BenchRequest } from './screens/BenchmarkScreen';
import { DemoScreen } from './screens/DemoScreen';
import { DocumentsScreen } from './screens/DocumentsScreen';
import { EmbeddedScreen } from './screens/EmbeddedScreen';
import { OfflineScreen } from './screens/OfflineScreen';
import { OverlayReuseScreen } from './screens/OverlayReuseScreen';
import { PagerScreen } from './screens/PagerScreen';
import { ReopenScreen, type ReopenSource } from './screens/ReopenScreen';
import {
  SHOWCASE_FEATURES,
  ShowcaseScreen,
  type ShowcaseFeature,
} from './screens/ShowcaseScreen';
import { ViewerScreen } from './screens/ViewerScreen';
import { Button, colors } from './ui';

type Tab =
  'viewer' | 'embedded' | 'offline' | 'documents' | 'benchmark' | 'demo';

/**
 * `betterpdfexample://bench?library=better&fixture=large&run=3[&scrollSeconds=300][&source=remote][&zoom=0.05]`
 * starts a benchmark run.
 */
function parseBenchLink(url: string | null): BenchRequest | null {
  if (url == null) return null;
  const match = /^[a-z]+:\/\/bench\?(.*)$/.exec(url);
  if (match == null) return null;
  const params = new Map(
    (match[1] ?? '')
      .split('&')
      .map(
        (pair) => pair.split('=').map(decodeURIComponent) as [string, string],
      ),
  );
  const library = params.get('library');
  const fixture = params.get('fixture');
  if (library !== 'better' && library !== 'react-native-pdf') return null;
  if (!FIXTURES.some((name) => name === fixture)) return null;
  const zoom = params.has('zoom') ? Number(params.get('zoom')) : undefined;
  // Beyond the viewers' range the zoom would be clamped and recorded wrong.
  if (zoom !== undefined && !(zoom > 0 && zoom <= MAX_SCALE)) return null;
  return {
    library: library satisfies Library,
    fixture: fixture as FixtureName,
    runId: Number(params.get('run') ?? Date.now()),
    scrollWindowMs: params.has('scrollSeconds')
      ? Number(params.get('scrollSeconds')) * 1000
      : undefined,
    remote: params.get('source') === 'remote',
    zoom,
  };
}

/** `betterpdfexample://showcase?feature=search` plays one scene of ShowcaseScreen. */
function parseShowcaseLink(url: string | null): ShowcaseFeature | null {
  const match =
    url == null ? null : /^[a-z]+:\/\/showcase\?feature=([a-z]+)/.exec(url);
  const feature = match?.[1];
  return SHOWCASE_FEATURES.find((name) => name === feature) ?? null;
}

/**
 * `betterpdfexample://reopen?count=150[&source=bundled|file|remote]` opens a
 * document `count` times in a row.
 */
function parseReopenLink(
  url: string | null,
): { count: number; source: ReopenSource; key: number } | null {
  const match = url == null ? null : /^[a-z]+:\/\/reopen\?(.*)$/.exec(url);
  if (match == null) return null;
  const params = new URLSearchParams(match[1]);
  const count = Number(params.get('count') ?? 150);
  const source = params.get('source') ?? 'bundled';
  if (!Number.isSafeInteger(count) || count <= 0) return null;
  if (source !== 'bundled' && source !== 'file' && source !== 'remote') {
    return null;
  }
  return { count, source, key: Date.now() };
}

/**
 * `betterpdfexample://open?entry=<id>` opens an entry of the Viewer tab's
 * list (DOCUMENTS in documents.ts); the e2e suite starts its tests with it.
 */
function parseOpenLink(url: string | null): string | null {
  const match =
    url == null ? null : /^[a-z]+:\/\/open\?entry=([\w-]+)$/.exec(url);
  return match?.[1] ?? null;
}

export default function App() {
  const [tab, setTab] = useState<Tab>('viewer');
  const [autoRun, setAutoRun] = useState<BenchRequest | null>(null);
  const [showcase, setShowcase] = useState<{
    feature: ShowcaseFeature;
    key: number;
  } | null>(null);
  const [reopen, setReopen] =
    useState<ReturnType<typeof parseReopenLink>>(null);
  const [pager, setPager] = useState(false);
  const [overlayReuse, setOverlayReuse] = useState(false);
  const [autoScroll, setAutoScroll] =
    useState<ReturnType<typeof parseAutoScrollLink>>(null);
  const [multi, setMulti] = useState<ReturnType<typeof parseMultiLink>>(null);
  const [openRequest, setOpenRequest] = useState<string | null>(null);

  useEffect(() => {
    const handle = (url: string | null) => {
      const isPager = url != null && /^[a-z]+:\/\/pager$/.test(url);
      setPager(isPager);
      const isOverlayReuse =
        url != null && /^[a-z]+:\/\/overlay-reuse$/.test(url);
      setOverlayReuse(isOverlayReuse);
      const autoScrollRequest = parseAutoScrollLink(url);
      setAutoScroll(autoScrollRequest);
      const multiRequest = parseMultiLink(url);
      setMulti(multiRequest);
      if (
        isPager ||
        isOverlayReuse ||
        autoScrollRequest != null ||
        multiRequest != null
      ) {
        setReopen(null);
        setShowcase(null);
        return;
      }
      const entry = parseOpenLink(url);
      if (entry != null) {
        setShowcase(null);
        setReopen(null);
        setTab('viewer');
        setOpenRequest(entry);
        return;
      }
      const reopenRequest = parseReopenLink(url);
      if (reopenRequest != null) {
        setShowcase(null);
        setReopen(reopenRequest);
        return;
      }
      setReopen(null);
      const feature = parseShowcaseLink(url);
      if (feature != null) {
        setShowcase({ feature, key: Date.now() });
        return;
      }
      const request = parseBenchLink(url);
      if (request == null) return;
      setShowcase(null);
      setTab('benchmark');
      setAutoRun(request);
    };
    Linking.getInitialURL().then((url) => handle(url ?? launchLink));
    const subscription = Linking.addEventListener('url', (event) =>
      handle(event.url),
    );
    return () => subscription.remove();
  }, []);

  if (reopen != null) {
    return (
      <SafeAreaProvider>
        <SafeAreaView style={styles.fill} edges={['top', 'bottom']}>
          <StatusBar style="dark" />
          <ReopenScreen
            key={reopen.key}
            count={reopen.count}
            source={reopen.source}
          />
        </SafeAreaView>
      </SafeAreaProvider>
    );
  }

  if (pager) {
    return (
      <SafeAreaProvider>
        <SafeAreaView style={styles.fill} edges={['top', 'bottom']}>
          <StatusBar style="dark" />
          <PagerScreen />
        </SafeAreaView>
      </SafeAreaProvider>
    );
  }

  if (overlayReuse) {
    return (
      <SafeAreaProvider>
        <SafeAreaView style={styles.fill} edges={['top', 'bottom']}>
          <StatusBar style="dark" />
          <OverlayReuseScreen />
        </SafeAreaView>
      </SafeAreaProvider>
    );
  }

  if (multi != null) {
    return (
      <SafeAreaProvider>
        <SafeAreaView style={styles.fill} edges={['top', 'bottom']}>
          <StatusBar style="dark" />
          <MultiViewerScreen key={multi.runId} request={multi} />
        </SafeAreaView>
      </SafeAreaProvider>
    );
  }

  if (autoScroll != null) {
    return (
      <SafeAreaProvider>
        <SafeAreaView style={styles.fill} edges={['top', 'bottom']}>
          <StatusBar style="dark" />
          <AutoScrollScreen key={autoScroll.id} {...autoScroll} />
        </SafeAreaView>
      </SafeAreaProvider>
    );
  }

  if (showcase != null) {
    return (
      <SafeAreaProvider>
        <ShowcaseScreen
          key={showcase.key}
          feature={showcase.feature}
          onClose={() => setShowcase(null)}
        />
      </SafeAreaProvider>
    );
  }

  return (
    <SafeAreaProvider>
      <SafeAreaView style={styles.fill} edges={['top', 'bottom']}>
        <StatusBar style="dark" />
        {/* Scrolls on a screen too narrow for the six of them. */}
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          // As in a plain row: a tap switches tabs with the keyboard open too.
          keyboardShouldPersistTaps="handled"
          style={styles.tabBar}
          contentContainerStyle={styles.tabs}
        >
          <Button
            compact
            title="Viewer"
            selected={tab === 'viewer'}
            onPress={() => setTab('viewer')}
          />
          <Button
            compact
            title="Embedded"
            selected={tab === 'embedded'}
            onPress={() => setTab('embedded')}
          />
          <Button
            compact
            title="Offline"
            selected={tab === 'offline'}
            onPress={() => setTab('offline')}
          />
          <Button
            compact
            title="Docs"
            selected={tab === 'documents'}
            onPress={() => setTab('documents')}
          />
          <Button
            compact
            title="Bench"
            selected={tab === 'benchmark'}
            onPress={() => setTab('benchmark')}
          />
          <Button
            compact
            title="Demo"
            selected={tab === 'demo'}
            onPress={() => setTab('demo')}
          />
        </ScrollView>
        {tab === 'viewer' && (
          <ViewerScreen
            openRequest={openRequest}
            onOpenRequestHandled={() => setOpenRequest(null)}
          />
        )}
        {tab === 'embedded' && <EmbeddedScreen />}
        {tab === 'offline' && <OfflineScreen />}
        {tab === 'documents' && <DocumentsScreen />}
        {tab === 'benchmark' && <BenchmarkScreen autoRun={autoRun} />}
        {tab === 'demo' && (
          <DemoScreen
            onOpen={(feature) => setShowcase({ feature, key: Date.now() })}
          />
        )}
      </SafeAreaView>
    </SafeAreaProvider>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1, backgroundColor: colors.card },
  tabBar: { flexGrow: 0 },
  tabs: {
    flexGrow: 1,
    justifyContent: 'center',
    gap: 2,
    paddingVertical: 8,
    paddingHorizontal: 4,
  },
});
