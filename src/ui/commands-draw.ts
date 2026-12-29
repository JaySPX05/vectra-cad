// Drawing commands with ZWCAD's step-by-step options (ZWCAD 2026 command reference): LINE, PLINE,
// RECTANG, CIRCLE, ARC, POINT, SPLINE, TEXT, MTEXT. Option names, their order and the short forms
// (capital letters) follow ZWCAD; prompts use ZWCAD / AutoCAD command-line wording.
import { CancelError, type App, type P2 } from './app';
import { type CommandDef, fmt, isPoint, needPoint, pline, previewStyle, props } from './commands';
import { group, type Group } from '../dxf/groups';
import type { DxfRecord } from '../dxf/record';
import { make, newArc, newCircle, newLine, newText } from '../edit/create';
import { newPoint, newSpline } from '../edit/draw';
import { bulgeArc, intersectParams, segPoint, type Seg } from '../edit/curves';
import { arcPoints, circlePoints } from '../geom/tessellate';
import type { Prim3 } from '../render/prims';
import { currentTextStyle, listTextStyles, readTextStyle, setCurrentTextStyle } from '../model/textstyles';

const DEG = Math.PI / 180;
const TAU = Math.PI * 2;
const dist = (a: P2, b: P2) => Math.hypot(b[0] - a[0], b[1] - a[1]);
const ang = (a: P2, b: P2) => Math.atan2(b[1] - a[1], b[0] - a[0]);
const polar = (p: P2, a: number, d: number): P2 => [p[0] + Math.cos(a) * d, p[1] + Math.sin(a) * d];
const norm2 = (a: number) => ((a % TAU) + TAU) % TAU;

// ---- shared input helpers ----------------------------------------------------------------------------
/** A number typed, or a distance shown by a point (from `base`, or two points). Enter = `def`. */
export async function askDist(app: App, msg: string, def?: number, base?: P2, keywords: string[] = []): Promise<number | string> {
  const shown = def !== undefined ? `${msg} <${fmt(def)}>` : msg;
  for (;;) {
    const v = await app.getPoint(shown, { base, rawNumber: true, allowEmpty: def !== undefined, keywords, noSnap: false });
    if (v === null) {
      if (def !== undefined) return def;
      throw new CancelError('');
    }
    if (typeof v === 'string' && keywords.includes(v)) return v;
    if (typeof v === 'string' && Number.isFinite(Number(v))) return Number(v);
    if (isPoint(v)) {
      if (base) return dist(base, v);
      const b = await needPoint(app, 'Specify second point', { base: v });
      return dist(v, b);
    }
  }
}

/** An angle in degrees typed, or shown by a point from `base` (two points without one). Returns radians. */
export async function askAngle(app: App, msg: string, def?: number, base?: P2, keywords: string[] = []): Promise<number | string> {
  const shown = def !== undefined ? `${msg} <${fmt(def / DEG)}>` : msg;
  for (;;) {
    const v = await app.getPoint(shown, { base, rawNumber: true, allowEmpty: def !== undefined, keywords });
    if (v === null) {
      if (def !== undefined) return def;
      throw new CancelError('');
    }
    if (typeof v === 'string' && keywords.includes(v)) return v;
    if (typeof v === 'string' && Number.isFinite(Number(v))) return Number(v) * DEG;
    if (isPoint(v)) {
      if (base) return ang(base, v);
      const b = await needPoint(app, 'Specify second point', { base: v });
      return ang(v, b);
    }
  }
}

/** Yes/No question; Enter = `def`. */
export async function askYesNo(app: App, msg: string, def: boolean): Promise<boolean> {
  const v = await app.getPoint(`${msg} [Yes/No] <${def ? 'Y' : 'N'}>`, { keywords: ['Yes', 'No'], allowEmpty: true });
  return v === null ? def : v === 'Yes';
}

const P = (app: App) => props(app);
const arcPrim = (app: App, c: P2, r: number, a0: number, a1: number): Prim3 =>
  pline(app.ucs, arcPoints([c[0], c[1], 0], r, a0, a1).map((q) => [q[0], q[1]] as P2));
const circlePrim = (app: App, c: P2, r: number): Prim3 => pline(app.ucs, circlePoints([c[0], c[1], 0], r).map((q) => [q[0], q[1]] as P2), true);

/** Circle through three points (null if collinear). */
export function circle3(a: P2, b: P2, c: P2): { c: P2; r: number } | null {
  const d = 2 * (a[0] * (b[1] - c[1]) + b[0] * (c[1] - a[1]) + c[0] * (a[1] - b[1]));
  if (Math.abs(d) < 1e-12) return null;
  const a2 = a[0] ** 2 + a[1] ** 2, b2 = b[0] ** 2 + b[1] ** 2, c2 = c[0] ** 2 + c[1] ** 2;
  const ux = (a2 * (b[1] - c[1]) + b2 * (c[1] - a[1]) + c2 * (a[1] - b[1])) / d;
  const uy = (a2 * (c[0] - b[0]) + b2 * (a[0] - c[0]) + c2 * (b[0] - a[0])) / d;
  return { c: [ux, uy], r: Math.hypot(a[0] - ux, a[1] - uy) };
}

/** A counter-clockwise arc (centre, radius, start / end angle in radians). */
export interface ArcDef { c: P2; r: number; a0: number; a1: number }

/** Arc for a bulge from p to q, as a counter-clockwise arc. */
function arcFromBulge(p: P2, q: P2, b: number): ArcDef | null {
  const s = bulgeArc(p, q, b);
  if (s.k !== 'arc') return null;
  return s.sweep > 0 ? { c: s.c, r: s.r, a0: s.a0, a1: s.a0 + s.sweep } : { c: s.c, r: s.r, a0: s.a0 + s.sweep, a1: s.a0 };
}
/** Bulge of the arc from p to q that leaves p in direction `t` (radians). */
const tangentBulge = (p: P2, q: P2, t: number) => Math.tan(Math.atan2(Math.sin(ang(p, q) - t), Math.cos(ang(p, q) - t)) / 2);
/** Bulge of the three-point arc p -> s -> q. */
function bulge3(p: P2, s: P2, q: P2): number | null {
  const k = circle3(p, s, q);
  if (!k) return null;
  const cw = (s[0] - p[0]) * (q[1] - p[1]) - (s[1] - p[1]) * (q[0] - p[0]) < 0;
  const a0 = ang(k.c, p), a1 = ang(k.c, q);
  const sweep = cw ? -norm2(a0 - a1) : norm2(a1 - a0);
  return Math.tan(sweep / 4);
}

