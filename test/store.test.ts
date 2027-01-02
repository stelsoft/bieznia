import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test, { beforeEach, mock } from 'node:test';
import type { Stage } from '../src/training.ts';

// store.ts runs here against a fake treadmill, with the native modules replaced.
type Handler = (event: unknown) => void;
const ble = { on: {} as Record<string, Handler>, writes: [] as string[], failWrite: false, characteristics: [] as object[] };
type Shown = { start: number; stopped: number | null; speed: string; distance: string; heart: string } | null;
const lockScreen: Shown[] = [];
const sounds: string[] = [];
const files = { settings: '', picked: null as { file: string; name: string } | null, removed: [] as string[], music: '', songs: [] as object[], behind: false };
Object.assign(globalThis, { ble, lockScreen, sounds, files });

const STUBS: Record<string, string> = {
  './alert': `
    export const playSound = async (name, own) => { sounds.push(own ? own.name : name); };
    export const pickSound = async () => files.picked;
    export const removeSound = (own) => { files.removed.push(own.file); };`,
  './music': `
    export const play = async (file, seconds) => { files.music = file + ' ' + seconds; };
    export const pause = () => { files.music = 'pause'; };
    export const stop = () => { files.music = 'stop'; };
    export const isBehind = () => files.behind;
    export const removeSong = ({ file }) => { files.removed.push(file); };
    export const pickSongs = async () => ({ songs: files.songs, failed: [] });`,
  expo: `export const requireOptionalNativeModule = () => ({
    show(readings) { lockScreen.push(readings); }, end() { lockScreen.push(null); } });`,
  react: 'export const useSyncExternalStore = (_, get) => get();',
  'react-native': `
    export const AppState = { addEventListener() {} };
    export const PermissionsAndroid = {};
    export const Platform = { OS: 'ios' };
    export const Vibration = { vibrate() {} };`,
  '@sentry/react-native': `
    export const logger = { info() {}, warn() {} };
    export const captureMessage = () => {};
    export const startSpan = (_, run) => run();`,
  'expo-file-system': `
    export const Paths = { document: '' };
    export class Directory {}
    export class File {
      exists = true;
      textSync() { return '{"devices":{"treadmill":{"id":"T","name":"T"}}}'; }
      writeSync(text) { files.settings = text; }
    }`,
  'react-native-ble-manager': `
    export const BleState = { Unknown: 'unknown', On: 'on' };
    const methods = {
      read: async () => [],
      retrieveServices: async () => ({ characteristics: ble.characteristics }),
      write: async (id, service, characteristic, bytes) => {
        ble.writes.push(bytes.join(' '));
        if (ble.failWrite) throw new Error('write failed');
      },
      writeWithoutResponse: async (id, service, characteristic, bytes) => { ble.writes.push(bytes.join(' ')); },
      disconnect: async (peripheral) => { ble.on.onDisconnectPeripheral({ peripheral }); },
    };
    export default new Proxy(methods, {
      get: (target, name) => target[name]
        ?? (name.startsWith('on') ? (handler) => { ble.on[name] = handler; } : async () => {}),
    });`,
};

registerHooks({
  resolve(specifier, context, next) {
    if (specifier in STUBS) {
      return { url: `data:text/javascript,${encodeURIComponent(STUBS[specifier])}`, shortCircuit: true };
    }
    return next(/^\.\/\w+$/.test(specifier) ? `${specifier}.ts` : specifier, context);
  },
});

const store = await import('../src/store.ts');
const { agoText } = await import('../src/format.ts');
const { movedGoal, movedLength, progress, stageResults } = await import('../src/training.ts');

const flush = () => new Promise((resolve) => setImmediate(resolve));
const receive = (characteristic: string, value: number[]) =>
  ble.on.onDidUpdateValueForCharacteristic({ peripheral: 'T', characteristic, value });
const answer = (command: number, result: number) => receive('2ad9', [0x80, command, result]);
const message = () => store.useStore().message;

const [CONTROL, SPEED, HALT] = [0, 2, 8];
const [OK, FAILED, NO_CONTROL] = [1, 4, 5];
const UNCONFIRMED = /nie potwierdziła zatrzymania/;

mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });

const FTMS = [{ characteristic: '2acd' }];

beforeEach(async () => {
  ble.failWrite = false;
  ble.characteristics = FTMS;
  // It learns that a treadmill has no pause.
  store.forget('treadmill');
  store.choose('treadmill', { id: 'T', name: 'T' });
  ble.on.onDidUpdateState({ state: 'off' });
  ble.on.onDidUpdateState({ state: 'on' });
  await flush();
  assert.equal(store.useStore().links.treadmill, 'on');
  receive('2acd', [0, 0, 0x2c, 0x01]); // the belt moves at 3 km/h
  store.dismissMessage();
  ble.writes.length = 0;
});

test('a confirmed stop gives no warning', () => {
  store.stop();
  answer(HALT, OK);
  mock.timers.tick(3000);
  assert.equal(message(), null);
});

test('an answer to an earlier command does not confirm the stop', () => {
  store.setSpeed(5);
  mock.timers.tick(300);
  store.stop();
  answer(SPEED, OK);
  mock.timers.tick(3000);
  assert.match(message()!, UNCONFIRMED);
});

test('a failed write of an earlier command does not hide an unconfirmed stop', async () => {
  store.setSpeed(5);
  ble.failWrite = true;
  mock.timers.tick(300);
  ble.failWrite = false;
  store.stop();
  await flush();
  mock.timers.tick(3000);
  assert.match(message()!, UNCONFIRMED);
});

