// iOS's auto-scroll steps, built for macOS; Android's are in AutoScrollerTest.
import { beforeAll, describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const isMac = process.platform === 'darwin';
const packageDir = join(import.meta.dir, '../..');
const harness = join(
  mkdtempSync(join(tmpdir(), 'better-pdf-auto-scroller-')),
  'steps',
);

function steps(speed: number, hz: number, frames: number): number[] {
  const result = spawnSync(harness, [speed, hz, frames].map(String), {
    encoding: 'utf8',
  });
  return result.stdout.trim().split(' ').map(Number);
}

const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);

describe.skipIf(!isMac)('AutoScroller.swift', () => {
  beforeAll(() => {
    const result = spawnSync(
      'xcrun',
      [
        'swiftc',
        join(packageDir, 'ios/AutoScroller.swift'),
        join(import.meta.dir, 'main.swift'),
        '-o',
        harness,
      ],
      { encoding: 'utf8' },
    );
    if (result.status !== 0) throw new Error(result.stderr);
  }, 60_000);

  test('the distance follows the speed at any frame rate', () => {
    for (const hz of [30, 60, 120]) {
      for (const speed of [3, 15, 60, 180, 2400]) {
        const moved = sum(steps(speed, hz, 30 * hz));
        expect(Math.abs(moved - speed * 30)).toBeLessThanOrEqual(1);
      }
    }
  });

  test('slow speeds move one pixel at a time, evenly', () => {
    const moved = steps(15, 120, 1200);
    const at = moved.flatMap((pixels, frame) => (pixels > 0 ? [frame] : []));
    const gaps = at.slice(1).map((frame, index) => frame - at[index]!);
    expect(Math.max(...moved)).toBe(1);
    expect(Math.max(...gaps) - Math.min(...gaps)).toBeLessThanOrEqual(1);
  });

  test('whole pixels per frame stay the same in every frame', () => {
    expect(new Set(steps(180, 60, 600).slice(1))).toEqual(new Set([3]));
  });

  test('the first frame moves nothing and a stalled one does not jump', () => {
    expect(steps(100, 0.25, 1)).toEqual([0, 10]);
  });
});