function addArc(app: App, a: ArcDef, label = 'Arc') {
  app.editor.add([newArc(app.doc, a.c, a.r, norm2(a.a0) / DEG, norm2(a.a1) / DEG, P(app), app.ucs)], label);
}

// ---- LWPOLYLINE with widths -------------------------------------------------------------------------------
interface PV { p: P2; b: number; sw: number; ew: number }
/** LWPOLYLINE from UCS vertices with bulges and widths (constant width 43 when all equal). */
function polyRecord(app: App, vs: PV[], closed: boolean, extra: { elevation?: number; thickness?: number } = {}): DxfRecord {
  const w = vs.map((v) => app.ucs.toWcs(v.p));
  const constW = vs.every((v) => v.sw === vs[0].sw && v.ew === vs[0].sw) ? vs[0].sw : null;
  const body: Group[] = [group(90, vs.length), group(70, closed ? 1 : 0)];
  if (constW !== null && constW !== 0) body.push(group(43, constW));
  const elev = (extra.elevation ?? 0) + (w[0]?.[2] ?? 0);
  if (Math.abs(elev) > 1e-12) body.push(group(38, elev));
  if (extra.thickness) body.push(group(39, extra.thickness));
  vs.forEach((v, i) => {
    body.push(group(10, w[i][0]), group(20, w[i][1]));
    if (constW === null) body.push(group(40, v.sw), group(41, v.ew));
    if (Math.abs(v.b) > 1e-12) body.push(group(42, v.b));
  });
  return make(app.doc, 'LWPOLYLINE', 'AcDbPolyline', body, P(app));
}
/** Preview points of a polyline with bulges. */
function polyPreview(app: App, vs: { p: P2; b: number }[], closed = false): Prim3 {
  const pts: P2[] = [];
  const n = vs.length;
  for (let i = 0; i < (closed ? n : n - 1); i++) {
    const a = vs[i], b = vs[(i + 1) % n];
    if (!pts.length) pts.push(a.p);
    const arc = Math.abs(a.b) > 1e-12 ? arcFromBulge(a.p, b.p, a.b) : null;
    if (!arc) pts.push(b.p);
    else {
      const seg = arcPoints([arc.c[0], arc.c[1], 0], arc.r, arc.a0, arc.a1).map((q) => [q[0], q[1]] as P2);
      if (a.b < 0) seg.reverse();
      pts.push(...seg.slice(1));
    }
  }
  if (n === 1) pts.push(vs[0].p);
  return { ...pline(app.ucs, pts, false), style: previewStyle };
}
/** Direction the polyline leaves its last vertex (radians), or null. */
function endTangent(vs: PV[]): number | null {
  if (vs.length < 2) return null;
  const a = vs[vs.length - 2], b = vs[vs.length - 1];
  return ang(a.p, b.p) + 2 * Math.atan(a.b); // chord angle + half the included angle
}

// ---- state kept between runs (ZWCAD remembers these) ---------------------------------------------------------
const S = {
  plineWidth: 0,
  rect: { chamfer: [0, 0] as [number, number], fillet: 0, width: 0, elevation: 0, thickness: 0, rotation: 0, length: 10, widthDim: 10, area: 100 },
  circleR: 10,
  text: { height: 2.5, rotation: 0, justify: 'Left' as string },
  mtext: { height: 2.5, rotation: 0, justify: 'TL', width: 0 },
};

/** Last point for "Enter = continue from the last point". */
const lastPoint = (app: App): P2 | null => (app.lastPoint ? [app.lastPoint[0], app.lastPoint[1]] : null);

// ---- LINE ------------------------------------------------------------------------------------------------------------
async function lineCmd(app: App) {
  let first: P2;
  const v0 = await app.getPoint('Specify first point', { allowEmpty: true });
  if (v0 === null) {
    const lp = lastPoint(app);
    if (!lp) throw new CancelError('');
    first = lp;
  } else if (isPoint(v0)) first = v0;
  else throw new CancelError('');
  let last = first;
  const made: DxfRecord[] = [];
  const add = (to: P2) => {
    const rec = newLine(app.doc, last, to, P(app), app.ucs);
    app.editor.add([rec], 'Line');
    made.push(rec);
    last = to;
  };
  for (;;) {
    const kws = made.length >= 2 ? ['Angle', 'Length', 'Close', 'Undo'] : ['Angle', 'Length', 'Undo'];
    const v = await app.getPoint(`Specify next point or [${kws.join('/')}]`, {
      base: last, allowEmpty: true, keywords: kws, preview: (p) => [pline(app.ucs, [last, p])],
    });
    if (v === null) return;
    if (v === 'Undo') {
      if (made.length) {
        app.editor.undo();
        made.pop();
        last = made.length ? (app.ucs.fromWcs(made[made.length - 1].point(11)).slice(0, 2) as P2) : first;
      } else app.log('All segments have been undone.');
      continue;
    }
    if (v === 'Close') {
      add(first);
      return;
    }
    if (v === 'Angle') {
      const a = await askAngle(app, 'Specify angle', undefined, last);
      const l = await askDist(app, 'Specify length', undefined, last);
      if (typeof a === 'number' && typeof l === 'number' && l > 0) add(polar(last, a, l));
      continue;
    }
    if (v === 'Length') {
      const l = await askDist(app, 'Specify length', undefined, last);
      const a = await askAngle(app, 'Specify angle', undefined, last);
      if (typeof a === 'number' && typeof l === 'number' && l > 0) add(polar(last, a, l));
      continue;
    }
    if (isPoint(v)) add(v);
  }
}