test('stop and pause are sent again once control is granted', () => {
  for (const [halt, bytes] of [[store.stop, '8 1'], [store.pause, '8 2']] as const) {
    ble.writes.length = 0;
    halt();
    answer(HALT, NO_CONTROL);
    answer(CONTROL, OK);
    assert.deepEqual(ble.writes, [bytes, '0', bytes]);
    answer(HALT, OK);
    mock.timers.tick(3000);
    assert.equal(message(), null);
  }
  assert.equal(store.useStore().paused, true);
});

test('a stop refused again after the retry warns and is not repeated forever', () => {
  store.stop();
  answer(HALT, NO_CONTROL);
  answer(CONTROL, OK);
  answer(HALT, NO_CONTROL);
  answer(CONTROL, OK);
  assert.deepEqual(ble.writes, ['8 1', '0', '8 1', '0']);
  assert.match(message()!, /odrzuciła zatrzymanie/);
});

test('a stop warns when control is refused or the request gets no answer', () => {
  store.stop();
  answer(HALT, NO_CONTROL);
  answer(CONTROL, FAILED);
  assert.match(message()!, /odrzuciła zatrzymanie/);

  store.dismissMessage();
  store.stop();
  answer(HALT, NO_CONTROL);
  mock.timers.tick(3000);
  assert.match(message()!, UNCONFIRMED);
});

test('a stop waiting for control is not sent after reconnecting', async () => {
  store.stop();
  answer(HALT, NO_CONTROL);
  ble.on.onDisconnectPeripheral({ peripheral: 'T' });
  await flush();
  ble.writes.length = 0;
  answer(CONTROL, OK);
  assert.deepEqual(ble.writes, []);
});

const belt = (kmh: number) => receive('2acd', [0, 0, (kmh * 100) & 0xff, (kmh * 100) >> 8]);

test('stop ends the workout when the belt stands still, pause keeps it', () => {
  assert.ok(store.useStore().workout);
  store.pause();
  answer(HALT, OK);
  assert.equal(store.useStore().pending, 'pause'); // the belt is still slowing down
  belt(0);
  assert.equal(store.useStore().pending, null);
  assert.equal(store.useStore().paused, true);
  assert.ok(store.useStore().workout);

  store.start();
  answer(7, OK);
  belt(3);
  assert.equal(store.useStore().paused, false);
  store.stop();
  answer(HALT, OK);
  assert.ok(store.useStore().workout);
  belt(0);
  assert.equal(store.useStore().workout, null);
  assert.equal(store.useStore().pending, null);
});

test('stop during a pause ends the workout once it is answered', () => {
  store.pause();
  answer(HALT, OK);
  belt(0);
  store.stop();
  belt(0);
  assert.equal(store.useStore().pending, 'stop');
  assert.ok(store.useStore().workout);
  answer(HALT, OK);
  assert.equal(store.useStore().pending, null);
  assert.equal(store.useStore().paused, false);
  assert.equal(store.useStore().workout, null);
});

test('buttons unlock after a refusal, without an answer and when the belt keeps moving', () => {
  store.stop();
  answer(HALT, FAILED);
  assert.equal(store.useStore().pending, null);
  belt(0);
  assert.ok(store.useStore().workout, 'a refused stop does not end the workout');

  belt(3);
  store.stop();
  mock.timers.tick(3000);
  assert.equal(store.useStore().pending, null);

  store.stop();
  answer(HALT, OK);
  mock.timers.tick(5000);
  assert.equal(store.useStore().pending, null);
});

test('start: waits for the answer, then for the belt', () => {
  belt(0);
  store.start();
  assert.equal(store.useStore().pending, 'start');
  answer(7, OK);
  assert.equal(store.useStore().pending, null);
  assert.equal(store.useStore().starting, true);
  belt(1);
  assert.equal(store.useStore().starting, false);

  belt(0);
  store.start();
  answer(7, OK);
  mock.timers.tick(10_000);
  assert.equal(store.useStore().starting, false);
});

test('workout time matches the treadmill, which counts from the start command', () => {
  // Speed and elapsed time (bit 10).
  const packet = (kmh: number, s: number) =>
    receive('2acd', [0, 4, (kmh * 100) & 0xff, (kmh * 100) >> 8, s & 0xff, s >> 8]);
  const duration = () => store.useStore().workout?.duration;
  packet(3, 300);
  store.stop();
  answer(HALT, OK);
  packet(0, 300);
  assert.equal(store.useStore().workout, null);

  store.start();
  answer(7, OK);
  for (const s of [0, 1, 2, 3]) packet(0, s);
  packet(1, 4);
  assert.equal(duration(), 4);
  packet(1, 5);
  assert.equal(duration(), 5);
  store.stop();
  answer(HALT, OK);
  packet(0, 6);

  // The first packet of the next workout can still carry the old counter.
  packet(1, 6);
  assert.equal(duration(), 0);
  packet(1, 1);
  assert.equal(duration(), 1);
});

test('the wanted speed waits as long as the belt is still changing its speed', () => {
  store.setSpeed(8);
  const now = Date.now();
  const clock = mock.method(Date, 'now', () => now + 9_000);
  belt(5);
  clock.mock.mockImplementation(() => now + 18_000);
  belt(7);
  assert.equal(store.useStore().wanted, 8);
  belt(8);
  assert.equal(store.useStore().wanted, null);
  clock.mock.restore();
});

