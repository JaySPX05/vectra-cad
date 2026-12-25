import { group, type Group } from '../dxf/groups';
import type { DxfRecord, Vec3 } from '../dxf/record';

/**
 * Extra dimension data Vectra CAD keeps in its own XDATA (other programs show the dimension's
 * block as drawn and ignore the data):
 * - VECTRA_JOG: a jogged radius (DIMJOGGED): 1011 override centre, 1011 jog point.
 * - VECTRA_BREAK: dimension breaks (DIMBREAK): 1070 mode (1 auto, 2 objects, 3 manual), then
 *   1005 handles of the breaking objects, or 1011 pairs of manual break points.
 * 1011 points are world positions, so they move with the dimension.
 */
export const JOG_APP = 'VECTRA_JOG';
export const BREAK_APP = 'VECTRA_BREAK';

function block(r: DxfRecord, app: string): [number, number] | null {
  const gs = r.groups;
  const i = gs.findIndex((g) => g.code === 1001 && g.value.trim().toUpperCase() === app);
  if (i < 0) return null;
  let j = i + 1;
  while (j < gs.length && gs[j].code !== 1001) j++;
  return [i, j];
}
const points = (gs: Group[], from: number, to: number): Vec3[] => {
  const out: Vec3[] = [];
  for (let k = from; k < to; k++) if (gs[k].code === 1011) out.push([Number(gs[k].value), Number(gs[k + 1]?.value ?? 0), Number(gs[k + 2]?.value ?? 0)]);
  return out;
};
function replace(r: DxfRecord, app: string, body: Group[] | null) {
  const b = block(r, app);
  if (b) r.groups.splice(b[0], b[1] - b[0]);
  if (body) r.groups.push(group(1001, app), ...body);
}
const pt = (p: Vec3): Group[] => [group(1011, p[0]), group(1021, p[1]), group(1031, p[2])];

export function readJog(r: DxfRecord): { center: Vec3; jog: Vec3 } | null {
  const b = block(r, JOG_APP);
  if (!b) return null;
  const p = points(r.groups, b[0], b[1]);
  return p.length >= 2 ? { center: p[0], jog: p[1] } : null;
}
export function writeJog(r: DxfRecord, jog: { center: Vec3; jog: Vec3 } | null) {
  replace(r, JOG_APP, jog ? [...pt(jog.center), ...pt(jog.jog)] : null);
}

export type Breaks = { mode: 'auto' } | { mode: 'objects'; handles: string[] } | { mode: 'manual'; pairs: [Vec3, Vec3][] };
export function readBreaks(r: DxfRecord): Breaks | null {
  const b = block(r, BREAK_APP);
  if (!b) return null;
  const gs = r.groups;
  const mode = Number(gs.slice(b[0], b[1]).find((g) => g.code === 1070)?.value ?? 1);
  if (mode === 2) return { mode: 'objects', handles: gs.slice(b[0], b[1]).filter((g) => g.code === 1005).map((g) => g.value.trim()) };
  if (mode === 3) {
    const p = points(gs, b[0], b[1]);
    const pairs: [Vec3, Vec3][] = [];
    for (let i = 0; i + 1 < p.length; i += 2) pairs.push([p[i], p[i + 1]]);
    return { mode: 'manual', pairs };
  }
  return { mode: 'auto' };
}
export function writeBreaks(r: DxfRecord, br: Breaks | null) {
  if (!br) return replace(r, BREAK_APP, null);
  if (br.mode === 'auto') return replace(r, BREAK_APP, [group(1070, 1)]);
  if (br.mode === 'objects') return replace(r, BREAK_APP, [group(1070, 2), ...br.handles.map((h) => group(1005, h))]);
  replace(r, BREAK_APP, [group(1070, 3), ...br.pairs.flatMap(([a, b]) => [...pt(a), ...pt(b)])]);
}
