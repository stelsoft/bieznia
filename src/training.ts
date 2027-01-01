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
  plan?: Plan;
  /** One for each stage that began, and one more for the end of the last. Older files have none. */
  marks: Mark[];
};

/** What to reach in one workout, in the units of `Workout`. */
export type Goal = {
  kind: 'duration' | 'distance' | 'kcal';
  value: number;
  /** Set during the workout: how much of it was still to go then. */
  amount?: number;
};

/** Of the day, for one workout only. `value` is a time stamp. */
export type HourGoal = { kind: 'hour'; value: number };

export const GOAL_KINDS = ['duration', 'distance', 'kcal'] as const;
export const GOAL_STEPS = { duration: 60, distance: 100, kcal: 10 };
export const FIRST_GOALS = { duration: 900, distance: 1000, kcal: 100 };

export const movedGoal = ({ kind, value }: Goal, direction: 1 | -1): Goal => {
  const step = GOAL_STEPS[kind];
  return { kind, value: Math.min(step * 600, Math.max(step, value + direction * step)) };
};

/** Seconds before the next stage. */
export const WARNING = 5;

export type Stage = {
  goal: Goal;
  /** A steady speed, or the target heart rate with its own speed limit. */
  by: 'speed' | 'hr';
  speed: number;
  targetHr: number;
  limit: number;
  /** What plays during it, and from which second. */
  song?: { file: string; name: string; from: number };
};

/** A saved training: the stages one after another, all of them `rounds` times. */
export type Plan = { name: string; rounds: number; stages: Stage[] };

export const FIRST_LENGTHS = { duration: 300, distance: 500, kcal: 50 };
export const FIRST_STAGE: Stage = {
  goal: { kind: 'duration', value: FIRST_LENGTHS.duration }, by: 'speed', speed: 5, targetHr: 120, limit: 6,
};

/** Like `movedGoal`, but the shorter the time, the finer the steps. */
export function movedLength(goal: Goal, direction: 1 | -1): Goal {
  if (goal.kind !== 'duration') return movedGoal(goal, direction);
  const from = direction > 0 ? goal.value : goal.value - 1;
  const step = from < 120 ? 10 : from < 600 ? 30 : 60;
  return { kind: 'duration', value: Math.min(36_000, Math.max(10, goal.value + direction * step)) };
}

type Totals = Pick<Workout, 'duration' | 'distance' | 'kcal' | 'hrSum' | 'hrCount'>;
/** Totals of the workout at the moment a stage began, and what pauses on a moving belt added since: not a part of the stage. */
export type Mark = Totals & { rest?: Totals };

export const nextMark = ({ duration, distance, kcal, hrSum, hrCount }: Workout): Mark =>
  ({ duration, distance, kcal, hrSum, hrCount });

const since = (mark: Mark, now: Totals, key: keyof Totals) => now[key] - mark[key] - (mark.rest?.[key] ?? 0);

/** A pause on a moving belt: the workout goes on like the counters of the treadmill, only its stage waits. */
export function restInStage(before: Workout, now: Workout): Workout {
  const mark = now.marks.at(-1)!;
  const added = (key: keyof Totals) => (mark.rest?.[key] ?? 0) + now[key] - before[key];
  const rest = {
    duration: added('duration'), distance: added('distance'), kcal: added('kcal'), hrSum: added('hrSum'), hrCount: added('hrCount'),
  };
  return { ...now, marks: [...now.marks.slice(0, -1), { ...mark, rest }] };
}

/** Where the workout is in its plan. After the last stage that stage stays the current one, `done`. */
export function progress(w: Workout, speed: number) {
  if (!w.plan) return null;
  const { stages, rounds } = w.plan;
  const total = stages.length * rounds;
  const done = w.marks.length > total;
  const index = Math.min(w.marks.length, total) - 1;
  const stage = stages[index % stages.length];
  const { kind, value } = stage.goal;
  const passed = since(w.marks[index], w, kind);
  const left = done ? 0 : Math.max(0, value - passed);
  const perSecond = kind === 'duration' ? 1 : kind === 'distance' ? speed / 3.6
    : passed / since(w.marks[index], w, 'duration');
  return {
    index, total, stage, left, done,
    next: index + 1 < total ? stages[(index + 1) % stages.length] : null,
    /** Until the end of the stage, estimated from the pace. */
    seconds: perSecond > 0 ? left / perSecond : Infinity,
  };
}

/** What was done in each stage that began. */
export function stageResults(w: Workout) {
  if (!w.plan) return [];
  const { stages, rounds } = w.plan;
  return w.marks.slice(0, stages.length * rounds).map((from, i) => {
    const to = w.marks[i + 1] ?? w;
    const beats = since(from, to, 'hrCount');
    return {
      stage: stages[i % stages.length],
      duration: since(from, to, 'duration'),
      distance: since(from, to, 'distance'),
      hr: beats > 0 ? Math.round(since(from, to, 'hrSum') / beats) : null,
    };
  });
}

/** `kcalSteps` are the ones learned from this treadmill before. */
export const newWorkout = (startedAt: number, kcalSteps: KcalStep[] = [], plan?: Plan): Workout => ({
  startedAt, duration: 0, distance: 0, counted: 0, sinceCount: 0,
  kcal: 0, countedKcal: 0, sinceKcal: 0, kcalSteps, hrSum: 0, hrCount: 0, hrMax: 0,
  plan, marks: [{ duration: 0, distance: 0, kcal: 0, hrSum: 0, hrCount: 0 }],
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