test('searching ends by itself, when Bluetooth goes off and when the list is closed', () => {
  const scanning = () => store.useStore().scanning;
  for (const end of [() => ble.on.onStopScan({}), () => ble.on.onDidUpdateState({ state: 'off' }), store.stopScan]) {
    store.scan();
    assert.equal(scanning(), true);
    end();
    assert.equal(scanning(), false);
  }
});

test('dimming settings stop at both ends', () => {
  const values = (change: (direction: 1 | -1) => void, key: 'dimAfter' | 'dimLevel') => {
    for (let i = 0; i < 20; i++) change(-1);
    const seen = [store.useStore()[key]];
    for (let i = 0; i < 20; i++) {
      change(1);
      seen.push(store.useStore()[key]);
    }
    return [...new Set(seen)];
  };
  assert.deepEqual(values(store.changeDimAfter, 'dimAfter'), [0, 5, 10, 15, 30, 60, 120, 300]);
  assert.deepEqual(values(store.changeDimLevel, 'dimLevel'), [10, 20, 30, 40, 50, 60, 70, 80, 90, 95, 97]);
});

test('the speed set for the start: only after START in the app, not after a pause or a stop', () => {
  const speeds = () => ble.writes.filter((bytes) => bytes.startsWith('2 '));
  const end = () => {
    store.stop();
    answer(HALT, OK);
    belt(0);
    ble.writes.length = 0;
  };
  const go = () => {
    store.start();
    answer(7, OK);
    belt(1);
    mock.timers.tick(400);
  };
  end();
  go();
  assert.deepEqual(speeds(), [], 'off by default');
  end();
  for (let i = 0; i < 33; i++) store.changeStartSpeed(1);
  assert.equal(store.useStore().startSpeed, 4);
  go();
  assert.deepEqual(speeds(), ['2 144 1']);
  store.pause();
  answer(HALT, OK);
  belt(0);
  ble.writes.length = 0;
  go();
  assert.deepEqual(speeds(), [], 'after a pause');
  end();
  belt(1);
  mock.timers.tick(400);
  assert.deepEqual(speeds(), [], 'started on the console');
  end();
  store.start();
  answer(7, OK);
  store.stop();
  belt(1);
  mock.timers.tick(400);
  assert.deepEqual(speeds(), [], 'stopped before the belt moved');
  for (let i = 0; i < 40; i++) store.changeStartSpeed(-1);
  assert.equal(store.useStore().startSpeed, 0);
  end();
});

test('the start speed is repeated until the belt follows, and only while nothing else was chosen', () => {
  const speeds = () => ble.writes.filter((bytes) => bytes.startsWith('2 ')).length;
  let now = Date.now();
  const clock = mock.method(Date, 'now', () => now);
  // One packet per second, each command confirmed at once, as the treadmill does during its countdown.
  const wait = (seconds: number, kmh: number) => {
    for (let i = 0; i < seconds; i++) {
      now += 1000;
      const before = speeds();
      mock.timers.tick(1000);
      belt(kmh);
      if (speeds() > before) answer(SPEED, OK);
    }
  };
  const begin = () => {
    store.stop();
    answer(HALT, OK);
    belt(0);
    now += 100_000;
    ble.writes.length = 0;
    store.start();
    answer(7, OK);
    belt(1);
  };
  for (let i = 0; i < 33; i++) store.changeStartSpeed(1);

  begin();
  wait(4, 1);
  assert.equal(speeds(), 2, 'ignored, so sent again');
  for (const kmh of [2, 3, 4]) wait(1, kmh);
  wait(20, 4);
  assert.equal(speeds(), 2, 'reached');
  assert.equal(store.useStore().wanted, null);

  begin();
  wait(30, 1);
  assert.ok(speeds() <= 5, `gives up, sent ${speeds()} times`);

  begin();
  wait(4, 1);
  wait(20, 2);
  assert.equal(speeds(), 2, 'changed on the console');

  begin();
  wait(1, 1);
  store.pause();
  answer(HALT, OK);
  wait(20, 1);
  assert.deepEqual(ble.writes.filter((bytes) => bytes.startsWith('2 ')), ['2 144 1', '2 80 0'], 'paused, only slowed down');

  begin();
  wait(1, 1);
  store.setSpeed(2);
  wait(20, 1);
  assert.equal(speeds(), 2, 'another speed chosen');
  assert.equal(message(), null);

  for (let i = 0; i < 40; i++) store.changeStartSpeed(-1);
  store.stop();
  answer(HALT, OK);
  belt(0);
  clock.mock.restore();
});

