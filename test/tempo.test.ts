import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';

registerHooks({ resolve: (specifier, context, next) => next(/^\.\/\w+$/.test(specifier) ? `${specifier}.ts` : specifier, context) });
const { musicPlan, sections } = await import('../src/tempo.ts');

/** A drum with some noise, as the native module would read it. `bpm` by the second. */
function drum(seconds: number, bpm: (second: number) => number) {
  let seed = 1;
  const noise = () => (seed = (seed * 16807) % 2147483647) / 2147483647 / 100;
  const loudness: number[] = [];
  let beats = 0;
  for (let i = 0; i < seconds * 100; i++) {
    beats += bpm(i / 100) / 6000;
    const hit = beats % 1 < 0.03 ? 1 : 0;
    loudness.push(noise() + hit, noise() + hit * 0.3, noise());
  }
  return sections(loudness, seconds);
}
const near = (actual: number, expected: number, error: number) =>
  assert.ok(Math.abs(actual - expected) <= error, `${actual} is not ${expected}`);

test('a steady song is one part, a slow or a fast one is walked at its double or half', () => {
  for (const [bpm, steps] of [[118, 118], [70, 140], [172, 86]]) {
    const parts = drum(120, () => bpm);
    assert.equal(parts.length, 1);
    near(parts[0].bpm, steps, 1);
    assert.equal(parts[0].seconds, 120);
  }
});

test('a song that changes its tempo is cut where it changes', () => {
  const parts = drum(150, (second) => (second < 60 ? 100 : second < 110 ? 130 : 110));
  assert.equal(parts.length, 3);
  parts.forEach(({ from, bpm }, i) => {
    near(from, [0, 60, 110][i], 5);
    near(bpm, [100, 130, 110][i], 2);
  });
});

test('no beat and a few seconds of sound do no harm', () => {
  assert.equal(sections(new Array(9000).fill(0), 30).length, 1);
  assert.equal(sections([], 0).length, 1);
  assert.equal(drum(5, () => 120).length, 1);
});

test('a plan: a speed for the step, the limit, and the time of each part', () => {
  const song = (file: string, ...bpms: number[]) =>
    ({ file, name: file, seconds: bpms.length * 60 + 0.4, sections: bpms.map((bpm, i) => ({ from: i * 60, seconds: 60, bpm })) });
  const { stages } = musicPlan([song('a', 100, 120), song('b', 140, 150), song('c', 120)], 5.5, 6, { min: 0.8, max: 14, step: 0.1 });
  assert.deepEqual(
    stages.map((stage) => [stage.song!.file, stage.song!.from, stage.goal.value, stage.speed]),
    [['a', 0, 60, 3.8], ['a', 60, 60, 5.5], ['b', 0, 120, 6], ['c', 0, 60, 5.5]],
  );
});

test('a song without a known tempo keeps the speed of the one before', () => {
  const song = (file: string, bpm?: number) =>
    ({ file, name: file, seconds: 60, sections: bpm ? [{ from: 0, seconds: 60, bpm }] : [] });
  const { stages } = musicPlan([song('a'), song('b', 100), song('c')], 5, 6, { min: 0.8, max: 14, step: 0.1 });
  assert.deepEqual(stages.map((stage) => [stage.goal.value, stage.speed]), [[60, 5], [60, 3.5], [60, 3.5]]);
});
