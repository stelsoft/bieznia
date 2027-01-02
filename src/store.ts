import * as Sentry from '@sentry/react-native';
import { useSyncExternalStore } from 'react';
import { AppState, PermissionsAndroid, Platform, Vibration } from 'react-native';
import BleManager, { BleState, type Peripheral, type PeripheralInfo } from 'react-native-ble-manager';
import { pickSound, playSound, removeSound } from './alert';
import { keepAlive, showWorkout } from './background';
import * as fitshow from './fitshow';
import * as ftms from './ftms';
import * as music from './music';
import { loadSettings, saveSettings, saveWorkout, type SavedDevice, type Settings } from './storage';
import { musicPlan, type Song } from './tempo';
import { videoOf } from './youtube';
import {
  addToWorkout, AUTO_INTERVAL, clampSpeed, clockStart, FIRST_GOALS, FIRST_STAGE, movedLength, newWorkout, nextAutoSpeed,
  nextMark, progress, restInStage, WARNING, type Goal, type HourGoal, type HrSample, type Plan, type Stage, type Workout,
} from './training';

export type Role = 'treadmill' | 'band';
type Link = 'off' | 'connecting' | 'on';

type State = Settings & {
  bluetooth: BleState;
  links: Record<Role, Link>;
  scanning: boolean;
  found: Peripheral[];
  range: ftms.SpeedRange;
  speed: number;
  /** Speed sent to the treadmill that the belt has not reached yet. */
  wanted: number | null;
  hr: number | null;
  auto: boolean;
  paused: boolean;
  /** Paused, but on a treadmill without a pause: the belt moves at its lowest speed. */
  slowPause: boolean;
  /** Button waiting for the treadmill. */
  pending: 'start' | 'pause' | 'stop' | null;
  /** When the treadmill clock showed zero, as far as the packets tell. Null while the belt stands still. */
  clockStart: number | null;
  /** The treadmill accepted the start, but the belt does not move yet. */
  starting: boolean;
  workout: Workout | null;
  /** The last one, until the next begins. */
  finished: Workout | null;
  /** For the current workout, or the next one while there is none. */
  goal: Goal | HourGoal | null;
  /** Chosen instead of a goal. The workout keeps its own copy. */
  plan: Plan | null;
  /** Also after the last stage of a plan. */
  goalReached: boolean;
  message: string | null;
  /** The stage waits for its video, the belt keeps the speed. */
  waiting: boolean;
  /** The phone stands on its top edge. */
  upsideDown: boolean;
};

let state: State = {
  devices: {}, targetHr: 120, limit: 6, favorites: [3, 4, 5, 6], speedStep: 0.3, startSpeed: 0,
  keepAwake: true, dimAfter: 0, dimLevel: 70, goals: FIRST_GOALS, plans: [], songs: [], at120: 5.5,
  ...loadSettings(),
  bluetooth: BleState.Unknown,
  links: { treadmill: 'off', band: 'off' },
  scanning: false,
  found: [],
  range: ftms.DEFAULT_RANGE,
  speed: 0, wanted: null, hr: null, auto: false, paused: false, slowPause: false, pending: null, clockStart: null, starting: false,
  workout: null, finished: null, goal: null, plan: null, goalReached: false, message: null, waiting: false, upsideDown: false,
};

const listeners = new Set<() => void>();

function set(patch: Partial<State>) {
  state = { ...state, ...patch };
  listeners.forEach((notify) => notify());
}

export function useStore() {
  return useSyncExternalStore(
    (notify) => {
      listeners.add(notify);
      return () => listeners.delete(notify);
    },
    () => state,
  );
}

function setSettings(patch: Partial<Settings>) {
  set(patch);
  const {
    devices, targetHr, limit, favorites, speedStep, startSpeed, keepAwake, dimAfter, dimLevel, goals, plans, goalSound, songs, at120,
  } = state;
  try {
    saveSettings({
      devices, targetHr, limit, favorites, speedStep, startSpeed, keepAwake, dimAfter, dimLevel, goals, plans, goalSound, songs, at120,
    });
  } catch (e) {
    fail('Nie udało się zapisać ustawień.', { cause: cause(e) });
  }
}

function setLink(role: Role, link: Link) {
  if (state.links[role] !== link) Sentry.logger.info(`${role}: ${link}`);
  set({ links: { ...state.links, [role]: link } });
}

function warn(message: string) {
  Vibration.vibrate();
  set({ message });
}

/** A fault rather than normal use: shown on screen and reported. Never pass heart rate here. */
function fail(message: string, extra?: Record<string, unknown>, title = message) {
  warn(message);
  Sentry.captureMessage(title, { level: 'error', extra });
}

const cause = (e: unknown) => (e instanceof Error ? e.message : typeof e === 'string' ? e : JSON.stringify(e));

export const setUpsideDown = (upsideDown: boolean) => {
  if (upsideDown !== state.upsideDown) set({ upsideDown });
};

export const dismissMessage = () => set({ message: null });

// ---- Connections ----

const REQUIRED: Record<Role, string> = {
  treadmill: ftms.TREADMILL_DATA,
  band: ftms.HEART_RATE_MEASUREMENT,
};
export const SERVICES: Record<Role, string> = { treadmill: ftms.FTMS, band: ftms.HEART_RATE };

const NAMES: Record<Role, string> = { treadmill: 'bieżnia', band: 'opaska' };

// Each new attempt makes the callbacks of older ones for the same role stale.
const attempts: Record<Role, number> = { treadmill: 0, band: 0 };