test('the lock screen gets the workout, with a clock that runs and stops by itself', async () => {
  let time = Date.now() + 86_400_000; // after all the earlier tests
  const at = mock.method(Date, 'now', () => time);
  const packet = (kmh: number, elapsed: number) =>
    receive('2acd', [0, 4, (kmh * 100) & 0xff, (kmh * 100) >> 8, elapsed & 0xff, elapsed >> 8]);
  try {
    lockScreen.length = 0;
    packet(3, 100);
    const first = lockScreen.at(-1)!;
    assert.equal(first.speed, '3,0');
    assert.equal(first.stopped, null);
    for (let s = 1; s <= 6; s++) {
      time += 1000 + (s % 2 ? 200 : -200); // packets never come evenly
      packet(3, 100 + s);
    }
    const updates = lockScreen.filter(Boolean).length; // the end of the workout of the earlier tests is a null
    assert.ok(updates >= 3 && updates <= 4, `${updates} updates in 6 s`);
    assert.equal(lockScreen.at(-1)!.start, first.start);

    for (let s = 0; s < 5; s++) {
      time += 1000;
      packet(0, 106);
    }
    const { start, stopped } = lockScreen.at(-1)!;
    assert.equal(start, first.start);
    assert.equal(stopped! - start, store.useStore().workout!.duration * 1000);

    time += 3000;
    packet(3, 107);
    assert.equal(lockScreen.at(-1)!.stopped, null);
    ble.on.onDisconnectPeripheral({ peripheral: 'T' });
    assert.notEqual(lockScreen.at(-1)!.stopped, null, 'the clock stops with the connection');

    await flush();
    packet(3, 108);
    store.stop();
    answer(HALT, OK);
    packet(0, 108);
    assert.equal(lockScreen.at(-1), null);
  } finally {
    at.mock.restore();
  }
});

test('the way the treadmill counts calories is kept for the next workout', () => {
  let time = 0;
  const at = mock.method(Date, 'now', () => time);
  const packet = (kmh: number, kcal: number) => {
    time += 1000;
    receive('2acd', [0x80, 0, (kmh * 100) & 0xff, (kmh * 100) >> 8, kcal & 0xff, kcal >> 8, 0, 0, 0]);
  };
  try {
    time = new Date().getTime() + 2 * 86_400_000;
    packet(0, 0);
    for (let s = 0; s < 40; s++) packet(3.6, 6 * Math.floor(s / 20));
    assert.deepEqual(store.useStore().devices.treadmill!.kcalSteps!.at(-1), { kcal: 6, metres: 21 });
    store.stop();
    answer(HALT, OK);
    packet(0, 6);
    assert.equal(store.useStore().workout, null);
    packet(3.6, 0);
    assert.equal(store.useStore().workout!.kcalSteps.at(-1)!.kcal, 6);
  } finally {
    at.mock.restore();
  }
});

test('a goal is announced once, does not stop the workout and lasts for one workout', () => {
  let time = 0;
  const at = mock.method(Date, 'now', () => time);
  const packet = (kmh: number, elapsed: number) => {
    time += 1000;
    receive('2acd', [0, 4, (kmh * 100) & 0xff, (kmh * 100) >> 8, elapsed & 0xff, elapsed >> 8]);
  };
  const goal = { kind: 'duration', value: 60 } as const;
  try {
    time = new Date().getTime() + 4 * 86_400_000;
    packet(0, 0);
    ble.writes.length = 0;
    store.setGoal(goal);
    store.start();
    answer(7, OK);
    store.stop();
    answer(HALT, OK);
    assert.equal(store.useStore().goal, goal, 'kept when the start is cancelled');
    ble.writes.length = 0;

    packet(3, 58);
    packet(3, 59);
    assert.equal(store.useStore().goalReached, false);
    for (const s of [60, 61, 62]) packet(3, s);
    assert.equal(store.useStore().goalReached, true);
    assert.deepEqual(sounds, ['goal']);
    assert.ok(store.useStore().workout);
    assert.deepEqual(ble.writes, []);

    packet(0, 62); // stopped on the console, so the workout is still open
    assert.ok(store.useStore().workout);
    store.setGoal(goal);
    assert.equal(store.useStore().workout, null);
    packet(3, 1);
    assert.equal(store.useStore().goal, goal, 'the next workout has it');
    assert.equal(store.useStore().goalReached, false);

    store.stop();
    answer(HALT, OK);
    packet(0, 2);
    assert.equal(store.useStore().goal, null);
  } finally {
    at.mock.restore();
  }
});

test('an hour as the goal signals at that hour and is dropped when it passed before the start', () => {
  let time = Date.now() + 5 * 86_400_000;
  const at = mock.method(Date, 'now', () => time);
  const belt = (kmh: number) => receive('2acd', [0, 0, kmh * 100 & 0xff, kmh * 100 >> 8]);
  try {
    belt(0);
    sounds.length = 0;
    store.setGoal({ kind: 'hour', value: time + 60_000 });
    belt(3);
    time += 59_000;
    belt(3);
    assert.equal(store.useStore().goalReached, false);
    time += 1000;
    belt(3);
    assert.equal(store.useStore().goalReached, true);
    assert.deepEqual(sounds, ['goal']);
    store.stop();
    answer(HALT, OK);
    belt(0);

    store.setGoal({ kind: 'hour', value: time + 60_000 });
    time += 61_000;
    belt(3);
    assert.equal(store.useStore().goal, null);
    assert.match(message()!, /minęła/);
    assert.deepEqual(sounds, ['goal']);
  } finally {
    at.mock.restore();
  }
});

test('a goal set during the workout counts from that moment and can be repeated', () => {
  const at = (elapsed: number) => receive('2acd', [0, 4, 0x2c, 1, elapsed & 0xff, elapsed >> 8]);
  at(0);
  at(100);
  const workout = store.useStore().workout!;
  sounds.length = 0;
  store.addGoal('duration', 300);
  assert.equal(store.useStore().workout, workout, 'the workout goes on');
  assert.deepEqual(store.useStore().goal, { kind: 'duration', value: workout.duration + 300, amount: 300 });
  at(100 + 299);
  assert.equal(store.useStore().goalReached, false);
  at(100 + 300);
  assert.equal(store.useStore().goalReached, true);
  assert.deepEqual(sounds, ['goal']);
  store.addGoal('duration', 300);
  assert.equal(store.useStore().goalReached, false);
  assert.equal(store.useStore().goal!.value, workout.duration + 600);
  assert.deepEqual(ble.writes, []);
});

