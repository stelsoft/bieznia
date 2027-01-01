import { createAudioPlayer, setAudioModeAsync, type AudioPlayer } from 'expo-audio';
import { File, Paths } from 'expo-file-system';

const SOUNDS = { goal: require('../assets/goal.wav'), stage: require('../assets/stage.wav') };
/** An own sound may be a whole song. */
const LONGEST = 10_000;

/** A copy kept by the app. `name` is what the user called it. */
export type OwnSound = { file: string; name: string };

const players: Partial<Record<keyof typeof SOUNDS, { file?: string; player: AudioPlayer; end?: ReturnType<typeof setTimeout> }>> = {};
const saved = (own: OwnSound) => new File(Paths.document, own.file);

/** In silent mode and in the background too. Music from other apps only goes quieter for that moment. */
export const audible = () =>
  setAudioModeAsync({ playsInSilentMode: true, interruptionMode: 'duckOthers', shouldPlayInBackground: true });

export async function playSound(name: keyof typeof SOUNDS, own?: OwnSound) {
  await audible();
  const file = own && saved(own).exists ? own.file : undefined;
  let current = players[name];
  clearTimeout(current?.end);
  if (current && current.file === file) await current.player.seekTo(0);
  else {
    current?.player.remove();
    current = players[name] = { file, player: createAudioPlayer(file ? saved(own!).uri : SOUNDS[name]) };
  }
  const { player } = current;
  player.play();
  if (file) current.end = setTimeout(() => player.pause(), LONGEST);
}

/** Null when nothing was chosen. Throws for a file that cannot be played, as it would be silent at the goal. */
export async function pickSound(): Promise<OwnSound | null> {
  const { result: source } = await File.pickFileAsync({ mimeTypes: ['audio/*'] });
  if (!source) return null;
  const player = createAudioPlayer(source.uri);
  try {
    for (let i = 0; !player.isLoaded; i++) {
      if (i === 50) throw new Error('not playable');
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  } finally {
    player.remove();
  }
  const own = { file: `goal-${Date.now()}${source.extension}`, name: source.name };
  await source.copy(saved(own));
  return own;
}

export function removeSound(own: OwnSound) {
  if (saved(own).exists) saved(own).delete();
}
