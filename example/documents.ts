import { Directory, File, Paths } from 'expo-file-system';
import { Platform, Settings } from 'react-native';
import type {
  PdfBase64Source,
  PdfSource,
  PdfViewRef,
} from 'react-native-better-pdf';

/**
 * Port 8090, or on iOS the `-BetterPdfFixturePort <port>` launch argument, so
 * an e2e run can use its own server while another one holds 8090. Android
 * maps the port instead: `adb reverse tcp:8090 tcp:<port>`.
 */
const FIXTURE_PORT: string =
  (Platform.OS === 'ios' && Settings.get('BetterPdfFixturePort')) || '8090';
/** Served by `node benchmarks/serve-fixtures.mjs` (Android: `adb reverse tcp:8090 tcp:8090`). */
export const FIXTURE_SERVER = `http://localhost:${FIXTURE_PORT}`;
/** The same server as another origin (another host name). */
const FIXTURE_SERVER_OTHER_ORIGIN = `http://127.0.0.1:${FIXTURE_PORT}`;

function redirectTo(url: string): string {
  return `${FIXTURE_SERVER}/__redirect?to=${encodeURIComponent(url)}`;
}

export const FIXTURES = [
  'small',
  'medium',
  'large',
  'extreme',
  'mixed-sizes',
  'single-page',
  'links',
  'links-all',
  'link-destinations',
  'link-destinations-encrypted',
  'outline',
  'outline-compressed',
  'outline-large',
  'annotations',
  'forms',
  'forms-encrypted',
  'forms-long',
  'page-boxes',
  'page-boxes-encrypted',
  'metadata',
  'metadata-encrypted',
  'encrypted',
  'aes-encrypted',
  'scanned-encrypted',
  'malformed-not-a-pdf',
  'malformed-empty',
  'malformed-truncated',
  'malformed-garbage-xref',
  'mixed-colour',
] as const;
export type FixtureName = (typeof FIXTURES)[number];

export const BENCHMARK_FIXTURES = [
  'small',
  'medium',
  'large',
  'extreme',
] as const satisfies readonly FixtureName[];

/** What `PdfView` shows: one document, or several shown as one. */
export type DocumentSource = PdfSource | readonly PdfSource[];

export interface DocumentEntry {
  id: string;
  title: string;
  subtitle: string;
  /** Resolves the source; fixtures are copied onto the device first. */
  resolve: () => Promise<DocumentSource>;
  initialPage?: number;
  initialScale?: number;
  /** Shows the example's PdfPageOverlays (pages 1 and 3). */
  overlays?: boolean;
  /** Shows the form buttons (fill, read, export). */
  form?: boolean;
  /** Translucent bars over the viewer, which pages scroll under (`contentInset`). */
  contentInset?: { top: number; bottom: number };
  /** Applies `contentInset` only after `onLoad`, as a measured header would. */
  insetAfterLoad?: boolean;
  minScale?: number;
  /** Another source for "Swap"; also shows "Same" and the onLoad count. */
  alternate?: () => Promise<DocumentSource>;
  /** Shows the onLoad count and the first load events, without "Swap". */
  showsEvents?: boolean;
  /** Mounts the viewer at zero width, calls this from `onLoad`, then widens it. */
  onLoadAtZeroWidth?: (pdf: PdfViewRef) => void;
}

const fixtureDirectory = () => {
  const directory = new Directory(Paths.document, 'fixtures');
  if (!directory.exists) directory.create();
  return directory;
};

/** Copies a fixture from the fixture server once and returns its local file. */
export async function ensureFixture(name: FixtureName): Promise<File> {
  const file = new File(fixtureDirectory(), `${name}.pdf`);
  if (file.exists && file.size > 0) return file;
  if (file.exists) file.delete();
  return File.downloadFileAsync(`${FIXTURE_SERVER}/${name}.pdf`, file);
}

async function base64Fixture(name: FixtureName): Promise<PdfBase64Source> {
  return { base64: await (await ensureFixture(name)).base64() };
}

/** How the example's Android provider hands a fixture out (modules/content-fixtures). */
type ContentKind =
  'file' | 'pipe' | 'partial' | 'stalled' | 'broken' | 'slow-size';

/** A `content://` URI for a fixture, served by the example's own provider. */
export async function contentFixture(
  kind: ContentKind,
  name: FixtureName,
): Promise<PdfSource> {
  await ensureFixture(name);
  return {
    uri: `content://software.gmi.betterpdf.example.fixtures/${kind}/${name}.pdf`,
  };
}

