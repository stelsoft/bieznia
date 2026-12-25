import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test, { beforeEach, mock } from 'node:test';

// store.ts runs here against a fake treadmill, with the native modules replaced.
type Handler = (event: unknown) => void;
const ble = { on: {} as Record<string, Handler>, writes: [] as string[], failWrite: false };
Object.assign(globalThis, { ble });

const STUBS: Record<string, string> = {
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
