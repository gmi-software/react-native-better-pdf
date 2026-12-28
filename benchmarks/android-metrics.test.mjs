import { describe, expect, test } from 'bun:test';
import {
  cpuUsage,
  median,
  parseCpuSnapshot,
  parseRefreshRate,
  parseStat,
  peakPssMb,
  summarize,
} from './android-metrics.mjs';

const CLOCK_TICKS = 100;

/** A `/proc/.../stat` line with `ticks` split over utime and stime. */
const stat = (id, name, ticks, startTime = 500) =>
  `${id} (${name}) S 1 1 0 0 -1 0 9 0 9 0 ${ticks - 1} 1 0 0 20 0 3 0 ${startTime} 9 9`;

/** What `cpuSnapshotCommand` prints. */
const snapshot = (uptime, process, threads) =>
  parseCpuSnapshot(
    `${uptime} 999.00\npid ${process.split(' ')[0]}\n${process}\nthreads\n${threads.join('\n')}\n`,
  );

describe('parseStat', () => {
  test('reads a line from a device (Android 7)', () => {
    expect(
      parseStat(
        '1251 (ndroid.systemui) S 920 920 0 0 -1 1077936448 19841 0 128 0 213 61 0 0 20 0 32 0 594 1360531456 40472 18446744073709551615 1 1 0 0 0 0 4612 0 34040 18446744073709551615 0 0 17 0 0 0 31 0 0 0 0 0 ',
      ),
    ).toEqual({
      id: 1251,
      name: 'ndroid.systemui',
      ticks: 274,
      startTime: 594,
    });
  });

  test('takes a name with spaces and parentheses whole', () => {
    expect(parseStat(stat(7, 'a) R 1 (b) c', 40))).toEqual({
      id: 7,
      name: 'a) R 1 (b) c',
      ticks: 40,
      startTime: 500,
    });
  });

  test('is null for anything else', () => {
    for (const line of ['', 'cpu  1 2 3', '12 (cut) S 1', 'No such file'])
      expect(parseStat(line)).toBeNull();
  });
});

describe('cpuUsage', () => {
  // A render thread with 700 ticks exits between the samples, after 50 more.
  const before = snapshot(100, stat(10, 'app', 1000), [
    stat(10, 'app', 200),
    stat(11, 'PDF renderer', 700),
    stat(12, 'mqt_v_js', 100),
  ]);
  const after = snapshot(110, stat(10, 'app', 1190), [
    stat(10, 'app', 320),
    stat(12, 'mqt_v_js', 120),
    stat(13, 'late', 30),
  ]);

  test('keeps the time of a thread that exited', () => {
    expect(cpuUsage(before, after, CLOCK_TICKS)).toEqual({
      invalid: null,
      total: 19,
      threadsAliveAtBothSamples: { main: 12, js: 2 },
      unattributed: 5,
    });
  });

  test('summing the live threads, as before 1.3.3, went negative', () => {
    const live = ({ threads }) =>
      threads.reduce((sum, thread) => sum + thread.ticks, 0);
    expect(live(after) - live(before)).toBe(-530);
  });

  test('does not match a reused thread id', () => {
    const reused = snapshot(110, stat(10, 'app', 1190), [
      stat(10, 'app', 320),
      stat(12, 'other', 5, 900),
    ]);
    expect(
      cpuUsage(before, reused, CLOCK_TICKS).threadsAliveAtBothSamples,
    ).toEqual({ main: 12 });
  });

  test.each([
    ['another pid', snapshot(110, stat(20, 'app', 1190), []), /restarted/],
    [
      'the same pid, started later',
      snapshot(110, stat(10, 'app', 1190, 900), []),
      /restarted/,
    ],
    ['no process', parseCpuSnapshot('110 9\npid \nthreads\n'), /2nd sample/],
    ['no sample', null, /2nd sample/],
    ['no time passed', snapshot(100, stat(10, 'app', 1190), []), /interval/],
    ['time going back', snapshot(99, stat(10, 'app', 1190), []), /interval/],
    [
      'no uptime',
      parseCpuSnapshot(`pid 10\n${stat(10, 'app', 1190)}\nthreads\n`),
      /interval/,
    ],
    ['fewer ticks', snapshot(110, stat(10, 'app', 900), []), /backwards/],
    [
      'a thread with fewer ticks',
      snapshot(110, stat(10, 'app', 1190), [stat(12, 'mqt_v_js', 50)]),
      /backwards/,
    ],
  ])('is invalid, without a number: %s', (_, second, reason) => {
    const usage = cpuUsage(before, second, CLOCK_TICKS);
    expect(usage.invalid).toMatch(reason);
    expect(usage.total).toBeNull();
    expect(usage.threadsAliveAtBothSamples).toBeNull();
  });

  test('is invalid without a first sample', () => {
    expect(cpuUsage(null, after, CLOCK_TICKS).invalid).toMatch(/1st sample/);
  });
});

