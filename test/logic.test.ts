import assert from 'node:assert/strict';
import test from 'node:test';
import { DEFAULT_RANGE, parseHeartRate, parseSpeedRange, parseTreadmillData, setSpeed, shortUuid } from '../src/ftms.ts';
import { isUpsideDown } from '../src/tilt.ts';
import { addToWorkout, AUTO_INTERVAL, clampSpeed, clockStart, newWorkout, nextAutoSpeed, restInWorkout, type HrSample, type Workout } from '../src/training.ts';

test('treadmill data: speed, distance, energy, time', () => {
  // flags 0x0484: distance + energy + elapsed; 6.50 km/h, 1234 m, 87 kcal, 725 s
  const b = [0x84, 0x04, 0x8a, 0x02, 0xd2, 0x04, 0x00, 87, 0, 0, 0, 0, 0xd5, 0x02];
  assert.deepEqual(parseTreadmillData(b), { speed: 6.5, distance: 1234, kcal: 87, elapsed: 725 });
});

test('treadmill data: both pace sizes, split packet, truncated packet', () => {
  assert.equal(parseTreadmillData([0x20, 0x04, 0x64, 0x00, 9, 60, 0]).elapsed, 60);
  assert.equal(parseTreadmillData([0x20, 0x04, 0x64, 0x00, 9, 9, 60, 0]).elapsed, 60);
  assert.deepEqual(parseTreadmillData([0x01, 0x04, 60, 0]), { elapsed: 60 });
  assert.deepEqual(parseTreadmillData([0x04, 0x00, 0x64, 0x00, 5]), { speed: 1 });
  assert.deepEqual(parseTreadmillData([]), {});
});

test('heart rate: 8 and 16 bit, no contact, no reading', () => {
  assert.equal(parseHeartRate([0x00, 128]), 128);
  assert.equal(parseHeartRate([0x01, 0x2c, 0x01]), 300);
  assert.equal(parseHeartRate([0x06, 128]), 128);
  assert.equal(parseHeartRate([0x04, 128]), null);
  assert.equal(parseHeartRate([0x00, 0]), null);
});

test('characteristic names: iOS short form, Android full form, other services', () => {
  assert.equal(shortUuid('2acd'), '2acd');
  assert.equal(shortUuid('2ACD'), '2acd');
  assert.equal(shortUuid('00002acd-0000-1000-8000-00805f9b34fb'), '2acd');
  assert.equal(shortUuid('00002acd-1212-efde-1523-785feabcd123'), '00002acd-1212-efde-1523-785feabcd123');
});

test('speed command and range', () => {
  assert.deepEqual(setSpeed(6.5), [0x02, 0x8a, 0x02]);
  assert.deepEqual(parseSpeedRange([80, 0, 0x78, 0x05, 10, 0]), { min: 0.8, max: 14, step: 0.1 });
  assert.deepEqual(parseSpeedRange([0, 0, 0, 0, 0, 0]), DEFAULT_RANGE);
  assert.equal(clampSpeed(6.34, DEFAULT_RANGE), 6.3);
  assert.equal(clampSpeed(20, DEFAULT_RANGE), 14);
  assert.equal(clampSpeed(0, DEFAULT_RANGE), 0.8);
});

test('auto speed settles on the target for runners of different fitness', () => {
  for (const gain of [7, 10, 15]) for (const lag of [30, 45, 60]) {
    const target = 135;
    let speed = 1, hr = 75, peak = 0;
    const samples: HrSample[] = [];
    const late: number[] = [];
    for (let s = 0; s < 1800; s++) {
      hr += (70 + gain * speed - hr) / lag;
      peak = Math.max(peak, hr);
      // the band reports 5 s late
      samples.push({ at: (s + 5) * 1000, bpm: Math.round(hr) });
      if (s > 0 && s % (AUTO_INTERVAL / 1000) === 0) {
        const seen = samples.filter((x) => x.at <= s * 1000);
        speed = clampSpeed(nextAutoSpeed({ speed, samples: seen, now: s * 1000, target, limit: 12 }), DEFAULT_RANGE);
      }
      if (s > 1200) late.push(hr);
    }
    const label = `gain ${gain}, lag ${lag}`;
    assert.ok(peak < target + 12, `${label}: peak ${peak}`);
    assert.ok(late.every((x) => Math.abs(x - target) <= 7), `${label}: ${Math.min(...late)}-${Math.max(...late)}`);
  }
});

