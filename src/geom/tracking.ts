/** Polar tracking and grid snap maths (UCS 2D, angles in degrees). */
type P2 = [number, number];

export interface PolarHit { p: P2; angle: number; dist: number }

/**
 * Polar tracking: the point on the nearest allowed ray from `base` (multiples of `inc` and the
 * `extra` angles, all measured from `ref`), if the cursor is within `tol` of it.
 */
export function polarTrack(base: P2, cur: P2, inc: number, extra: number[], ref: number, tol: number): PolarHit | null {
  const dx = cur[0] - base[0], dy = cur[1] - base[1];
  const len = Math.hypot(dx, dy);
  if (len < tol) return null;
  const ang = (Math.atan2(dy, dx) * 180) / Math.PI;
  const cands = [...extra];
  if (inc > 0) cands.push(Math.round((ang - ref) / inc) * inc);
  let best: PolarHit | null = null;
  let bestOff = tol;
  for (const c of cands) {
    const a = c + ref, r = (a * Math.PI) / 180;
    const ux = Math.cos(r), uy = Math.sin(r);
    const along = dx * ux + dy * uy;
    const off = Math.abs(dx * uy - dy * ux);
    if (along <= 0 || off > bestOff) continue;
    bestOff = off;
    best = { p: [base[0] + ux * along, base[1] + uy * along], angle: ((a % 360) + 360) % 360, dist: along };
  }
  return best;
}

/** Grid snap: the nearest point of the snap grid (spacing sx, sy from the origin). */
export function gridRound(p: P2, sx: number, sy: number): P2 {
  return [sx > 0 ? Math.round(p[0] / sx) * sx : p[0], sy > 0 ? Math.round(p[1] / sy) * sy : p[1]];
}
