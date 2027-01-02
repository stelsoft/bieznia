import { requireOptionalNativeModule } from 'expo';
import { createAudioPlayer, type AudioPlayer } from 'expo-audio';
import { File, Paths } from 'expo-file-system';
import { audible } from './alert';
import { sections, type Song } from './tempo';
import * as youtube from './youtube';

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

/** Steps a minute of most of the song, from a sample of 30 seconds. Null when there is none. */
async function sampleTempo(name: string, length: number) {
  for (const search of youtube.CATALOGUES) {
    try {
      const sample = youtube.bestSample(name, length, await search(name));
      if (!sample) continue;
      const type = /\.\w+(?=$|\?)/.exec(sample.url)?.[0] ?? '';
      const file = await File.downloadFileAsync(sample.url, new File(Paths.cache, `sample${type}`), { idempotent: true });
      const { seconds, loudness } = await reader!.read(file.uri);
      const [longest] = sections(loudness, seconds).sort((a, b) => b.seconds - a.seconds);
      return { bpm: longest.bpm, seconds: sample.seconds };
    } catch {
      // The other catalogue may still have it.
    }
  }
  return null;
}

/** Songs of a YouTube playlist without the `known` ones. Null when the list cannot be read. */
export async function readPlaylist(list: string, known: string[], onProgress: (song: number, all: number) => void) {
  const ids = (await youtube.readList(list))?.filter((id) => !known.includes(youtube.fileOf(id)));
  if (!ids) return null;
  const songs: Song[] = [];
  const failed: string[] = [];
  for (const [i, id] of ids.entries()) {
    onProgress(i + 1, ids.length);
    try {
      const name = await youtube.nameOf(id);
      const length = await youtube.lengthOf(id);
      const tempo = await sampleTempo(name, length);
      const seconds = length || tempo?.seconds;
      if (seconds) songs.push({ file: youtube.fileOf(id), name, seconds, sections: tempo ? [{ from: 0, seconds, bpm: tempo.bpm }] : [] });
      else failed.push(name);
    } catch {
      failed.push(`film ${i + 1}`);
    }
  }
  return { songs, failed };
}

export function removeSong({ file }: Song) {
  if (youtube.videoOf(file)) return;
  if (saved(file).exists) saved(file).delete();
}

let current: { file: string; player: AudioPlayer } | null = null;

/** Called all the time: starts the song, or brings it back to `seconds` when it went away from the workout. */
export async function play(file: string, seconds: number) {
  const video = youtube.videoOf(file);
  if (video) {
    if (current) stop();
    youtube.play(video, seconds);
    return;
  }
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

/** The song is not at `seconds` yet. A file always is. */
export function isBehind(file: string, seconds: number) {
  const video = youtube.videoOf(file);
  return video !== null && youtube.isBehind(video, seconds);
}

export const pause = () => {
  youtube.pause();
  if (current?.player.playing) current.player.pause();
};

export function stop() {
  pause();
  current?.player.remove();
  current = null;
}