const CONTENT_DOCUMENTS: DocumentEntry[] = [
  {
    id: 'content-file',
    title: 'Content file',
    subtitle: 'content:// of outline, a seekable file',
    resolve: () => contentFixture('file', 'outline'),
  },
  {
    id: 'content-pipe',
    title: 'Content pipe',
    subtitle: 'content:// of outline, streamed through a pipe',
    resolve: () => contentFixture('pipe', 'outline'),
  },
  {
    id: 'content-partial',
    title: 'Content partial',
    subtitle: 'content:// of outline, part of a larger file',
    resolve: () => contentFixture('partial', 'outline'),
  },
  {
    id: 'content-broken',
    title: 'Content broken',
    subtitle: 'A pipe whose provider fails halfway: expect invalid-pdf',
    resolve: () => contentFixture('broken', 'outline'),
  },
  {
    id: 'content-stalled',
    title: 'Content stalled',
    subtitle: 'A pipe of outline-large that stops; Swap: single-page',
    resolve: () => contentFixture('stalled', 'outline-large'),
    alternate: () => contentFixture('pipe', 'single-page'),
  },
  {
    id: 'content-sources',
    title: 'Content sources',
    subtitle: 'links (pipe) + outline (partial) + mixed-sizes (file)',
    resolve: async () => [
      await contentFixture('pipe', 'links'),
      await contentFixture('partial', 'outline'),
      await contentFixture('file', 'mixed-sizes'),
    ],
  },
  {
    id: 'content-failing-sources',
    title: 'Content failing sources',
    subtitle:
      'outline (pipe, size query takes a minute) + outline-large (broken): expect invalid-pdf at once',
    resolve: async () => [
      await contentFixture('slow-size', 'outline'),
      await contentFixture('broken', 'outline-large'),
    ],
  },
];

