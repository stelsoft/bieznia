import { Directory, File, Paths } from 'expo-file-system';
import type { OwnSound } from './alert';
import type { Song } from './tempo';
import type { Goal, KcalStep, Plan, Workout } from './training';

export type SavedDevice = { id: string; name: string; /** How this treadmill counts calories. */ kcalSteps?: KcalStep[]; /** It has no pause of its own. */ noPause?: boolean; /** The chosen protocol, only for a treadmill that offers both. */ fitshow?: boolean };
export type Settings = {
  devices: { treadmill?: SavedDevice; band?: SavedDevice };
  targetHr: number;
  limit: number;
  /** Speeds of the tiles on the main screen, km/h. */
  favorites: number[];
  /** Change made by one tap on - or + on the main screen, km/h. */
  speedStep: number;
  /** Speed set by itself when a workout started in the app gets the belt moving, km/h. 0 leaves it to the treadmill. */
  startSpeed: number;
  keepAwake: boolean;
  /** Seconds without a touch before the screen dims, 0 for never. */
  dimAfter: number;
  /** By how much the phone brightness goes down, %. */
  dimLevel: number;
  /** Last values of a goal for one workout. */
  goals: Record<Goal['kind'], number>;
  plans: Plan[];
  /** Played at the goal instead of the built-in sound. */
  goalSound?: OwnSound;
  /** In the order they are played in. */
  songs: Song[];
  /** Speed at which 120 steps a minute feel natural, km/h. */
  at120: number;
};

const settingsFile = new File(Paths.document, 'settings.json');
// One file per workout, so an interrupted write can damage only that workout.
const workoutsDir = new Directory(Paths.document, 'workouts');

function readJson<T>(file: File): T | null {
  try {
    return JSON.parse(file.textSync());
  } catch {
    return null;
  }
}

function writeJson(file: File, value: unknown) {
  if (!file.exists) file.create({ intermediates: true });
  file.writeSync(JSON.stringify(value));
}

export const loadSettings = () => (settingsFile.exists ? readJson<Settings>(settingsFile) : null);
export const saveSettings = (settings: Settings) => writeJson(settingsFile, settings);

export const saveWorkout = (w: Workout) => writeJson(new File(workoutsDir, `${w.startedAt}.json`), w);

export function loadWorkouts(): Workout[] {
  if (!workoutsDir.exists) return [];
  return workoutsDir.list()
    .map((entry) => (entry instanceof File ? readJson<Workout>(entry) : null))
    .filter((w) => w !== null)
    .sort((a, b) => b.startedAt - a.startedAt);
}
