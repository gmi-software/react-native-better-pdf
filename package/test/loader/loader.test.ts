// iOS's loader and cache, built for macOS, against a local server.
import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  test,
} from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const isMac = process.platform === 'darwin';
const packageDir = join(import.meta.dir, '../..');
const out = mkdtempSync(join(tmpdir(), 'better-pdf-loader-'));
const harness = join(out, 'loader');

const SOURCES = [
  'PdfDocumentLoader',
  'PdfLoadTask',
  'PdfLoadFailure',
  'Error+isStorageFull',
  'LoadedDocument',
  'ResolvedFile',
  'Base64Document',
  'ProgressThrottle',
  'DocumentCache',
  'DocumentCacheStore',
  'SharedDownload',
  'DownloadOutcome',
  'RedirectPolicy',
  'CacheMetadata',
  'CachedCopy',
  'CachedCopy+key',
  'NativePdfSource+storeKey',
  'NativePdfSource+invalidHeaderFailure',
  'URL+fileSize',
  'URL+hasPdfHeader',
  'URL+sourceUri',
  'String+redactedUri',
];

function build(args: string[]): void {
  const result = spawnSync('xcrun', ['swiftc', ...args], { encoding: 'utf8' });
  if (result.status !== 0) {
    throw new Error(`swiftc failed:\n${result.stderr || result.error}`);
  }
}

const damaged = Buffer.from('%PDF-1.4\n' + 'x'.repeat(5000));
let pdf = Buffer.alloc(0);
let encrypted = Buffer.alloc(0);

type Answer = Buffer | number;
interface Request {
  path: string;
  ifNoneMatch: string | null;
}

/** What each path answers, request after request; the last answer repeats. */
let answers: Record<string, Answer[]> = {};
let requests: Request[] = [];
/** Paths answered with `302` and this `Location`. */
let redirects: Record<string, string> = {};
/** A `Set-Cookie` header on every answer for the path. */
let setCookies: Record<string, string> = {};
/** The `Cookie` header of each request, by path. */
let cookiesSent: Record<string, string | null> = {};
/** While set, answers wait until `/__release` is requested (`/__hold` sets it again). */
let held: Promise<void> | null = null;
/** Requests whose client went away, by path. */
let aborted: Record<string, number> = {};
let release = () => {};

function hold(): void {
  held = new Promise((resolve) => {
    release = resolve;
  });
}

/** 200 once `isDone()`, 408 after 2 s. */
async function when(isDone: () => boolean): Promise<Response> {
  for (let waited = 0; waited < 2000; waited += 10) {
    if (isDone()) return new Response(null);
    await Bun.sleep(10);
  }
  return new Response(null, { status: 408 });
}

const server = Bun.serve({
  port: 0,
  async fetch(request) {
    const { pathname: path, searchParams } = new URL(request.url);
    const watched = searchParams.get('path') ?? '';
    const count = Number(searchParams.get('count') ?? 1);
    if (path === '/__arrived')
      return when(
        () => requests.filter((r) => r.path === watched).length >= count,
      );
    if (path === '/__aborted')
      return when(() => (aborted[watched] ?? 0) >= count);
    if (path === '/__hold') {
      hold();
      return new Response(null);
    }
    if (path === '/__release') {
      release();
      held = null;
      return new Response(null);
    }
    const ifNoneMatch = request.headers.get('if-none-match');
    requests.push({ path, ifNoneMatch });
    request.signal.addEventListener('abort', () => {
      aborted[path] = (aborted[path] ?? 0) + 1;
    });
    cookiesSent[path] = request.headers.get('cookie');
    const cookie: Record<string, string> = setCookies[path]
      ? { 'Set-Cookie': setCookies[path] }
      : {};
    const location = redirects[path];
    if (location)
      return new Response(null, {
        status: 302,
        headers: { Location: location, ...cookie },
      });
    const queue = answers[path] ?? [404];
    const answer = queue.length > 1 ? queue.shift()! : queue[0]!;
    await held;
    if (typeof answer === 'number')
      return new Response(null, { status: answer, headers: cookie });
    const etag = `"${path}"`;
    if (ifNoneMatch === etag) {
      return new Response(null, { status: 304, headers: { ETag: etag } });
    }
    return new Response(new Uint8Array(answer), {
      headers: { 'Content-Type': 'application/pdf', ETag: etag },
    });
  },
});
afterAll(() => server.stop(true));