test('history dates are relative for a week, by calendar days', () => {
  const at = mock.method(Date, 'now', () => new Date(2026, 9, 26, 0, 10).getTime()); // the night after a clock change
  const ago = (day: number, h: number, minute: number) => agoText(new Date(2026, 9, day, h, minute).getTime());
  try {
    assert.equal(ago(26, 0, 5), 'dzisiaj o 00:05');
    assert.equal(ago(25, 0, 5), 'wczoraj o 00:05');
    assert.equal(ago(24, 23, 50), '2 dni temu o 23:50');
    assert.equal(ago(20, 18, 5), '6 dni temu o 18:05');
    assert.match(ago(19, 18, 5), /19 .*2026.*18:05/);
  } finally {
    at.mock.restore();
  }
});

/** One packet per second with speed, distance and elapsed time, and answers to the speed commands. */
function ride() {
  let time = new Date().getTime() + 6 * 86_400_000;
  let elapsed = 0;
  let metres = 0;
  const at = mock.method(Date, 'now', () => time);
  const speeds = () => ble.writes.filter((bytes) => bytes.startsWith('2 ')).map((bytes) => {
    const [, low, high] = bytes.split(' ').map(Number);
    return (low + high * 256) / 100;
  });
  const go = (kmh: number, seconds = 1, bpm = 0) => {
    for (let i = 0; i < seconds; i++) {
      time += 1000;
      if (kmh) elapsed++;
      metres += kmh / 3.6;
      const [v, d] = [Math.round(kmh * 100), Math.floor(metres)];
      if (bpm) receive('2a37', [0, bpm]);
      const before = speeds().length;
      receive('2acd', [4, 4, v & 0xff, v >> 8, d & 0xff, d >> 8, 0, elapsed & 0xff, elapsed >> 8]);
      mock.timers.tick(1000);
      if (speeds().length > before) answer(SPEED, OK);
    }
  };
  const begin = () => {
    store.stop();
    answer(HALT, OK);
    go(0);
    elapsed = metres = 0;
    sounds.length = ble.writes.length = 0;
  };
  const press = () => {
    store.start();
    answer(7, OK);
  };
  return { go, speeds, begin, press, end: () => { begin(); at.mock.restore(); } };
}

const stage = (patch: object) => ({
  goal: { kind: 'duration', value: 60 }, by: 'speed', speed: 5, targetHr: 120, limit: 6, ...patch,
}) as const;

test('a plan: warns, changes the speed by itself, repeats the list and goes on after the last stage', () => {
  const { go, speeds, begin, press, end } = ride();
  const plan = {
    name: 'P', rounds: 2,
    stages: [stage({}), stage({ goal: { kind: 'distance', value: 100 }, speed: 7.2 })],
  };
  const now = () => progress(store.useStore().workout!, store.useStore().speed)!;
  begin();
  store.setGoal(null, plan);
  press();
  go(1, 2);
  go(5, 52);
  assert.deepEqual(speeds(), [5]);
  assert.deepEqual(sounds, []);
  go(5, 1); // 55 s
  assert.deepEqual(sounds, ['stage']);
  go(5, 4);
  assert.equal(now().index, 0);
  go(5, 1);
  assert.equal(now().index, 1);
  go(7.2, 1);
  assert.deepEqual(speeds(), [5, 7.2]);
  go(7.2, 52); // 2 m/s
  assert.equal(now().index, 2);
  store.skipStage();
  assert.equal(now().index, 3);
  assert.equal(now().next, null);
  store.skipStage();
  assert.equal(now().index, 3, 'nothing to skip to');
  go(7.2, 60);
  assert.equal(now().done, true);
  assert.equal(store.useStore().goalReached, true);
  assert.equal(sounds.at(-1), 'goal');
  assert.equal(store.useStore().speed, 7.2);
  const sent = ble.writes.length;
  go(7.2, 60);
  assert.equal(ble.writes.length, sent, 'nothing more is sent');
  const results = stageResults(store.useStore().workout!);
  assert.equal(results.length, 4);
  assert.equal(results[0].duration, 60);
  assert.ok(Math.abs(results[1].distance - 100) < 3);
  end();
  assert.equal(store.useStore().plan, null);
});

test('a speed changed by hand lasts for the stage, also after a pause', () => {
  const { go, speeds, begin, press, end } = ride();
  begin();
  store.setGoal(null, { name: '', rounds: 1, stages: [stage({}), stage({ speed: 4 })] });
  press();
  go(1);
  go(5, 5);
  store.setSpeed(6);
  go(6, 10);
  store.pause();
  answer(HALT, OK);
  go(3);
  go(0, 20);
  ble.writes.length = 0;
  press();
  go(1);
  go(6, 10);
  assert.deepEqual(speeds(), [6]);
  go(6, 32);
  go(4, 10);
  assert.deepEqual(speeds(), [6, 4]);

  // Started again on the console, it does not speed up by itself.
  go(0, 5);
  ble.writes.length = 0;
  go(1, 10);
  assert.deepEqual(speeds(), []);
  end();
});

