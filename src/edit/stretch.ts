import type { DxfRecord, Vec3 } from '../dxf/record';
import type { DxfDocument } from '../model/database';
import { applyGrip, gripsFor } from './grips';
import { canTransform, similarity, transformEntity } from './transform';

const DEG = Math.PI / 180;

/** Entities that STRETCH never reshapes: they move when their base point is in the window. */
const MOVE_ONLY = new Set(['CIRCLE', 'ELLIPSE', 'TEXT', 'MTEXT', 'ATTDEF', 'INSERT', 'POINT', 'IMAGE', 'WIPEOUT', 'ACAD_TABLE']);

export type StretchResult = 'moved' | 'stretched' | 'none';

/**
 * AutoCAD STRETCH for one entity (WCS offset dx, dy). Points inside the crossing window move;
 * an entity whose defining points are all inside moves as a whole, like MOVE. Circles, text and
 * blocks only move, when their centre / insertion point is inside.
 */
export function stretchEntity(r: DxfRecord, inside: (p: Vec3) => boolean, dx: number, dy: number, doc: DxfDocument): StretchResult {
  const grips = gripsFor(r);
  if (!grips.length) return 'none';
  const move = () => {
    if (!canTransform(r)) return 'none' as const;
    transformEntity(r, similarity({ dx, dy }), doc);
    return 'moved' as const;
  };
  const isIn = (g: { x: number; y: number; z: number }) => inside([g.x, g.y, g.z]);
  if (MOVE_ONLY.has(r.type)) {
    const base = grips.find((g) => g.move) ?? grips[0];
    return isIn(base) ? move() : 'none';
  }
  // defining points: endpoints / vertices / definition points, not midpoints, quadrants or the label
  const defining = grips.filter((g) => !g.move && g.id !== 'q' && g.id !== 'd11');
  const hit = defining.filter(isIn);
  if (r.type === 'DIMENSION') {
    // the value moves when it is inside the window; on its own it takes the dimension line along
    const text = grips.find((g) => g.id === 'd11');
    const textIn = !!text && isIn(text);
    if (!hit.length && !textIn) return 'none';
    if (hit.length === defining.length) return move();
    for (const g of hit) applyGrip(r, g, g.x + dx, g.y + dy);
    if (text && textIn) applyGrip(r, { ...text, withLine: !hit.some((g) => g.id === 'd10') }, text.x + dx, text.y + dy);
    return 'stretched';
  }
  if (!hit.length) return 'none';
  if (hit.length === defining.length) return move();
  if (r.type === 'ARC') return stretchArc(r, inside, dx, dy);
  for (const g of hit) applyGrip(r, g, g.x + dx, g.y + dy);
  return 'stretched';
}

/** One end of an arc moved: keep the other end and the included angle (the arc's shape). */
function stretchArc(r: DxfRecord, inside: (p: Vec3) => boolean, dx: number, dy: number): StretchResult {
  const c = r.point(10), rad = r.num(40, 0);
  const a0 = r.num(50, 0) * DEG;
  let a1 = r.num(51, 0) * DEG;
  if (a1 <= a0) a1 += Math.PI * 2;
  const sweep = a1 - a0;
  const p0: Vec3 = [c[0] + rad * Math.cos(a0), c[1] + rad * Math.sin(a0), c[2]];
  const p1: Vec3 = [c[0] + rad * Math.cos(a1), c[1] + rad * Math.sin(a1), c[2]];
  if (inside(p0)) [p0[0], p0[1]] = [p0[0] + dx, p0[1] + dy];
  else [p1[0], p1[1]] = [p1[0] + dx, p1[1] + dy];
  const chord = Math.hypot(p1[0] - p0[0], p1[1] - p0[1]);
  if (chord < 1e-12 || sweep >= Math.PI * 2 - 1e-9) return 'none';
  // centre on the chord's perpendicular bisector, to the left of p0 -> p1 (counter-clockwise arc)
  const nr = chord / (2 * Math.sin(sweep / 2));
  const hgt = nr * Math.cos(sweep / 2);
  const ux = (p1[0] - p0[0]) / chord, uy = (p1[1] - p0[1]) / chord;
  const cx = (p0[0] + p1[0]) / 2 - uy * hgt, cy = (p0[1] + p1[1]) / 2 + ux * hgt;
  const ang = (p: Vec3) => ((Math.atan2(p[1] - cy, p[0] - cx) / DEG) % 360 + 360) % 360;
  r.setPoint(10, [cx, cy, c[2]]);
  r.set(40, Math.abs(nr));
  r.set(50, ang(p0));
  r.set(51, ang(p1));
  return 'stretched';
}
