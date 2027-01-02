import type { Song } from './tempo';
import { progress, stageResults, WARNING, type Goal, type HourGoal, type Plan, type Stage, type Workout } from './training';

export const decimal = (value: number, digits = 1) => value.toFixed(digits).replace('.', ',');

/** Rounded down, or .9 would show from .85 and the next whole calorie before the treadmill counts it. */
export const calories = (kcal: number) => decimal(Math.floor(kcal * 10 + 1e-6) / 10);

export const short = (value: number) => String(value).replace('.', ',');

export const clock = (seconds: number) => {
  const s = Math.floor(seconds);
  const pad = (n: number) => String(n).padStart(2, '0');
  const minutes = `${pad(Math.floor(s / 60) % 60)}:${pad(s % 60)}`;
  return s >= 3600 ? `${Math.floor(s / 3600)}:${minutes}` : minutes;
};

export const GOALS = {
  duration: { label: 'Czas', unit: 'min', text: (s: number) => String(s / 60) },
  distance: { label: 'Dystans', unit: 'km', text: (m: number) => decimal(m / 1000) },
  kcal: { label: 'Kalorie', unit: 'kcal', text: String },
};

export const hour = (time: number) => new Date(time).toLocaleTimeString('pl-PL', { hour: '2-digit', minute: '2-digit' });

export const dateText = (time: number) => new Date(time).toLocaleString('pl-PL', { dateStyle: 'medium', timeStyle: 'short' });

/** By calendar days: a workout at 23:50 was yesterday ten minutes later. */
export function agoText(time: number) {
  const midnight = (t: number) => new Date(t).setHours(0, 0, 0, 0);
  // Rounded, because a day with a clock change lasts 23 or 25 hours.
  const days = Math.round((midnight(Date.now()) - midnight(time)) / 86_400_000);
  if (days < 0 || days > 6) return dateText(time);
  return `${['dzisiaj', 'wczoraj'][days] ?? `${days} dni temu`} o ${hour(time)}`;
}

export const goalText = ({ kind, value }: Goal | HourGoal) =>
  (kind === 'hour' ? `do ${hour(value)}` : `${GOALS[kind].text(value)} ${GOALS[kind].unit}`);

export const targetText = ({ by, speed, targetHr }: Stage) =>
  (by === 'speed' ? `${decimal(speed)} km/h` : `tętno ${targetHr}`);

export const planName = (plan: Plan) => plan.name.trim() || 'Trening';

export function planText({ stages, rounds }: Plan) {
  const total = stages.reduce((sum, { goal }) => sum + (goal.kind === 'duration' ? goal.value : NaN), 0) * rounds;
  return [
    `etapy: ${stages.length}`, rounds > 1 && `powtórzenia: ${rounds}`, !Number.isNaN(total) && clock(total),
  ].filter(Boolean).join(' · ');
}

export function leftText(kind: Goal['kind'], left: number) {
  if (kind === 'distance') return `${decimal(left / 1000, 2)} km`;
  if (kind === 'kcal') return `${calories(left)} kcal`;
  return clock(Math.ceil(left));
}

const cut = (text: string, length: number) => (text.length > length ? `${text.slice(0, length - 1).trim()}…` : text);

/** The current stage in words, or null for a workout without a plan. `doing` replaces its target. */
export function stageText(workout: Workout, speed: number, doing?: string) {
  const p = progress(workout, speed);
  if (!p) return null;
  if (p.done) return { title: 'Trening ukończony', note: 'Taśma jedzie dalej do STOP' };
  const left = leftText(p.stage.goal.kind, p.left);
  const song = p.stage.song?.name;
  return {
    title: `${song ? cut(song, 22) : `Etap ${p.index + 1}/${p.total}`} · ${doing ?? targetText(p.stage)}`,
    note: p.next && p.seconds <= WARNING ? `Za ${Math.max(1, Math.ceil(p.seconds))} s: ${targetText(p.next)}`
      : `zostało ${left}${p.next ? ` · potem ${targetText(p.next)}` : ''}`,
  };
}

/** Its length, tempo and the speeds of its stages in the plan. */
export function songText({ file, seconds, sections }: Song, plan: Plan | null) {
  const range = (values: number[], text: (value: number) => string) => {
    const [low, high] = [Math.min(...values), Math.max(...values)];
    return low === high ? text(low) : `${text(low)}–${text(high)}`;
  };
  const speeds = plan?.stages.filter(({ song }) => song?.file === file).map(({ speed }) => speed) ?? [];
  const tempo = sections.length ? `${range(sections.map(({ bpm }) => bpm), String)}/min` : 'tempo nieznane';
  return `${clock(seconds)} · ${tempo} · ${range(speeds, decimal)} km/h`;
}

/** km/h */
export const averageSpeed = (w: Workout) => (w.duration > 0 ? (w.distance / w.duration) * 3.6 : 0);
export const averageHr = (w: Workout) => Math.round(w.hrSum / w.hrCount);

/** For sharing. */
export const resultsText = (w: Workout) => [
  `${w.plan ? planName(w.plan) : 'Trening'} na bieżni, ${dateText(w.startedAt)}`,
  `Czas: ${clock(w.duration)}`,
  `Dystans: ${decimal(w.distance / 1000, 2)} km`,
  `Średnia prędkość: ${decimal(averageSpeed(w))} km/h`,
  `Kalorie: ${calories(w.kcal)} kcal`,
  w.hrCount > 0 && `Tętno: średnio ${averageHr(w)}, maks. ${w.hrMax}`,
  ...stageResults(w).map(({ stage, duration, distance }, i) =>
    `${i + 1}. ${targetText(stage)}: ${clock(duration)}, ${decimal(distance / 1000, 2)} km`),
].filter(Boolean).join('\n');