// ---- PLINE -----------------------------------------------------------------------------------------------------------
async function plineCmd(app: App) {
  let start: P2;
  const v0 = await app.getPoint('Specify start point', { allowEmpty: true });
  if (v0 === null) {
    const lp = lastPoint(app);
    if (!lp) throw new CancelError('');
    start = lp;
  } else if (isPoint(v0)) start = v0;
  else throw new CancelError('');
  app.log(`Current line-width is ${fmt(S.plineWidth)}`);
  let sw = S.plineWidth, ew = S.plineWidth;
  const vs: PV[] = [{ p: start, b: 0, sw, ew }];
  const last = () => vs[vs.length - 1];
  let arcMode = false;
  const finish = (closed: boolean) => {
    if (vs.length < 2) return;
    if (closed) {
      // the closing segment is the last vertex's; a closing point equal to the start is dropped
      if (dist(last().p, vs[0].p) < 1e-9) vs.pop();
    }
    app.editor.add([polyRecord(app, vs, closed)], 'Polyline');
  };
  const push = (p: P2, b = 0) => {
    Object.assign(last(), { b, sw, ew });
    vs.push({ p, b: 0, sw: ew, ew });
    sw = ew;
  };
  const askWidths = async (half: boolean) => {
    const name = half ? 'half-width' : 'width';
    const k = half ? 2 : 1;
    const s = await askDist(app, `Specify starting ${name}`, sw / k, last().p);
    const e = await askDist(app, `Specify ending ${name}`, typeof s === 'number' ? s : sw / k, last().p);
    if (typeof s === 'number' && typeof e === 'number') {
      sw = s * k;
      ew = e * k;
      S.plineWidth = ew;
    }
  };
  for (;;) {
    const n = vs.length;
    if (!arcMode) {
      const kws = n >= 3 ? ['Arc', 'Close', 'Halfwidth', 'Length', 'Undo', 'Width'] : ['Arc', 'Halfwidth', 'Length', 'Undo', 'Width'];
      const v = await app.getPoint(`Specify next point or [${kws.join('/')}]`, {
        base: last().p, allowEmpty: true, keywords: kws, preview: (p) => [polyPreview(app, [...vs, { p, b: 0, sw, ew }])],
      });
      if (v === null) return finish(false);
      if (v === 'Close') return finish(true);
      if (v === 'Arc') { arcMode = true; continue; }
      if (v === 'Width' || v === 'Halfwidth') { await askWidths(v === 'Halfwidth'); continue; }
      if (v === 'Undo') {
        if (vs.length > 1) { vs.pop(); last().b = 0; } else app.log('All segments have been undone.');
        continue;
      }
      if (v === 'Length') {
        const l = await askDist(app, 'Specify length of line', undefined, last().p);
        const t = endTangent(vs) ?? 0;
        if (typeof l === 'number' && l > 0) push(polar(last().p, t, l));
        continue;
      }
      if (isPoint(v)) push(v);
      continue;
    }
    // arc segments
    const kws = n >= 3 ? ['Angle', 'CEnter', 'Close', 'Direction', 'Halfwidth', 'Line', 'Radius', 'Second pt', 'Undo', 'Width']
      : ['Angle', 'CEnter', 'Direction', 'Halfwidth', 'Line', 'Radius', 'Second pt', 'Undo', 'Width'];
    const t = endTangent(vs);
    const tb = (q: P2) => (t === null ? Math.tan(Math.PI / 4) : tangentBulge(last().p, q, t));
    const v = await app.getPoint(`Specify endpoint of arc or [${kws.join('/')}]`, {
      base: last().p, allowEmpty: true, keywords: kws,
      preview: (p) => [polyPreview(app, [...vs.slice(0, -1), { ...last(), b: tb(p) }, { p, b: 0, sw, ew }])],
    });
    if (v === null) return finish(false);
    if (v === 'Line') { arcMode = false; continue; }
    if (v === 'Width' || v === 'Halfwidth') { await askWidths(v === 'Halfwidth'); continue; }
    if (v === 'Undo') {
      if (vs.length > 1) { vs.pop(); last().b = 0; } else app.log('All segments have been undone.');
      continue;
    }
    if (v === 'Close') {
      // a tangent arc back to the start
      Object.assign(last(), { b: tb(vs[0].p), sw, ew });
      app.editor.add([polyRecord(app, vs, true)], 'Polyline');
      return;
    }
    const p0 = last().p;
    if (v === 'Angle') {
      const a = await askAngle(app, 'Specify included angle');
      if (typeof a !== 'number' || Math.abs(a) < 1e-9) continue;
      const e = await app.getPoint('Specify endpoint of arc or [CEnter/Radius]', {
        base: p0, keywords: ['CEnter', 'Radius'], preview: (p) => [polyPreview(app, [{ p: p0, b: Math.tan(a / 4) }, { p, b: 0 }])],
      });
      if (isPoint(e)) push(e, Math.tan(a / 4));
      else if (e === 'CEnter') {
        const c = await needPoint(app, 'Specify center point of arc', { base: p0 });
        const q = polar(c, ang(c, p0) + a, dist(c, p0));
        push(q, Math.tan(a / 4));
      } else if (e === 'Radius') {
        const r = await askDist(app, 'Specify radius of arc', undefined, p0);
        const dir = await askAngle(app, 'Specify direction of chord for arc', t ?? 0, p0);
        if (typeof r === 'number' && typeof dir === 'number') push(polar(p0, dir, 2 * r * Math.sin(Math.abs(a) / 2)), Math.tan(a / 4));
      }
      continue;
    }
    if (v === 'CEnter') {
      const c = await needPoint(app, 'Specify center point of arc', { base: p0 });
      const r = dist(c, p0), a0 = ang(c, p0);
      const e = await app.getPoint('Specify endpoint of arc or [Angle/Length]', {
        base: c, keywords: ['Angle', 'Length'], preview: (p) => [polyPreview(app, [{ p: p0, b: Math.tan(norm2(ang(c, p) - a0) / 4) }, { p: polar(c, ang(c, p), r), b: 0 }])],
      });
      if (isPoint(e)) push(polar(c, ang(c, e), r), Math.tan(norm2(ang(c, e) - a0) / 4));
      else if (e === 'Angle') {
        const a = await askAngle(app, 'Specify included angle');
        if (typeof a === 'number') push(polar(c, a0 + a, r), Math.tan(a / 4));
      } else if (e === 'Length') {
        const l = await askDist(app, 'Specify length of chord', undefined, p0);
        if (typeof l === 'number' && Math.abs(l) <= 2 * r) {
          const a = 2 * Math.asin(l / (2 * r));
          push(polar(c, a0 + a, r), Math.tan(a / 4));
        }
      }
      continue;
    }
    if (v === 'Direction') {
      const d = await askAngle(app, 'Specify the tangent direction for the start point of arc', undefined, p0);
      if (typeof d !== 'number') continue;
      const e = await needPoint(app, 'Specify endpoint of the arc', { base: p0, preview: (p) => [polyPreview(app, [{ p: p0, b: tangentBulge(p0, p, d) }, { p, b: 0 }])] });
      push(e, tangentBulge(p0, e, d));
      continue;
    }
    if (v === 'Radius') {
      const r = await askDist(app, 'Specify radius of arc', undefined, p0);
      if (typeof r !== 'number' || r <= 0) continue;
      const bOf = (q: P2) => {
        const d = dist(p0, q);
        if (d > 2 * r + 1e-9 || d < 1e-12) return 0;
        const a = 2 * Math.asin(Math.min(1, d / (2 * r)));
        const left = t === null ? true : Math.sin(ang(p0, q) - t) >= 0;
        return Math.tan(a / 4) * (left ? 1 : -1);
      };
      const e = await app.getPoint('Specify endpoint of arc or [Angle]', {
        base: p0, keywords: ['Angle'], preview: (p) => [polyPreview(app, [{ p: p0, b: bOf(p) }, { p, b: 0 }])],
      });
      if (isPoint(e)) push(e, bOf(e));
      else if (e === 'Angle') {
        const a = await askAngle(app, 'Specify included angle');
        const dir = await askAngle(app, 'Specify direction of chord for arc', t ?? 0, p0);
        if (typeof a === 'number' && typeof dir === 'number') push(polar(p0, dir, 2 * r * Math.sin(Math.abs(a) / 2)), Math.tan(a / 4));
      }
      continue;
    }
    if (v === 'Second pt') {
      const s2 = await needPoint(app, 'Specify second point on arc', { base: p0 });
      const e = await needPoint(app, 'Specify end point of arc', { base: s2, preview: (p) => [polyPreview(app, [{ p: p0, b: bulge3(p0, s2, p) ?? 0 }, { p, b: 0 }])] });
      const b = bulge3(p0, s2, e);
      if (b !== null) push(e, b);
      continue;
    }
    if (isPoint(v)) push(v, tb(v));
  }
}

