import * as Sentry from '@sentry/react-native';
import BleManager, { type PeripheralInfo } from 'react-native-ble-manager';

// Temporary: tries the pause of the FitShow protocol and logs what the treadmill makes of it.
const SERVICE = 'fff0';
const CHANNELS = ['fff1', 'fff2'];
const STATE = [0x51];
const LIMITS = [0x50, 0x03];
const PAUSE = [0x53, 0x0a];
/** For treadmills that do not report the pause above. */
const OLD_PAUSE = [0x53, 0x06];

let write: ((command: number[]) => Promise<void>) | null = null;
/** From the reply to LIMITS. */
let hasPause: boolean | null = null;
let timer: ReturnType<typeof setTimeout>;
let last = '';

export const isFitshow = (characteristic: string) => CHANNELS.includes(characteristic);

/** Header, command, checksum, footer. */
const packet = (command: number[]) => [0x02, ...command, command.reduce((sum, byte) => sum ^ byte, 0), 0x03];

/** The same question once a second. */
function ask(command: number[], times: number, enough = () => false) {
  clearTimeout(timer);
  if (!times || !write || enough()) return;
  write(command).catch(() => {});
  timer = setTimeout(() => ask(command, times - 1, enough), 1000);
}

export async function openFitshow(id: string, { characteristics = [] }: PeripheralInfo) {
  write = null;
  hasPause = null;
  const channels = characteristics.filter((c) => c.service === SERVICE && isFitshow(c.characteristic));
  const out = channels.find((c) => c.properties.Write || c.properties.WriteWithoutResponse);
  if (!out) return;
  for (const c of channels) {
    if (c.properties.Notify) await BleManager.startNotification(id, SERVICE, c.characteristic).catch(() => {});
  }
  write = (command) => (out.properties.WriteWithoutResponse
    ? BleManager.writeWithoutResponse(id, SERVICE, out.characteristic, packet(command))
    : BleManager.write(id, SERVICE, out.characteristic, packet(command)));
  ask(LIMITS, 3, () => hasPause !== null);
}

export const canTryPause = () => write !== null;

export function tryPause() {
  const command = hasPause ? PAUSE : OLD_PAUSE;
  Sentry.logger.info('fitshow: pause', { bytes: command.join(' ') });
  const sent = write!(command);
  clearTimeout(timer);
  timer = setTimeout(watch, 300);
  return sent;
}

/** Logs the state for a while. */
export const watch = () => ask(STATE, 20);

export function onFitshow(value: number[]) {
  if (value[1] === LIMITS[0] && value[2] === LIMITS[1]) hasPause = value.length > 7 && (value[5] & 2) !== 0;
  // Byte 13 of the state is the heart rate, which must not leave the phone. The checksum after it would give it away.
  const bytes = value.slice(0, 13).join(' ');
  if (bytes === last) return;
  last = bytes;
  Sentry.logger.info('fitshow: state', { bytes, length: value.length });
}
