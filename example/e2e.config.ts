import { htmlReporter } from '@e2e-dev/html-reporter';
import { mobile } from '@e2e-dev/mobile';
import { gateway } from 'ai';
import type { E2EConfig } from 'e2e';

// e2e.com suite for the example app. See ../E2E.md.
//
// The suite drives a Release build (no Metro) of the example. Build and
// install it with `bun run e2e:build:ios` / `bun run e2e:build:android`, or
// point E2E_IOS_APP / E2E_ANDROID_APP at a build to install before the run.
//
// Pin the devices on a machine that runs other simulators or emulators:
// without E2E_IOS_DEVICE / E2E_ANDROID_DEVICE the engine takes any booted
// device no other agent-device session holds.

const app = {
  bundleId: 'software.gmi.betterpdf.example',
  // app.open('/open?entry=medium') opens betterpdfexample://open?entry=medium.
  linkBase: 'betterpdfexample://',
};

// The fixture server the example downloads its test PDFs from, on the host.
// The app asks for port 8090: iOS takes another one as a launch argument, and
// on Android tests/support/host.ts maps the emulator's 8090 to it. Both
// targets declare the same command, so they share one process.
const fixturePort = fixturePortFromEnv();
const fixtureServer = {
  command: {
    executable: 'node',
    args: ['tests/support/fixture-server.mjs', String(fixturePort)],
    log: '.e2e/logs/fixture-server.log',
    startupTimeout: 120_000,
    // A server already on the port may be another checkout's, and the suite
    // switches it offline; reuse one only on purpose.
    reuseExisting: process.env.E2E_REUSE_FIXTURE_SERVER === '1',
  },
  // `GET /` crashes the server (EISDIR); probe a file.
  readyUrl: `http://127.0.0.1:${fixturePort}/small.pdf`,
};

export default {
  targets: [
    {
      name: 'ios',
      engine: mobile({ platform: 'ios', device: process.env.E2E_IOS_DEVICE }),
      // On GitHub's macOS runners `simctl recordVideo` hangs: stopping it
      // took a minute per test, and a failed start lost the device session.
      // Traces and screenshots still show a failure.
      video: process.env.CI ? 'off' : 'retain-on-failure',
      app: {
        ...app,
        appPath: process.env.E2E_IOS_APP,
        launchArguments: ['-BetterPdfFixturePort', String(fixturePort)],
        ...fixtureServer,
      },
    },
    {
      name: 'android',
      engine: mobile({
        platform: 'android',
        device: process.env.E2E_ANDROID_DEVICE,
      }),
      app: { ...app, appPath: process.env.E2E_ANDROID_APP, ...fixtureServer },
    },
  ],
  // One device per platform; the suite is not written for parallel workers.
  workers: 1,
  // Large documents on a software-rendered CI emulator take a while, and a
  // test of 60 steps over 3 minutes on a hosted macOS runner.
  timeout: process.env.CI ? 420_000 : 180_000,
  // A hosted macOS runner can take over 30 s to open the app. An open that
  // times out also keeps the session busy, and the next tests cannot start.
  actionTimeout: process.env.CI ? 90_000 : 30_000,
  launchTimeout: process.env.CI ? 180_000 : 60_000,
  assertionTimeout: process.env.CI ? 30_000 : 10_000,
  reporters: ['list', 'junit', htmlReporter()],
  trace: 'retain-on-failure',
  video: 'retain-on-failure',
  // Agent steps replay from .e2e/cache (committed). CI never records and
  // fails a recording that no longer replays (REPLAY_STALE) instead of
  // calling the model. Record locally: AI_GATEWAY_API_KEY=… e2e run --tag agent.
  cache: process.env.CI ? { mode: 'read-only', strict: true } : 'read-write',
  // Only tests/agent/agent.e2e.ts uses the agent; it skips without a key.
  agents: {
    default: {
      model: gateway(process.env.E2E_MODEL ?? 'anthropic/claude-sonnet-5-5'),
      system:
        'You are a QA engineer testing a PDF viewer. Verify every outcome against what the screen shows.',
    },
  },
} satisfies E2EConfig;

function fixturePortFromEnv(): number {
  const port = Number(process.env.E2E_FIXTURE_PORT ?? 8090);
  if (!Number.isInteger(port) || port <= 0 || port > 65535) {
    throw new Error(
      `E2E_FIXTURE_PORT is not a port: ${process.env.E2E_FIXTURE_PORT}`,
    );
  }
  return port;
}
