// Bluetooth FTMS (Fitness Machine Service) and Heart Rate Service: packets as byte arrays.

export const FTMS = '1826';
export const TREADMILL_DATA = '2acd';
export const SPEED_RANGE = '2ad4';
export const CONTROL_POINT = '2ad9';
export const HEART_RATE = '180d';
export const HEART_RATE_MEASUREMENT = '2a37';

/** Android reports values under the full form, 00002acd-0000-1000-8000-00805f9b34fb. */
export const shortUuid = (uuid: string) =>
  uuid.toLowerCase().replace(/^0000(.{4})-0000-1000-8000-00805f9b34fb$/, '$1');

export const REQUEST_CONTROL = [0x00];
export const START = [0x07];
export const STOP = [0x08, 0x01];
export const PAUSE = [0x08, 0x02];

export function setSpeed(kmh: number) {
  const raw = Math.round(kmh * 100);
  return [0x02, raw & 0xff, raw >> 8];
}

export type TreadmillData = {
  speed?: number; // km/h
  distance?: number; // m
  kcal?: number;
  elapsed?: number; // s
};

const uint16 = (b: number[], at: number) => b[at] | (b[at + 1] << 8);

export function parseTreadmillData(b: number[]): TreadmillData {
  const data: TreadmillData = {};
  if (b.length < 2) return data;
  // Bit 0 is inverted: 0 means the speed is present.
  const flags = uint16(b, 0) ^ 1;
  // Field sizes in flag order; 0 marks the two pace fields.
  const sizes = [2, 2, 3, 4, 4, 0, 0, 5, 1, 1, 2, 2, 4];
  const present = sizes.map((size, bit) => ({ size, bit })).filter(({ bit }) => flags & (1 << bit));
  // Pace is uint8 in FTMS 1.0 and uint16 in later revisions, so take the size from the packet length.
  const paces = present.filter((f) => f.size === 0).length;
  const paceSize = paces && (b.length - 2 - present.reduce((sum, f) => sum + f.size, 0)) / paces;

  let at = 2;
  for (const { size, bit } of present) {
    const length = size || paceSize;
    if (at + length > b.length || (!size && length !== 1 && length !== 2)) break;
    if (bit === 0) data.speed = uint16(b, at) / 100;
    if (bit === 2) data.distance = uint16(b, at) | (b[at + 2] << 16);
    if (bit === 7 && uint16(b, at) !== 0xffff) data.kcal = uint16(b, at);
    if (bit === 10) data.elapsed = uint16(b, at);
    at += length;
  }
  return data;
}

/** Beats per minute, or null when the band has no skin contact or no reading. */
export function parseHeartRate(b: number[]): number | null {
  if (b.length < 2) return null;
  const noContact = (b[0] & 0b110) === 0b100;
  const bpm = b[0] & 1 && b.length >= 3 ? uint16(b, 1) : b[1];
  return noContact || bpm === 0 ? null : bpm;
}

export type SpeedRange = { min: number; max: number; step: number };

// RACE-BLUE data sheet: 0.8-14 km/h.
export const DEFAULT_RANGE: SpeedRange = { min: 0.8, max: 14, step: 0.1 };

export function parseSpeedRange(b: number[]): SpeedRange {
  if (b.length < 6) return DEFAULT_RANGE;
  const [min, max, step] = [0, 2, 4].map((at) => uint16(b, at) / 100);
  return min > 0 && max > min && step > 0 && step <= 1 ? { min, max, step } : DEFAULT_RANGE;
}
