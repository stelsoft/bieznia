import { clampSpeed, FIRST_STAGE, type Plan, type Stage } from './training';
import type { SpeedRange } from './ftms';

/** Steps a minute that music can set. Each tempo has exactly one octave in it: a song at 70 is walked at 140, one at 170 at 85. */
const [SLOWEST, FASTEST] = [80, 160];
/** Values of each band in a second, as from `loudness` of the native module. */
const RATE = 100;
const BANDS = 3;
const WINDOW = 12 * RATE;
const HOP = 3 * RATE;
/** Shorter ones would change the speed more often than the belt can follow. */
const SHORTEST = 15;
const STEP = 0.5;

/** A part of a song with one tempo. */
export type Section = { from: number; seconds: number; bpm: number };

function mean(list: ArrayLike<number>) {
  let sum = 0;
  for (let i = 0; i < list.length; i++) sum += list[i];
  return sum / list.length;
}

/** How much louder it gets in each moment: the beats stand out. */
function onsets(loudness: number[]) {
  const length = Math.floor(loudness.length / BANDS);
  const rise = new Float32Array(length);
  for (let band = 0; band < BANDS; band++) {
    const own = new Float32Array(length);
    const level = (i: number) => Math.log(1e-6 + loudness[i * BANDS + band]);
    for (let i = 2; i < length; i++) own[i] = Math.max(0, level(i) - level(i - 2));
    const usual = mean(own) || 1;
    for (let i = 0; i < length; i++) rise[i] += own[i] / usual;
  }
  const usual = mean(rise);
  return rise.map((value) => value - usual);
}

/** How well each tempo from SLOWEST to FASTEST fits a window. */
function fits(rise: Float32Array, from: number, to: number) {
  const longest = Math.ceil((4 * 60 * RATE) / SLOWEST) + 1;
  const same = new Float32Array(longest + 1);
  for (let lag = 0; lag <= longest; lag++) {
    let sum = 0;
    for (let i = from; i < to - lag; i++) sum += rise[i] * rise[i + lag];
    same[lag] = sum / Math.max(1, to - from - lag);
  }
  const at = (lag: number) => {
    const low = Math.floor(lag);
    return same[low] + (same[low + 1] - same[low]) * (lag - low);
  };
  return Array.from({ length: (FASTEST - SLOWEST) / STEP }, (_, i) => {
    const beat = (60 * RATE) / (SLOWEST + i * STEP);
    return (at(beat) + at(2 * beat) + at(3 * beat) + at(4 * beat)) / (same[0] || 1);
  });
}

/** The tempo of the song over its time. It may change, but not jump to and fro. */
export function sections(loudness: number[], seconds: number): Section[] {
  const rise = onsets(loudness);
  const windows: number[][] = [];
  for (let from = 0; from === 0 || from + WINDOW <= rise.length; from += HOP) {
    windows.push(fits(rise, from, Math.min(rise.length, from + WINDOW)));
  }
  // The best path through the windows, each change of the tempo has its price.
  const back: number[][] = [];
  let total = windows[0];
  for (const fit of windows.slice(1)) {
    const top = total.indexOf(Math.max(...total));
    const came: number[] = [];
    total = fit.map((value, i) => {
      let best = total[top] - 0.5;
      let source = top;
      for (let j = Math.max(0, i - 12); j <= Math.min(total.length - 1, i + 12); j++) {
        const sum = total[j] - Math.abs(i - j) * 0.02;
        if (sum > best) [best, source] = [sum, j];
      }
      came[i] = source;
      return best + value;
    });
    back.push(came);
  }
  const path = [total.indexOf(Math.max(...total))];
  for (const came of back.reverse()) path.unshift(came[path[0]]);

  const found: { from: number; tempos: number[] }[] = [];
  path.forEach((state, i) => {
    const bpm = SLOWEST + state * STEP;
    const last = found.at(-1);
    const near = last && Math.abs(bpm / mean(last.tempos) - 1) < 0.025;
    // A window tells about its middle.
    if (near) last.tempos.push(bpm);
    else found.push({ from: i ? (i * HOP + WINDOW / 2 - HOP / 2) / RATE : 0, tempos: [bpm] });
  });
  const long = found.filter(({ from }, i) => i === 0 || (found[i + 1]?.from ?? seconds) - from >= SHORTEST);
  return long.map(({ from, tempos }, i) => ({
    from, seconds: (long[i + 1]?.from ?? seconds) - from, bpm: Math.round(mean(tempos)),
  }));
}

/** `file` is the name of the copy kept by the app, or a video (youtube.ts). No sections: the tempo is unknown. */
export type Song = { file: string; name: string; seconds: number; sections: Section[] };

/** The belt speed for a step on each beat. People lengthen their steps as they make them faster, so it grows with the square. */
const speedFor = (bpm: number, at120: number) => at120 * (bpm / 120) ** 2;

/** One stage for each part of a song with its own speed. A song without a known tempo keeps the speed of the one before. */
export function musicPlan(songs: Song[], at120: number, limit: number, range: SpeedRange): Plan {
  const fit = (bpm: number) => clampSpeed(Math.min(limit, speedFor(bpm, at120)), range);
  let speed = fit(120);
  const stages = songs.flatMap(({ file, name, seconds, sections: parts }) => {
    const own: Stage[] = [];
    for (const { from, seconds: length, bpm } of parts.length ? parts : [{ from: 0, seconds, bpm: null }]) {
      if (bpm) speed = fit(bpm);
      const [start, end] = [Math.round(from), Math.round(Math.min(seconds, from + length))];
      const last = own.at(-1);
      if (last?.speed === speed) last.goal = { kind: 'duration', value: end - last.song!.from };
      else own.push({ ...FIRST_STAGE, goal: { kind: 'duration', value: end - start }, speed, limit, song: { file, name, from: start } });
    }
    return own;
  });
  return { name: 'Z muzyki', rounds: 1, stages };
}