async function connect(role: Role) {
  const device = state.devices[role];
  if (!device || state.bluetooth !== BleState.On) return;
  const attempt = ++attempts[role];
  const stale = () => attempt !== attempts[role];
  setLink(role, 'connecting');
  try {
    // iOS keeps this pending until the device is in range.
    await BleManager.connect(device.id);
    await Sentry.startSpan(
      { name: `Przygotowanie: ${NAMES[role]}`, op: 'ble.setup', forceTransaction: true },
      () => setUp(role, device, stale),
    );
  } catch (e) {
    Sentry.logger.warn(`${role}: connection failed`, { cause: cause(e) });
    setTimeout(() => {
      if (!stale()) connect(role);
    }, 3000);
  }
}

async function setUp(role: Role, device: SavedDevice, stale: () => boolean) {
  // No service filter: with one, the library never answers when the service is missing.
  const info = await BleManager.retrieveServices(device.id);
  if (stale()) return;
  const supported = info.characteristics?.some((c) => c.characteristic === REQUIRED[role]);
  if (role === 'treadmill') {
    const channels = fitshowChannels(info);
    if (supported && channels && device.fitshow === undefined) {
      setSettings({ devices: { ...state.devices, treadmill: { ...state.devices.treadmill!, fitshow: false } } });
    }
    if (channels && (device.fitshow || !supported)) {
      const answers = await setUpFitshow(device, channels, stale);
      if (stale() || answers) return;
    }
  }
  if (!supported || device.fitshow) {
    forget(role);
    const services = info.services?.map((s) => s.uuid).join(', ') || 'brak';
    if (role === 'treadmill') {
      fail(`${device.name} nie odpowiada w standardzie ${device.fitshow ? 'FitShow' : 'FTMS ani FitShow'}.${/domyos/i.test(device.name) ? ' Włącz FTMS w aplikacji Domyos E Connected.' : ''} Usługi: ${services}`,
        { services, model: device.name }, 'Nieobsługiwana bieżnia');
    } else {
      fail(`${device.name} nie udostępnia tętna. Włącz w opasce lub zegarku udostępnianie tętna. Usługi: ${services}`,
        { services }, 'Opaska bez tętna');
    }
    return;
  }
  if (role === 'band') {
    await BleManager.startNotification(device.id, ftms.HEART_RATE, ftms.HEART_RATE_MEASUREMENT);
  } else {
    const range = await BleManager.read(device.id, ftms.FTMS, ftms.SPEED_RANGE)
      .then(ftms.parseSpeedRange, () => ftms.DEFAULT_RANGE);
    if (stale()) return;
    set({ range });
    Sentry.logger.info('treadmill: set up', { model: device.name, ...range });
    await BleManager.startNotification(device.id, ftms.FTMS, ftms.TREADMILL_DATA);
    await BleManager.startNotification(device.id, ftms.FTMS, ftms.CONTROL_POINT);
  }
  if (stale()) return;
  setLink(role, 'on');
  if (role === 'treadmill') send(ftms.REQUEST_CONTROL);
}

/** Set while the treadmill is used over FitShow. */
let viaFitshow: { notify: string; write: (command: number[]) => Promise<void>; incline: number; last: string } | null = null;
let pollTimer: ReturnType<typeof setInterval> | undefined;

function fitshowChannels({ characteristics = [] }: PeripheralInfo) {
  const channels = characteristics.filter((c) => c.service === fitshow.FITSHOW);
  const notify = channels.find((c) => c.properties.Notify)?.characteristic;
  const out = channels.find((c) => c.properties.WriteWithoutResponse || c.properties.Write);
  return notify && out ? { notify, write: out.characteristic, confirmed: !out.properties.WriteWithoutResponse } : null;
}