// ---- RECTANG ---------------------------------------------------------------------------------------------------------
/** Corner points of a rectangle from corner `a`, sizes along the rotated axes. */
function rectCorners(a: P2, w: number, h: number, rot: number): P2[] {
  const u: P2 = [Math.cos(rot), Math.sin(rot)], v: P2 = [-Math.sin(rot), Math.cos(rot)];
  return [a, [a[0] + u[0] * w, a[1] + u[1] * w], [a[0] + u[0] * w + v[0] * h, a[1] + u[1] * w + v[1] * h], [a[0] + v[0] * h, a[1] + v[1] * h]];
}
/** Rectangle vertices with chamfers or fillets at the corners (when they fit). */
function rectVerts(c: P2[]): PV[] {
  const st = S.rect;
  const w = dist(c[0], c[1]), h = dist(c[1], c[2]);
  const ccw = (c[1][0] - c[0][0]) * (c[2][1] - c[0][1]) - (c[1][1] - c[0][1]) * (c[2][0] - c[0][0]) > 0;
  const W = st.width;
  const [d1, d2] = st.chamfer;
  const r = st.fillet;
  const out: PV[] = [];
  const along = (p: P2, q: P2, d: number): P2 => polar(p, ang(p, q), d);
  for (let i = 0; i < 4; i++) {
    const prev = c[(i + 3) % 4], cur = c[i], next = c[(i + 1) % 4];
    if (r > 0 && 2 * r <= Math.min(w, h) + 1e-9) {
      out.push({ p: along(cur, prev, r), b: (ccw ? 1 : -1) * Math.tan(Math.PI / 8), sw: W, ew: W }, { p: along(cur, next, r), b: 0, sw: W, ew: W });
    } else if (d1 > 0 && d2 > 0 && d1 + d2 <= Math.min(w, h) + 1e-9) {
      out.push({ p: along(cur, prev, i % 2 ? d1 : d2), b: 0, sw: W, ew: W }, { p: along(cur, next, i % 2 ? d2 : d1), b: 0, sw: W, ew: W });
    } else out.push({ p: cur, b: 0, sw: W, ew: W });
  }
  return out;
}

