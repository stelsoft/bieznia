import { createAudioPlayer, setAudioModeAsync, type AudioPlayer } from 'expo-audio';

let player: AudioPlayer | undefined;

/** Heard in silent mode and in the background too. Music from other apps only goes quieter for that moment. */
export async function playGoalSound() {
  await setAudioModeAsync({ playsInSilentMode: true, interruptionMode: 'duckOthers', shouldPlayInBackground: true });
  if (player) await player.seekTo(0);
  else player = createAudioPlayer(require('../assets/goal.wav'));
  player.play();
}