test('auto speed: limits and safety', () => {
  const at = (bpm: number) => [{ at: 0, bpm }];
  const base = { now: 0, target: 130, limit: 8 };
  assert.equal(nextAutoSpeed({ ...base, speed: 8, samples: at(90) }), 8);
  assert.equal(nextAutoSpeed({ ...base, speed: 12, samples: at(90) }), 11);
  assert.equal(nextAutoSpeed({ ...base, speed: 6, samples: at(150) }), 5);
  assert.equal(nextAutoSpeed({ ...base, speed: 6, samples: at(131) }), 6);
  assert.equal(nextAutoSpeed({ ...base, speed: 6, samples: [] }), 6);
});

test('workout follows treadmill counters, also after a reset', () => {
  let w = addToWorkout(newWorkout(0), {}, { speed: 6, distance: 100, elapsed: 60, kcal: 5 }, 120, 1);
  w = addToWorkout(w, { distance: 100, elapsed: 60, kcal: 5 }, { speed: 6, distance: 110, elapsed: 66, kcal: 6 }, 130, 1);
  w = addToWorkout(w, { distance: 110, elapsed: 66, kcal: 6 }, { speed: 6, distance: 2, elapsed: 1, kcal: 0 }, null, 1);
  assert.deepEqual(w, {
    ...newWorkout(0),
    startedAt: 0, duration: 67, distance: 112, counted: 112, sinceCount: 0,
    // 1.7 m took a whole calorie, so the next 1.7 m do too, up to the next one of the treadmill.
    kcal: 6.999, countedKcal: 6, sinceKcal: 0, kcalSteps: [{ kcal: 1, metres: 6 / 3.6 }], hrSum: 250, hrCount: 2, hrMax: 130,
  });
  assert.equal(addToWorkout(newWorkout(0), {}, { speed: 3.6 }, null, 2).distance, 2);
});

test('distance grows between the 100 m steps of the treadmill counter', () => {
  // The belt really runs 3% slower or faster than the speed it reports.
  for (const real of [0.97, 1, 1.03]) {
    let w = newWorkout(0);
    let before = {};
    let metres = 0;
    for (let s = 0; s < 1800; s++) {
      metres += (6 / 3.6) * real;
      const now = { speed: 6, distance: Math.floor(metres / 100) * 100 };
      const next = addToWorkout(w, before, now, null, 1);
      assert.ok(next.distance >= w.distance, 'never goes back');
      assert.ok(Math.abs(next.distance - metres) < 6, `${next.distance} instead of ${metres}`);
      [w, before] = [next, now];
    }
    // A pause that clears the counter must not lose the metres after its last step.
    const after = addToWorkout(w, before, { speed: 0, distance: 0 }, null, 1);
    assert.equal(after.distance, w.distance);
    assert.ok(addToWorkout(after, { distance: 0 }, { speed: 6, distance: 0 }, null, 1).distance > w.distance);
  }
});

test('calories grow by tenths between the whole ones of the treadmill', () => {
  let w = newWorkout(0);
  let before = {};
  const seen = new Set<string>();
  for (let s = 1; s <= 900; s++) {
    const burned = s * 0.09;
    const now = { speed: 6, distance: Math.floor(s / 0.6), kcal: Math.floor(burned) };
    const next = addToWorkout(w, before, now, null, 1);
    assert.ok(next.kcal >= w.kcal, 'never goes back');
    assert.ok(Math.floor(next.kcal) === now.kcal, `${next.kcal}, treadmill ${now.kcal}`);
    if (burned > 5) assert.ok(Math.abs(next.kcal - burned) < 0.25, `${next.kcal} instead of ${burned}`);
    seen.add(next.kcal.toFixed(1));
    [w, before] = [next, now];
  }
  assert.ok(seen.size > 400);
  assert.equal(addToWorkout(newWorkout(0), {}, { speed: 6 }, null, 60).kcal, 0);
});

test('.9 kcal stays as long as the other tenths, also after changes of speed', () => {
  // A treadmill that burns by time as well as by distance. Its counter starts with a part of a calorie.
  let w = newWorkout(0);
  let before = { kcal: 0 };
  let burned = 0.7;
  const shown = { nine: 0, other: 0 };
  for (let i = 0; i < 4800; i++) {
    const speed = [4, 8, 5, 10][Math.floor(i / 1200)];
    burned += (2.5 + speed * 0.6) / 240;
    const now = { speed, kcal: Math.floor(burned) };
    w = addToWorkout(w, before, now, null, 0.25);
    before = now;
    shown[w.kcal.toFixed(1).endsWith('9') ? 'nine' : 'other']++;
  }
  const ratio = shown.nine / (shown.other / 9);
  assert.ok(ratio > 0.8 && ratio < 1.2, `.9 stays ${ratio.toFixed(2)} times as long`);
});

