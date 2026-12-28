// The Android benchmark's calculations, without adb. run-android.mjs feeds
// them; android-metrics.test.mjs covers them.

export const round = (value) => Math.round(value * 10) / 10;

/** The middle value, or the mean of the two middle ones; null without values. */
export function median(values) {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
  if (sorted.length === 0) return null;
  const middle = sorted.length >> 1;
  return sorted.length % 2
    ? sorted[middle]
    : (sorted[middle - 1] + sorted[middle]) / 2;
}

/** Peak of `{ kb }` samples in MB; null when there are none. */
export function peakPssMb(samples) {
  return samples.length
    ? round(Math.max(...samples.map((sample) => sample.kb)) / 1024)
    : null;
}

/** Prints what `parseCpuSnapshot` reads. Exits 0 also when a thread is gone. */
export const cpuSnapshotCommand = (packageName) =>
  `cat /proc/uptime; p=$(pidof ${packageName}); echo "pid $p"; ` +
  'cat /proc/$p/stat 2>/dev/null; echo threads; ' +
  'cat /proc/$p/task/*/stat 2>/dev/null; true';

/** One `/proc/.../stat` line; null if it is not one. */
export function parseStat(line) {
  // The name may hold spaces and parentheses; no field after it can.
  const nameEnd = line.lastIndexOf(')');
  const head = line.slice(0, nameEnd).match(/^(\d+) \((.*)$/);
  if (!head) return null;
  // fields[0] is stat's field 3 (state).
  const fields = line
    .slice(nameEnd + 1)
    .trim()
    .split(/\s+/);
  const ticks = Number(fields[11]) + Number(fields[12]); // utime + stime
  const startTime = Number(fields[19]);
  if (!Number.isFinite(ticks) || !Number.isFinite(startTime)) return null;
  return { id: Number(head[1]), name: head[2], ticks, startTime };
}

export function parseCpuSnapshot(output) {
  const lines = output.split('\n').map((line) => line.trim());
  const threadsAt = lines.indexOf('threads');
  const pid = lines.find((line) => /^pid \d+$/.test(line))?.slice(4);
  const stat = lines
    .slice(0, threadsAt)
    .map(parseStat)
    .find((entry) => entry != null);
  return {
    uptime: parseFloat(lines[0]),
    process: stat != null && stat.id === Number(pid) ? stat : null,
    threads:
      threadsAt < 0
        ? []
        : lines
            .slice(threadsAt + 1)
            .map(parseStat)
            .filter(Boolean),
  };
}

export const invalidCpu = (reason) => ({
  invalid: reason,
  total: null,
  threadsAliveAtBothSamples: null,
  unattributed: null,
});

/**
 * CPU between two snapshots, in percent of one core. `total` is the
 * process's own counter, which keeps the time of threads that exited.
 * Per-thread figures cover only the threads alive at both snapshots;
 * `unattributed` is the rest of the total.
 */
export function cpuUsage(before, after, clockTicks) {
  if (!before?.process) return invalidCpu('no process stat in the 1st sample');
  if (!after?.process) return invalidCpu('no process stat in the 2nd sample');
  if (
    before.process.id !== after.process.id ||
    before.process.startTime !== after.process.startTime
  )
    return invalidCpu('the process restarted between the samples');
  const seconds = after.uptime - before.uptime;
  if (!(seconds > 0) || !(clockTicks > 0))
    return invalidCpu('no positive interval between the samples');
  const processTicks = after.process.ticks - before.process.ticks;
  if (processTicks < 0) return invalidCpu('process CPU time went backwards');

  const percent = (ticks) => round((ticks / clockTicks / seconds) * 100);
  const earlier = new Map(before.threads.map((thread) => [thread.id, thread]));
  const groups = {};
  let attributed = 0;
  for (const thread of after.threads) {
    const start = earlier.get(thread.id);
    // Another start time: the id was reused for a new thread.
    if (start?.startTime !== thread.startTime) continue;
    const ticks = thread.ticks - start.ticks;
    if (ticks < 0) return invalidCpu('thread CPU time went backwards');
    const group = threadGroup(thread, after.process.id);
    groups[group] = (groups[group] ?? 0) + ticks;
    attributed += ticks;
  }
  return {
    invalid: null,
    total: percent(processTicks),
    threadsAliveAtBothSamples: Object.fromEntries(
      Object.entries(groups).map(([name, ticks]) => [name, percent(ticks)]),
    ),
    // The threads are read just after the process, so they can be ticks ahead.
    unattributed: percent(Math.max(0, processTicks - attributed)),
  };
}

function threadGroup({ id, name }, pid) {
  // The main (UI) thread's id is the pid; names are cut to 15 characters.
  if (id === pid) return 'main';
  if (name.startsWith('mqt_v_js') || name.startsWith('mqt_js')) return 'js';
  if (name === 'RenderThread') return 'render-thread';
  if (name.startsWith('BetterPdf-rende')) return 'betterpdf-render';
  return 'other';
}

/** The default display's rate in Hz from `dumpsys display`; null if not found. */
export function parseRefreshRate(output) {
  const info = output.match(/DisplayInfo\{.*/)?.[0] ?? '';
  // Android 14+ names the rate; before it, only the active mode's id is given.
  const mode = info.match(/, mode(?:Id)? (\d+)/)?.[1];
  const rate =
    info.match(/renderFrameRate ([\d.]+)/)?.[1] ??
    info.match(new RegExp(`\\{id=${mode},[^}]*?fps=([\\d.]+)`))?.[1];
  return rate ? round(Number(rate)) : null;
}

const cell = (values) => {
  const value = median(values);
  return value == null ? '–' : String(round(value));
};

/** A CPU median that says how many runs it leaves out. */
const cpuCell = (results, value) => {
  const cpus = results.map((result) => result.scroll?.cpu);
  const invalid = cpus.filter((cpu) => cpu?.invalid).length;
  const middle = cell(cpus.map((cpu) => cpu && value(cpu)));
  if (invalid === 0) return middle;
  const count = `${invalid} of ${cpus.length} invalid`;
  return invalid === cpus.length ? count : `${middle} (${count})`;
};

const succeeded = (result) => result.app != null && !result.app.error;

/** The runs as Markdown tables. Failed runs count only as failures. */
export function summarize(
  results,
  { memorySampling = true, soak = false } = {},
) {
  const groups = new Map();
  for (const result of results) {
    const key = `${result.fixture} | ${result.library}`;
    groups.set(key, [...(groups.get(key) ?? []), result]);
  }
  const cpuNote = memorySampling ? ', incl. memory sampling' : '';
  const columns = [
    ['Load (ms)', (ok) => cell(ok.map((r) => r.app.timeToLoadMs))],
    ['Jump (ms)', (ok) => cell(jumps(ok).map((jump) => jump.latencyMs))],
    ['Jump to pixels (ms)', (ok) => cell(jumps(ok).map((j) => j.pixelsMs))],
    ['Peak PSS (MB)', (ok) => cell(ok.map((r) => r.memory.peakPssMb))],
    ['Frames', (ok) => cell(ok.map((r) => r.scroll?.frames.totalFrames))],
    ['Janky %', (ok) => cell(ok.map((r) => r.scroll?.frames.jankyPercent))],
    ['p90 frame (ms)', (ok) => cell(ok.map((r) => r.scroll?.frames.p90Ms))],
    [
      `JS thread CPU %${cpuNote}`,
      (ok) => cpuCell(ok, (cpu) => cpu.threadsAliveAtBothSamples?.js),
    ],
    [`Process CPU %${cpuNote}`, (ok) => cpuCell(ok, (cpu) => cpu.total)],
    [
      'JS callbacks while scrolling',
      (ok) => cell(ok.map((r) => r.app.jsCallbacksDuringScroll)),
    ],
    [
      'Blank pages while scrolling',
      (ok) => cell(ok.map((r) => scrollDelta(r, 'placeholderPages'))),
    ],
    [
      'Blank page time while scrolling (ms)',
      (ok) => cell(ok.map((r) => scrollDelta(r, 'placeholderMs'))),
    ],
    ['Failures', (ok, group) => String(group.length - ok.length)],
  ];
  const rows = [
    `| Fixture | Library | ${columns.map(([title]) => title).join(' | ')} |`,
    `| --- | --- |${' ---: |'.repeat(columns.length)}`,
  ];
  for (const [key, group] of groups) {
    const ok = group.filter(succeeded);
    rows.push(
      `| ${key} | ${columns.map(([, value]) => value(ok, group)).join(' | ')} |`,
    );
  }
  const invalid = results.filter((r) => succeeded(r) && r.scroll?.cpu.invalid);
  if (invalid.length > 0) {
    rows.push('', 'Invalid CPU samples, left out of the medians:', '');
    for (const r of invalid)
      rows.push(
        `- ${r.library} × ${r.fixture} #${r.runId}: ${r.scroll.cpu.invalid}`,
      );
  }
  if (soak) {
    rows.push(
      '',
      '| Fixture | Library | PSS before scroll (MB) | after 1 min | after 5 min | end | peak |',
      '| --- | --- | ---: | ---: | ---: | ---: | ---: |',
    );
    const mb = (kb) => (kb == null ? '–' : round(kb / 1024));
    for (const r of results) {
      const values = succeeded(r)
        ? [
            mb(r.scroll?.pssBeforeScrollKb),
            mb(r.scroll?.pssAfter1MinKb),
            mb(r.scroll?.pssAfter5MinKb),
            mb(r.scroll?.pssEndKb),
            r.memory.peakPssMb ?? '–',
          ]
        : ['failed', '–', '–', '–', '–'];
      rows.push(`| ${r.fixture} | ${r.library} | ${values.join(' | ')} |`);
    }
  }
  return rows.join('\n');
}

const jumps = (results) => results.flatMap((result) => result.app.jumps);

/** A Better PDF counter's change over the scroll window; null when not tracked. */
function scrollDelta(result, field) {
  const end = (result.app.nativeStatsAtScrollEnd ?? result.app.nativeStats)?.[
    field
  ];
  const start = result.app.nativeStatsAtScrollStart?.[field];
  return end == null || start == null || end < 0 || start < 0
    ? null
    : end - start;
}
