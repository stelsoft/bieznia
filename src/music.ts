import { requireOptionalNativeModule } from 'expo';
import { createAudioPlayer, type AudioPlayer } from 'expo-audio';
import { File, Paths } from 'expo-file-system';
import { audible } from './alert';
import { sections, type Song } from './tempo';

/** modules/song-reader: only on the iPhone. */
const reader = requireOptionalNativeModule<{ read(uri: string): Promise<{ seconds: number; loudness: number[] }> }>('SongReader');
export const canReadSongs = reader !== null;

const saved = (file: string) => new File(Paths.document, file);

/** Copies of the chosen songs with their tempo, and the names of files that cannot be read. `onProgress` gets the number of each song. */
export async function pickSongs(onProgress: (song: number, all: number) => void) {
  const { result } = await File.pickFileAsync({ mimeTypes: ['audio/*'], multipleFiles: true });
  const songs: Song[] = [];
  const failed: string[] = [];
  for (const [i, source] of (result ?? []).entries()) {
    onProgress(i + 1, result!.length);
    try {
      const { seconds, loudness } = await reader!.read(source.uri);
      const song = {
        file: `song-${Date.now()}-${i}${source.extension}`, name: source.name.replace(/\.\w+$/, ''), seconds, sections: sections(loudness, seconds),
      };
      await source.copy(saved(song.file));
      songs.push(song);
    } catch {
      failed.push(source.name);
    }
  }
  return { songs, failed };
}

export function removeSong({ file }: Song) {
  if (saved(file).exists) saved(file).delete();
}

let current: { file: string; player: AudioPlayer } | null = null;

/** Called all the time: starts the song, or brings it back to `seconds` when it went away from the workout. */
export async function play(file: string, seconds: number) {
  if (current?.file !== file) {
    stop();
    current = { file, player: createAudioPlayer(saved(file).uri) };
    await audible();
  }
  if (current?.file !== file) return;
  const { player } = current;
  if (player.isLoaded) {
    if (seconds > player.duration - 2) return;
    // The clock of the treadmill moves by whole seconds and comes late.
    if (Math.abs(player.currentTime - seconds) > 3) await player.seekTo(seconds);
  }
  if (!player.playing && current?.player === player) player.play();
}

export const pause = () => {
  if (current?.player.playing) current.player.pause();
};

export function stop() {
  pause();
  current?.player.remove();
  current = null;
}
