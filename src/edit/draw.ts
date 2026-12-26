import { group, type Group } from '../dxf/groups';
import { DxfRecord } from '../dxf/record';
import type { DxfBlock, DxfDocument } from '../model/database';
import type { Tx } from './history';
import { make, type NewProps } from './create';
import { isMetric } from '../dims/style';
import { ensureAppId } from '../dims/create';
import type { P2, PVert } from './curves';

const pt = (code: number, p: P2 | [number, number, number], z = 0): Group[] => [group(code, p[0]), group(code + 10, p[1]), group(code + 20, p[2] ?? z)];
const R2000 = (doc: DxfDocument) => doc.version >= 'AC1015';

// ---- POINT --------------------------------------------------------------------------------------
export function newPoint(doc: DxfDocument, p: P2, props: NewProps): DxfRecord {
  return make(doc, 'POINT', 'AcDbPoint', pt(10, p), props);
}

// ---- SPLINE (fit points -> interpolating cubic B-spline) -------------------------------------------
/**
 * SPLINE through fit points: a clamped B-spline (degree 3, or less for few points) that passes through
 * every point (chord-length parameters, averaged knots). Control points and knots are written, so every
 * program draws it; the fit points are stored too.
 */
export function newSpline(doc: DxfDocument, fit: P2[], props: NewProps): DxfRecord {
  const n = fit.length - 1;
  const p = Math.min(3, n);
  // chord-length parameters
  const d = fit.slice(1).map((q, i) => Math.hypot(q[0] - fit[i][0], q[1] - fit[i][1]));
  const total = d.reduce((s, v) => s + v, 0) || 1;
  const u = [0];
  for (const v of d) u.push(u[u.length - 1] + v / total);
  u[n] = 1;
  const knots = [...Array(p + 1).fill(0)];
  for (let j = 1; j <= n - p; j++) knots.push(u.slice(j, j + p).reduce((s, v) => s + v, 0) / p);
  knots.push(...Array(p + 1).fill(1));
  // solve N * P = fit
  const N = u.map((t) => Array.from({ length: n + 1 }, (_, i) => basis(i, p, t, knots, n)));
  const ctrl = solve(N, fit);
  const body: Group[] = [group(70, 8), group(71, p), group(72, knots.length), group(73, ctrl.length), group(74, fit.length),
    group(42, 1e-10), group(43, 1e-10), group(44, 1e-10)];
  for (const k of knots) body.push(group(40, k));
  for (const c of ctrl) body.push(...pt(10, c));
  for (const f of fit) body.push(...pt(11, f));
  return make(doc, 'SPLINE', 'AcDbSpline', [...pt(210, [0, 0, 1] as unknown as P2), ...body], props);
}

function basis(i: number, p: number, t: number, U: number[], n: number): number {
  if (p === 0) {
    if (t === 1) return i === n ? 1 : 0; // clamped end
    return U[i] <= t && t < U[i + 1] ? 1 : 0;
  }
  const a = U[i + p] - U[i] ? ((t - U[i]) / (U[i + p] - U[i])) * basis(i, p - 1, t, U, n) : 0;
  const b = U[i + p + 1] - U[i + 1] ? ((U[i + p + 1] - t) / (U[i + p + 1] - U[i + 1])) * basis(i + 1, p - 1, t, U, n) : 0;
  return a + b;
}

/** Gaussian elimination with partial pivoting for the 2D right-hand sides. */
function solve(A: number[][], b: P2[]): P2[] {
  const n = A.length;
  const M = A.map((row, i) => [...row, b[i][0], b[i][1]]);
  for (let c = 0; c < n; c++) {
    let piv = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[piv][c])) piv = r;
    [M[c], M[piv]] = [M[piv], M[c]];
    for (let r = 0; r < n; r++) {
      if (r === c || !M[r][c]) continue;
      const f = M[r][c] / M[c][c];
      for (let k = c; k < n + 2; k++) M[r][k] -= f * M[c][k];
    }
  }
  return M.map((row, i) => [row[n] / M[i][i], row[n + 1] / M[i][i]] as P2);
}

// ---- HATCH --------------------------------------------------------------------------------------
/**
 * Pattern lines in mm: angle deg, base x, y, offset along / across the line, dashes. Our own
 * definitions from plain geometry (ANSI section-line spacing of 1/8" = 3.175 mm); the names are
 * the industry-standard ones so hatches look the same in other CAD programs.
 */