const url = (path: string) => `http://127.0.0.1:${server.port}${path}`;

/** A new app: its own home directory, so its own cache. */
const newHome = () => mkdtempSync(join(tmpdir(), 'better-pdf-loader-home-'));

/** One app launch: runs the commands in order in one process. */
async function launch(home: string, commands: string[]): Promise<string[]> {
  const child = Bun.spawn([harness], {
    stdin: new TextEncoder().encode(commands.join('\n') + '\n'),
    stdout: 'pipe',
    stderr: 'pipe',
    env: { ...process.env, CFFIXED_USER_HOME: home },
  });
  const [output, errors, status] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (status !== 0)
    throw new Error(`The harness failed (${status}):\n${errors}`);
  return output.trimEnd().split('\n');
}

if (isMac) {
  build([
    '-parse-as-library',
    '-emit-module',
    '-emit-library',
    '-static',
    '-module-name',
    'NitroModules',
    join(import.meta.dir, 'NitroModules.swift'),
    '-emit-module-path',
    join(out, 'NitroModules.swiftmodule'),
    '-o',
    join(out, 'libNitroModules.a'),
  ]);
  build([
    '-I',
    out,
    '-L',
    out,
    '-lNitroModules',
    join(import.meta.dir, 'main.swift'),
    ...SOURCES.map((name) => join(packageDir, 'ios', `${name}.swift`)),
    '-o',
    harness,
  ]);
  const fixtures = spawnSync(harness, {
    input: `fixture ${join(out, 'plain.pdf')}\nfixture ${join(out, 'encrypted.pdf')} password=secret\n`,
    encoding: 'utf8',
  });
  if (fixtures.stdout !== 'written\nwritten\n') {
    throw new Error(`The fixtures were not written:\n${fixtures.stderr}`);
  }
  pdf = readFileSync(join(out, 'plain.pdf'));
  encrypted = readFileSync(join(out, 'encrypted.pdf'));
}

