import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test, { beforeEach, mock } from 'node:test';

// store.ts runs here against a fake treadmill, with the native modules replaced.
type Handler = (event: unknown) => void;
const ble = { on: {} as Record<string, Handler>, writes: [] as string[], failWrite: false };
type Shown = { start: number; stopped: number | null; speed: string; distance: string; heart: string } | null;
const lockScreen: Shown[] = [];
const sounds: string[] = [];
Object.assign(globalThis, { ble, lockScreen, sounds });

const STUBS: Record<string, string> = {
  './alert': "export const playGoalSound = async () => { sounds.push('goal'); };",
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
      writeSync() {}
    }`,
  'react-native-ble-manager': `
    export const BleState = { Unknown: 'unknown', On: 'on' };
    const methods = {
      read: async () => [],
      retrieveServices: async () => ({ characteristics: [{ characteristic: '2acd' }] }),
      write: async (id, service, characteristic, bytes) => {
        ble.writes.push(bytes.join(' '));
        if (ble.failWrite) throw new Error('write failed');
      },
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

const flush = () => new Promise((resolve) => setImmediate(resolve));
const receive = (characteristic: string, value: number[]) =>
  ble.on.onDidUpdateValueForCharacteristic({ peripheral: 'T', characteristic, value });
const answer = (command: number, result: number) => receive('2ad9', [0x80, command, result]);
const message = () => store.useStore().message;

const [CONTROL, SPEED, HALT] = [0, 2, 8];
const [OK, FAILED, NO_CONTROL] = [1, 4, 5];
const UNCONFIRMED = /nie potwierdziła zatrzymania/;

mock.timers.enable({ apis: ['setTimeout'] });

beforeEach(async () => {
  ble.failWrite = false;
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
  assert.equal(speeds(), 1, 'paused');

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

test('trainings can be added, changed and removed', () => {
  store.addTraining('distance');
  store.addTraining('kcal');
  store.changeTraining(0, 1);
  for (let i = 0; i < 30; i++) store.changeTraining(1, -1);
  assert.deepEqual(store.useStore().trainings, [{ kind: 'distance', value: 3100 }, { kind: 'kcal', value: 10 }]);
  store.removeTraining(0);
  assert.deepEqual(store.useStore().trainings, [{ kind: 'kcal', value: 10 }]);
});