test('a stage by heart rate has its own target and limit, and waits for a lost pulse', () => {
  ble.on.onDidUpdateState({ state: 'on' });
  store.choose('band', { id: 'T', name: 'B' });
  const { go, speeds, begin, press, end } = ride();
  begin();
  store.setGoal(null, {
    name: '', rounds: 1,
    stages: [stage({}), stage({ by: 'hr', targetHr: 150, limit: 5.3, goal: { kind: 'duration', value: 600 } }), stage({})],
  });
  press();
  go(1);
  go(5, 59, 100);
  assert.equal(store.useStore().auto, true);
  go(5, 16, 100);
  assert.deepEqual(speeds(), [5, 5.3]);
  go(5.3, 40, 100);
  assert.deepEqual(speeds(), [5, 5.3], 'the limit of the stage');
  sounds.length = 0;
  go(5.3, 60);
  assert.deepEqual(sounds, ['stage'], 'one signal without a pulse');
  assert.equal(store.useStore().auto, true);
  go(5.3, 30, 190);
  assert.ok(speeds().at(-1)! < 5.3, 'steers again');
  store.changeSpeed(1);
  assert.equal(store.useStore().auto, false);
  store.dismissMessage();
  end();
  store.forget('band');
});

test('a stage that ends while the belt is being stopped changes nothing', () => {
  const { go, speeds, begin, press, end } = ride();
  const plan = { name: '', rounds: 1, stages: [stage({}), stage({ speed: 9 })] };
  const stops = {
    pause: () => { store.pause(); answer(HALT, OK); },
    stop: () => { store.stop(); answer(HALT, OK); },
    console: () => {},
  };
  for (const [name, halt] of Object.entries(stops)) {
    begin();
    store.setGoal(null, plan);
    press();
    go(1);
    go(5, 57);
    halt();
    for (const kmh of [4, 3, 2, 1, 0.8]) go(kmh);
    if (name !== 'console') store.skipStage();
    assert.deepEqual(speeds(), [5], name);
    go(0);
  }
  end();
});

test('stages wait for START in the app', () => {
  const { go, speeds, begin, press, end } = ride();
  const plan = { name: '', rounds: 1, stages: [stage({})] };
  begin();
  store.setGoal(null, plan);
  go(1, 5);
  assert.equal(store.useStore().workout!.plan, undefined);
  assert.match(message()!, /tylko po START/);
  store.dismissMessage();
  go(0, 3);
  assert.equal(store.useStore().plan, plan);
  press();
  go(1, 2);
  assert.equal(store.useStore().workout!.plan, plan);
  assert.deepEqual(speeds(), [5]);
  end();
});

test('the last values of a goal are kept', () => {
  store.changeGoal(movedGoal({ kind: 'duration', value: 900 }, 1));
  store.changeGoal(movedGoal({ kind: 'distance', value: 1000 }, -1));
  assert.deepEqual(JSON.parse(files.settings).goals, { duration: 960, distance: 900, kcal: 100 });
});

test('trainings can be added, changed and removed', () => {
  store.addPlan();
  store.addPlan();
  store.changePlan(1, { name: 'Interwały', rounds: 4 });
  store.removePlan(0);
  const [plan] = store.useStore().plans;
  assert.equal(plan.name, 'Interwały');
  let next: Stage = plan.stages[0];
  for (let i = 0; i < 100; i++) next = { ...next, ...store.movedStage(next, 'goal', -1) };
  assert.equal(next.goal.value, 10);
  for (let i = 0; i < 11; i++) next = { ...next, ...store.movedStage(next, 'goal', 1) };
  assert.equal(next.goal.value, 120);
  assert.equal(movedLength(movedLength(next.goal, 1), -1).value, 120);
  assert.deepEqual(store.movedStage(next, 'limit', -1), { limit: 5.5 });
  store.removePlan(0);
});

test('without a pause of its own the belt slows down to its minimum and the workout counts on', async () => {
  const fresh = async () => {
    store.forget('treadmill');
    store.choose('treadmill', { id: 'T', name: 'T' });
    await flush();
    belt(3);
    ble.writes.length = 0;
  };
  const state = store.useStore;
  await fresh();
  store.pause();
  answer(HALT, OK);
  belt(2);
  mock.timers.tick(2000);
  assert.deepEqual(ble.writes, ['8 2'], 'slows down, so the pause works');

  await fresh();
  store.pause();
  answer(HALT, OK);
  belt(3);
  mock.timers.tick(2000);
  assert.deepEqual(ble.writes, ['8 2', '2 80 0'], 'confirmed and ignored');
  answer(SPEED, OK);
  belt(2);
  assert.equal(state().pending, 'pause');
  const { distance, startedAt } = state().workout!;
  belt(0.8);
  assert.deepEqual([state().pending, state().paused, state().slowPause, message()], [null, true, true, null]);
  const now = Date.now();
  const clock = mock.method(Date, 'now', () => now + 3000);
  belt(0.8);
  assert.ok(state().workout!.distance > distance, 'like on the treadmill');
  clock.mock.restore();

  ble.writes.length = 0;
  store.start();
  mock.timers.tick(300);
  assert.deepEqual(ble.writes, ['2 44 1'], 'back to the speed from before, without a start');
  assert.deepEqual([state().paused, state().slowPause], [false, false]);
  answer(SPEED, OK);
  belt(3);
  assert.equal(state().workout!.startedAt, startedAt);

  const rest = () => {
    ble.writes.length = 0;
    store.pause();
    assert.deepEqual(ble.writes, ['2 80 0'], 'remembered');
    answer(SPEED, OK);
    belt(0.8);
    assert.equal(state().slowPause, true);
  };
  rest();
  belt(1.5);
  assert.equal(state().paused, false, 'sped up on the console');
  rest();
  store.setSpeed(4);
  assert.equal(state().paused, false, 'sped up with a tile');
  mock.timers.tick(300);
  answer(SPEED, OK);
  belt(4);
  store.pause();
  answer(SPEED, FAILED);
  assert.equal(state().paused, false, 'refused');
  store.dismissMessage();
  rest();
  store.stop();
  assert.equal(ble.writes.at(-1), '8 1');
  answer(HALT, OK);
  belt(0);
  assert.deepEqual([state().workout, state().paused, state().slowPause], [null, false, false]);

  await fresh();
  store.pause();
  answer(HALT, 3);
  assert.deepEqual(ble.writes, ['8 2', '2 80 0'], 'refused as unknown');
  assert.equal(message(), null);
});