describe.skipIf(!isMac)('a downloaded copy that cannot be opened', () => {
  beforeEach(() => {
    answers = {};
    requests = [];
  });

  test('is not kept, so the next open asks the server again', async () => {
    answers['/doc.pdf'] = [damaged, pdf];
    const results = await launch(newHome(), [
      `load ${url('/doc.pdf')}`,
      `entry ${url('/doc.pdf')}`,
      `load ${url('/doc.pdf')}`,
      `entry ${url('/doc.pdf')}`,
    ]);
    expect(results).toEqual([
      'failed invalid-pdf',
      'entry none',
      'loaded pages=1 stale=false',
      `entry session bytes=${pdf.length}`,
    ]);
    // The copy this open downloaded is not downloaded a second time.
    expect(requests.length).toBe(2);
  });

  test('already stored is replaced by one more download, in the same open', async () => {
    answers['/doc.pdf'] = [damaged, pdf];
    const results = await launch(newHome(), [
      `download ${url('/doc.pdf')}`,
      `load ${url('/doc.pdf')}`,
      `entry ${url('/doc.pdf')}`,
    ]);
    expect(results).toEqual([
      'stored session',
      'loaded pages=1 stale=false',
      `entry session bytes=${pdf.length}`,
    ]);
    expect(requests).toEqual([
      { path: '/doc.pdf', ifNoneMatch: null },
      { path: '/doc.pdf', ifNoneMatch: null },
    ]);
  });

  test('stored persistently is replaced after a relaunch', async () => {
    answers['/doc.pdf'] = [damaged, pdf];
    const home = newHome();
    const stored = await launch(home, [
      `download ${url('/doc.pdf')} cache=persistent`,
    ]);
    expect(stored).toEqual(['stored persistent']);

    const results = await launch(home, [
      `load ${url('/doc.pdf')} cache=persistent`,
      `entry ${url('/doc.pdf')}`,
    ]);
    expect(results).toEqual([
      'loaded pages=1 stale=false',
      `entry persistent bytes=${pdf.length}`,
    ]);
    expect(requests.length).toBe(2);
  });

  test('stored persistently stays persistent when an open without cache options replaces it', async () => {
    answers['/doc.pdf'] = [damaged, pdf];
    const results = await launch(newHome(), [
      `download ${url('/doc.pdf')} cache=persistent`,
      `load ${url('/doc.pdf')}`,
      `entry ${url('/doc.pdf')}`,
    ]);
    expect(results).toEqual([
      'stored persistent',
      'loaded pages=1 stale=false',
      `entry persistent bytes=${pdf.length}`,
    ]);
  });

  test('downloaded again and still unreadable fails without a third request, and is not kept', async () => {
    answers['/doc.pdf'] = [damaged];
    const results = await launch(newHome(), [
      `download ${url('/doc.pdf')} cache=persistent`,
      `load ${url('/doc.pdf')}`,
      `entry ${url('/doc.pdf')}`,
    ]);
    expect(results).toEqual([
      'stored persistent',
      'failed invalid-pdf',
      'entry none',
    ]);
    expect(requests.length).toBe(2);
  });

  test('the server confirms unchanged (304) is downloaded without its validators', async () => {
    answers['/doc.pdf'] = [damaged, pdf];
    const results = await launch(newHome(), [
      `download ${url('/doc.pdf')}`,
      `load ${url('/doc.pdf')} maxAgeMs=0`,
    ]);
    expect(results).toEqual(['stored session', 'loaded pages=1 stale=false']);
    expect(requests.map((request) => request.ifNoneMatch)).toEqual([
      null,
      '"/doc.pdf"',
      null,
    ]);
  });

  test("shown because the server cannot answer is removed, and the open fails with the server's error", async () => {
    answers['/doc.pdf'] = [damaged, 503, 503, pdf];
    const results = await launch(newHome(), [
      `download ${url('/doc.pdf')}`,
      `load ${url('/doc.pdf')} maxAgeMs=0`,
      `entry ${url('/doc.pdf')}`,
      `load ${url('/doc.pdf')} maxAgeMs=0`,
    ]);
    expect(results).toEqual([
      'stored session',
      'failed http-error',
      'entry none',
      'loaded pages=1 stale=false',
    ]);
    expect(requests.length).toBe(4);
  });
});

describe.skipIf(!isMac)('without space left on the disk', () => {
  beforeEach(() => {
    answers = {};
    requests = [];
  });

  test('a download fails with storage-full, not as a network problem', async () => {
    const results = await launch(newHome(), [
      'fill',
      `error ${url('/doc.pdf')}`,
      `download ${url('/doc.pdf')}`,
    ]);
    expect(results[1]).toStartWith(
      `storage-full status=none message=Downloading ${url('/doc.pdf')} failed: no space is left on the device native=`,
    );
    expect(results[2]).toBe('failed storage-full');
  });

  test('a view shows the copy it has', async () => {
    answers['/doc.pdf'] = [pdf];
    const results = await launch(newHome(), [
      `download ${url('/doc.pdf')}`,
      'fill',
      `load ${url('/doc.pdf')} maxAgeMs=0`,
      `download ${url('/doc.pdf')} maxAgeMs=0`,
    ]);
    expect(results.slice(2)).toEqual([
      'loaded pages=1 stale=true',
      'failed storage-full',
    ]);
  });

  test('a base64 source fails with storage-full, not as a damaged document', async () => {
    const image = join(out, 'small.dmg');
    const volume = join(out, 'small-volume');
    const hdiutil = (...args: string[]) => {
      const result = spawnSync('hdiutil', args, { encoding: 'utf8' });
      if (result.status !== 0) throw new Error(result.stderr);
    };
    const large = join(out, 'large.pdf');
    writeFileSync(large, Buffer.concat([pdf, Buffer.alloc(8_000_000)]));
    hdiutil('create', '-size', '6m', '-fs', 'APFS', '-quiet', image);
    hdiutil('attach', image, '-mountpoint', volume, '-nobrowse', '-quiet');
    try {
      const home = mkdtempSync(join(volume, 'home-'));
      expect(
        await launch(home, [
          `base64 ${join(out, 'plain.pdf')}`,
          `base64 ${large}`,
        ]),
      ).toEqual(['loaded pages=1 stale=false', 'failed storage-full']);
    } finally {
      hdiutil('detach', volume, '-force', '-quiet');
    }
  }, 30_000);
});