async function rectangCmd(app: App) {
  const st = S.rect;
  const mode = () => [st.chamfer[0] || st.chamfer[1] ? `Chamfer=${fmt(st.chamfer[0])} x ${fmt(st.chamfer[1])}` : '', st.fillet ? `Fillet=${fmt(st.fillet)}` : '',
    st.width ? `Width=${fmt(st.width)}` : '', st.elevation ? `Elevation=${fmt(st.elevation)}` : '', st.thickness ? `Thickness=${fmt(st.thickness)}` : ''].filter(Boolean).join('  ');
  if (mode()) app.log(`Current rectangle modes:  ${mode()}`);
  let a: P2 | null = null;
  let square = false;
  while (!a) {
    const v = await app.getPoint('Specify first corner point or [Chamfer/Elevation/Fillet/Thickness/Width/Square]', {
      keywords: ['Chamfer', 'Elevation', 'Fillet', 'Thickness', 'Width', 'Square'],
    });
    if (v === null) throw new CancelError('');
    if (isPoint(v)) a = v;
    else if (v === 'Chamfer') {
      const c1 = await askDist(app, 'Specify first chamfer distance for rectangles', st.chamfer[0]);
      const c2 = await askDist(app, 'Specify second chamfer distance for rectangles', typeof c1 === 'number' ? c1 : st.chamfer[1]);
      if (typeof c1 === 'number' && typeof c2 === 'number') { st.chamfer = [c1, c2]; st.fillet = 0; }
    } else if (v === 'Fillet') {
      const f = await askDist(app, 'Specify fillet radius for rectangles', st.fillet);
      if (typeof f === 'number') { st.fillet = f; st.chamfer = [0, 0]; }
    } else if (v === 'Elevation') {
      const e = await askDist(app, 'Specify the elevation for rectangles', st.elevation);
      if (typeof e === 'number') st.elevation = e;
    } else if (v === 'Thickness') {
      const e = await askDist(app, 'Specify thickness for rectangles', st.thickness);
      if (typeof e === 'number') st.thickness = e;
    } else if (v === 'Width') {
      const e = await askDist(app, 'Specify line width for rectangles', st.width);
      if (typeof e === 'number') st.width = e;
    } else if (v === 'Square') square = true;
  }
  const A = a;
  const extra = { elevation: st.elevation, thickness: st.thickness };
  const done = (c: P2[]) => app.editor.add([polyRecord(app, rectVerts(c), true, extra)], 'Rectangle');
  if (square) {
    const prev = (b: P2): P2[] => { const s = dist(A, b); return rectCorners(A, s, s, ang(A, b)); };
    const b = await needPoint(app, 'Specify the other endpoint of the side', { base: A, preview: (p) => [polyPreview(app, rectVerts(prev(p)), true)] });
    return done(prev(b));
  }
  const fromCorner = (b: P2): P2[] => {
    const u: P2 = [Math.cos(st.rotation), Math.sin(st.rotation)];
    const d: P2 = [b[0] - A[0], b[1] - A[1]];
    return rectCorners(A, d[0] * u[0] + d[1] * u[1], -d[0] * u[1] + d[1] * u[0], st.rotation);
  };
  for (;;) {
    const v = await app.getPoint('Specify other corner point or [Area/Dimensions/Rotation]', {
      base: A, keywords: ['Area', 'Dimensions', 'Rotation'], preview: (p) => [polyPreview(app, rectVerts(fromCorner(p)), true)],
    });
    if (v === null) throw new CancelError('');
    if (isPoint(v)) return done(fromCorner(v));
    if (v === 'Rotation') {
      const r = await askAngle(app, 'Specify rotation angle or [Pick points]', st.rotation, A, ['Pick points']);
      if (r === 'Pick points') {
        const p1 = await needPoint(app, 'Specify first point');
        const p2 = await needPoint(app, 'Specify second point', { base: p1 });
        st.rotation = ang(p1, p2);
      } else if (typeof r === 'number') st.rotation = r;
      continue;
    }
    if (v === 'Dimensions') {
      const l = await askDist(app, 'Specify length for rectangles', st.length);
      const w = await askDist(app, 'Specify width for rectangles', st.widthDim);
      if (typeof l !== 'number' || typeof w !== 'number') continue;
      st.length = l;
      st.widthDim = w;
      const pick = (p: P2): P2[] => {
        const c = fromCorner(p);
        const sx = Math.sign(dist(A, c[1]) && (c[1][0] - A[0]) * Math.cos(st.rotation) + (c[1][1] - A[1]) * Math.sin(st.rotation)) || 1;
        const sy = Math.sign((c[3][0] - A[0]) * -Math.sin(st.rotation) + (c[3][1] - A[1]) * Math.cos(st.rotation)) || 1;
        return rectCorners(A, sx * l, sy * w, st.rotation);
      };
      const q = await needPoint(app, 'Specify other corner point or [Area/Dimensions/Rotation]', { base: A, preview: (p) => [polyPreview(app, rectVerts(pick(p)), true)] });
      return done(pick(q));
    }
    if (v === 'Area') {
      const ar = await askDist(app, 'Enter area of rectangle in current units', st.area);
      if (typeof ar !== 'number' || ar <= 0) continue;
      st.area = ar;
      const by = await app.getPoint('Calculate rectangle dimensions based on [Length/Width] <Length>', { keywords: ['Length', 'Width'], allowEmpty: true });
      if (by === 'Width') {
        const w = await askDist(app, 'Enter rectangle width', st.widthDim);
        if (typeof w === 'number' && w > 0) return done(rectCorners(A, ar / w, w, st.rotation));
      } else {
        const l = await askDist(app, 'Enter rectangle length', st.length);
        if (typeof l === 'number' && l > 0) return done(rectCorners(A, l, ar / l, st.rotation));
      }
    }
  }
}

// ---- CIRCLE ----------------------------------------------------------------------------------------------------------
/** A tangent target: a line (infinite) or a circle. */
type Tan = { k: 'line'; a: P2; b: P2 } | { k: 'circle'; c: P2; r: number };
function tanTarget(app: App, rec: DxfRecord): Tan | null {
  const w = (p: [number, number, number]): P2 => app.ucs.fromWcs(p).slice(0, 2) as P2;
  if (rec.type === 'LINE') return { k: 'line', a: w(rec.point(10)), b: w(rec.point(11)) };
  if (rec.type === 'CIRCLE' || rec.type === 'ARC') return { k: 'circle', c: w(rec.point(10)), r: rec.num(40, 0) };
  return null;
}
/** Centres of circles of radius r tangent to both targets. */
function ttrCentres(t1: Tan, t2: Tan, r: number): P2[] {
  const offs = (t: Tan): Seg[] => {
    if (t.k === 'circle') return [t.r + r, Math.abs(t.r - r)].filter((x) => x > 1e-12).map((rr) => ({ k: 'arc', c: t.c, r: rr, a0: 0, sweep: TAU }) as Seg);
    const d = Math.hypot(t.b[0] - t.a[0], t.b[1] - t.a[1]) || 1;
    const n: P2 = [-(t.b[1] - t.a[1]) / d * r, (t.b[0] - t.a[0]) / d * r];
    return [1, -1].map((s) => ({ k: 'line', a: [t.a[0] + n[0] * s, t.a[1] + n[1] * s], b: [t.b[0] + n[0] * s, t.b[1] + n[1] * s] }) as Seg);
  };
  const out: P2[] = [];
  for (const s of offs(t1)) for (const o of offs(t2)) for (const t of intersectParams(s, o, true)) out.push(segPoint(s, t));
  return out;
}