test('median: odd, even and empty', () => {
  expect(median([3, 1, 2])).toBe(2);
  expect(median([4, 1, 2, 3])).toBe(2.5);
  expect(median([])).toBeNull();
  expect(median([null, undefined, NaN, 5])).toBe(5);
});

test('peakPssMb has no value without samples', () => {
  expect(peakPssMb([{ kb: 1024 }, { kb: 3072 }, { kb: 2048 }])).toBe(3);
  expect(peakPssMb([])).toBeNull();
});

test('parseRefreshRate: named, by mode, missing', () => {
  expect(
    parseRefreshRate('DisplayInfo{"x", mode 1, renderFrameRate 60.000004, y}'),
  ).toBe(60);
  expect(
    parseRefreshRate(
      'DisplayInfo{"x", mode 2, defaultMode 1, modes [{id=1, width=1080, height=2400, fps=60.0}, {id=2, width=1080, height=2400, fps=120.0}]}',
    ),
  ).toBe(120);
  expect(parseRefreshRate('nothing')).toBeNull();
});

describe('summarize', () => {
  const run = (runId, { cpu = 90, invalid = null, pss = 100, error } = {}) => ({
    library: 'better',
    fixture: 'large',
    runId,
    app: error ? { error } : { timeToLoadMs: 70 + runId, jumps: [] },
    scroll: error
      ? null
      : {
          frames: { totalFrames: 500 },
          cpu: {
            invalid,
            total: invalid ? null : cpu,
            threadsAliveAtBothSamples: invalid ? null : { js: 2 },
          },
        },
    memory: { peakPssMb: pss },
  });
  /** The first row's cells by column title. */
  const row = (results, options) => {
    const [titles, , values] = summarize(results, options)
      .split('\n')
      .map((line) => line.split('|').map((text) => text.trim()));
    return Object.fromEntries(titles.map((title, i) => [title, values[i]]));
  };
  const cpuPass = { memorySampling: false };

  test('takes medians over the runs', () => {
    const cells = row([run(1, { cpu: 80 }), run(2)], cpuPass);
    expect(cells['Load (ms)']).toBe('71.5');
    expect(cells['Process CPU %']).toBe('85');
  });

  test('leaves invalid CPU out of the median and shows it', () => {
    const results = [run(1), run(2, { invalid: 'it restarted' }), run(3)];
    expect(row(results, cpuPass)['Process CPU %']).toBe('90 (1 of 3 invalid)');
    expect(summarize(results)).toContain('better × large #2: it restarted');
    expect(
      row([run(1, { invalid: 'it restarted' })], cpuPass)['Process CPU %'],
    ).toBe('1 of 1 invalid');
  });

  test('a missing thread is no invalid sample', () => {
    const noJs = run(1);
    noJs.scroll.cpu.threadsAliveAtBothSamples = {};
    const cells = row([noJs], cpuPass);
    expect(cells['JS thread CPU %']).toBe('–');
    expect(cells['Process CPU %']).toBe('90');
  });

  test('counts a failed run, and nothing else of it', () => {
    const cells = row([run(1), run(2, { error: 'timeout', pss: 900 })]);
    expect(cells['Peak PSS (MB)']).toBe('100');
    expect(cells['Load (ms)']).toBe('71');
    expect(cells.Failures).toBe('1');
    const failed = row([run(1, { error: 'timeout', pss: 900 })]);
    expect(failed['Peak PSS (MB)']).toBe('–');
  });

  test('says when memory sampling is in the CPU figure', () => {
    expect(summarize([run(1)])).toContain(
      'Process CPU %, incl. memory sampling',
    );
  });
});
