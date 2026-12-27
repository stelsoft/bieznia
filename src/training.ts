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

/** One change of the calorie counter: by how many, and after how many metres. */
export type KcalStep = { kcal: number; metres: number };

export type Workout = {
  startedAt: number;
  duration: number; // s
  distance: number; // m
  /** Metres confirmed by the treadmill counter, and metres added from the speed since it last changed. */
  counted: number;
  sinceCount: number;
  kcal: number;
  /** Calories confirmed by the treadmill counter, metres since it last changed, and its last 3 changes. */
  countedKcal: number;
  sinceKcal: number;
  kcalSteps: KcalStep[];
  hrSum: number;
  hrCount: number;
  hrMax: number;
};

/** What to reach in one workout, in the units of `Workout`. */
export type Goal = { kind: 'duration' | 'distance' | 'kcal'; value: number };

export const GOAL_KINDS = ['duration', 'distance', 'kcal'] as const;
const GOAL_STEPS = { duration: 60, distance: 100, kcal: 10 };
export const FIRST_GOALS = { duration: 1800, distance: 3000, kcal: 200 };

export const movedGoal = ({ kind, value }: Goal, direction: 1 | -1): Goal => {
  const step = GOAL_STEPS[kind];
  return { kind, value: Math.min(step * 600, Math.max(step, value + direction * step)) };
};

/** `kcalSteps` are the ones learned from this treadmill before. */
export const newWorkout = (startedAt: number, kcalSteps: KcalStep[] = []): Workout => ({
  startedAt, duration: 0, distance: 0, counted: 0, sinceCount: 0,
  kcal: 0, countedKcal: 0, sinceKcal: 0, kcalSteps, hrSum: 0, hrCount: 0, hrMax: 0,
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

  // The treadmill counts calories in steps, of one or of several at once. The metres fill the gaps as in the steps before.
  const kcalStep = now.kcal === undefined ? 0 : gained(before.kcal, now.kcal);
  const kcalReset = (now.kcal ?? 0) < (before.kcal ?? 0);
  const countedKcal = (kcalReset ? w.kcal : w.countedKcal) + kcalStep;
  const metres = w.sinceKcal + (speed / 3.6) * seconds;
  const sinceKcal = kcalReset || kcalStep ? 0 : metres;
  // The first number and the one after a break in the connection say nothing about the pace.
  const steady = before.kcal !== undefined && !kcalReset && seconds > 0 && seconds < 5;
  const kcalSteps = kcalStep && steady ? [...w.kcalSteps.slice(-2), { kcal: kcalStep, metres }] : w.kcalSteps;
  const total = (key: keyof KcalStep) => kcalSteps.reduce((sum, step) => sum + step[key], 0);
  const pace = kcalSteps.length ? total('metres') / total('kcal') : 17;
  const most = Math.max(1, ...kcalSteps.map((s) => s.kcal)) - 0.001;
  // Ahead of the treadmill the number slows down instead of waiting for it.
  const ahead = w.kcal - (countedKcal + sinceKcal / pace);
  const burned = (((speed / 3.6) * seconds) / pace) * (ahead > 0.1 ? 0.5 : 1);
  const kcal = now.kcal === undefined ? w.kcal
    : Math.max(w.kcal, countedKcal, Math.min(countedKcal + most, w.kcal + burned));
  return {
    ...w,
    duration: w.duration + (now.elapsed !== undefined ? gained(before.elapsed, now.elapsed) : speed > 0 ? seconds : 0),
    distance,
    counted,
    sinceCount,
    kcal,
    countedKcal,
    sinceKcal,
    kcalSteps,
    hrSum: w.hrSum + (bpm ?? 0),
    hrCount: w.hrCount + (bpm ? 1 : 0),
    hrMax: Math.max(w.hrMax, bpm ?? 0),
  };
}
