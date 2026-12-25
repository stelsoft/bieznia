/**
 * Whether the phone stands upside down, from gravity measured along its width and its height, in g.
 * `down` is 1 for a phone that stands on its top edge.
 */
export function isUpsideDown(was: boolean, across: number, down: number) {
  // Lying almost flat, or leaning half way to its side: keep what was before.
  if (Math.hypot(across, down) < 0.25) return was;
  if (down > 1.2 * Math.abs(across)) return true;
  if (down < 0.8 * Math.abs(across)) return false;
  return was;
}