describe.skipIf(!isMac)('discarding a copy', () => {
  beforeEach(() => {
    answers = {};
    requests = [];
  });

  test('kept across launches removes it from both directories', async () => {
    answers['/doc.pdf'] = [damaged, 503];
    const results = await launch(newHome(), [
      `download ${url('/doc.pdf')}`,
      `download ${url('/doc.pdf')} cache=persistent`,
      `load ${url('/doc.pdf')}`,
      `entry ${url('/doc.pdf')}`,
    ]);
    expect(results).toEqual([
      'stored session',
      'stored persistent',
      'failed http-error',
      'entry none',
    ]);
    expect(requests.length).toBe(2);
  });

  test('leaves a newer copy that replaced the opened one', async () => {
    const results = await launch(newHome(), [
      `replace ${url('/doc.pdf')}`,
      `entry ${url('/doc.pdf')}`,
    ]);
    expect(results).toEqual(['newer kept, then its own removed', 'entry none']);
  });
});

describe.skipIf(!isMac)('a copy that needs a password', () => {
  beforeEach(() => {
    answers = { '/locked.pdf': [encrypted] };
    requests = [];
  });

  test('stays stored when the password is missing or wrong', async () => {
    const results = await launch(newHome(), [
      `load ${url('/locked.pdf')}`,
      `entry ${url('/locked.pdf')}`,
      `load ${url('/locked.pdf')} password=wrong`,
      `entry ${url('/locked.pdf')}`,
      `load ${url('/locked.pdf')} password=secret`,
    ]);
    expect(results).toEqual([
      'failed password-required',
      `entry session bytes=${encrypted.length}`,
      'failed invalid-password',
      `entry session bytes=${encrypted.length}`,
      'loaded pages=1 stale=false',
    ]);
    expect(requests.length).toBe(1);
  });
});

describe.skipIf(!isMac)('a failure message', () => {
  beforeEach(() => {
    answers = {};
    requests = [];
  });

  /** `url(path)` with user-info, a query and a fragment. */
  const secretUrl = (path: string) =>
    url(`${path}?sig=s#part`).replace('http://', 'http://u:p@');

  const expectNoSecrets = (line: string) => {
    expect(line).not.toContain('u:p');
    expect(line).not.toContain('sig=s');
    expect(line).not.toContain('part');
  };

  test('of an HTTP error names the URL without its user-info, query and fragment', async () => {
    const [line] = await launch(newHome(), [`error ${secretUrl('/x.pdf')}`]);
    expect(line).toBe(
      `http-error status=404 message=Downloading ${url('/x.pdf')}?… failed with HTTP 404 native=none`,
    );
  });

  test('of other download failures names the URL the same way', async () => {
    answers['/page.pdf'] = [Buffer.from('<html>Sign in</html>')];
    const closed = Bun.serve({ port: 0, fetch: () => new Response() });
    const port = closed.port;
    closed.stop(true);
    const gone = `http://u:p@127.0.0.1:${port}/gone.pdf?sig=s#part`;
    const lines = await launch(newHome(), [
      `error ${secretUrl('/page.pdf')}`,
      `error ${gone}`,
      'error ftp://u:p@127.0.0.1/x.pdf?sig=s#part',
    ]);
    expect(lines[0]).toBe(
      `invalid-pdf status=none message=The server did not return a PDF document for ${url('/page.pdf')}?… native=none`,
    );
    expect(lines[1]).toStartWith(
      `network-error status=none message=Downloading http://127.0.0.1:${port}/gone.pdf?… failed native=`,
    );
    expect(lines[2]).toBe(
      'invalid-source status=none message=Unsupported PDF source: ftp://127.0.0.1/x.pdf?… native=none',
    );
    lines.forEach(expectNoSecrets);
  });
});

