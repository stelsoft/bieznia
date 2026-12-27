import * as Sentry from '@sentry/react-native';
import BleManager, { type PeripheralInfo } from 'react-native-ble-manager';
import { FTMS } from './ftms';

// Temporary: logs what the treadmill says about its start over the FitShow protocol and in the FTMS states.
const FITSHOW = 'fff0';
const SOURCES = [[FITSHOW, 'fff1'], [FITSHOW, 'fff2'], [FTMS, '2ad3'], [FTMS, '2ada']];
/** Only asks for the state: header, command, checksum, footer. */
const STATUS_QUERY = [0x02, 0x51, 0x51, 0x03];
const SECONDS = 120;

const last: Record<string, string> = {};
let timer: ReturnType<typeof setTimeout>;

export const probed = (characteristic: string) => SOURCES.some(([, c]) => c === characteristic);

export async function probe(id: string, { characteristics = [] }: PeripheralInfo) {
  clearTimeout(timer);
  const query = characteristics.find((c) => c.service === FITSHOW && (c.properties.Write || c.properties.WriteWithoutResponse));
  if (!query) return;
  for (const [service, characteristic] of SOURCES) {
    if (characteristics.some((c) => c.characteristic === characteristic && c.properties.Notify)) {
      await BleManager.startNotification(id, service, characteristic).catch(() => {});
    }
  }
  const write = query.properties.WriteWithoutResponse ? BleManager.writeWithoutResponse : BleManager.write;
  const ask = (left: number) => {
    timer = setTimeout(() => {
      write.call(BleManager, id, FITSHOW, query.characteristic, STATUS_QUERY).then(
        () => left > 1 && ask(left - 1),
        (e) => Sentry.logger.info('fitshow: query failed', { cause: String(e) }),
      );
    }, 1000);
  };
  ask(SECONDS);
}

export function logProbed(characteristic: string, value: number[]) {
  // Byte 13 of the FitShow state is the heart rate, which must not leave the phone. The checksum after it would give it away.
  const bytes = (characteristic.startsWith('fff') ? value.slice(0, 13) : value).join(' ');
  if (last[characteristic] === bytes) return;
  last[characteristic] = bytes;
  Sentry.logger.info('fitshow: state', { characteristic, bytes, length: value.length });
}
