// FitShow, the protocol of many treadmills without FTMS. A packet: 2, command, checksum, 3.
// The units were measured on a THUNDER treadmill.
// shortcut: a treadmill set to miles is not recognised, read byte 5 of the limits once one of them shows its value.
import { START, STOP, type SpeedRange, type TreadmillData } from './ftms';

export const FITSHOW = 'fff0';
/** The treadmill sends nothing by itself, each state is an answer to this. */
export const STATE = [0x51];
export const LIMITS = [0x50, 0x02];
const CONTROL = 0x53;
const [RUNNING, STOPPING] = [3, 4];
/** Commands of FTMS by their number here. */
const COMMANDS = [undefined, START[0], 0x02, STOP[0]];

const checksum = (bytes: number[]) => bytes.reduce((sum, byte) => sum ^ byte, 0);

export const packet = (command: number[]) => [2, ...command, checksum(command), 3];

/** START, STOP or a speed. The speed goes together with the incline, so the current one has to be repeated. */
export function fromFtms([command, low, high]: number[], incline: number) {
  if (command === START[0]) return [CONTROL, 1, 0, 0, 0, 0, 0, 0, 0, 0];
  if (command === STOP[0]) return [CONTROL, 3];
  return [CONTROL, 2, Math.round((low | (high << 8)) / 10), incline];
}

export type Reply = {
  data?: TreadmillData;
  incline?: number;
  /** The same as from the control point of FTMS. */
  response?: number[];
  range?: Omit<SpeedRange, 'step'>;
};

/** Null for anything but FitShow: other devices use the same service for protocols of their own. */
export function parse(b: number[]): Reply | null {
  if (b.length < 5 || b[0] !== 2 || b.at(-1) !== 3 || checksum(b.slice(1, -2)) !== b.at(-2)) return null;
  const uint16 = (at: number) => b[at] | (b[at + 1] << 8);
  const [, kind, detail] = b;
  if (kind === STATE[0]) {
    if (b.length >= 16) {
      return {
        data: { speed: b[3] / 10, elapsed: uint16(5), distance: uint16(7), kcal: uint16(9) / 10 }, incline: b[4],
      };
    }
    // Standing, counting down or stopped by the safety key.
    return detail === RUNNING || detail === STOPPING ? {} : { data: { speed: 0, elapsed: 0, distance: 0, kcal: 0 } };
  }
  if (kind === CONTROL) return COMMANDS[detail] === undefined ? {} : { response: [0x80, COMMANDS[detail], 1] };
  if (kind === LIMITS[0] && detail === LIMITS[1] && b.length >= 7) {
    const [max, min] = [b[3] / 10, b[4] / 10];
    return min > 0 && max > min ? { range: { min, max } } : {};
  }
  return {};
}