export const DOCUMENTS: DocumentEntry[] = [
  {
    id: 'bundled',
    title: 'Bundled sample',
    subtitle: "require('./assets/sample.pdf')",
    resolve: async () => require('./assets/sample.pdf') as number,
  },
  {
    id: 'remote',
    title: 'Remote (HTTP)',
    subtitle: 'Downloaded natively from the fixture server',
    resolve: async () => ({ uri: `${FIXTURE_SERVER}/medium.pdf` }),
  },
  {
    id: 'remote-slow',
    title: 'Remote (slow)',
    subtitle: 'Throttled to 4 MB/s to show download progress',
    // A unique query per open bypasses the per-session download cache.
    resolve: async () => ({
      uri: `${FIXTURE_SERVER}/medium.pdf?bytesPerSecond=4000000&open=${Date.now()}`,
    }),
  },
  {
    id: 'remote-404',
    title: 'Remote 404',
    subtitle: 'Expect http-error',
    resolve: async () => ({ uri: `${FIXTURE_SERVER}/does-not-exist.pdf` }),
  },
  {
    id: 'remote-redirect',
    title: 'Redirect, same origin',
    subtitle: 'Authorization must reach the target',
    resolve: async () => ({
      uri: redirectTo('/medium.pdf?require=authorization,x-api-key'),
      headers: { Authorization: 'Bearer e2e', 'X-Api-Key': 'e2e' },
    }),
  },
  {
    id: 'remote-redirect-other-origin',
    title: 'Redirect, other origin',
    subtitle: 'Headers must not reach the target',
    resolve: async () => ({
      uri: redirectTo(
        `${FIXTURE_SERVER_OTHER_ORIGIN}/medium.pdf?forbid=authorization,x-api-key`,
      ),
      headers: { Authorization: 'Bearer e2e', 'X-Api-Key': 'e2e' },
    }),
  },
  {
    id: 'remote-redirect-loop',
    title: 'Redirect loop',
    subtitle: 'Expect network-error',
    resolve: async () => ({ uri: `${FIXTURE_SERVER}/__redirect-loop` }),
  },
  {
    id: 'remote-forms',
    title: 'Remote form',
    subtitle: 'The forms fixture, downloaded natively',
    resolve: async () => ({ uri: `${FIXTURE_SERVER}/forms.pdf` }),
    form: true,
  },
  {
    id: 'missing-file',
    title: 'Missing file',
    subtitle: 'Expect file-not-found',
    resolve: async () => ({ filePath: '/definitely/not/here.pdf' }),
  },
  {
    id: 'remote-cookie',
    title: 'Cookie session, signed in',
    subtitle: 'fetch signs in; the download must send its cookie',
    resolve: async () => {
      await fetch(`${FIXTURE_SERVER}/__login`);
      return {
        uri: `${FIXTURE_SERVER}/medium.pdf?requireCookie=better-pdf-session&open=${Date.now()}`,
      };
    },
  },
  {
    id: 'remote-cookie-signed-out',
    title: 'Cookie session, signed out',
    subtitle: 'fetch signs out; expect http-error',
    resolve: async () => {
      await fetch(`${FIXTURE_SERVER}/__logout`);
      return {
        uri: `${FIXTURE_SERVER}/medium.pdf?requireCookie=better-pdf-session&open=${Date.now()}`,
      };
    },
  },
  {
    id: 'medium-page5-2x',
    title: 'Start at page 5, 2×',
    subtitle: 'initialPage={4} initialScale={2}',
    resolve: async () => ({ uri: (await ensureFixture('medium')).uri }),
    initialPage: 4,
    initialScale: 2,
  },
  {
    id: 'medium-page5-swap',
    title: 'Swap at page 5',
    subtitle: 'initialPage={4}; Swap: outline (12 pages)',
    resolve: async () => ({ uri: (await ensureFixture('medium')).uri }),
    alternate: async () => ({ uri: (await ensureFixture('outline')).uri }),
    initialPage: 4,
  },
  {
    id: 'medium-inset',
    title: 'Inset',
    subtitle: 'contentInset under translucent bars',
    resolve: async () => ({ uri: (await ensureFixture('medium')).uri }),
    contentInset: { top: 80, bottom: 60 },
  },
  {
    id: 'medium-inset-after-load',
    title: 'Inset after load',
    subtitle: 'contentInset set in onLoad, bars 80 / 60',
    resolve: async () => ({ uri: (await ensureFixture('medium')).uri }),
    contentInset: { top: 80, bottom: 60 },
    insetAfterLoad: true,
  },
  {
    id: 'medium-min-scale',
    title: 'Min scale 0.5',
    subtitle: 'minScale={0.5}',
    resolve: async () => ({ uri: (await ensureFixture('medium')).uri }),
    minScale: 0.5,
  },
  {
    id: 'medium-inset-last',
    title: 'Inset, last page',
    subtitle: 'initialPage={99}, bars 80 / 60',
    resolve: async () => ({ uri: (await ensureFixture('medium')).uri }),
    initialPage: 99,
    contentInset: { top: 80, bottom: 60 },
  },
  {
    id: 'medium-inset-tall-last',
    title: 'Inset tall, last page',
    subtitle: 'initialPage={99}, bars 0 / 400',
    resolve: async () => ({ uri: (await ensureFixture('medium')).uri }),
    initialPage: 99,
    contentInset: { top: 0, bottom: 400 },
  },
  {
    id: 'medium-overlays',
    title: 'Overlays',
    subtitle: 'PdfPageOverlay on pages 1 and 3',
    resolve: async () => ({ uri: (await ensureFixture('medium')).uri }),
    overlays: true,
  },
  ...FIXTURES.map<DocumentEntry>((name) => ({
    id: `fixture-${name}`,
    title: name,
    subtitle: 'Fixture copied to the device',
    resolve: async () => ({ uri: (await ensureFixture(name)).uri }),
    form: name.startsWith('forms'),
  })),
  {
    id: 'base64',
    title: 'Base64',
    subtitle: '{ base64 } of outline; Swap to single-page',
    resolve: () => base64Fixture('outline'),
    alternate: () => base64Fixture('single-page'),
  },
  {
    id: 'base64-encrypted',
    title: 'Base64 encrypted',
    subtitle: '{ base64 } of encrypted, password "secret"; Swap: outline',
    resolve: () => base64Fixture('encrypted'),
    alternate: () => base64Fixture('outline'),
  },
  {
    id: 'password-events',
    title: 'Password, load events',
    subtitle: 'encrypted, password "secret": lists onLoadStart and onLoad',
    resolve: async () => ({ uri: (await ensureFixture('encrypted')).uri }),
    showsEvents: true,
  },
  {
    id: 'base64-form',
    title: 'Base64 form',
    subtitle: '{ base64 } of forms; exports as document.pdf',
    resolve: () => base64Fixture('forms'),
    form: true,
  },
  {
    id: 'base64-invalid',
    title: 'Base64 not base64',
    subtitle: 'Expect invalid-source',
    resolve: async () => ({ base64: 'JVBERi0xLjQK!' }),
  },
  {
    id: 'base64-data-uri',
    title: 'Base64 data: URI',
    subtitle: 'Expect invalid-source',
    resolve: async () => ({
      base64: 'data:application/pdf;base64,JVBERi0xLjQK',
    }),
  },
  {
    id: 'base64-not-a-pdf',
    title: 'Base64 not a PDF',
    subtitle: 'Expect invalid-pdf',
    // "Hello, world!"
    resolve: async () => ({ base64: 'SGVsbG8sIHdvcmxkIQ==' }),
  },
  {
    id: 'medium-zero-width-page',
    title: 'Zero width, goToPage',
    subtitle: 'goToPage(10) from onLoad, then widened',
    resolve: async () => ({ uri: (await ensureFixture('medium')).uri }),
    onLoadAtZeroWidth: (pdf) => pdf.goToPage(10, { animated: false }),
  },
  {
    id: 'medium-zero-width-viewport',
    title: 'Zero width, goToViewport',
    subtitle: 'Page 11 at y 100, 2×, from onLoad, then widened',
    resolve: async () => ({ uri: (await ensureFixture('medium')).uri }),
    onLoadAtZeroWidth: (pdf) =>
      pdf.goToViewport({ page: 10, x: 0, y: 100, scale: 2 }),
  },
  {
    id: 'medium-zero-width-zoom',
    title: 'Zero width, zoomTo',
    subtitle: 'zoomTo(2) from onLoad, then widened',
    resolve: async () => ({ uri: (await ensureFixture('medium')).uri }),
    onLoadAtZeroWidth: (pdf) => pdf.zoomTo(2, { animated: false }),
  },
  {
    id: 'sources',
    title: 'Several sources',
    subtitle: 'links + outline + mixed-sizes as one document',
    resolve: async () =>
      Promise.all(
        (['links', 'outline', 'mixed-sizes'] as const).map(async (name) => ({
          uri: (await ensureFixture(name)).uri,
        })),
      ),
  },
  {
    id: 'sources-many',
    title: 'Twenty sources',
    subtitle: 'The medium fixture 20 times: 2,000 pages',
    resolve: async () => {
      const { uri } = await ensureFixture('medium');
      return Array.from({ length: 20 }, () => ({ uri }));
    },
  },
  {
    id: 'sources-remote',
    title: 'Several sources (HTTP)',
    subtitle: 'From the fixture server: medium + links, in parallel',
    // A unique query per open bypasses the per-session download cache.
    resolve: async () => [
      {
        uri: `${FIXTURE_SERVER}/medium.pdf?bytesPerSecond=4000000&open=${Date.now()}`,
      },
      { uri: `${FIXTURE_SERVER}/links.pdf?open=${Date.now()}` },
    ],
  },
  {
    id: 'sources-password',
    title: 'Several sources, one protected',
    subtitle: "links + encrypted with its own password: 'secret'",
    resolve: async () => [
      { uri: (await ensureFixture('links')).uri },
      { uri: (await ensureFixture('encrypted')).uri, password: 'secret' },
    ],
  },
  {
    id: 'sources-locked',
    title: 'Several sources, locked',
    subtitle: 'links + encrypted: expect password-required, source 2',
    resolve: async () => [
      { uri: (await ensureFixture('links')).uri },
      { uri: (await ensureFixture('encrypted')).uri },
    ],
  },
  {
    id: 'sources-base64',
    title: 'Several sources, base64',
    subtitle:
      "{ base64 } of encrypted ('secret') + signed links; Swap: outline",
    resolve: async () => [
      { ...(await base64Fixture('encrypted')), password: 'secret' },
      // "Rotate" changes the signature; the cacheKey keeps the document.
      { uri: `${FIXTURE_SERVER}/links.pdf?sig=1`, cacheKey: 'signed-links' },
    ],
    alternate: async () => [
      await base64Fixture('outline'),
      { uri: (await ensureFixture('links')).uri },
    ],
  },
  {
    id: 'sources-missing',
    title: 'Several sources, one missing',
    subtitle: 'links + a 404: expect http-error, source 2',
    resolve: async () => [
      { uri: (await ensureFixture('links')).uri },
      { uri: `${FIXTURE_SERVER}/does-not-exist.pdf` },
    ],
  },
  ...(Platform.OS === 'android' ? CONTENT_DOCUMENTS : []),
];
