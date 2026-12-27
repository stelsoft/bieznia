import * as Sentry from '@sentry/react-native';
import Service from 'react-native-background-actions';
import { calories, clock, decimal, stageText } from './format';
import type { Workout } from './training';

let on = false;

/** During a workout a foreground service keeps the app running with the screen off or behind other apps. */
export async function keepAlive(active: boolean) {
  if (on === active) return;
  on = active;
  try {
    // The task has nothing to do: Bluetooth packets drive the app. It only lasts until stop().
    await (active ? Service.start(() => new Promise<void>(() => {}), {
      taskName: 'workout',
      taskTitle: 'Trening trwa',
      taskDesc: 'Bieżnia jest połączona z aplikacją.',
      taskIcon: { name: 'ic_media_play', type: 'drawable', package: 'android' },
      foregroundServiceType: ['connectedDevice'],
    }) : Service.stop());
  } catch (e) {
    if (active) on = false;
    Sentry.logger.warn('background service', { active, cause: String(e) });
  }
}

/** The notification of the service shows the workout, also on the lock screen. */
export function showWorkout(workout: Workout, _clockStart: number | null, speed: number, hr: number | null) {
  if (!Service.isRunning()) return;
  const stage = stageText(workout, speed);
  Service.updateNotification({
    taskTitle: `${clock(workout.duration)}  ·  ${decimal(speed)} km/h`,
    taskDesc: [
      ...(stage ? [stage.title, stage.note] : []),
      `${decimal(workout.distance / 1000, 2)} km`, `${calories(workout.kcal)} kcal`, ...(hr === null ? [] : [`tętno ${hr}`]),
    ].join('  ·  '),
  }).catch(() => {}); // The service has just stopped.
}
