import * as Sentry from '@sentry/react-native';
import { requireOptionalNativeModule } from 'expo';
import { calories, decimal, stageText } from './format';
import type { Workout } from './training';

/** modules/live-workout: the workout on the lock screen of the iPhone. */
const live = requireOptionalNativeModule<{ show(readings: object): void; end(): void }>('LiveWorkout');

// The system keeps it on the lock screen even when the app was closed during a workout.
live?.end();

let start = 0;
let failed = false;

/** iOS keeps Bluetooth alive by itself, so only the lock screen needs an end. */
export function keepAlive(active: boolean) {
  if (active) return;
  start = 0;
  failed = false;
  live?.end();
}

/** The clock on the lock screen runs by itself from `clockStart`. Null means that the belt stands still. */
export function showWorkout(workout: Workout, clockStart: number | null, speed: number, hr: number | null) {
  // Small corrections would only make the clock stutter.
  if (clockStart !== null && Math.abs(clockStart - start) > 300) start = clockStart;
  const stage = stageText(workout, speed);
  try {
    live?.show({
      start,
      stopped: clockStart === null ? start + workout.duration * 1000 : null,
      speed: decimal(speed),
      distance: decimal(workout.distance / 1000, 2),
      kcal: calories(workout.kcal),
      heart: hr === null ? '--' : String(hr),
      stage: stage && `${stage.title}\n${stage.note}`,
    });
  } catch (e) {
    // It can only appear while the app is open, and the user can forbid it. The next call tries again.
    if (!failed) Sentry.logger.warn('live activity', { cause: String(e) });
    failed = true;
  }
}
