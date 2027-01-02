/** Songs of a playlist have no file. In its place they keep this and the id of the video. */
const PREFIX = 'youtube:';
export const fileOf = (id: string) => PREFIX + id;
export const videoOf = (file: string) => (file.startsWith(PREFIX) ? file.slice(PREFIX.length) : null);

/** YouTube recognizes the app by this address. */
export const ORIGIN = 'https://pl.stelsoft.bieznia';
/** The official player. It reports where it is twice a second, and nothing may cover it or play it hidden. */
export const PAGE = `<!doctype html><html><head>
<meta name="viewport" content="width=device-width,initial-scale=1"><meta name="referrer" content="strict-origin-when-cross-origin">
<style>html,body,#player{margin:0;width:100%;height:100%;background:#000}</style></head><body><div id="player"></div><script>
var player, ready = false;
function tell(message) { window.ReactNativeWebView.postMessage(JSON.stringify(message)); }
function report() {
  if (ready) tell({ kind: 'state', id: (player.getVideoData() || {}).video_id, state: player.getPlayerState(), time: player.getCurrentTime() || 0, length: player.getDuration() || 0 });
}
function onYouTubeIframeAPIReady() {
  player = new YT.Player('player', { playerVars: { playsinline: 1, rel: 0 }, events: {
    onReady: function () { ready = true; tell({ kind: 'ready' }); },
    onStateChange: function (e) {
      var ids = e.data === 5 && player.getPlaylist();
      if (ids) tell({ kind: 'playlist', ids: ids });
      report();
    },
    onError: function (e) { tell({ kind: 'error', code: e.data }); }
  } });
}
function load() {
  var script = document.createElement('script');
  script.src = 'https://www.youtube.com/iframe_api';
  script.onerror = function () { setTimeout(load, 3000); };
  document.body.appendChild(script);
}
load();
setInterval(report, 500);
</script></body></html>`;

type Message =
  | { kind: 'ready' }
  | { kind: 'playlist'; ids: string[] }
  | { kind: 'state'; id?: string; state: number; time: number; length: number }
  | { kind: 'error'; code: number };
type Player = { injectJavaScript(script: string): void };

const ENDED = 0;

let player: Player | null = null;
let ready = false;
/** The video that should be playing, or stand still when `held`. */
let asked: string | null = null;
let held = false;
let failure: 'new' | 'told' | null = null;
let seen: { state: number; time: number } | null = null;
let listener: ((message: Message) => void) | null = null;

const run = (command: string) => player?.injectJavaScript(`player.${command};true`);

/** The player on the screen, null when it goes away. */
export function attach(next: Player | null) {
  player = next;
  ready = false;
  asked = null;
  seen = null;
}

export function receive(text: string) {
  const message: Message = JSON.parse(text);
  if (message.kind === 'ready') {
    ready = true;
    // Also after the system has reloaded the page.
    asked = null;
  } else if (message.kind === 'state' && message.id === asked) {
    seen = message;
  } else if (message.kind === 'error' && asked) {
    failure = 'new';
  }
  listener?.(message);
}

// ---- During a workout ----

/** Called all the time. Throws once for a video that YouTube does not let play. */
export function play(id: string, seconds: number) {
  if (!ready) return;
  if (asked !== id) {
    asked = id;
    held = false;
    failure = null;
    seen = null;
    run(`loadVideoById({videoId:${JSON.stringify(id)},startSeconds:${seconds}})`);
  } else if (failure === 'new') {
    failure = 'told';
    throw new Error('youtube: not playable');
  } else if (held) {
    held = false;
    run('playVideo()');
  } else if (seen && seen.time - seconds > 3) {
    run(`seekTo(${seconds},true)`);
  }
}

export function pause() {
  if (!asked || held) return;
  held = true;
  run('pauseVideo()');
}

/** The system stops the video when the app leaves the screen. */
export function resume() {
  if (asked && !held) run('playVideo()');
}

/** The video is not at `seconds` yet: it loads, shows an ad or was stopped in the player. */
export const isBehind = (id: string, seconds: number) =>
  !(asked === id && (failure || (seen && (seen.state === ENDED || seen.time >= seconds - 1))));