async function circleCmd(app: App) {
  const v = await app.getPoint('Specify center point for circle or [3P/2P/Ttr (tan tan radius)/Concentric]', { keywords: ['3P', '2P', 'Ttr', 'Concentric'] });
  if (v === null) throw new CancelError('');
  const add = (c: P2, r: number) => {
    if (!(r > 0)) return app.log('Value must be positive and nonzero.', 'warn');
    S.circleR = r;
    app.editor.add([newCircle(app.doc, c, r, P(app), app.ucs)], 'Circle');
  };
  if (v === 'Concentric') {
    // ZWCAD: one centre, then radii (or diameters) one after another; Offset adds a fixed step
    const c = await needPoint(app, 'Specify center point for circle');
    let last = 0, offset = 0, made = 0, diam = false;
    for (;;) {
      const def = offset && last ? last + offset : undefined;
      const r = await app.getPoint(`Specify ${diam ? 'diameter' : 'radius'} of circle or [${diam ? 'Radius' : 'Diameter'}/Offset/Multiple/Undo]${def ? ` <${fmt(diam ? def * 2 : def)}>` : ' <exit>'}`, {
        base: c, rawNumber: true, allowEmpty: true, keywords: [diam ? 'Radius' : 'Diameter', 'Offset', 'Multiple', 'Undo'], preview: (p) => [circlePrim(app, c, dist(c, p) / (diam ? 2 : 1))],
      });
      if (r === 'Diameter' || r === 'Radius') { diam = r === 'Diameter'; continue; }
      if (r === 'Offset') { const d = await askDist(app, 'Specify offset distance', offset || undefined); if (typeof d === 'number' && d > 0) offset = d; continue; }
      if (r === 'Undo') { if (made) { app.editor.undo(); made--; last = Math.max(0, last - offset); } continue; }
      if (r === 'Multiple') {
        const k = await askDist(app, 'Enter number of circles', 3);
        if (!offset) { const d = await askDist(app, 'Specify offset distance'); if (typeof d === 'number' && d > 0) offset = d; }
        if (typeof k === 'number' && offset) for (let i = 0; i < Math.round(k); i++) { last = last ? last + offset : offset; add(c, last); made++; }
        continue;
      }
      let rad: number;
      if (r === null) { if (!def) return; rad = def; } else rad = (isPoint(r) ? dist(c, r) : Number(r)) / (diam ? 2 : 1);
      if (!(rad > 0)) continue;
      add(c, rad);
      last = rad;
      made++;
    }
  }
  if (v === '3P') {
    const a = await needPoint(app, 'Specify first point on circle');
    const b = await needPoint(app, 'Specify second point on circle', { base: a });
    const c = await needPoint(app, 'Specify third point on circle', { base: b, preview: (p) => { const k = circle3(a, b, p); return k ? [circlePrim(app, k.c, k.r)] : []; } });
    const k = circle3(a, b, c);
    return k ? add(k.c, k.r) : app.log('Points are collinear.', 'warn');
  }
  if (v === '2P') {
    const a = await needPoint(app, 'Specify first end point of circle\'s diameter');
    const b = await needPoint(app, 'Specify second end point of circle\'s diameter', { base: a, preview: (p) => [circlePrim(app, [(a[0] + p[0]) / 2, (a[1] + p[1]) / 2], dist(a, p) / 2)] });
    return add([(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], dist(a, b) / 2);
  }
  if (v === 'Ttr') {
    const tanOk = (r: DxfRecord) => ['LINE', 'CIRCLE', 'ARC'].includes(r.type);
    const e1 = await app.getEntity('Specify point on object for first tangent of circle', tanOk);
    if (!e1) return;
    const e2 = await app.getEntity('Specify point on object for second tangent of circle', tanOk);
    if (!e2) return;
    const r = await askDist(app, 'Specify radius of circle', S.circleR);
    const t1 = tanTarget(app, e1.rec), t2 = tanTarget(app, e2.rec);
    if (typeof r !== 'number' || !t1 || !t2) return;
    const cands = ttrCentres(t1, t2, r);
    if (!cands.length) return app.log('Circle does not exist.', 'warn');
    // the solution nearest both picked points, as ZWCAD / AutoCAD choose
    const best = cands.reduce((a, b) => (dist(a, e1.p) + dist(a, e2.p) <= dist(b, e1.p) + dist(b, e2.p) ? a : b));
    return add(best, r);
  }
  if (!isPoint(v)) return;
  const c = v;
  const rv = await app.getPoint(`Specify radius of circle or [Diameter] <${fmt(S.circleR)}>`, {
    base: c, keywords: ['Diameter'], rawNumber: true, allowEmpty: true, preview: (p) => [circlePrim(app, c, dist(c, p))],
  });
  if (rv === null) return add(c, S.circleR);
  if (rv === 'Diameter') {
    const d = await app.getPoint(`Specify diameter of circle <${fmt(S.circleR * 2)}>`, {
      base: c, rawNumber: true, allowEmpty: true, preview: (p) => [circlePrim(app, c, dist(c, p) / 2)],
    });
    if (d === null) return add(c, S.circleR);
    return add(c, isPoint(d) ? dist(c, d) / 2 : Number(d) / 2);
  }
  add(c, isPoint(rv) ? dist(c, rv) : Number(rv));
}

// ---- ARC ---------------------------------------------------------------------------------------------------------------
async function arcCmd(app: App) {
  const prevArc = (k: ArcDef | null): Prim3[] => (k && k.r > 0 ? [arcPrim(app, k.c, k.r, k.a0, k.a1)] : []);
  // start, centre -> end / angle / chord
  const fromStartCentre = async (s: P2, c: P2) => {
    const r = dist(s, c), a0 = ang(c, s);
    const v = await app.getPoint('Specify end point of arc or [Angle/chord Length]', {
      base: c, keywords: ['Angle', 'chord Length'], preview: (p) => prevArc({ c, r, a0, a1: ang(c, p) }),
    });
    if (isPoint(v)) return addArc(app, { c, r, a0, a1: ang(c, v) });
    if (v === 'Angle') {
      const a = await askAngle(app, 'Specify included angle', undefined, undefined);
      if (typeof a === 'number' && a) return addArc(app, a > 0 ? { c, r, a0, a1: a0 + a } : { c, r, a0: a0 + a, a1: a0 });
    } else if (v === 'chord Length') {
      const l = await askDist(app, 'Specify length of chord', undefined, s);
      if (typeof l === 'number' && Math.abs(l) <= 2 * r) {
        const t = 2 * Math.asin(Math.abs(l) / (2 * r));
        return addArc(app, { c, r, a0, a1: a0 + (l > 0 ? t : TAU - t) });
      }
      app.log('Chord length must not exceed the diameter.', 'warn');
    }
  };
  const v = await app.getPoint('Specify start point of arc or [Center]', { keywords: ['Center'], allowEmpty: true });
  if (v === null) throw new CancelError('');
  if (v === 'Center') {
    const c = await needPoint(app, 'Specify center point of arc');
    const s = await needPoint(app, 'Specify start point of arc', { base: c });
    return fromStartCentre(s, c);
  }
  if (!isPoint(v)) return;
  const s = v;
  const v2 = await app.getPoint('Specify second point of arc or [Center/End]', { base: s, keywords: ['Center', 'End'] });
  if (v2 === 'Center') {
    const c = await needPoint(app, 'Specify center point of arc', { base: s });
    return fromStartCentre(s, c);
  }
  if (v2 === 'End') {
    const e = await needPoint(app, 'Specify end point of arc', { base: s });
    const v3 = await app.getPoint('Specify center point of arc or [Angle/Direction/Radius]', {
      base: e, keywords: ['Angle', 'Direction', 'Radius'], preview: (p) => prevArc({ c: p, r: dist(p, s), a0: ang(p, s), a1: ang(p, e) }),
    });
    if (isPoint(v3)) return addArc(app, { c: v3, r: dist(v3, s), a0: ang(v3, s), a1: ang(v3, e) });
    if (v3 === 'Angle') {
      const a = await askAngle(app, 'Specify included angle', undefined, undefined);
      const k = typeof a === 'number' ? arcFromBulge(s, e, Math.tan(a / 4)) : null;
      if (k) return addArc(app, k);
    } else if (v3 === 'Direction') {
      const d = await askAngle(app, 'Specify tangent direction for the start point of arc', undefined, s);
      const k = typeof d === 'number' ? arcFromBulge(s, e, tangentBulge(s, e, d)) : null;
      if (k) return addArc(app, k);
    } else if (v3 === 'Radius') {
      const r = await askDist(app, 'Specify radius of arc', undefined, e);
      const d = dist(s, e);
      if (typeof r === 'number' && Math.abs(r) * 2 >= d) {
        const t = 2 * Math.asin(d / (2 * Math.abs(r)));
        const k = arcFromBulge(s, e, Math.tan((r > 0 ? t : TAU - t) / 4));
        if (k) return addArc(app, k);
      } else app.log('Radius is too small for these points.', 'warn');
    }
    return;
  }
  if (!isPoint(v2)) return;
  const m = v2;
  const e = await needPoint(app, 'Specify end point of arc', {
    base: m, preview: (p) => { const b = bulge3(s, m, p); return b === null ? [pline(app.ucs, [s, m, p])] : prevArc(arcFromBulge(s, p, b)); },
  });
  const b = bulge3(s, m, e);
  const k = b === null ? null : arcFromBulge(s, e, b);
  if (!k) return app.log('Points are collinear.', 'warn');
  addArc(app, k);
}

// ---- POINT ------------------------------------------------------------------------------------------------------------
async function pointCmd(app: App, multiple = false) {
  app.log(`Current point modes: PDMODE=${app.doc.headerNum('$PDMODE', 0)} PDSIZE=${fmt(app.doc.headerNum('$PDSIZE', 0))}`);
  for (;;) {
    const v = await app.getPoint(multiple ? 'Specify a point' : 'Specify a point or [Multiple]', { keywords: multiple ? [] : ['Multiple'], allowEmpty: multiple });
    if (v === null) return;
    if (v === 'Multiple') { multiple = true; continue; }
    if (!isPoint(v)) continue;
    app.editor.add([newPoint(app.doc, app.ucs.toWcs(v) as unknown as P2, P(app))], 'Point');
    if (!multiple) return;
  }
}

// ---- SPLINE -----------------------------------------------------------------------------------------------------------
async function splineCmd(app: App) {
  app.log('Current settings: Method=Fit  Knots=Chord');
  const pts: P2[] = [await needPoint(app, 'Specify first point')];
  const w = (p: P2) => app.ucs.toWcs(p) as unknown as P2;
  const prev = (more: P2[]): Prim3[] => {
    const all = [...pts, ...more];
    if (all.length < 3) return [pline(app.ucs, all)];
    return app.scene.previewPrims3([newSpline(app.doc, all.map(w), P(app))]);
  };
  for (;;) {
    const kws = pts.length >= 3 ? ['Close', 'Undo'] : ['Undo'];
    const v = await app.getPoint(pts.length >= 2 ? `Enter next point or [${kws.join('/')}]` : 'Enter next point or [Undo]', {
      base: pts[pts.length - 1], allowEmpty: pts.length >= 2, keywords: kws, preview: (p) => prev([p]),
    });
    if (v === null) break;
    if (v === 'Undo') { if (pts.length > 1) pts.pop(); continue; }
    if (v === 'Close') { pts.push(pts[0]); break; }
    if (isPoint(v)) pts.push(v);
  }
  if (pts.length < 2) return;
  app.editor.add([newSpline(app.doc, pts.map(w), P(app))], 'Spline');
}

// ---- TEXT -------------------------------------------------------------------------------------------------------------
/** TEXT justifications: name -> [72 horizontal, 73 vertical]. */
const JUSTIFY: Record<string, [number, number]> = {
  Left: [0, 0], Center: [1, 0], Right: [2, 0], Align: [3, 0], Middle: [4, 0], Fit: [5, 0],
  TL: [0, 3], TC: [1, 3], TR: [2, 3], ML: [0, 2], MC: [1, 2], MR: [2, 2], BL: [0, 1], BC: [1, 1], BR: [2, 1],
};
const JUSTIFY_KW = ['Align', 'Fit', 'Center', 'Middle', 'Right', 'TL', 'TC', 'TR', 'ML', 'MC', 'MR', 'BL', 'BC', 'BR'];

/** TEXT / MTEXT Style option: make another text style current (TEXTSTYLE), as in ZWCAD. */
async function askTextStyle(app: App, style: string): Promise<string> {
  const styles = listTextStyles(app.doc);
  for (;;) {
    const s = (await app.getText(`Enter style name or [?] <${style}>`, style))?.trim();
    if (!s) return style;
    if (s === '?') { app.log(`Text styles: ${styles.join(', ')}`); continue; }
    const hit = styles.find((x) => x.toUpperCase() === s.toUpperCase());
    if (!hit) { app.log(`Cannot find text style "${s}".`, 'warn'); continue; }
    app.editor.styleTx('Text style', (tx) => setCurrentTextStyle(app.doc, hit, tx));
    return hit;
  }
}

async function textCmd(app: App) {
  const st = S.text;
  let style = currentTextStyle(app.doc);
  const fixed = () => readTextStyle(app.doc, style)?.height ?? 0;
  app.log(`Current text style:  "${style}"  Text height:  ${fmt(fixed() || st.height)}`);
  let justify = 'Left';
  let p: P2 | null = null, p2: P2 | null = null;
  while (!p) {
    const v = await app.getPoint('Specify start point of text or [Justify/Style]', { keywords: ['Justify', 'Style'] });
    if (v === null) throw new CancelError('');
    if (isPoint(v)) p = v;
    else if (v === 'Style') style = await askTextStyle(app, style);
    else if (v === 'Justify') {
      const j = await app.getPoint('Enter an option [Align/Fit/Center/Middle/Right/TL/TC/TR/ML/MC/MR/BL/BC/BR]', { keywords: JUSTIFY_KW });
      if (typeof j !== 'string') continue;
      justify = j;
      if (j === 'Align' || j === 'Fit') {
        p = await needPoint(app, 'Specify first endpoint of text baseline');
        p2 = await needPoint(app, 'Specify second endpoint of text baseline', { base: p });
      } else {
        const label: Record<string, string> = { Center: 'center point of text', Middle: 'middle point of text', Right: 'right endpoint of text baseline' };
        p = await needPoint(app, `Specify ${label[j] ?? `${j.toLowerCase()} point of text`}`);
      }
    }
  }
  let height = fixed() || st.height, rotation = st.rotation;
  if (justify !== 'Align' && !fixed()) {
    const h = await askDist(app, 'Specify height', st.height, p);
    if (typeof h === 'number' && h > 0) height = st.height = h;
  }
  if (justify !== 'Align' && justify !== 'Fit') {
    const r = await askAngle(app, 'Specify rotation angle of text', st.rotation * DEG, p);
    if (typeof r === 'number') rotation = st.rotation = r / DEG;
  }
  // one line per Enter; an empty line ends (ZWCAD / AutoCAD)
  let line = 0;
  const lineStep = height * 1.6667;
  for (;;) {
    const t = await app.getText('Enter text');
    if (!t) return;
    const off = polar([0, 0], (rotation - 90) * DEG, lineStep * line++);
    const at: P2 = [p[0] + off[0], p[1] + off[1]];
    const rec = newText(app.doc, at, height, t, rotation, P(app), app.ucs, style);
    const [h72, v73] = JUSTIFY[justify];
    if (h72 || v73) {
      const second: P2 = p2 ? [p2[0] + off[0], p2[1] + off[1]] : at;
      const w2 = app.ucs.toWcs(second);
      rec.groups.push(group(72, h72), group(11, w2[0]), group(21, w2[1]), group(31, w2[2]));
      if (v73) rec.groups.push(group(100, 'AcDbText'), group(73, v73));
    }
    app.editor.add([rec], 'Text');
  }
}

// ---- MTEXT (command-line form, as -MTEXT) ------------------------------------------------------------------------------
const ATTACH: Record<string, number> = { TL: 1, TC: 2, TR: 3, ML: 4, MC: 5, MR: 6, BL: 7, BC: 8, BR: 9 };
async function mtextCmd(app: App) {
  const st = S.mtext;
  let style = currentTextStyle(app.doc);
  const fixedH = readTextStyle(app.doc, style)?.height ?? 0;
  if (fixedH > 0) st.height = fixedH;
  app.log(`Current text style:  "${style}"  Text height:  ${fmt(st.height)}`);
  const a = await needPoint(app, 'Specify first corner');
  let width = 0;
  for (;;) {
    const v = await app.getPoint('Specify opposite corner or [Height/Justify/Line spacing/Rotation/Style/Width/Columns]', {
      base: a, keywords: ['Height', 'Justify', 'Line spacing', 'Rotation', 'Style', 'Width', 'Columns'],
      preview: (p) => [pline(app.ucs, [a, [p[0], a[1]], p, [a[0], p[1]]], true)],
    });
    if (v === null) throw new CancelError('');
    if (isPoint(v)) { width = Math.abs(v[0] - a[0]); break; }
    if (v === 'Height') { const h = await askDist(app, 'Specify height', st.height, a); if (typeof h === 'number' && h > 0) st.height = h; }
    else if (v === 'Justify') {
      const j = await app.getPoint(`Enter justification [TL/TC/TR/ML/MC/MR/BL/BC/BR] <${st.justify}>`, { keywords: Object.keys(ATTACH), allowEmpty: true });
      if (typeof j === 'string') st.justify = j;
    } else if (v === 'Rotation') { const r = await askAngle(app, 'Specify rotation angle', st.rotation * DEG, a); if (typeof r === 'number') st.rotation = r / DEG; }
    else if (v === 'Width') { const w = await askDist(app, 'Specify width', st.width, a); if (typeof w === 'number') { width = w; break; } }
    else if (v === 'Style') { style = await askTextStyle(app, style); const fh = readTextStyle(app.doc, style)?.height ?? 0; if (fh > 0) st.height = fh; }
    else if (v === 'Line spacing' || v === 'Columns') app.log(`${v}: the drawing's defaults are used.`);
  }
  st.width = width;
  const lines: string[] = [];
  for (;;) {
    const t = await app.getText(lines.length ? 'Enter text (Enter on an empty line to finish)' : 'Enter text');
    if (!t) break;
    lines.push(t);
  }
  if (!lines.length) return;
  const w = app.ucs.toWcs(a);
  const body: Group[] = [group(10, w[0]), group(20, w[1]), group(30, w[2]), group(40, st.height), group(41, width), group(71, ATTACH[st.justify] ?? 1), group(72, 5),
    group(1, lines.join('\\P')), group(7, style)];
  if (st.rotation) body.push(group(50, st.rotation * DEG));
  app.editor.add([make(app.doc, 'MTEXT', 'AcDbMText', body, P(app))], 'Mtext');
}

export const DRAW_COMMANDS: CommandDef[] = [
  { name: 'LINE', aliases: ['L'], help: 'Draw lines: [Angle/Length/Close/Undo]; Enter at the first point continues from the last point', run: lineCmd },
  { name: 'PLINE', aliases: ['PL', 'POLYLINE'], help: 'Polyline with line and arc segments: [Arc/Close/Halfwidth/Length/Undo/Width]', run: plineCmd },
  { name: 'RECTANG', aliases: ['REC', 'RECTANGLE'], help: 'Rectangle: [Chamfer/Elevation/Fillet/Thickness/Width/Square], then [Area/Dimensions/Rotation]', run: rectangCmd },
  { name: 'CIRCLE', aliases: ['C'], help: 'Circle: centre + radius/Diameter, or [3P/2P/Ttr]', run: circleCmd },
  { name: 'ARC', aliases: ['A'], help: 'Arc: 3 points, or Start/Center/End with Angle, chord Length, Direction or Radius', run: arcCmd },
  { name: 'POINT', aliases: ['PO'], help: 'Point; [Multiple] places several', run: (app) => pointCmd(app) },
  { name: 'MPOINT', aliases: [], help: 'Several points until Enter (POINT Multiple)', run: (app) => pointCmd(app, true) },
  { name: 'SPLINE', aliases: ['SPL'], help: 'Spline through fit points: [Close/Undo]', run: splineCmd },
  { name: 'TEXT', aliases: ['DT', 'DTEXT'], help: 'Single-line text: [Justify/Style], height, rotation, one line per Enter', run: textCmd },
  { name: 'MTEXT', aliases: ['T', 'MT', '-MTEXT'], help: 'Multiline text: two corners [Height/Justify/Rotation/Width], then the text lines', run: mtextCmd },
];
export { S as DRAW_STATE, polyRecord, tangentBulge, bulge3 };