export const HATCH_PATTERNS: Record<string, { desc: string; lines: [number, number, number, number, number, number[]][] }> = {
  SOLID: { desc: 'Filled solid', lines: [] },
  ANSI31: { desc: 'Single 45° lines, 3.175 apart (general section)', lines: [[45, 0, 0, 0, 3.175, []]] },
  ANSI32: { desc: 'Pairs of 45° lines (steel section)', lines: [[45, 0, 0, 0, 9.525, []], [45, 4.490128, 0, 0, 9.525, []]] },
  ANSI37: { desc: 'Crossed 45° lines (soft metals, insulation)', lines: [[45, 0, 0, 0, 3.175, []], [135, 0, 0, 0, 3.175, []]] },
  NET: { desc: 'Square grid', lines: [[0, 0, 0, 0, 3.175, []], [90, 0, 0, 0, 3.175, []]] },
  LINE: { desc: 'Horizontal lines', lines: [[0, 0, 0, 0, 3.175, []]] },
  DASH: { desc: 'Horizontal dashes', lines: [[0, 0, 0, 3.175, 3.175, [3.175, -3.175]]] },
  DOTS: { desc: 'Rows of dots', lines: [[0, 0, 0, 0.79375, 1.5875, [0, -1.5875]]] },
  CROSS: { desc: 'Small plus signs', lines: [[0, 0, 0, 6.35, 6.35, [3.175, -9.525]], [90, 1.5875, -1.5875, 6.35, 6.35, [3.175, -9.525]]] },
};

/**
 * HATCH entity (non-associative) from closed boundary loops in WCS, pattern scaled and rotated like
 * AutoCAD stores it (pattern lines already transformed). Imperial drawings use acad.pat sizes (/25.4).
 */
export function newHatch(doc: DxfDocument, loops: { verts: PVert[]; outer: boolean }[], pattern: string, scale: number, angleDeg: number, props: NewProps, seed?: P2): DxfRecord {
  const def = HATCH_PATTERNS[pattern] ?? HATCH_PATTERNS.ANSI31;
  const solid = pattern === 'SOLID';
  const k = (isMetric(doc) ? 1 : 1 / 25.4) * scale;
  const body: Group[] = [...pt(10, [0, 0]), ...pt(210, [0, 0, 1] as unknown as P2), group(2, pattern), group(70, solid ? 1 : 0), group(71, 0), group(91, loops.length)];
  for (const l of loops) {
    const bulges = l.verts.some((v) => Math.abs(v.b) > 1e-12);
    body.push(group(92, 2 | (l.outer ? 1 : 0)), group(72, bulges ? 1 : 0), group(73, 1), group(93, l.verts.length));
    for (const v of l.verts) body.push(group(10, v.x), group(20, v.y), ...(bulges ? [group(42, v.b)] : []));
    body.push(group(97, 0));
  }
  body.push(group(75, 0), group(76, 1));
  if (!solid) {
    body.push(group(52, angleDeg), group(41, scale), group(77, 0), group(78, def.lines.length));
    const th = (angleDeg * Math.PI) / 180;
    for (const [a, bx, by, ox, oy, dashes] of def.lines) {
      const ang = a + angleDeg, la = (ang * Math.PI) / 180;
      const base = [(bx * Math.cos(th) - by * Math.sin(th)) * k, (bx * Math.sin(th) + by * Math.cos(th)) * k];
      const off = [(ox * Math.cos(la) - oy * Math.sin(la)) * k, (ox * Math.sin(la) + oy * Math.cos(la)) * k];
      body.push(group(53, ang), group(43, base[0]), group(44, base[1]), group(45, off[0]), group(46, off[1]), group(79, dashes.length));
      for (const dl of dashes) body.push(group(49, dl * k));
    }
  }
  body.push(group(98, seed ? 1 : 0), ...(seed ? [group(10, seed[0]), group(20, seed[1])] : []));
  return make(doc, 'HATCH', 'AcDbHatch', body, props);
}

// ---- LEADER + MTEXT (MLEADER command) ------------------------------------------------------------------
/**
 * A leader with an arrowhead and its text, the classic (LEADER + MTEXT) way every DXF reader draws.
 * `pts` run from the arrow tip to the landing; the text sits beside the landing.
 */
