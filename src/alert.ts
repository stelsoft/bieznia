import { createAudioPlayer, setAudioModeAsync, type AudioPlayer } from 'expo-audio';

const SOUNDS = { goal: require('../assets/goal.wav'), stage: require('../assets/stage.wav') };
const players: Partial<Record<keyof typeof SOUNDS, AudioPlayer>> = {};

/** Heard in silent mode and in the background too. Music from other apps only goes quieter for that moment. */
export async function playSound(name: keyof typeof SOUNDS) {
  await setAudioModeAsync({ playsInSilentMode: true, interruptionMode: 'duckOthers', shouldPlayInBackground: true });
  if (players[name]) await players[name].seekTo(0);
  else players[name] = createAudioPlayer(SOUNDS[name]);
  players[name].play();
}
