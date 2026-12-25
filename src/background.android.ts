import * as Sentry from '@sentry/react-native';
import Service from 'react-native-background-actions';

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