export function newLeader(doc: DxfDocument, pts: P2[], text: string, height: number, arrow: number, styleName: string, props: NewProps, tx: Tx): DxfRecord[] {
  const last = pts[pts.length - 1], prev = pts[pts.length - 2];
  const right = last[0] >= prev[0];
  const gap = height * 0.5;
  const ins: P2 = [last[0] + (right ? gap : -gap), last[1]];
  const mt = make(doc, 'MTEXT', 'AcDbMText', [...pt(10, ins), group(40, height), group(41, 0), group(71, right ? 4 : 6), group(72, 5), group(1, text), group(7, 'Standard')], props);
  const body: Group[] = [group(3, styleName), group(71, 1), group(72, 0), group(73, 0), group(74, right ? 0 : 1), group(75, 0),
    group(40, height), group(41, 0), group(76, pts.length)];
  for (const p of pts) body.push(...pt(10, p));
  if (mt.handle) body.push(group(340, mt.handle));
  body.push(...pt(211, [1, 0]), ...pt(210, [0, 0, 1] as unknown as P2), ...pt(212, [0, 0]), ...pt(213, [0, 0]));
  const ld = make(doc, 'LEADER', 'AcDbLeader', body, props);
  // arrow size as a DIMASZ override, so AutoCAD shows the same arrow
  ensureAppId(doc, 'ACAD', tx);
  ld.groups.push(group(1001, 'ACAD'), group(1000, 'DSTYLE'), group(1002, '{'), group(1070, 41), group(1040, arrow), group(1002, '}'));
  return [ld, mt];
}

// ---- BLOCK / INSERT -----------------------------------------------------------------------------
/**
 * BLOCK: make a named block from entities (moved out of model space, relative to `base`).
 * Returns null if the name is taken or the drawing has no BLOCKS section.
 */
export function createNamedBlock(doc: DxfDocument, name: string, base: P2, ents: DxfRecord[], tx: Tx, moveEnts: (r: DxfRecord) => void): DxfBlock | null {
  if (doc.block(name) || !doc.sections.some((s) => s.kind === 'blocks')) return null;
  tx.global = true;
  const modern = doc.isModern;
  let br: string | undefined;
  const brTable = doc.table('BLOCK_RECORD');
  if (modern && brTable) {
    br = doc.newHandle();
    const gs: Group[] = [group(5, br)];
    if (brTable.head.handle) gs.push(group(330, brTable.head.handle));
    gs.push(group(100, 'AcDbSymbolTableRecord'), group(100, 'AcDbBlockTableRecord'), group(2, name), group(340, '0'));
    if (doc.version >= 'AC1021') gs.push(group(70, 0), group(280, 1), group(281, 0));
    tx.touchArray(brTable.entries).push(new DxfRecord('BLOCK_RECORD', gs));
  }
  const head = (): Group[] => [...(doc.usesHandles ? [group(5, doc.newHandle())] : []), ...(modern && br ? [group(330, br)] : []), ...(modern ? [group(100, 'AcDbEntity')] : []), group(8, '0')];
  const begin = new DxfRecord('BLOCK', [...head(), ...(modern ? [group(100, 'AcDbBlockBegin')] : []), group(2, name), group(70, 0), ...pt(10, base), group(3, name), group(1, '')]);
  const end = new DxfRecord('ENDBLK', [...head(), ...(modern ? [group(100, 'AcDbBlockEnd')] : [])]);
  for (const e of ents) {
    tx.touch(e);
    moveEnts(e);
    if (br && e.has(330)) e.set(330, br);
  }
  const blk = { begin, entities: ents, end } as DxfBlock;
  tx.touchArray(doc.blocks).push(blk);
  doc.invalidateHandles();
  return blk;
}

export function newInsert(doc: DxfDocument, name: string, p: P2, scale: number, rotDeg: number, props: NewProps): DxfRecord {
  const body: Group[] = [group(2, name), ...pt(10, p)];
  if (scale !== 1) body.push(group(41, scale), group(42, scale), group(43, scale));
  if (rotDeg) body.push(group(50, rotDeg));
  return make(doc, 'INSERT', 'AcDbBlockReference', body, props);
}

export { R2000 };
