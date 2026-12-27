import type { SpeedRange, TreadmillData } from './ftms';

export type HrSample = { at: number; bpm: number };

export const AUTO_INTERVAL = 15_000;

const mean = (samples: HrSample[]) => samples.reduce((sum, s) => sum + s.bpm, 0) / samples.length;

export function clampSpeed(kmh: number, { min, max, step }: SpeedRange) {
  const stepped = Math.round((Math.round(kmh / step) * step) * 100) / 100;
  return Math.min(max, Math.max(min, stepped));
}

/** Next belt speed for the target heart rate. Call it every AUTO_INTERVAL. */
export function nextAutoSpeed(p: {
  speed: number;
  samples: HrSample[];
  now: number;
  target: number;
  limit: number;
}) {
  const age = (s: HrSample) => p.now - s.at;
  const recent = p.samples.filter((s) => age(s) <= 5_000);
  if (!recent.length) return p.speed;
  const earlier = p.samples.filter((s) => age(s) >= 15_000 && age(s) <= 25_000);
  const hr = mean(recent);
  // Heart rate follows speed with a delay, so steer by where it is heading.
  const error = p.target - (hr + (earlier.length ? hr - mean(earlier) : 0));

  let delta = Math.abs(error) <= 3 ? 0 : Math.min(0.3, Math.max(-0.6, error * 0.03));
  if (hr >= p.target + 15) delta = -1;
  // Never brake by more than 1 km/h at once, even when the limit has just been lowered.
  return Math.max(Math.min(p.speed + delta, p.limit), p.speed - 1);
}

/**
 * The moment at which the treadmill clock showed zero, from arrival times of packets less the whole seconds they carry.
 * Each packet comes up to a second after its second began, so the start lies between the latest one less a second and the earliest.
 */
export function clockStart(offsets: number[]) {
  const sorted = [...offsets].sort((a, b) => a - b);
  const earliest = sorted[0];
  // The top tenth may be packets that Bluetooth held up.
  const latest = Math.min(sorted[Math.floor((sorted.length - 1) * 0.9)], earliest + 1000);
  return (earliest + latest - 1000) / 2;
}

export type Workout = {
  startedAt: number;
  duration: number; // s
  distance: number; // m
  /** Metres confirmed by the treadmill counter, and metres added from the speed since it last changed. */
  counted: number;
  sinceCount: number;
  kcal: number;
  /** Calories confirmed by the treadmill counter, metres since it last changed, and metres that each of the last 3 took. */
  countedKcal: number;
  sinceKcal: number;
  kcalMetres: number[];
  hrSum: number;
  hrCount: number;
  hrMax: number;
};

export const newWorkout = (startedAt: number): Workout => ({
  startedAt, duration: 0, distance: 0, counted: 0, sinceCount: 0,
  kcal: 0, countedKcal: 0, sinceKcal: 0, kcalMetres: [], hrSum: 0, hrCount: 0, hrMax: 0,
});

// The treadmill resets its counters on every start, so a drop means counting from zero again.
const gained = (before: number | undefined, now: number) =>
  before === undefined || now < before ? now : now - before;

export function addToWorkout(
  w: Workout, before: TreadmillData, now: TreadmillData, bpm: number | null, seconds: number,
): Workout {
  const speed = now.speed ?? 0;
  // The counter can move in steps as large as 100 m, so the speed fills the gaps between them.
  const step = now.distance === undefined ? 0 : gained(before.distance, now.distance);
  const reset = (now.distance ?? 0) < (before.distance ?? 0);
  const counted = (reset ? w.distance : w.counted) + step;
  const sinceCount = reset || step ? 0 : w.sinceCount + (speed / 3.6) * seconds;
  const distance = Math.max(w.distance, counted + sinceCount);

  // Whole calories come from the treadmill, the tenths from the metres that the latest calories took.
  const kcalStep = now.kcal === undefined ? 0 : gained(before.kcal, now.kcal);
  const kcalReset = (now.kcal ?? 0) < (before.kcal ?? 0);
  const countedKcal = (kcalReset ? w.kcal : w.countedKcal) + kcalStep;
  const metres = w.sinceKcal + (speed / 3.6) * seconds;
  const sinceKcal = kcalReset || kcalStep ? 0 : metres;
  // A larger step comes after a break in the connection and says nothing about the rate.
  const kcalMetres = kcalStep === 1 && !kcalReset ? [...w.kcalMetres.slice(-2), metres] : w.kcalMetres;
  // The treadmill counts unevenly. The pace of the longest calorie may skip a tenth, but does not get stuck on .9.
  const pace = kcalMetres.length ? Math.max(...kcalMetres) : 17;
  // Rounded down, or .9 would show from .85 and stay longer than the others.
  const tenths = now.kcal === undefined ? 0 : Math.min(9, Math.floor((sinceKcal / pace) * 10)) / 10;
  return {
    ...w,
    duration: w.duration + (now.elapsed !== undefined ? gained(before.elapsed, now.elapsed) : speed > 0 ? seconds : 0),
    distance,
    counted,
    sinceCount,
    kcal: Math.max(w.kcal, countedKcal + tenths),
    countedKcal,
    sinceKcal,
    kcalMetres,
    hrSum: w.hrSum + (bpm ?? 0),
    hrCount: w.hrCount + (bpm ? 1 : 0),
    hrMax: Math.max(w.hrMax, bpm ?? 0),
  };
}
