#!/usr/bin/env node
// The e2e run's app command: generates the PDF fixtures when they are missing
// (benchmarks/fixtures/ is gitignored), then serves them on the port the
// example app hardcodes (FIXTURE_SERVER in example/documents.ts).
//
//   node tests/support/fixture-server.mjs [port]

import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const benchmarks = join(
  dirname(fileURLToPath(import.meta.url)),
  '../../../benchmarks',
);

if (!existsSync(join(benchmarks, 'fixtures', 'small.pdf'))) {
  const generated = spawnSync(
    process.execPath,
    [join(benchmarks, 'generate-fixtures.mjs')],
    { stdio: 'inherit' },
  );
  if (generated.status !== 0) process.exit(generated.status ?? 1);
}

// serve-fixtures.mjs reads the port from process.argv[2], as this script does.
await import(join(benchmarks, 'serve-fixtures.mjs'));