test('a slow pause: time and distance as on the treadmill, the stage waits', () => {
  const { go, speeds, begin, press, end } = ride();
  const state = store.useStore;
  const now = () => progress(state().workout!, state().speed)!;
  begin();
  store.setGoal(null, { name: '', rounds: 1, stages: [stage({}), stage({ speed: 4 })] });
  press();
  go(5, 30);
  store.pause();
  answer(HALT, 2);
  answer(SPEED, OK);
  go(5);
  const { left } = now();
  const { duration, distance } = state().workout!;
  go(0.8, 100);
  assert.equal(state().workout!.duration, duration + 100);
  assert.ok(Math.abs(state().workout!.distance - distance - 22) < 2);
  assert.notEqual(state().clockStart, null);
  assert.equal(now().index, 0);
  assert.equal(now().left, left);

  ble.writes.length = 0;
  press();
  go(0.8);
  go(5, 19);
  assert.deepEqual([now().index, now().left], [0, left - 20]);
  go(5, left - 20);
  assert.equal(now().index, 1);
  go(4, 10);
  assert.deepEqual(speeds(), [5, 4]);
  const [first, second] = stageResults(state().workout!);
  assert.deepEqual([first.duration, second.duration], [60, 10]);
  assert.ok(Math.abs(first.distance - 83) < 3, String(first.distance));
  end();
});

const FITSHOW = [
  { service: 'fff0', characteristic: 'fff1', properties: { Notify: 'Notify' } },
  { service: 'fff0', characteristic: 'fff2', properties: { WriteWithoutResponse: 'WriteWithoutResponse' } },
];
const STATE = '2 81 81 3';
const packet = (...command: number[]) => [2, ...command, command.reduce((sum, byte) => sum ^ byte, 0), 3];
const fitshow = (...command: number[]) => receive('fff1', packet(...command));
/** As recorded on the THUNDER: kilometres per hour, seconds, 1400 m, 100 kcal, steps, heart rate. */
const running = (speed: number, seconds: number, incline = 0) =>
  fitshow(81, 3, speed * 10, incline, seconds & 255, seconds >> 8, 120, 5, 232, 3, 214, 6, 99, 0);

async function connectFitshow(characteristics: object[] = FITSHOW) {
  store.forget('treadmill');
  ble.characteristics = characteristics;
  ble.writes.length = 0;
  store.choose('treadmill', { id: 'T', name: 'T' });
  await flush();
}

test('a treadmill without FTMS works over FitShow', async () => {
  await connectFitshow();
  assert.deepEqual(ble.writes, ['2 80 2 82 3']);
  assert.equal(store.useStore().links.treadmill, 'connecting');
  fitshow(80, 2, 160, 10, 0);
  fitshow(81, 0);
  mock.timers.tick(500);
  await flush();
  assert.equal(store.useStore().links.treadmill, 'on');
  assert.deepEqual(store.useStore().range, { min: 1, max: 16, step: 0.1 });

  ble.writes.length = 0;
  store.start();
  assert.deepEqual(ble.writes, ['2 83 1 0 0 0 0 0 0 0 0 82 3']);
  fitshow(83, 1, 3);
  assert.equal(store.useStore().starting, true);
  fitshow(81, 2, 3);
  assert.equal(store.useStore().speed, 0);
  running(4, 957, 3);
  const { speed, workout } = store.useStore();
  assert.deepEqual([speed, workout!.duration, workout!.distance, Math.round(workout!.kcal)], [4, 957, 1400, 100]);

  ble.writes.length = 0;
  store.setSpeed(5.5);
  mock.timers.tick(300);
  assert.deepEqual(ble.writes, ['2 83 2 55 3 101 3']); // with the incline from the treadmill
  fitshow(83, 2, 55, 3);
  running(5.5, 958, 3);
  assert.equal(store.useStore().wanted, null);
  mock.timers.tick(500);
  assert.equal(ble.writes.at(-1), STATE);

  store.stop();
  assert.equal(ble.writes.at(-1), '2 83 3 80 3');
  fitshow(83, 3);
  fitshow(81, 4, 20, 0, 0, 0, 120, 5, 232, 3, 214, 6, 99, 0);
  assert.equal(store.useStore().speed, 2);
  fitshow(81, 0);
  assert.equal(store.useStore().workout, null);
  assert.equal(Math.round(store.useStore().finished!.distance), 1400);
  store.start();
  assert.equal(store.useStore().finished, null);
  fitshow(83, 1, 3);
  mock.timers.tick(3000);
  assert.equal(message(), null);
});