/** False when the device does not answer in FitShow. */
async function setUpFitshow(
  { id, name }: SavedDevice, { notify, write: out, confirmed }: NonNullable<ReturnType<typeof fitshowChannels>>, stale: () => boolean,
) {
  const write = (command: number[]) =>
    BleManager[confirmed ? 'write' : 'writeWithoutResponse'](id, fitshow.FITSHOW, out, fitshow.packet(command));
  viaFitshow = { notify, write, incline: 0, last: '' };
  // Only the answer to LIMITS brings a new object.
  const range = { ...ftms.DEFAULT_RANGE };
  set({ range });
  await BleManager.startNotification(id, fitshow.FITSHOW, notify);
  for (let tries = 0; tries < 8 && (!lastPacketAt || state.range === range); tries++) {
    if (stale()) return false;
    await write(tries % 2 ? fitshow.STATE : fitshow.LIMITS);
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  if (stale() || !lastPacketAt) return false;
  Sentry.logger.info('treadmill: set up', { model: name, protocol: 'FitShow', ...state.range });
  // Twice as often as its clock moves. A lost question does not matter, the next one follows.
  pollTimer = setInterval(() => write(fitshow.STATE).catch(() => {}), 500);
  setLink('treadmill', 'on');
  return true;
}

function onFitshow(value: number[]) {
  const reply = fitshow.parse(value);
  if (!reply || !viaFitshow) return;
  if (value[1] === fitshow.LIMITS[0]) Sentry.logger.info('fitshow: limits', { bytes: value.join(' ') });
  if (reply.range) set({ range: { ...reply.range, step: ftms.DEFAULT_RANGE.step } });
  if (reply.response) onCommandResponse(reply.response);
  if (!reply.data) return;
  viaFitshow.incline = reply.incline ?? 0;
  // Once a second like FTMS: the answers in between repeat the same reading.
  const reading = JSON.stringify(reply.data);
  if (reading === viaFitshow.last && Date.now() - lastPacketAt < 900) return;
  viaFitshow.last = reading;
  onTreadmillData(reply.data);
}

/** The broken connection comes back by itself, with the other protocol. */
export function toggleFitshow() {
  const { treadmill } = state.devices;
  if (!treadmill) return;
  setSettings({ devices: { ...state.devices, treadmill: { ...treadmill, fitshow: !treadmill.fitshow } } });
  set({ message: 'Zmieniam protokół, łączę ponownie.' });
  BleManager.disconnect(treadmill.id).catch(() => {});
}

export function choose(role: Role, { id, name }: SavedDevice) {
  if (state.devices[role]?.id !== id) forget(role);
  setSettings({ devices: { ...state.devices, [role]: { ...state.devices[role], id, name } } });
  connect(role);
}

export function forget(role: Role) {
  const device = state.devices[role];
  if (!device) return;
  attempts[role]++;
  setSettings({ devices: { ...state.devices, [role]: undefined } });
  linkLost(role);
  BleManager.disconnect(device.id).catch(() => {});
}

function linkLost(role: Role) {
  setLink(role, 'off');
  if (role === 'band') {
    set({ hr: null });
    return;
  }
  viaFitshow = null;
  clearInterval(pollTimer);
  clearTimeout(speedTimer);
  clearTimeout(phaseTimer);
  answered();
  haltRetry = 'none';
  lastPacketAt = 0;
  // The workout stays open: after a short dropout the treadmill counters fill the gap.
  persistWorkout();
  if (state.auto) stopAuto('Utracono połączenie z bieżnią.');
  offsets = [];
  set({ speed: 0, wanted: null, pending: null, starting: false, clockStart: null, slowPause: false });
  // iOS may put the app to sleep now, and the clock on the lock screen would go on without the treadmill.
  if (state.workout) showWorkout(state.workout, null, 0, state.hr);
  followMusic();
}

export function scan() {
  set({ found: [], scanning: true });
  BleManager.scan({ seconds: 15 }).catch((e) => {
    set({ scanning: false });
    fail('Nie udało się rozpocząć wyszukiwania.', { cause: cause(e) });
  });
}

export const stopScan = () => {
  set({ scanning: false });
  BleManager.stopScan().catch(() => {});
};

// ---- Commands ----

/** Set as long as the last command has no answer. */
let ackTimer: ReturnType<typeof setTimeout> | undefined;
/** Unlocks the buttons when the belt does not follow an accepted command. */
let phaseTimer: ReturnType<typeof setTimeout> | undefined;
let speedTimer: ReturnType<typeof setTimeout> | undefined;
let wantedAt = 0;
let sentAt = 0;
/** The command ackTimer waits for. */
let lastSent: number[] = [];
/** A stop or pause refused for lack of control is sent once more when control is granted. */
let haltRetry: 'none' | 'waiting' | 'used' = 'none';
/** The lowest speed of the belt in a slow pause. */
let lowest = 0;
/** STOP ends the workout as soon as the belt stands still. */
let ending = false;

function answered() {
  clearTimeout(ackTimer);
  ackTimer = undefined;
}

/** After an answer and after each packet: a halt is done once it is answered and the belt stands still. */
function settle() {
  if (state.slowPause && state.pending === 'pause' && state.wanted === null) {
    clearTimeout(phaseTimer);
    set({ pending: null });
  }
  if (state.speed > 0 || ackTimer !== undefined) return;
  if (state.pending === 'stop' || state.pending === 'pause') {
    clearTimeout(phaseTimer);
    set({ pending: null, starting: false });
  }
  if (ending) finishWorkout();
}

async function send(bytes: number[]) {
  const id = state.devices.treadmill?.id;
  if (!id) return;
  const halts = bytes[0] === ftms.STOP[0];
  sentAt = Date.now();
  Sentry.logger.info('treadmill: command', { bytes: bytes.join(' ') });
  // Some modules never answer the control request, yet accept the commands after it.
  if (bytes !== ftms.REQUEST_CONTROL) {
    lastSent = bytes;
    clearTimeout(ackTimer);
    ackTimer = setTimeout(() => {
      answered();
      set({ pending: null });
      if (!halts) endSlowPause();
      fail(halts
        ? 'Bieżnia nie potwierdziła zatrzymania. Użyj pilota lub klucza bezpieczeństwa.'
        : 'Bieżnia nie potwierdziła polecenia.', { bytes });
    }, 3000);
  }
  try {
    if (viaFitshow) await viaFitshow.write(fitshow.fromFtms(bytes, viaFitshow.incline));
    else await BleManager.write(id, ftms.FTMS, ftms.CONTROL_POINT, bytes);
  } catch (e) {
    if (bytes === ftms.REQUEST_CONTROL) return;
    if (bytes === lastSent) {
      answered();
      set({ pending: null });
      if (!halts) endSlowPause();
    }
    fail(halts
      ? 'Nie udało się wysłać zatrzymania. Użyj pilota lub klucza bezpieczeństwa.'
      : 'Nie udało się wysłać polecenia do bieżni.', { bytes, cause: cause(e) });
  }
}

function onCommandResponse([kind, command, result]: number[]) {
  if (kind !== 0x80) return;
  Sentry.logger.info('treadmill: response', { command, result, duration_ms: Date.now() - sentAt });
  if (command === ftms.REQUEST_CONTROL[0]) {
    if (haltRetry !== 'waiting' || lastSent[0] !== ftms.STOP[0]) return;
    haltRetry = 'used';
    if (result === 1) {
      send(lastSent);
    } else {
      answered();
      set({ pending: null });
      rejected(lastSent[0], result);
    }
    return;
  }
  const answersLast = command === lastSent[0];
  if (result === 5) {
    send(ftms.REQUEST_CONTROL);
    if (answersLast && command === ftms.STOP[0] && haltRetry !== 'used') {
      // ackTimer keeps running: it warns when the control request gets no answer.
      haltRetry = 'waiting';
      return;
    }
  }
  // A late answer to an earlier command must not silence the warning about an unconfirmed stop.
  if (answersLast) {
    answered();
    if (result !== 1) {
      set({ pending: null });
    } else if (lastSent === ftms.PAUSE) {
      const { speed } = state;
      setTimeout(() => {
        if (lastSent === ftms.PAUSE && state.paused && state.speed > 0 && state.speed >= speed) slowDown();
      }, 2000);
    } else if (state.pending === 'start') {
      set({ pending: null, starting: state.speed === 0 });
      phaseTimer = setTimeout(() => set({ starting: false }), 10_000);
    }
  }
  if (result !== 1) rejected(command, result);
  settle();
}

function rejected(command: number, result: number) {
  set({ wanted: null });
  if (state.speed > 0) ending = false;
  if (command === ftms.setSpeed(0)[0]) endSlowPause();
  if (command === ftms.PAUSE[0] && lastSent === ftms.PAUSE) {
    // An unknown command or an unknown kind of stop.
    if ((result === 2 || result === 3) && state.speed > 0) {
      slowDown();
      return;
    }
    set({ paused: false });
    fail('Bieżnia odrzuciła pauzę. Użyj STOP.', { result });
    return;
  }
  fail(command === ftms.STOP[0]
    ? 'Bieżnia odrzuciła zatrzymanie. Użyj pilota lub klucza bezpieczeństwa.'
    : `Bieżnia odrzuciła polecenie (kod ${result}). Spróbuj ponownie.`, { command, result });
}

function want(speed: number) {
  wantedAt = Date.now();
  set({ wanted: speed });
}

export const start = () => {
  if (state.slowPause) {
    resume();
    return;
  }
  // The songs and the speeds could have been changed since it was chosen.
  if (state.plan?.stages[0]?.song) set({ plan: planFromMusic() });
  // A workout started on the console has no stages, the plan needs its own.
  if (state.plan && state.workout && !state.workout.plan && !state.paused) finishWorkout();
  clearTimeout(phaseTimer);
  ending = false;
  set({ pending: 'start', message: null, finished: null });
  send(ftms.START);
};

export const stop = () => halt(false);
export const pause = () => halt(true);

function halt(paused: boolean) {
  clearTimeout(speedTimer);
  clearTimeout(phaseTimer);
  ending = !paused;
  if (paused && !state.paused) held = { speed: state.wanted ?? state.speed, auto: state.auto };
  set({
    auto: false, wanted: null, message: null,
    paused: paused || state.paused, pending: paused ? 'pause' : 'stop',
  });
  followMusic();
  // shortcut: newer FitShow treadmills have a pause (83 10), add it once there is one to test.
  if (paused && (viaFitshow || state.devices.treadmill?.noPause)) {
    slowDown();
    return;
  }
  // STOP must not stay locked while the belt is still moving.
  phaseTimer = setTimeout(() => set({ pending: null, starting: false }), 5000);
  haltRetry = 'none';
  send(paused ? ftms.PAUSE : ftms.STOP);
}

/**
 * Some treadmills refuse a pause, or confirm it and do nothing. Their belt goes on at its lowest speed, as in the FitShow app.
 * The THUNDER has no pause in the FitShow protocol either: it reports none and ignores 83 6.
 */
function slowDown() {
  const { treadmill } = state.devices;
  if (treadmill && !treadmill.noPause) {
    Sentry.logger.info('treadmill: no pause', { speed: state.speed });
    setSettings({ devices: { ...state.devices, treadmill: { ...treadmill, noPause: true } } });
  }
  lowest = state.speed;
  set({ slowPause: true, pending: 'pause' });
  clearTimeout(phaseTimer);
  phaseTimer = setTimeout(() => set({ pending: null }), 5000);
  want(state.range.min);
  send(ftms.setSpeed(state.range.min));
}

function endSlowPause() {
  if (state.slowPause) set({ slowPause: false, paused: false });
}

/** START during a pause on a moving belt: back to the speed from before it. */
function resume() {
  const { workout, speed } = state;
  endSlowPause();
  clearTimeout(phaseTimer);
  set({ pending: null, message: null });
  if (workout && progress(workout, speed)?.stage) started(workout, false);
  else if (held) pushSpeed(held.speed);
}

export const changeSpeed = (direction: 1 | -1) => setSpeed(moved(state.wanted ?? state.speed, direction, state.speedStep));

export function setSpeed(kmh: number) {
  if (state.speed === 0) return;
  endSlowPause();
  if (state.auto) stopAuto('Zmieniono prędkość ręcznie.');
  sendSpeed(kmh);
}

function sendSpeed(kmh: number) {
  want(clampSpeed(kmh, state.range));
  // Send a series of quick taps as one command.
  clearTimeout(speedTimer);
  speedTimer = setTimeout(() => {
    if (state.wanted !== null) send(ftms.setSpeed(state.wanted));
  }, 300);
}

// Never less than the treadmill can tell apart, or the value would round back.
const moved = (kmh: number, direction: 1 | -1, step: number) =>
  clampSpeed(kmh + direction * Math.max(step, state.range.step), state.range);

const halfStep = (value: number, direction: 1 | -1) =>
  (direction > 0 ? Math.floor(value * 2 + 0.01) + 1 : Math.ceil(value * 2 - 0.01) - 1) / 2;

const movedHr = (hr: number, direction: 1 | -1) => Math.min(190, Math.max(80, hr + direction * 5));
const movedLimit = (kmh: number, direction: 1 | -1) => clampSpeed(halfStep(kmh, direction), state.range);

export const changeTargetHr = (direction: 1 | -1) => setSettings({ targetHr: movedHr(state.targetHr, direction) });
export const changeLimit = (direction: 1 | -1) => setSettings({ limit: movedLimit(state.limit, direction) });

export const changeSpeedStep = (direction: 1 | -1) =>
  setSettings({ speedStep: Math.min(1, Math.max(0.1, Math.round(state.speedStep * 10 + direction) / 10)) });

export const changeStartSpeed = (direction: 1 | -1) => {
  const { startSpeed, range } = state;
  if (startSpeed === 0) setSettings({ startSpeed: direction > 0 ? range.min : 0 });
  else setSettings({ startSpeed: direction < 0 && startSpeed <= range.min ? 0 : moved(startSpeed, direction, 0.1) });
};

export const changeFavorite = (index: number, direction: 1 | -1) =>
  setSettings({
    favorites: state.favorites.map((f, i) => (i === index ? moved(f, direction, 0.1) : f)),
  });

export const testGoalSound = () => signal('goal');

export function resetGoalSound() {
  const { goalSound } = state;
  setSettings({ goalSound: undefined });
  if (goalSound) removeSound(goalSound);
}

/** Throws for a file that cannot be played. */
export async function chooseGoalSound() {
  const goalSound = await pickSound();
  if (!goalSound) return;
  resetGoalSound();
  setSettings({ goalSound });
  testGoalSound();
}

export const toggleKeepAwake = () => setSettings({ keepAwake: !state.keepAwake });

const DIM_AFTER = [0, 5, 10, 15, 30, 60, 120, 300];
const DIM_LEVEL = [10, 20, 30, 40, 50, 60, 70, 80, 90, 95, 97];

const neighbour = (list: number[], value: number, direction: 1 | -1) =>
  list[list.indexOf(value) + direction] ?? value;

export const changeDimAfter = (direction: 1 | -1) =>
  setSettings({ dimAfter: neighbour(DIM_AFTER, state.dimAfter, direction) });

export const changeDimLevel = (direction: 1 | -1) =>
  setSettings({ dimLevel: neighbour(DIM_LEVEL, state.dimLevel, direction) });

// ---- Goal ----

export const changeGoal = ({ kind, value }: Goal) => setSettings({ goals: { ...state.goals, [kind]: value } });

export const addPlan = () => setSettings({
  plans: [...state.plans, { name: `Trening ${state.plans.length + 1}`, rounds: 1, stages: [FIRST_STAGE] }],
});

export const changePlan = (index: number, patch: Partial<Plan>) =>
  setSettings({ plans: state.plans.map((plan, i) => (i === index ? { ...plan, ...patch } : plan)) });

export const removePlan = (index: number) => setSettings({ plans: state.plans.filter((_, i) => i !== index) });

export const movedStage = (
  { goal, speed, targetHr, limit }: Stage, key: 'goal' | 'speed' | 'targetHr' | 'limit', direction: 1 | -1,
): Partial<Stage> => ({
  goal: { goal: movedLength(goal, direction) },
  speed: { speed: moved(speed, direction, 0.1) },
  targetHr: { targetHr: movedHr(targetHr, direction) },
  limit: { limit: movedLimit(limit, direction) },
}[key]);

export const planFromMusic = () =>
  (state.songs.length ? musicPlan(state.songs, state.at120, state.limit, state.range) : null);

export const changeAt120 = (direction: 1 | -1) => setSettings({ at120: moved(state.at120, direction, 0.1) });

export const setSongs = (songs: Song[]) => {
  const gone = state.songs.filter((song) => !songs.includes(song));
  setSettings({ songs });
  gone.forEach(music.removeSong);
};

/** Files, or a YouTube playlist. Returns the names of songs that cannot be used, null for a playlist that cannot be read. */
export async function addSongs(onProgress: (song: number, all: number) => void, list?: string) {
  const added = await (list ? music.readPlaylist(list, state.songs.map(({ file }) => file), onProgress) : music.pickSongs(onProgress));
  if (!added) return null;
  const { songs, failed } = added;
  setSongs([...state.songs, ...songs]);
  Sentry.logger.info('music: songs', { added: songs.length, failed: failed.length, sections: songs.map((song) => song.sections.length).join(' ') });
  return failed;
}

/** One or the other, or none. */
export function setGoal(goal: Goal | HourGoal | null, plan: Plan | null = null) {
  // A belt stopped on the console leaves the workout open for a minute. A goal chosen then is for the next one.
  if (state.links.treadmill === 'on' && state.speed === 0 && !state.paused && state.workout) finishWorkout();
  set({ goal, plan, goalReached: false, finished: null });
}

/** From now on, while the belt moves. */
export const addGoal = (kind: Goal['kind'], amount: number) =>
  setGoal({ kind, value: (state.workout?.[kind] ?? 0) + amount, amount });

function signal(sound: 'goal' | 'stage') {
  Vibration.vibrate();
  playSound(sound, sound === 'goal' ? state.goalSound : undefined).catch((e) => Sentry.logger.warn('no sound', { sound, cause: cause(e) }));
}

/** Only tells about it, the workout goes on. */
function checkGoal(workout: Workout) {
  const { goal, goalReached } = state;
  if (!goal || goalReached || (goal.kind === 'hour' ? Date.now() : workout[goal.kind]) < goal.value) return;
  set({ goalReached: true });
  signal('goal');
}

// ---- Stages ----

/** What to go back to after a pause: the speed may have been changed by hand during the stage. */
let held: { speed: number; auto: boolean } | null = null;
/** The stage whose end was announced. */
let warned = -1;
let pulseLost = false;

/** Repeated until the belt follows: during its countdown the treadmill ignores a new speed. */
function pushSpeed(kmh: number) {
  sendSpeed(kmh);
  boost = { speed: state.wanted!, at: Date.now(), tries: 0, stuckAt: null };
}

function applyStage({ by, speed }: Stage) {
  held = null;
  pulseLost = false;
  if (by === 'speed') {
    set({ auto: false });
    pushSpeed(speed);
  } else {
    autoAt = Date.now();
    autoSpeed = null;
    set({ auto: true });
  }
}

/** The belt moves after START in the app: in a new workout or after a break. */
function started(workout: Workout, fresh: boolean) {
  const stage = progress(workout, state.speed)?.stage;
  const { startSpeed } = state;
  if (stage && held && !fresh) {
    const { speed, auto } = held;
    applyStage(stage);
    set({ auto });
    pushSpeed(speed);
    return;
  }
  if (stage) applyStage(stage);
  // The heart rate alone would take minutes to speed up a belt that has just started.
  if (fresh && startSpeed && stage?.by !== 'speed') pushSpeed(stage ? Math.min(startSpeed, stage.limit) : startSpeed);
}

/** No new speed for a belt that is being stopped. */
const canChangeStage = () => state.speed > 0 && !ending && !state.paused;

/** `slowing`: by itself, so perhaps stopped on the console. */
function followPlan(slowing: boolean) {
  const now = stageNow();
  if (!now || now.done || slowing || !canChangeStage()) return;
  if (now.left === 0) {
    nextStage();
  } else if (now.next && now.seconds <= WARNING && warned !== now.index) {
    warned = now.index;
    // Music tells about it by itself.
    if (!now.stage.song) signal('stage');
  }
}

/** Never past the last stage, also after a quick double tap. */
export const skipStage = () => {
  const now = stageNow();
  if (!canChangeStage() || !now?.next) return;
  const file = now.stage.song?.file;
  nextStage();
  // To the next song, not only to the next part of this one.
  while (file && stageNow()!.next && stageNow()!.stage.song?.file === file) nextStage();
};

/** The music goes together with the stages, so it also waits out a pause. */
function followMusic() {
  const now = songNow();
  if (!now) music.stop();
  else if (state.speed === 0 || state.paused || ending) music.pause();
  else {
    music.play(now.file, now.seconds).catch((e) => {
      Sentry.logger.warn('no music', { cause: cause(e) });
      if (videoOf(now.file)) set({ message: 'YouTube nie pozwala odtworzyć tu tego utworu.' });
    });
  }
}

/** What should be heard now, and from which second. */
function songNow(workout = state.workout) {
  const now = workout && progress(workout, state.speed);
  const song = now?.stage.song;
  return song && !now.done ? { ...song, seconds: song.from + now.stage.goal.value - now.left } : null;
}

function nextStage() {
  const workout = state.workout!;
  set({ workout: { ...workout, marks: [...workout.marks, nextMark(workout)] } });
  const { done, stage, index } = stageNow()!;
  Sentry.logger.info('plan: stage', { index, done, by: stage.by });
  if (done) {
    set({ goalReached: true });
    signal('goal');
  } else {
    applyStage(stage);
  }
}

// ---- Automatic speed ----

let hrSamples: HrSample[] = [];
let autoAt = 0;
let autoSpeed: number | null = null;

export function toggleAuto() {
  if (state.auto) {
    set({ auto: false });
    return;
  }
  autoAt = Date.now();
  autoSpeed = null;
  endSlowPause();
  set({ auto: true, message: null });
}

function stopAuto(reason: string) {
  Sentry.logger.info('auto: off', { reason });
  set({ auto: false });
  warn(`${reason} ${stageNow()?.next ? 'Tętno nie steruje do końca etapu.' : 'Prędkość automatyczna wyłączona.'}`);
}

const stageNow = () => (state.workout ? progress(state.workout, state.speed) : null);

function runAuto(now: number) {
  const lastHrAt = hrSamples.at(-1)?.at ?? 0;
  const stage = stageNow()?.stage;
  const { targetHr, limit } = stage?.by === 'hr' ? stage : state;
  const lost = now - lastHrAt > 30_000;
  if (stage) {
    // The speed stays until the heart rate comes back.
    if (lost && !pulseLost) signal('stage');
    pulseLost = lost;
  } else if (lost) {
    // No banner: the band and AUTO tiles already show it.
    Vibration.vibrate();
    Sentry.logger.info('auto: off', { reason: 'no heart rate' });
    set({ auto: false });
    return;
  }
  if (state.speed === 0 || state.wanted !== null) return;
  if (autoSpeed !== null && Math.abs(state.speed - autoSpeed) > 0.3) {
    stopAuto('Prędkość zmieniono na bieżni.');
    return;
  }
  if (now - autoAt < AUTO_INTERVAL) return;
  autoAt = now;
  const next = clampSpeed(nextAutoSpeed({
    speed: state.speed, samples: hrSamples, now, target: targetHr, limit,
  }), state.range);
  if (Math.abs(next - state.speed) < 0.05) return;
  autoSpeed = next;
  want(next);
  send(ftms.setSpeed(next));
}

// ---- Incoming data ----

let data: ftms.TreadmillData = {};
/** Counters before the workout. The treadmill may start counting before the belt moves. */
let rest: ftms.TreadmillData | undefined;
let lastPacketAt = 0;
let lastMovingAt = 0;
let savedAt = 0;
let offsets: number[] = [];
let shownAt = 0;
let silenceTimer: ReturnType<typeof setTimeout> | undefined;

function onTreadmillData(received: ftms.TreadmillData) {
  const now = Date.now();
  const before = data;
  data = { ...data, ...received };
  const speed = data.speed ?? 0;
  const wasMoving = state.speed > 0;
  const seconds = lastPacketAt ? Math.min(5, (now - lastPacketAt) / 1000) : 0;
  if (!lastPacketAt) {
    // Names only, the values stay on the phone.
    Sentry.logger.info('treadmill: fields', { fields: Object.keys(data).join(' ') });
  }
  lastPacketAt = now;

  if (now - (hrSamples.at(-1)?.at ?? 0) > 10_000 && state.hr !== null) set({ hr: null });
  // A belt that is still changing its speed is on the way to the wanted one.
  if (speed !== state.speed) wantedAt = now;
  if (boost && speed !== state.speed) logBoost('speed', speed, now);
  const reached = state.wanted !== null && (Math.abs(speed - state.wanted) < 0.05 || now - wantedAt > 10_000);
  set({ speed, wanted: reached ? null : state.wanted });

  if (state.slowPause) {
    lowest = Math.min(lowest, speed);
    // Stopped on the console it is a usual pause, sped up there it is over.
    if (speed === 0) set({ slowPause: false });
    else if (state.wanted === null && speed > lowest + 0.05) endSlowPause();
  }

  // Breaks within one workout: a pause up to 30 minutes, a dropout up to 5, a stop up to 1.
  const longestBreak = state.paused ? 1_800_000 : speed > 0 ? 300_000 : 60_000;
  if (state.workout && now - lastMovingAt > longestBreak) finishWorkout();
  // Only START in the app: a belt started on the console must not speed up by itself.
  const byApp = speed > 0 && !wasMoving && (state.pending === 'start' || (state.starting && !state.pending));
  if (speed > 0) {
    lastMovingAt = now;
    if (!wasMoving) {
      autoAt = now;
      set({ paused: false });
    }
    if (state.starting || state.pending === 'start') set({ starting: false, pending: null });
  } else if (wasMoving) {
    set({ auto: false, wanted: null });
  }

  if (boost) pushStartSpeed(speed, now);

  if (!state.workout && speed === 0) rest ??= data;
  const fresh = !state.workout;
  const workout = state.workout
    ?? (speed > 0 ? newWorkout(now, state.devices.treadmill?.kcalSteps, (byApp && state.plan) || undefined) : null);
  if (workout) {
    if (!state.workout) {
      set({ finished: null });
      if (state.goal?.kind === 'hour' && state.goal.value <= now) set({ goal: null, message: 'Godzina celu minęła przed startem.' });
      keepAlive(true);
    }
    // Without this a treadmill switched off at the end would keep the Android service running.
    clearTimeout(silenceTimer);
    silenceTimer = setTimeout(finishWorkout, state.paused ? 1_800_000 : 300_000);
    const added = addToWorkout(workout, state.workout ? before : rest ?? {}, data, speed > 0 ? state.hr : null, seconds);
    const song = speed > 0 ? songNow(workout) : null;
    const waiting = !!song && music.isBehind(song.file, song.seconds);
    if (waiting !== state.waiting) set({ waiting });
    const next = (state.slowPause || waiting) && workout.plan ? restInStage(workout, added) : added;
    if (next.kcalSteps !== workout.kcalSteps) {
      const { treadmill } = state.devices;
      if (treadmill) setSettings({ devices: { ...state.devices, treadmill: { ...treadmill, kcalSteps: next.kcalSteps } } });
    }
    if (data.kcal !== before.kcal) {
      // By how much, not how many: the calories stay on the phone.
      Sentry.logger.info('treadmill: kcal step', {
        kcal: (data.kcal ?? 0) - (before.kcal ?? 0), metres: Math.round(workout.sinceKcal), speed, seconds,
        learned: next.kcalSteps !== workout.kcalSteps,
      });
    }
    if (speed === 0 && offsets.length > 30) {
      // Close to 1000 the clock is exact, close to 0 it can be half a second off. The treadmill clock stops before the belt.
      const steady = offsets.slice(0, -15);
      Sentry.logger.info('treadmill: clock', { spread_ms: Math.max(...steady) - Math.min(...steady) });
    }
    offsets = speed > 0 ? [...offsets.slice(-59), now - next.duration * 1000] : [];
    set({ workout: next, clockStart: speed > 0 ? clockStart(offsets) : null });
    if (byApp) started(next, fresh);
    else if (fresh && state.plan) set({ message: 'Etapy ruszają tylko po START w aplikacji.' });
    checkGoal(next);
    followPlan(speed < (before.speed ?? 0) && state.wanted === null);
    followMusic();
    if (now - shownAt >= 2000) {
      shownAt = now;
      showWorkout(state.workout!, state.clockStart, speed, state.hr);
    }
    if ((wasMoving && speed === 0) || now - savedAt > 30_000) persistWorkout();
  }
  if (state.auto) runAuto(now);
  settle();
}

/** The speed for the start, until the belt gets to it. */
let boost: { speed: number; at: number; tries: number; stuckAt: number | null } | null = null;

const logBoost = (step: string, speed: number, now: number) =>
  Sentry.logger.info('treadmill: start speed', { step, speed, wanted: boost?.speed, tries: boost?.tries, ms: now - (boost?.at ?? now) });

/** During its countdown the treadmill confirms a new speed, but ignores it. So repeat it as long as the belt keeps its first speed. */
function pushStartSpeed(speed: number, now: number) {
  if (!boost) return;
  if (state.wanted !== boost.speed) {
    // Reached, or replaced by a stop, a pause, a tile or AUTO.
    logBoost(Math.abs(speed - boost.speed) < 0.05 ? 'reached' : 'ended', speed, now);
    boost = null;
    return;
  }
  if (now - wantedAt < 2000 || now - sentAt < 2000) return;
  // Another steady speed was chosen on the console.
  if (boost.tries === 4 || (boost.stuckAt !== null && boost.stuckAt !== speed)) {
    logBoost('given up', speed, now);
    boost = null;
    set({ wanted: null });
    return;
  }
  boost.tries++;
  boost.stuckAt = speed;
  logBoost('again', speed, now);
  send(ftms.setSpeed(boost.speed));
}

function persistWorkout() {
  if (!state.workout) return;
  savedAt = Date.now();
  try {
    saveWorkout(state.workout);
  } catch (e) {
    fail('Nie udało się zapisać treningu.', { cause: cause(e) });
  }
}

export const inWorkout = () => state.workout !== null;

function finishWorkout() {
  clearTimeout(silenceTimer);
  ending = false;
  rest = data;
  persistWorkout();
  offsets = [];
  // A start cancelled before the belt moved leaves the goal for the next one.
  if (state.workout) set({ goal: null, goalReached: false, plan: state.workout.plan ? null : state.plan });
  held = null;
  warned = -1;
  set({ workout: null, finished: state.workout, clockStart: null, paused: false, slowPause: false });
  followMusic();
  keepAlive(false);
}

function onHeartRate(bytes: number[]) {
  const bpm = ftms.parseHeartRate(bytes);
  if (bpm !== null) {
    const now = Date.now();
    hrSamples = [...hrSamples.filter((s) => now - s.at < 30_000), { at: now, bpm }];
  }
  set({ hr: bpm });
}

// ---- Start ----

BleManager.onDidUpdateState(({ state: bluetooth }) => {
  const wasOn = state.bluetooth === BleState.On;
  set(bluetooth === BleState.On ? { bluetooth } : { bluetooth, scanning: false });
  for (const role of ['treadmill', 'band'] as const) {
    if (bluetooth === BleState.On) {
      if (!wasOn) connect(role);
    } else {
      attempts[role]++;
      linkLost(role);
    }
  }
});

BleManager.onDiscoverPeripheral((p) => {
  if (!p.name && !p.advertising.localName) return;
  // Android repeats devices many times a second, so keep each one in its place on the list.
  const known = state.found.some((x) => x.id === p.id);
  set({ found: known ? state.found.map((x) => (x.id === p.id ? p : x)) : [...state.found, p] });
});

BleManager.onStopScan(() => set({ scanning: false }));

BleManager.onDisconnectPeripheral(({ peripheral }) => {
  for (const role of ['treadmill', 'band'] as const) {
    // While connecting, the rejected promise in connect() handles the retry.
    if (state.devices[role]?.id !== peripheral || state.links[role] !== 'on') continue;
    linkLost(role);
    if (role === 'treadmill' && !state.message) warn('Utracono połączenie z bieżnią. Łączę ponownie.');
    connect(role);
  }
});

BleManager.onDidUpdateNotificationStateFor((e) => {
  // The library resolves startNotification() even when iOS refuses it.
  if (!e.isNotifying && e.code) {
    fail('Urządzenie odmówiło przesyłania danych. Połącz je ponownie.', {
      characteristic: e.characteristic, domain: e.domain, code: e.code,
    });
  }
});

BleManager.onDidUpdateValueForCharacteristic(({ peripheral, characteristic: uuid, value }) => {
  const characteristic = ftms.shortUuid(uuid);
  if (peripheral === state.devices.band?.id && characteristic === ftms.HEART_RATE_MEASUREMENT) onHeartRate(value);
  if (peripheral !== state.devices.treadmill?.id) return;
  if (viaFitshow) {
    if (characteristic === viaFitshow.notify) onFitshow(value);
    return;
  }
  if (characteristic === ftms.TREADMILL_DATA) onTreadmillData(ftms.parseTreadmillData(value));
  if (characteristic === ftms.CONTROL_POINT) onCommandResponse(value);
});

// iOS asks by itself when Bluetooth starts. Before Android 12 scanning needs the location permission.
const PERMISSIONS = Platform.OS !== 'android' ? []
  : Platform.Version >= 31
    ? [PermissionsAndroid.PERMISSIONS.BLUETOOTH_SCAN, PermissionsAndroid.PERMISSIONS.BLUETOOTH_CONNECT]
    : [PermissionsAndroid.PERMISSIONS.ACCESS_FINE_LOCATION];

async function startBluetooth() {
  const granted = await Promise.all(PERMISSIONS.map((p) => PermissionsAndroid.check(p)));
  if (granted.includes(false)) {
    set({ bluetooth: BleState.Unauthorized });
    return;
  }
  await BleManager.start({ showAlert: true });
  await BleManager.checkState();
}

const bluetoothFailed = (e: unknown) => fail('Nie udało się uruchomić Bluetooth.', { cause: cause(e) });

/** Call once the first screen is up: Android cannot show the permission dialog earlier. */
export async function begin() {
  try {
    // Without the notification permission everything works, only the workout notification stays hidden.
    if (PERMISSIONS.length) {
      await PermissionsAndroid.requestMultiple([...PERMISSIONS, PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS]);
    }
    await startBluetooth();
  } catch (e) {
    bluetoothFailed(e);
  }
}

AppState.addEventListener('change', (status) => {
  // Android refuses to start the service when the belt was started by remote with the app in the background.
  if (status === 'active' && state.workout) keepAlive(true);
  // Back from the system settings, where the permission may have been granted.
  if (PERMISSIONS.length && status === 'active' && state.bluetooth === BleState.Unauthorized) {
    startBluetooth().catch(bluetoothFailed);
  }
});