// ---- Reading a playlist ----

/** The first message that tells it, or null when none came in time. */
const answer = <T>(pick: (message: Message) => T | undefined, ms: number) => new Promise<T | null>((resolve) => {
  const done = (value: T | null) => {
    clearTimeout(timer);
    listener = null;
    resolve(value);
  };
  const timer = setTimeout(() => done(null), ms);
  listener = (message) => {
    const value = pick(message);
    if (value !== undefined) done(value);
  };
});

export const listOf = (link: string) => /[?&]list=([\w-]+)/.exec(link)?.[1] ?? null;

/** Ids of its videos, null when it cannot be read. The player gives up to 200. Needs a fresh player: a used one answers with its last list. */
export async function readList(list: string) {
  if (!ready && !(await answer((m) => m.kind === 'ready' || undefined, 20_000))) return null;
  run(`cuePlaylist({listType:'playlist',list:${JSON.stringify(list)}})`);
  const ids = await answer((m) => (m.kind === 'playlist' ? m.ids : undefined), 15_000);
  return ids && [...new Set(ids)].filter((id) => /^[\w-]{11}$/.test(id));
}

/** In seconds, 0 when unknown. */
export async function lengthOf(id: string) {
  if (!ready) return 0;
  run(`cueVideoById(${JSON.stringify(id)})`);
  return await answer((m) => (m.kind === 'error' ? 0 : m.kind === 'state' && m.id === id && m.length > 0 ? m.length : undefined), 5000) ?? 0;
}

const withoutNotes = (title: string) => title.replace(/\s*[([].*?[)\]]/g, '').trim() || title;

/** "Artist - Title", without "(Official Video)". Throws for a video that is gone or must not be played in other apps. */
export async function nameOf(id: string) {
  const response = await fetch(`https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(`https://www.youtube.com/watch?v=${id}`)}`);
  if (!response.ok) throw new Error(`youtube: ${response.status}`);
  const { title, author_name: author } = await response.json();
  const name = withoutNotes(title);
  return name.includes(' - ') ? name : `${author.replace(/ - Topic$/, '')} - ${name}`;
}

// ---- Samples of songs, because the sound of a video cannot be read ----

export type Sample = { artist: string; title: string; seconds: number; url: string };

const query = (name: string) => encodeURIComponent(name.replace(/\s*(\||\b(ft|feat|official)\b).*$/i, '').replace(' - ', ' '));

async function read(url: string) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`samples: ${response.status}`);
  return response.json();
}

// shortcut: iTunes allows about 20 questions a minute, so it only fills in for Deezer. Add a delay when long playlists lack tempos.
export const CATALOGUES: ((name: string) => Promise<Sample[]>)[] = [
  async (name) => ((await read(`https://api.deezer.com/search?limit=10&q=${query(name)}`)).data ?? [])
    .map((song: any) => ({ artist: song.artist.name, title: song.title, seconds: song.duration, url: song.preview })),
  async (name) => ((await read(`https://itunes.apple.com/search?entity=song&country=PL&limit=10&term=${query(name)}`)).results ?? [])
    .map((song: any) => ({ artist: song.artistName, title: song.trackName, seconds: song.trackTimeMillis / 1000, url: song.previewUrl })),
];

const words = (text: string) =>
  text.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').split(/[^\p{L}\p{N}]+/u).filter(Boolean);

/** The same song: its whole title and most of its artist are in the name. Of its versions the one closest in length. */
export function bestSample(name: string, seconds: number, samples: Sample[]) {
  const known = new Set(words(name));
  return samples
    .filter(({ artist, title, url }) => {
      const [own, by] = [words(withoutNotes(title)), words(artist)];
      return url && own.length > 0 && own.every((word) => known.has(word)) && by.filter((word) => known.has(word)).length * 2 > by.length;
    })
    .sort((a, b) => Math.abs(a.seconds - seconds) - Math.abs(b.seconds - seconds))[0];
}