test('a pause over FitShow slows the belt down, an unanswered stop warns', async () => {
  await connectFitshow();
  fitshow(80, 2, 140, 8, 0);
  running(4, 10);
  mock.timers.tick(500);
  await flush();
  ble.writes.length = 0;
  store.pause();
  assert.deepEqual(ble.writes, ['2 83 2 8 0 89 3']);
  fitshow(83, 2, 8, 0);
  running(0.8, 11);
  assert.equal(store.useStore().slowPause, true);
  store.start();
  mock.timers.tick(300);
  assert.equal(ble.writes.includes('2 83 2 40 0 121 3'), true);
  store.stop();
  mock.timers.tick(3000);
  assert.match(message()!, UNCONFIRMED);
});

test('a device with the same service and another protocol is refused', async () => {
  await connectFitshow();
  for (let i = 0; i < 8; i++) {
    receive('fff1', [0xf0, 0xb0, 1, 1, 0xa2]);
    receive('fff1', [2, 81, 0, 80, 3]); // wrong checksum
    mock.timers.tick(500);
    await flush();
  }
  assert.equal(store.useStore().devices.treadmill, undefined);
  assert.match(message()!, /ani FitShow/);
  ble.writes.length = 0;
  mock.timers.tick(5000);
  assert.deepEqual(ble.writes, []);
});

test('a treadmill with both protocols starts with FTMS and can be switched', async () => {
  await connectFitshow([...FTMS, ...FITSHOW]);
  assert.deepEqual(ble.writes, ['0']);
  assert.equal(store.useStore().devices.treadmill!.fitshow, false);
  receive('2acd', [0, 0, 0, 0]);

  store.toggleFitshow();
  await flush();
  fitshow(80, 2, 140, 8, 0);
  fitshow(81, 0);
  mock.timers.tick(500);
  await flush();
  assert.equal(store.useStore().links.treadmill, 'on');
  assert.equal(ble.writes.at(-1), '2 80 2 82 3');
  receive('2acd', [0, 0, 0x2c, 0x01]);
  assert.equal(store.useStore().speed, 0);

  store.toggleFitshow();
  await flush();
  assert.equal(ble.writes.at(-1), '0');
  mock.timers.tick(1000);
  assert.equal(ble.writes.at(-1), '0');
});

test('an own sound is played at the goal, and a cancelled choice keeps it', async () => {
  const saved = () => JSON.parse(files.settings).goalSound;
  files.picked = { file: 'goal-1.mp3', name: 'Gong.mp3' };
  await store.chooseGoalSound();
  files.picked = null;
  await store.chooseGoalSound();
  assert.equal(saved().file, 'goal-1.mp3');
  files.picked = { file: 'goal-2.mp3', name: 'Hymn.mp3' };
  await store.chooseGoalSound();
  assert.deepEqual(files.removed, ['goal-1.mp3'], 'the replaced copy goes away');
  sounds.length = 0;
  store.testGoalSound();
  store.resetGoalSound();
  store.testGoalSound();
  assert.deepEqual(sounds, ['Hymn.mp3', 'goal']);
  assert.equal(saved(), undefined);
});

test('training with music: songs follow the stages, wait out a pause and end with it', async () => {
  const at = (elapsed: number, kmh = 3) =>
    receive('2acd', [0, 4, (kmh * 100) & 0xff, (kmh * 100) >> 8, elapsed & 0xff, elapsed >> 8]);
  const song = (file: string, ...bpms: number[]) =>
    ({ file, name: file, seconds: bpms.length * 60, sections: bpms.map((bpm, i) => ({ from: i * 60, seconds: 60, bpm })) });
  files.songs = [song('a.mp3', 100, 120), song('b.mp3', 110), song('c.mp3', 120)];
  await store.addSongs(() => {});
  store.stop();
  answer(HALT, OK);
  at(0, 0);
  store.setGoal(null, store.planFromMusic());
  store.start();
  answer(7, OK);
  sounds.length = 0;
  at(1);
  assert.match(files.music, /^a\.mp3 [01]$/);
  at(57);
  assert.deepEqual(sounds, [], 'no signal over the music');
  at(61);
  at(62);
  assert.equal(store.useStore().workout!.marks.length, 2);
  assert.match(files.music, /^a\.mp3 6[01]$/);
  store.pause();
  assert.equal(files.music, 'pause');
  answer(HALT, OK);
  at(62, 0);
  store.start();
  answer(7, OK);
  at(64);
  assert.match(files.music, /^a\.mp3 6\d$/);
  store.skipStage();
  at(65);
  assert.match(files.music, /^b\.mp3 [01]$/);
  // A video that loads or shows an ad: the stage waits for it, the workout does not.
  const left = () => progress(store.useStore().workout!, 3)!.left;
  const [before, { duration }] = [left(), store.useStore().workout!];
  files.behind = true;
  at(66);
  at(67);
  assert.equal(left(), before);
  assert.equal(store.useStore().workout!.duration, duration + 2);
  assert.equal(store.useStore().waiting, true);
  files.behind = false;
  at(68);
  assert.equal(left(), before - 1);
  assert.equal(store.useStore().waiting, false);
  store.setSongs(store.useStore().songs.slice(1));
  assert.equal(files.removed.at(-1), 'a.mp3');
  store.stop();
  answer(HALT, OK);
  at(68, 0);
  assert.equal(files.music, 'stop');
});