// Android sends the same cookies; see the Cookies region of DocumentCacheTest.kt.
describe.skipIf(!isMac)('cookies', () => {
  beforeEach(() => {
    answers = { '/doc.pdf': [pdf], '/denied': [401] };
    requests = [];
    redirects = {};
    setCookies = {};
    cookiesSent = {};
  });

  test('are sent from the shared store and stored from redirects and errors', async () => {
    setCookies['/denied'] = 'seen=1; Path=/';
    redirects['/hop'] = '/doc.pdf';
    setCookies['/hop'] = 'hop=1; Path=/';
    const results = await launch(newHome(), [
      `cookie ${url('/login')} sid=abc`,
      `download ${url('/denied')}`,
      `download ${url('/hop')}`,
    ]);
    expect(results).toEqual(['stored', 'failed http-error', 'stored session']);
    expect(cookiesSent).toEqual({
      '/denied': 'sid=abc',
      '/hop': 'seen=1; sid=abc',
      '/doc.pdf': 'hop=1; seen=1; sid=abc',
    });
  });

  test("the source's Cookie header replaces the stored cookies", async () => {
    const results = await launch(newHome(), [
      `cookie ${url('/login')} sid=abc`,
      `download ${url('/doc.pdf')} header=Cookie:mine=1`,
    ]);
    expect(results).toEqual(['stored', 'stored session']);
    expect(cookiesSent).toEqual({ '/doc.pdf': 'mine=1' });
  });
});

describe.skipIf(!isMac)('a URI in a message', () => {
  /** The same table as Android's, in StringRedactedUriTest.kt. */
  const cases: [string, string][] = [
    ['https://u:p@host/x.pdf?sig=s#part', 'https://host/x.pdf?…'],
    ['https://u:p@ss@host:8443/a/b.pdf?x=1', 'https://host:8443/a/b.pdf?…'],
    ['http://u:p@[::1]:8080/x.pdf?sig=s', 'http://[::1]:8080/x.pdf?…'],
    ['https://host?sig=s', 'https://host?…'],
    ['https://u:p@host', 'https://host'],
    ['https://host/x.pdf#part?sig=s', 'https://host/x.pdf'],
    ['https://host/x.pdf?', 'https://host/x.pdf?…'],
    ['https://host/token-in-path/x.pdf', 'https://host/token-in-path/x.pdf'],
    ['https://host/%C3%BC/ü.pdf?x', 'https://host/%C3%BC/ü.pdf?…'],
    ['HTTPS://Host/X.pdf', 'HTTPS://Host/X.pdf'],
    [
      'content://com.app.provider/doc/1?token=t',
      'content://com.app.provider/doc/1?…',
    ],
    ['ftp://u:p@127.0.0.1/x.pdf?sig=s#part', 'ftp://127.0.0.1/x.pdf?…'],
    ['document.pdf', '<not a URI>'],
    ['data:application/pdf;base64,JVBERi0=', '<not a URI>'],
    ['http:host/x.pdf?sig=s', '<not a URI>'],
    ['1http://host/x.pdf', '<not a URI>'],
    ['u:p@host/x.pdf?sig=s', '<not a URI>'],
    ['', '<not a URI>'],
  ];

  test('keeps scheme, host, port and path, and hides the rest', async () => {
    const results = await launch(
      newHome(),
      cases.map(([uri]) => `redact ${uri}`.trimEnd()),
    );
    expect(results).toEqual(cases.map(([, expected]) => expected));
  });
});