test('.9 kcal does not wait when the treadmill counts unevenly', () => {
  let w = newWorkout(0);
  let before = { kcal: 0 };
  let waited = 0;
  let longest = 0;
  for (let s = 1; s <= 600; s++) {
    // Calories that take 9, 18 and 18 s in turn.
    const now = { speed: 4, kcal: Math.floor(s / 45) * 3 + (s % 45 >= 27 ? 2 : s % 45 >= 9 ? 1 : 0) };
    w = addToWorkout(w, before, now, null, 1);
    before = now;
    waited = w.kcal.toFixed(1).endsWith('9') ? waited + 1 : 0;
    if (s > 60) longest = Math.max(longest, waited);
  }
  assert.ok(longest <= 3, `.9 stays ${longest} s`);
});

test('calories grow evenly also when the treadmill counts several at once', () => {
  // Like the distance, only every 100 m. The second workout starts with what the first one learned.
  const walk = (learned: Workout['kcalSteps']) => {
    let w = newWorkout(0, learned);
    let before = { kcal: 0 };
    let same = 0;
    let longest = 0;
    let worst = 0;
    const from = learned.length ? 0 : 200;
    for (let s = 1; s <= 1200; s++) {
      const metres = s * (5 / 3.6);
      const now = { speed: 5, kcal: Math.floor(Math.floor(metres / 100) * 5.8) };
      const next = addToWorkout(w, before, now, null, 1);
      same = next.kcal === w.kcal ? same + 1 : 0;
      if (s > from) {
        longest = Math.max(longest, same);
        worst = Math.max(worst, Math.abs(next.kcal - metres * 0.058));
      }
      [w, before] = [next, now];
    }
    assert.ok(longest <= 12, `stands still for ${longest} s`);
    assert.ok(worst < 1.3, `${worst} kcal off`);
    return w.kcalSteps;
  };
  const learned = walk([]);
  assert.equal(learned.length, 3);
  walk(learned);
});

test('the clock agrees with the treadmill, whenever its packets come', () => {
  const began = 5_000_000;
  for (const phase of [50, 500, 950]) {
    for (const period of [1000, 1013, 700]) {
      const offsets: number[] = [];
      for (let i = 0; i < 60; i++) {
        const at = began + phase + i * period;
        offsets.push(at - Math.floor((at - began) / 1000) * 1000 + (i === 20 ? 3000 : 0)); // one packet is late
      }
      const wrong = Math.abs(clockStart(offsets) - began);
      assert.ok(wrong <= (period === 1000 ? 500 : 250), `${phase}/${period}: ${wrong} ms`);
    }
  }
});

test('phone upside down: standing, leaning, on its side, flat', () => {
  assert.equal(isUpsideDown(false, 0, 1), true);
  assert.equal(isUpsideDown(false, 0.1, 0.4), true, 'leaning back on the console');
  assert.equal(isUpsideDown(true, 0, -1), false);
  assert.equal(isUpsideDown(true, -1, 0.1), false, 'on its side');
  for (const was of [true, false]) {
    assert.equal(isUpsideDown(was, 0.02, 0.05), was, 'flat');
    assert.equal(isUpsideDown(was, 0.7, 0.7), was, 'half way');
  }
});

test('a pause on a moving belt adds nothing and does not spoil the next step of the counters', () => {
  let w = newWorkout(0);
  let before = { speed: 3.6, distance: 0, kcal: 0, elapsed: 0 };
  let metres = 0;
  const go = (seconds: number, paused: boolean) => {
    for (let i = 0; i < seconds; i++) {
      metres++;
      const now = { speed: 3.6, distance: Math.floor(metres / 100) * 100, kcal: Math.floor(metres / 20), elapsed: metres };
      w = paused ? restInWorkout(w, before, now, 1) : addToWorkout(w, before, now, null, 1);
      before = now;
    }
  };
  go(60, false);
  const { distance, kcal, duration } = w;
  go(70, true); // the counter passes 100 m
  assert.deepEqual([w.distance, w.kcal, w.duration], [distance, kcal, duration]);
  go(180, false);
  assert.equal(Math.round(w.distance), 240);
  assert.equal(w.duration, 240);
  assert.ok(Math.abs(w.kcal - 12) <= 1, String(w.kcal));
});