describe.skipIf(!isMac)('a download in progress', () => {
  beforeEach(() => {
    answers = { '/doc.pdf': [pdf, damaged], '/other.pdf': [pdf] };
    requests = [];
    redirects = {};
    setCookies = {};
    aborted = {};
    hold();
  });
  afterEach(() => release());

  const arrivedAt = (path: string, count: number) =>
    `get ${url(`/__arrived?path=${path}&count=${count}`)}`;

  test('is not joined after clear, and its result goes to views only, not stored', async () => {
    const results = await launch(newHome(), [
      `start before ${url('/doc.pdf')} viewer cache=persistent`,
      `start download ${url('/doc.pdf')}`,
      arrivedAt('/doc.pdf', 1),
      'clear',
      `start after ${url('/doc.pdf')}`,
      arrivedAt('/doc.pdf', 2),
      `get ${url('/__release')}`,
      'await before',
      'await download',
      'await after',
      `entry ${url('/doc.pdf')}`,
    ]);
    expect(results).toEqual([
      'started',
      'started',
      'got 200',
      'cleared',
      'started',
      'got 200',
      'got 200',
      `stored session bytes=${pdf.length}`,
      'failed network-error',
      `stored session bytes=${damaged.length}`,
      `entry session bytes=${damaged.length}`,
    ]);
  });

  test('detached by clear stops when its last request is cancelled', async () => {
    const results = await launch(newHome(), [
      `start cancelled ${url('/doc.pdf')}`,
      arrivedAt('/doc.pdf', 1),
      'clear',
      'cancel cancelled',
      `get ${url('/__aborted?path=/doc.pdf')}`,
    ]);
    expect(results).toEqual([
      'started',
      'got 200',
      'cleared',
      'cancelled',
      'got 200',
    ]);
  });

  test('revalidating a copy fails when remove deletes the copy', async () => {
    const results = await launch(newHome(), [
      `get ${url('/__release')}`,
      `download ${url('/doc.pdf')}`,
      `get ${url('/__hold')}`,
      `start revalidation ${url('/doc.pdf')} viewer maxAgeMs=0`,
      arrivedAt('/doc.pdf', 2),
      `remove ${url('/doc.pdf')}`,
      `get ${url('/__release')}`,
      'await revalidation',
    ]);
    expect(results).toEqual([
      'got 200',
      'stored session',
      'got 200',
      'started',
      'got 200',
      'removed',
      'got 200',
      'failed network-error',
    ]);
  });

  test('revalidating a copy fails when the copy is deleted meanwhile', async () => {
    const results = await launch(newHome(), [
      `get ${url('/__release')}`,
      `download ${url('/doc.pdf')}`,
      `get ${url('/__hold')}`,
      `start revalidation ${url('/doc.pdf')} viewer maxAgeMs=0`,
      arrivedAt('/doc.pdf', 2),
      `discard ${url('/doc.pdf')}`,
      `get ${url('/__release')}`,
      'await revalidation',
    ]);
    expect(results).toEqual([
      'got 200',
      'stored session',
      'got 200',
      'started',
      'got 200',
      'discarded',
      'got 200',
      'failed network-error',
    ]);
  });

  test('of another copy is kept by remove', async () => {
    const results = await launch(newHome(), [
      `start removed ${url('/doc.pdf')} viewer`,
      `start kept ${url('/other.pdf')}`,
      arrivedAt('/doc.pdf', 1),
      arrivedAt('/other.pdf', 1),
      `remove ${url('/doc.pdf')}`,
      `get ${url('/__release')}`,
      'await removed',
      'await kept',
      `entry ${url('/doc.pdf')}`,
      `entry ${url('/other.pdf')}`,
    ]);
    expect(results).toEqual([
      'started',
      'started',
      'got 200',
      'got 200',
      'none',
      'got 200',
      `stored session bytes=${pdf.length}`,
      `stored session bytes=${pdf.length}`,
      'entry none',
      `entry session bytes=${pdf.length}`,
    ]);
  });
});
