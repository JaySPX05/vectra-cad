// Phase 3: the remaining ZWCAD commands and the ones Vectra CAD did not have, with ZWCAD's steps
// (ZWCAD 2026 command reference): ELLIPSE, POLYGON, XLINE, RAY, DONUT, CHAMFER, BREAK, LENGTHEN,
// DIVIDE, MEASURE, MATCHPROP, DRAWORDER, ERASE / OOPS, TEXTEDIT, GROUP, WBLOCK, PURGE, AREA, DIST,
// ID, ZOOM, LAYER and the layer tools, OSNAP, UNDO / U.
import { CancelError, type App, type P2 } from './app';
import { type CommandDef, fmt, isPoint, needPoint, pline, props } from './commands';
import { askAngle, askDist, askYesNo, DRAW_STATE } from './commands-draw';
import { closedLoops, EDITABLE, polyArea, wxy } from './commands-modify';
import { regionAt } from './commands-edit';
import { curveOf, dimSizing } from './commands';
import { ensureAppId, newDimension, regenDimension } from '../dims/create';
import { BREAK_APP, JOG_APP, readBreaks, writeBreaks, writeJog } from '../dims/extra';
import { openDrafting } from './drafting';
import { openLayerManager, openLineweightSettings, openLinetypeManager, openTextStyle } from './managers';
import { openTextEditor, isEditableText } from './text-editor';
import { LINEWEIGHTS, lwLabel } from './panels';
import { currentTextStyle, listTextStyles, readTextStyle, setCurrentTextStyle, writeTextStyle } from '../model/textstyles';
import { group, type Group } from '../dxf/groups';
import { DxfRecord } from '../dxf/record';
import { writeDxf } from '../dxf/writer';
import { parseDxf } from '../dxf/parser';
import type { Prim3 } from '../render/prims';
import { ensureLayer, make, newLine } from '../edit/create';
import { newInsert, newPoint } from '../edit/draw';
import { circleToArc, entitySegs, lineLine, lwClosed, lwVerts, planarXY, polyPart, segParam, segPoint, setLwVerts, subSeg, vertsFromSegs, writeSeg, type PVert, type Seg } from '../edit/curves';
import { copyProps, newPolylineVerts } from '../edit/modify';
import { fitView } from '../render/canvas';
import { project } from '../geom/view';
import { addToGroup, createGroup, explodeGroup, groupsOf, listGroups, removeFromGroup, renameGroup, setSelectable } from '../model/groups';
import { desktop } from '../desktop';
import { setHeaderGroups } from '../model/ucs';
import { Tx } from '../edit/history';
import type { SnapKind } from './snap';

const DEG = Math.PI / 180;
const TAU = Math.PI * 2;
const dist = (a: P2, b: P2) => Math.hypot(b[0] - a[0], b[1] - a[1]);
const ang = (a: P2, b: P2) => Math.atan2(b[1] - a[1], b[0] - a[0]);
const polar = (p: P2, a: number, d: number): P2 => [p[0] + Math.cos(a) * d, p[1] + Math.sin(a) * d];
const P = (app: App) => props(app);
const W = (app: App, p: P2) => app.ucs.toWcs(p);

// ---- ELLIPSE ---------------------------------------------------------------------------------------------------------
function ellipseRecord(app: App, c: P2, major: P2, ratio: number, t0 = 0, t1 = TAU): DxfRecord {
  const wc = W(app, c), wm = app.ucs.dirToWcs([major[0], major[1], 0]);
  return make(app.doc, 'ELLIPSE', 'AcDbEllipse', [group(10, wc[0]), group(20, wc[1]), group(30, wc[2]), group(11, wm[0]), group(21, wm[1]), group(31, wm[2]),
    group(40, ratio), group(41, t0), group(42, t1)], P(app));
}
/** Ellipse from its centre, one axis end and the other half-axis length (ratio kept <= 1). */
function ellipseOf(c: P2, axisEnd: P2, other: number): { major: P2; ratio: number } {
  const a = dist(c, axisEnd);
  const u: P2 = [axisEnd[0] - c[0], axisEnd[1] - c[1]];
  if (other <= a) return { major: u, ratio: Math.max(1e-6, other / (a || 1)) };
  // the other axis is the longer one: it becomes the major axis
  return { major: [-u[1] / (a || 1) * other, u[0] / (a || 1) * other], ratio: a / other };
}
async function ellipseCmd(app: App) {
  let arc = false;
  let c: P2, end: P2;
  for (;;) {
    const v = await app.getPoint(arc ? 'Specify axis endpoint of elliptical arc or [Center]' : 'Specify axis endpoint of ellipse or [Arc/Center]', { keywords: arc ? ['Center'] : ['Arc', 'Center'] });
    if (v === null) throw new CancelError('');
    if (v === 'Arc') { arc = true; continue; }
    if (v === 'Center') {
      c = await needPoint(app, 'Specify center of ellipse');
      end = await needPoint(app, 'Specify endpoint of axis', { base: c, preview: (p) => [pline(app.ucs, [c, p])] });
      break;
    }
    if (!isPoint(v)) continue;
    const a = v;
    const b = await needPoint(app, 'Specify other endpoint of axis', { base: a, preview: (p) => [pline(app.ucs, [a, p])] });
    c = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    end = b;
    break;
  }
  const C = c, E = end;
  const prev = (o: number): Prim3[] => {
    const e = ellipseOf(C, E, o);
    return app.scene.previewPrims3([ellipseRecord(app, C, e.major, e.ratio)]);
  };
  let other: number | null = null;
  const v = await app.getPoint('Specify distance to other axis or [Rotation]', { base: C, rawNumber: true, keywords: ['Rotation'], preview: (p) => prev(Math.abs(((p[0] - C[0]) * -(E[1] - C[1]) + (p[1] - C[1]) * (E[0] - C[0])) / (dist(C, E) || 1))) });
  if (v === null) throw new CancelError('');
  if (v === 'Rotation') {
    const r = await askAngle(app, 'Specify rotation around major axis', undefined, C);
    if (typeof r !== 'number' || Math.abs(Math.cos(r)) < 1e-6) return app.log('Invalid rotation (must be under 89.4 degrees).', 'warn');
    other = dist(C, E) * Math.abs(Math.cos(r));
  } else if (isPoint(v)) other = Math.abs(((v[0] - C[0]) * -(E[1] - C[1]) + (v[1] - C[1]) * (E[0] - C[0])) / (dist(C, E) || 1));
  else other = Number(v);
  if (!(other! > 0)) return app.log('Value must be positive and nonzero.', 'warn');
  const e = ellipseOf(C, E, other!);
  if (!arc) return app.editor.add([ellipseRecord(app, C, e.major, e.ratio)], 'Ellipse');
  // angles from the major axis -> parameters
  const ma = Math.atan2(e.major[1], e.major[0]);
  const toParam = (a: number) => Math.atan2(Math.sin(a), e.ratio * Math.cos(a));
  const askEnd = async (msg: string, kws: string[]): Promise<{ t: number } | { inc: number }> => {
    for (;;) {
      const p = await app.getPoint(msg, { base: C, rawNumber: true, keywords: kws });
      if (p === null) throw new CancelError('');
      if (p === 'Parameter') {
        const q = await askAngle(app, msg.replace(' or [Parameter/Included angle]', '').replace(' or [Parameter]', '').replace('angle', 'parameter'), undefined, C);
        if (typeof q === 'number') return { t: q - ma };
      } else if (p === 'Included angle') {
        const q = await askAngle(app, 'Specify included angle for arc', 180 * DEG);
        if (typeof q === 'number') return { inc: q };
      } else if (isPoint(p)) return { t: toParam(ang(C, p) - ma) };
      else if (Number.isFinite(Number(p))) return { t: toParam(Number(p) * DEG) };
    }
  };
  const s = await askEnd('Specify start angle or [Parameter]', ['Parameter']);
  const t0 = 't' in s ? s.t : 0;
  const f = await askEnd('Specify end angle or [Parameter/Included angle]', ['Parameter', 'Included angle']);
  const t1 = 't' in f ? f.t : toParam(Math.atan2(Math.sin(t0), Math.cos(t0)) + f.inc);
  const n = (x: number) => ((x % TAU) + TAU) % TAU;
  app.editor.add([ellipseRecord(app, C, e.major, e.ratio, n(t0), n(t1))], 'Ellipse');
}

// ---- POLYGON --------------------------------------------------------------------------------------------------------
let polySides = 4;
let polyMode: 'Inscribed in circle' | 'Circumscribed about circle' = 'Inscribed in circle';
async function polygonCmd(app: App) {
  const n = await askDist(app, 'Enter number of sides', polySides);
  if (typeof n !== 'number' || n < 3 || n > 1024) return app.log('Requires an integer between 3 and 1024.', 'warn');
  polySides = Math.round(n);
  const N = polySides;
  const make2 = (pts: P2[]) => app.editor.add([newPolylineVerts(app.doc, pts.map((p) => { const w = W(app, p); return { x: w[0], y: w[1], b: 0 }; }), true, P(app))], 'Polygon');
  const verts = (c: P2, r: number, a0: number): P2[] => {
    const R = polyMode === 'Inscribed in circle' ? r : r / Math.cos(Math.PI / N);
    const start = polyMode === 'Inscribed in circle' ? a0 : a0 + Math.PI / N;
    return Array.from({ length: N }, (_, i) => polar(c, start + (TAU / N) * i, R));
  };
  const askMode = async () => {
    const m = await app.getPoint(`Enter an option [Inscribed in circle/Circumscribed about circle] <${polyMode === 'Inscribed in circle' ? 'I' : 'C'}>`, { keywords: ['Inscribed in circle', 'Circumscribed about circle'], allowEmpty: true });
    if (m === 'Inscribed in circle' || m === 'Circumscribed about circle') polyMode = m;
  };
  const defAngle = () => (polyMode === 'Inscribed in circle' ? Math.PI / 2 : -Math.PI / 2);
  let multiple = false;
  for (;;) {
    const v = await app.getPoint(multiple ? 'Specify center of polygon or [Edge]' : 'Specify center of polygon or [Edge/Multiple/Concentric]', { keywords: multiple ? ['Edge'] : ['Edge', 'Multiple', 'Concentric'] });
    if (v === null) throw new CancelError('');
    if (v === 'Multiple') { multiple = true; continue; }
    if (v === 'Edge') {
      const a = await needPoint(app, 'Specify first endpoint of edge');
      const edge = (b: P2): P2[] => {
        const L = dist(a, b), a0 = ang(a, b), out: P2[] = [a];
        for (let i = 1; i < N; i++) out.push(polar(out[i - 1], a0 + (TAU / N) * (i - 1), L));
        return out;
      };
      const b = await needPoint(app, 'Specify second endpoint of edge', { base: a, preview: (p) => [pline(app.ucs, edge(p), true)] });
      return make2(edge(b));
    }
    if (v === 'Concentric') {
      const c = await needPoint(app, 'Specify center of polygon');
      await askMode();
      let last = 0, offset = 0, made = 0;
      for (;;) {
        const def = offset && last ? last + offset : undefined;
        const r = await app.getPoint(`Specify radius of circle or [Offset/Multiple/Undo]${def ? ` <${fmt(def)}>` : ' <exit>'}`, { base: c, rawNumber: true, allowEmpty: true, keywords: ['Offset', 'Multiple', 'Undo'], preview: (p) => [pline(app.ucs, verts(c, dist(c, p), defAngle()), true)] });
        if (r === 'Offset') { const d = await askDist(app, 'Specify offset distance', offset || undefined); if (typeof d === 'number' && d > 0) offset = d; continue; }
        if (r === 'Undo') { if (made) { app.editor.undo(); made--; } continue; }
        if (r === 'Multiple') {
          const k = await askDist(app, 'Enter number of polygons', 3);
          if (!offset) { const d = await askDist(app, 'Specify offset distance'); if (typeof d === 'number' && d > 0) offset = d; }
          if (typeof k === 'number' && offset) for (let i = 0; i < Math.round(k); i++) { last = last ? last + offset : offset; make2(verts(c, last, defAngle())); made++; }
          continue;
        }
        let rad: number;
        if (r === null) { if (!def) return; rad = def; }
        else rad = isPoint(r) ? dist(c, r) : Number(r);
        if (!(rad > 0)) continue;
        make2(verts(c, rad, isPoint(r) ? ang(c, r) : defAngle()));
        last = rad;
        made++;
      }
    }
    if (!isPoint(v)) continue;
    const c = v;
    await askMode();
    const r = await app.getPoint('Specify radius of circle', { base: c, rawNumber: true, preview: (p) => [pline(app.ucs, verts(c, dist(c, p), ang(c, p)), true)] });
    let R: number, A: number;
    if (isPoint(r)) { R = dist(c, r); A = ang(c, r); } else if (Number(r) > 0) { R = Number(r); A = defAngle(); } else return;
    make2(verts(c, R, A));
    if (!multiple) return;
    // Multiple: more polygons of the same size at the centres picked next
    for (;;) {
      const q = await app.getPoint('Specify center of polygon or <exit>', { allowEmpty: true, preview: (p) => [pline(app.ucs, verts(p, R, A), true)] });
      if (!isPoint(q)) return;
      make2(verts(q, R, A));
    }
  }
}

// ---- XLINE / RAY ------------------------------------------------------------------------------------------------------
function xlineRecord(app: App, type: 'XLINE' | 'RAY', p: P2, dir: number): DxfRecord {
  const w = W(app, p), d = app.ucs.dirToWcs([Math.cos(dir), Math.sin(dir), 0]);
  return make(app.doc, type, type === 'XLINE' ? 'AcDbXline' : 'AcDbRay', [group(10, w[0]), group(20, w[1]), group(30, w[2]), group(11, d[0]), group(21, d[1]), group(31, d[2])], P(app));
}
async function xlineCmd(app: App) {
  const v = await app.getPoint('Specify a point or [Hor/Ver/Ang/Bisect/Offset]', { keywords: ['Hor', 'Ver', 'Ang', 'Bisect', 'Offset'] });
  if (v === null) throw new CancelError('');
  const many = async (msg: string, dir: (p: P2) => number | null, base: (p: P2) => P2 = (p) => p) => {
    for (;;) {
      const p = await app.getPoint(msg, { allowEmpty: true, preview: (q) => { const d = dir(q); return d === null ? [] : app.scene.previewPrims3([xlineRecord(app, 'XLINE', base(q), d)]); } });
      if (!isPoint(p)) return;
      const d = dir(p);
      if (d !== null) app.editor.add([xlineRecord(app, 'XLINE', base(p), d)], 'Xline');
    }
  };
  if (v === 'Hor') return many('Specify through point', () => 0);
  if (v === 'Ver') return many('Specify through point', () => Math.PI / 2);
  if (v === 'Ang') {
    let a = await askAngle(app, 'Enter angle of xline (0) or [Reference]', 0, undefined, ['Reference']);
    if (a === 'Reference') {
      const s = await app.getEntity('Select a line object', (r) => r.type === 'LINE' || r.type === 'XLINE' || r.type === 'RAY');
      if (!s) return;
      const p0 = s.rec.point(10), p1 = s.rec.type === 'LINE' ? s.rec.point(11) : [p0[0] + s.rec.point(11)[0], p0[1] + s.rec.point(11)[1], 0];
      const extra = await askAngle(app, 'Enter angle of xline', 0);
      a = Math.atan2(p1[1] - p0[1], p1[0] - p0[0]) + (typeof extra === 'number' ? extra : 0);
    }
    const A = typeof a === 'number' ? a : 0;
    return many('Specify through point', () => A);
  }
  if (v === 'Bisect') {
    const vx = await needPoint(app, 'Specify angle vertex point');
    const a = await needPoint(app, 'Specify angle start point', { base: vx });
    return many('Specify angle end point', (p) => { let d = ang(vx, p) - ang(vx, a); d = ((d % TAU) + TAU) % TAU; return ang(vx, a) + d / 2; }, () => vx);
  }
  if (v === 'Offset') {
    const d = await askDist(app, 'Specify offset distance or [Through]', undefined, undefined, ['Through']).catch(() => 'Through');
    for (;;) {
      const s = await app.getEntity('Select a line object', (r) => r.type === 'LINE' || r.type === 'XLINE' || r.type === 'RAY', true);
      if (!s) return;
      const p0 = s.rec.point(10);
      const dw = s.rec.type === 'LINE' ? [s.rec.point(11)[0] - p0[0], s.rec.point(11)[1] - p0[1]] : [s.rec.point(11)[0], s.rec.point(11)[1]];
      const dirA = Math.atan2(dw[1], dw[0]);
      const side = await needPoint(app, d === 'Through' ? 'Specify through point' : 'Specify side to offset');
      const sw = W(app, side);
      const nrm: P2 = [-Math.sin(dirA), Math.cos(dirA)];
      const across = (sw[0] - p0[0]) * nrm[0] + (sw[1] - p0[1]) * nrm[1];
      const off = d === 'Through' ? across : Math.sign(across) * (d as number);
      const base: P2 = [p0[0] + nrm[0] * off, p0[1] + nrm[1] * off];
      app.editor.add([make(app.doc, 'XLINE', 'AcDbXline', [group(10, base[0]), group(20, base[1]), group(30, 0), group(11, Math.cos(dirA)), group(21, Math.sin(dirA)), group(31, 0)], P(app))], 'Xline');
    }
  }
  if (!isPoint(v)) return;
  const p0 = v;
  return many('Specify through point', (p) => (dist(p0, p) > 1e-9 ? ang(p0, p) : null), () => p0);
}
async function rayCmd(app: App) {
  const v = await app.getPoint('Specify start point or [Bisect/Horizontal/Vertical/Angle]', { keywords: ['Bisect', 'Horizontal', 'Vertical', 'Angle'] });
  if (v === null) throw new CancelError('');
  /** Rays in a fixed direction from each point picked. */
  const fixed = async (dir: number) => {
    for (;;) {
      const p = await app.getPoint('Specify start point', { allowEmpty: true, preview: (q) => app.scene.previewPrims3([xlineRecord(app, 'RAY', q, dir)]) });
      if (!isPoint(p)) return;
      app.editor.add([xlineRecord(app, 'RAY', p, dir)], 'Ray');
    }
  };
  if (v === 'Horizontal') return fixed(0);
  if (v === 'Vertical') return fixed(Math.PI / 2);
  if (v === 'Angle') { const a = await askAngle(app, 'Enter angle of ray', 0); return fixed(typeof a === 'number' ? a : 0); }
  if (v === 'Bisect') {
    const vx = await needPoint(app, 'Specify angle vertex point');
    const a = await needPoint(app, 'Specify angle start point', { base: vx });
    const b = await needPoint(app, 'Specify angle end point', { base: vx });
    let d = ang(vx, b) - ang(vx, a);
    d = ((d % TAU) + TAU) % TAU;
    return void app.editor.add([xlineRecord(app, 'RAY', vx, ang(vx, a) + d / 2)], 'Ray');
  }
  if (!isPoint(v)) return;
  const s0 = v;
  for (;;) {
    const p = await app.getPoint('Specify through point', { base: s0, allowEmpty: true, preview: (q) => (dist(s0, q) > 1e-9 ? app.scene.previewPrims3([xlineRecord(app, 'RAY', s0, ang(s0, q))]) : []) });
    if (!isPoint(p)) return;
    if (dist(s0, p) > 1e-9) app.editor.add([xlineRecord(app, 'RAY', s0, ang(s0, p))], 'Ray');
  }
}

// ---- DONUT ----------------------------------------------------------------------------------------------------------
const DONUT = { id: 0.5, od: 1 };
async function donutCmd(app: App) {
  const i = await askDist(app, 'Specify inside diameter of donut', DONUT.id);
  const o = await askDist(app, 'Specify outside diameter of donut', DONUT.od);
  if (typeof i !== 'number' || typeof o !== 'number' || o <= 0 || i < 0 || i >= o) return app.log('Outside diameter must be larger than the inside diameter.', 'warn');
  DONUT.id = i;
  DONUT.od = o;
  const r = (i + o) / 4, w = (o - i) / 2;
  const rec = (c: P2) => {
    const wc = W(app, c);
    const pl = newPolylineVerts(app.doc, [{ x: wc[0] - r, y: wc[1], b: 1 }, { x: wc[0] + r, y: wc[1], b: 1 }], true, P(app));
    pl.set(43, w);
    return pl;
  };
  for (;;) {
    const c = await app.getPoint('Specify center of donut or <exit>', { allowEmpty: true, preview: (p) => app.scene.previewPrims3([rec(p)]) });
    if (!isPoint(c)) return;
    app.editor.add([rec(c)], 'Donut');
  }
}

// ---- CHAMFER -------------------------------------------------------------------------------------------------------
const CHA = { d1: 0, d2: 0, angle: 0, method: 'Distance' as 'Distance' | 'Angle', trim: true };
/** Chamfer two lines: distances along each from their intersection toward the picked sides. */
function chamferLines(app: App, k: Parameters<Parameters<App['editor']['change']>[1]>[0], l1: DxfRecord, p1: P2, l2: DxfRecord, p2: P2): boolean {
  const s1 = entitySegs(l1)?.[0], s2 = entitySegs(l2)?.[0];
  if (s1?.k !== 'line' || s2?.k !== 'line') return false;
  const X = lineLine(s1.a, s1.b, s2.a, s2.b);
  if (!X) return false;
  const side = (s: Extract<Seg, { k: 'line' }>, p: P2) => {
    const q = segPoint(s, segParam(s, p));
    let d: P2 = [q[0] - X[0], q[1] - X[1]];
    if (Math.hypot(...d) < 1e-12) d = [s.a[0] - X[0], s.a[1] - X[1]];
    const l = Math.hypot(...d), u: P2 = [d[0] / l, d[1] / l];
    const far = [s.a, s.b].reduce((a, b) => ((b[0] - X[0]) * u[0] + (b[1] - X[1]) * u[1] > (a[0] - X[0]) * u[0] + (a[1] - X[1]) * u[1] ? b : a));
    return { u, far };
  };
  const a = side(s1, p1), b = side(s2, p2);
  let d1 = CHA.d1, d2 = CHA.d2;
  if (CHA.method === 'Angle') {
    const between = Math.acos(Math.max(-1, Math.min(1, a.u[0] * b.u[0] + a.u[1] * b.u[1])));
    // the chamfer line leaves line 1 at d1 at CHA.angle; it meets line 2 by the sine rule
    const third = Math.PI - between - CHA.angle;
    if (third <= 1e-9) return false;
    d2 = (d1 * Math.sin(CHA.angle)) / Math.sin(third);
  }
  const A: P2 = [X[0] + a.u[0] * d1, X[1] + a.u[1] * d1], B: P2 = [X[0] + b.u[0] * d2, X[1] + b.u[1] * d2];
  const t1 = CHA.trim ? l1 : k.clone(l1), t2 = CHA.trim ? l2 : k.clone(l2);
  if (CHA.trim) {
    k.touch(l1);
    writeSeg(l1, { k: 'line', a: a.far, b: A });
    k.touch(l2);
    writeSeg(l2, { k: 'line', a: b.far, b: B });
  }
  void t1; void t2;
  if (d1 > 1e-12 || d2 > 1e-12) {
    const l = newLine(k.doc, A, B, { layer: l1.layer });
    copyProps(l1, l);
    k.add(l);
  }
  return true;
}
function chamferPolyline(pl: DxfRecord): PVert[] | null {
  const vs = lwVerts(pl), closed = lwClosed(pl), n = vs.length;
  const out: PVert[] = [];
  let count = 0;
  for (let i = 0; i < n; i++) {
    const cur = vs[i], prev = vs[(i - 1 + n) % n], next = vs[(i + 1) % n];
    const inner = closed || (i > 0 && i < n - 1);
    if (!inner || Math.abs(prev.b) > 1e-12 || Math.abs(cur.b) > 1e-12) { out.push({ ...cur }); continue; }
    const l1 = Math.hypot(cur.x - prev.x, cur.y - prev.y), l2 = Math.hypot(next.x - cur.x, next.y - cur.y);
    const d1 = CHA.d1, d2 = CHA.method === 'Angle' ? CHA.d1 * Math.tan(CHA.angle) : CHA.d2;
    if (d1 <= 0 || d1 > l1 / 2 + 1e-9 || d2 > l2 / 2 + 1e-9) { out.push({ ...cur }); continue; }
    out.push({ x: cur.x - (cur.x - prev.x) / l1 * d1, y: cur.y - (cur.y - prev.y) / l1 * d1, b: 0 }, { x: cur.x + (next.x - cur.x) / l2 * d2, y: cur.y + (next.y - cur.y) / l2 * d2, b: 0 });
    count++;
  }
  return count ? out : null;
}
async function chamferCmd(app: App) {
  app.log(`(${CHA.trim ? 'TRIM' : 'NOTRIM'} mode) Current chamfer ${CHA.method === 'Distance' ? `Dist1 = ${fmt(CHA.d1)}, Dist2 = ${fmt(CHA.d2)}` : `Length = ${fmt(CHA.d1)}, Angle = ${fmt(CHA.angle / DEG)}`}`);
  const isLine = (x: DxfRecord) => x.type === 'LINE' && planarXY(x);
  let multiple = false, done = 0;
  for (;;) {
    const a = await app.getEntityOr('Select first line or [Undo/Polyline/Distance/Angle/Trim/mEthod/Multiple]', isLine, ['Undo', 'Polyline', 'Distance', 'Angle', 'Trim', 'mEthod', 'Multiple']);
    if (a === null) return;
    if (a === 'Distance') {
      const d1 = await askDist(app, 'Specify first chamfer distance', CHA.d1);
      const d2 = await askDist(app, 'Specify second chamfer distance', typeof d1 === 'number' ? d1 : CHA.d2);
      if (typeof d1 === 'number' && typeof d2 === 'number') Object.assign(CHA, { d1, d2, method: 'Distance' });
      continue;
    }
    if (a === 'Angle') {
      const l = await askDist(app, 'Specify chamfer length on the first line', CHA.d1);
      const g = await askAngle(app, 'Specify chamfer angle from the first line', CHA.angle);
      if (typeof l === 'number' && typeof g === 'number') Object.assign(CHA, { d1: l, angle: g, method: 'Angle' });
      continue;
    }
    if (a === 'Trim') {
      const t = await app.getPoint(`Enter Trim mode option [Trim/No trim] <${CHA.trim ? 'Trim' : 'No trim'}>`, { keywords: ['Trim', 'No trim'], allowEmpty: true });
      if (t === 'Trim' || t === 'No trim') CHA.trim = t === 'Trim';
      continue;
    }
    if (a === 'mEthod') {
      const m = await app.getPoint(`Enter trim method [Distance/Angle] <${CHA.method}>`, { keywords: ['Distance', 'Angle'], allowEmpty: true });
      if (m === 'Distance' || m === 'Angle') CHA.method = m;
      continue;
    }
    if (a === 'Multiple') { multiple = true; continue; }
    if (a === 'Undo') { if (done) { app.editor.undo(); done--; } continue; }
    if (a === 'Polyline') {
      const pe = await app.getEntity('Select 2D polyline', (x) => x.type === 'LWPOLYLINE' && planarXY(x));
      if (!pe) continue;
      const nv = chamferPolyline(pe.rec);
      const n = nv ? nv.length - lwVerts(pe.rec).length : 0;
      if (nv) app.editor.change('Chamfer', (k) => { k.touch(pe.rec); setLwVerts(pe.rec, nv, lwClosed(pe.rec)); });
      app.log(`${n} lines were chamfered`);
      done++;
      if (!multiple) return;
      continue;
    }
    if (typeof a === 'string') continue;
    const b = await app.getEntity('Select second line or shift-select to apply corner', (x) => isLine(x) && x !== a.rec);
    if (!b) return;
    const ok = app.editor.change('Chamfer', (k) => chamferLines(app, k, a.rec, wxy(app, a.p), b.rec, wxy(app, b.p)));
    if (!ok) app.log('Lines are parallel, or the chamfer is too large.', 'warn');
    else done++;
    if (!multiple) return;
  }
}

// ---- BREAK ----------------------------------------------------------------------------------------------------------
/** Remove the part of an object between two points (one point twice: split there). */
function breakAt(k: Parameters<Parameters<App['editor']['change']>[1]>[0], r: DxfRecord, w1: P2, w2: P2): boolean {
  const segs = entitySegs(r);
  if (!segs) return false;
  if (r.type === 'LINE' || r.type === 'ARC') {
    const s = segs[0];
    const t1 = Math.max(0, Math.min(1, segParam(s, w1))), t2 = Math.max(0, Math.min(1, segParam(s, w2)));
    const [lo, hi] = t1 <= t2 ? [t1, t2] : [t2, t1];
    k.touch(r);
    if (lo > 1e-9) writeSeg(r, subSeg(s, 0, lo));
    if (hi < 1 - 1e-9) {
      if (lo > 1e-9) {
        const c = k.clone(r);
        writeSeg(c, subSeg(s, hi, 1));
        k.add(c);
      } else writeSeg(r, subSeg(s, hi, 1));
    } else if (lo <= 1e-9) k.remove(r);
    return true;
  }
  if (r.type === 'CIRCLE') {
    // counter-clockwise from the first point to the second is removed
    const c = segs[0] as Extract<Seg, { k: 'arc' }>;
    const a1 = Math.atan2(w1[1] - c.c[1], w1[0] - c.c[0]), a2 = Math.atan2(w2[1] - c.c[1], w2[0] - c.c[0]);
    if (Math.abs(a1 - a2) < 1e-9) return false; // a circle can't be split at one point
    k.touch(r);
    circleToArc(r, k.doc);
    writeSeg(r, { k: 'arc', c: c.c, r: c.r, a0: a2, sweep: ((((a1 - a2) % TAU) + TAU) % TAU) });
    return true;
  }
  if (r.type === 'LWPOLYLINE') {
    const closed = lwClosed(r);
    const param = (w: P2) => {
      let best = 0, bd = Infinity;
      segs.forEach((s, i) => { const t = Math.max(0, Math.min(1, segParam(s, w))); const q = segPoint(s, t); const d = Math.hypot(q[0] - w[0], q[1] - w[1]); if (d < bd) { bd = d; best = i + t; } });
      return best;
    };
    let p1 = param(w1), p2 = param(w2);
    if (p1 > p2) [p1, p2] = [p2, p1];
    const n = segs.length;
    k.touch(r);
    if (closed) {
      // the rest, from the second point around to the first, as one open polyline
      const part = polyPart([...segs, ...segs], p2, p1 + n);
      setLwVerts(r, vertsFromSegs(part, false), false);
      return true;
    }
    const a = polyPart(segs, 0, p1), b = polyPart(segs, p2, n);
    if (a.length) setLwVerts(r, vertsFromSegs(a, false), false);
    if (b.length) {
      if (a.length) { const c = k.clone(r); setLwVerts(c, vertsFromSegs(b, false), false); k.add(c); } else setLwVerts(r, vertsFromSegs(b, false), false);
    }
    if (!a.length && !b.length) k.remove(r);
    return true;
  }
  return false;
}
async function breakCmd(app: App) {
  const s = await app.getEntity('Select object', EDITABLE);
  if (!s) return;
  let first = s.p;
  const v = await app.getPoint('Specify second break point or [First point]', { keywords: ['First point'] });
  if (v === null) throw new CancelError('');
  let second: P2;
  if (v === 'First point') {
    first = await needPoint(app, 'Specify first break point');
    second = await needPoint(app, 'Specify second break point');
  } else if (isPoint(v)) second = v;
  else return;
  const ok = app.editor.change('Break', (k) => breakAt(k, s.rec, wxy(app, first), wxy(app, second)));
  if (!ok) app.log('That object cannot be broken there.', 'warn');
}

// ---- LENGTHEN --------------------------------------------------------------------------------------------------------
const LEN = { mode: 'DElta' as 'DElta' | 'Percent' | 'Total' | 'DYnamic', delta: 0, percent: 100, total: 1, angle: null as number | null };
const segLength = (s: Seg) => (s.k === 'line' ? dist(s.a, s.b) : s.r * Math.abs(s.sweep));
async function lengthenCmd(app: App) {
  const ok = (r: DxfRecord) => (r.type === 'LINE' || r.type === 'ARC') && planarXY(r);
  for (;;) {
    const v = await app.getEntityOr('Select an object to measure or [DElta/Percent/Total/DYnamic]', ok, ['DElta', 'Percent', 'Total', 'DYnamic']);
    if (v === null) return;
    if (typeof v !== 'string') {
      const s = entitySegs(v.rec)![0];
      app.log(`Current length: ${fmt(segLength(s))}${s.k === 'arc' ? `, included angle: ${fmt(Math.abs(s.sweep) / DEG)}` : ''}`);
      continue;
    }
    LEN.mode = v as typeof LEN.mode;
    if (v === 'DElta') {
      const d = await askDist(app, 'Enter delta length or [Angle]', LEN.delta, undefined, ['Angle']);
      if (d === 'Angle') { const a = await askAngle(app, 'Enter delta angle', 0); LEN.angle = typeof a === 'number' ? a : 0; }
      else if (typeof d === 'number') { LEN.delta = d; LEN.angle = null; }
    } else if (v === 'Percent') { const p = await askDist(app, 'Enter percentage length', LEN.percent); if (typeof p === 'number' && p > 0) LEN.percent = p; }
    else if (v === 'Total') { const t = await askDist(app, 'Specify total length or [Angle]', LEN.total, undefined, ['Angle']); if (typeof t === 'number' && t > 0) LEN.total = t; }
    break;
  }
  let done = 0;
  for (;;) {
    const sel = await app.getEntityOr('Select an object to change or [Undo]', ok, ['Undo']);
    if (sel === null) return;
    if (sel === 'Undo') { if (done) { app.editor.undo(); done--; } continue; }
    if (typeof sel === 'string') continue;
    const s = entitySegs(sel.rec)![0];
    const w = wxy(app, sel.p);
    const atEnd = segParam(s, w) > 0.5;
    const L = segLength(s);
    let newL: number;
    if (LEN.mode === 'DYnamic') {
      const fixed = segPoint(s, atEnd ? 0 : 1);
      const p = await needPoint(app, 'Specify new end point', { base: app.ucs.fromWcs([fixed[0], fixed[1], 0]).slice(0, 2) as P2 });
      newL = s.k === 'line' ? Math.max(1e-9, (segParam(s, wxy(app, p)) - (atEnd ? 0 : 1)) * (atEnd ? 1 : -1) * L) : L * Math.abs(segParam(s, wxy(app, p)) - (atEnd ? 0 : 1));
    } else if (LEN.mode === 'Percent') newL = (L * LEN.percent) / 100;
    else if (LEN.mode === 'Total') newL = LEN.total;
    else newL = LEN.angle !== null && s.k === 'arc' ? L + s.r * LEN.angle : L + LEN.delta;
    if (!(newL > 1e-9)) { app.log('The new length would be zero or negative.', 'warn'); continue; }
    const k2 = newL / L;
    const ns: Seg = atEnd ? (s.k === 'line' ? { k: 'line', a: s.a, b: segPoint(s, k2) } : { ...s, sweep: s.sweep * k2 })
      : (s.k === 'line' ? { k: 'line', a: segPoint(s, 1 - k2), b: s.b } : { ...s, a0: s.a0 + s.sweep * (1 - k2), sweep: s.sweep * k2 });
    if (ns.k === 'arc' && Math.abs(ns.sweep) >= TAU) { app.log('An arc cannot be lengthened to a full circle.', 'warn'); continue; }
    app.editor.change('Lengthen', (k) => { k.touch(sel.rec); writeSeg(sel.rec, ns); });
    done++;
  }
}

// ---- DIVIDE / MEASURE ------------------------------------------------------------------------------------------------
/** Points (and directions) along an object at the given distances from its start. */
function along(r: DxfRecord, ds: number[]): { p: P2; a: number }[] {
  const segs = entitySegs(r) ?? [];
  const out: { p: P2; a: number }[] = [];
  let acc = 0, i = 0;
  for (const d of ds) {
    while (i < segs.length && acc + segLength(segs[i]) < d - 1e-9) { acc += segLength(segs[i]); i++; }
    if (i >= segs.length) break;
    const s = segs[i], t = (d - acc) / (segLength(s) || 1);
    const p = segPoint(s, t);
    const a = s.k === 'line' ? ang(s.a, s.b) : s.a0 + s.sweep * t + Math.sign(s.sweep) * Math.PI / 2;
    out.push({ p, a });
  }
  return out;
}
const totalLength = (r: DxfRecord) => (entitySegs(r) ?? []).reduce((a, s) => a + segLength(s), 0);
const isClosedCurve = (r: DxfRecord) => r.type === 'CIRCLE' || (r.type === 'LWPOLYLINE' && lwClosed(r));
async function divideMeasure(app: App, measure: boolean) {
  const sel = await app.getEntity(measure ? 'Select object to measure' : 'Select object to divide', EDITABLE);
  if (!sel) return;
  const L = totalLength(sel.rec);
  let block: { name: string; align: boolean } | null = null;
  const ask = async (): Promise<number | null> => {
    const v = measure ? await askDist(app, 'Specify length of segment or [Block]', undefined, undefined, ['Block']) : await askDist(app, 'Enter the number of segments or [Block]', undefined, undefined, ['Block']);
    if (v === 'Block') {
      const names = app.doc.blocks.map((b) => b.begin.str(2)).filter((n) => n && !n.startsWith('*'));
      const n = ((await app.getText(measure ? 'Enter name of block to insert' : 'Enter name of block to insert')) ?? '').trim();
      const name = names.find((x) => x.toUpperCase() === n.toUpperCase());
      if (!name) { app.log(`Block "${n}" not found.`, 'warn'); return null; }
      block = { name, align: await askYesNo(app, 'Align block with object?', true) };
      const v2 = measure ? await askDist(app, 'Specify length of segment') : await askDist(app, 'Enter the number of segments');
      return typeof v2 === 'number' ? v2 : null;
    }
    return typeof v === 'number' ? v : null;
  };
  const v = await ask();
  if (v === null || v <= 0) return;
  const ds: number[] = [];
  if (measure) { for (let d = v; d < L - 1e-9; d += v) ds.push(d); }
  else {
    const n = Math.round(v);
    if (n < 2 || n > 32767) return app.log('Enter an integer between 2 and 32767.', 'warn');
    for (let i = 1; i < n; i++) ds.push((L * i) / n);
    if (isClosedCurve(sel.rec)) ds.push(0);
  }
  const pts = along(sel.rec, ds);
  const B = block as { name: string; align: boolean } | null;
  const recs = pts.map(({ p, a }) => (B ? newInsert(app.doc, B.name, p, 1, B.align ? a / DEG : 0, P(app)) : newPoint(app.doc, p, P(app))));
  app.editor.add(recs, measure ? 'Measure' : 'Divide');
  app.log(`${recs.length} ${B ? 'blocks' : 'points'} placed.`);
}

// ---- MATCHPROP --------------------------------------------------------------------------------------------------
async function matchpropCmd(app: App) {
  const src = await app.getEntity('Select source object', () => true);
  if (!src) return;
  app.log('Current active settings: Color Layer Ltype Ltscale Lineweight Thickness Text Dim Hatch Polyline');
  const S = src.rec;
  const COPY = [8, 62, 420, 6, 48, 370, 39];
  for (;;) {
    const d = await app.getEntityOr('Select destination object(s) or [Settings]', (r) => r !== S, ['Settings']);
    if (d === null) return;
    if (d === 'Settings') { app.log('All the properties above are matched (layer, colour, linetype and scale, lineweight, thickness, text style and height, dimension style, hatch pattern, scale and angle).'); continue; }
    if (typeof d === 'string') continue;
    const D = d.rec;
    app.editor.change('Match properties', (k) => {
      k.touch(D);
      for (const c of COPY) {
        if (S.has(c)) D.set(c, S.get(c)!);
        else if (c !== 8 && D.has(c)) D.groups = D.groups.filter((g) => g.code !== c);
      }
      if ((S.type === 'TEXT' || S.type === 'MTEXT') && (D.type === 'TEXT' || D.type === 'MTEXT')) { if (S.has(7)) D.set(7, S.get(7)!); D.set(40, S.num(40, 1)); }
      if (S.type === 'DIMENSION' && D.type === 'DIMENSION') { D.set(3, S.str(3)); k.regen(D); }
      if (S.type === 'HATCH' && D.type === 'HATCH') {
        // the pattern part (75 style ... up to the seed points 98) and the name / solid flag; the boundary stays
        const part = (r: DxfRecord) => { const g = r.groups; const i = g.findIndex((x) => x.code === 75); let j = g.findIndex((x, k) => k > i && x.code === 98); if (j < 0) j = g.length; return [i, j]; };
        const [si, sj] = part(S), [di, dj] = part(D);
        if (si >= 0 && di >= 0) {
          D.groups.splice(di, dj - di, ...S.groups.slice(si, sj).map((g) => ({ ...g })));
          if (S.has(2)) D.set(2, S.get(2)!);
          if (S.has(70)) D.set(70, S.get(70)!);
        }
      }
    });
  }
}

// ---- DRAWORDER ------------------------------------------------------------------------------------------------------
async function draworderCmd(app: App) {
  const sel = await app.getSelection('Select objects');
  if (!sel.length) return;
  const o = await app.getPoint('Enter object ordering option [Above objects/Under objects/Front/Back] <Back>', { keywords: ['Above objects', 'Under objects', 'Front', 'Back'], allowEmpty: true });
  let ref: DxfRecord[] = [];
  if (o === 'Above objects' || o === 'Under objects') {
    app.clearSelection();
    ref = await app.getSelection('Select reference objects');
    if (!ref.length) return;
  }
  const set = new Set(sel);
  app.editor.change('Draw order', (k) => {
    const ents = k.tx.touchArray(k.doc.entities);
    const moving = ents.filter((e) => set.has(e));
    const rest = ents.filter((e) => !set.has(e));
    let at = o === 'Front' ? rest.length : 0;
    if (ref.length) {
      const idx = ref.map((r) => rest.indexOf(r)).filter((i) => i >= 0);
      at = o === 'Above objects' ? Math.max(...idx) + 1 : Math.min(...idx);
    }
    rest.splice(at, 0, ...moving);
    ents.length = 0;
    for (const e of rest) ents.push(e);
    k.tx.global = true;
  });
  app.clearSelection();
}

// ---- ERASE / OOPS --------------------------------------------------------------------------------------------------
const lastErased = new WeakMap<App, DxfRecord[]>();
async function eraseCmd(app: App) {
  const sel = await app.getSelection();
  if (!sel.length) return;
  app.editor.erase(sel);
  lastErased.set(app, sel);
  app.log(`${sel.length} found`);
  app.clearSelection();
}
async function oopsCmd(app: App) {
  const recs = (lastErased.get(app) ?? []).filter((r) => !app.doc.entities.includes(r));
  if (!recs.length) return app.log('Nothing to restore.');
  app.editor.add(recs, 'Oops');
  lastErased.delete(app);
  app.log(`${recs.length} object(s) restored.`);
}

// ---- TEXTEDIT (DDEDIT) -----------------------------------------------------------------------------------------------
async function texteditCmd(app: App) {
  let edits = 0;
  for (;;) {
    const s = await app.getEntityOr('Select an annotation object or [Undo]', isEditableText, ['Undo']);
    if (s === null) return;
    if (s === 'Undo') { if (edits) { app.editor.undo(); edits--; } continue; }
    if (typeof s === 'string') continue;
    if (await openTextEditor(app, s.rec)) edits++;
  }
}

// ---- GROUP / UNGROUP ------------------------------------------------------------------------------------------------
async function pickGroup(app: App) {
  const groups = listGroups(app.doc);
  if (!groups.length) { app.log('This drawing has no groups.'); return null; }
  const v = await app.getEntityOr('Select a group or [Name]', (r) => groupsOf(app.doc, r).length > 0, ['Name']);
  if (v === null) return null;
  if (v === 'Name') {
    const n = ((await app.getText('Enter a group name or [?]')) ?? '').trim();
    if (n === '?') { app.log(`Groups: ${groups.map((g) => g.name).join(', ')}`); return null; }
    return groups.find((g) => g.name.toUpperCase() === n.toUpperCase()) ?? (app.log(`Group "${n}" not found.`, 'warn'), null);
  }
  return typeof v === 'string' ? null : groupsOf(app.doc, v.rec)[0];
}
async function groupCmd(app: App) {
  const o = await app.getPoint('Enter a group option [?/Order/Add/Remove/Explode/REName/Selectable/Create] <Create>', { keywords: ['?', 'Order', 'Add', 'Remove', 'Explode', 'REName', 'Selectable', 'Create'], allowEmpty: true });
  if (o === '?') {
    const gs = listGroups(app.doc);
    return app.log(gs.length ? gs.map((g) => `${g.name}: ${g.members.length} object(s)${g.selectable ? '' : ' (not selectable)'}`).join(' | ') : 'This drawing has no groups.');
  }
  if (o === null || o === 'Create') {
    let name = '';
    for (;;) {
      name = ((await app.getText('Enter a group name or [?]')) ?? '').trim();
      if (name === '?') { app.log(`Groups: ${listGroups(app.doc).map((g) => g.name).join(', ') || '(none)'}`); continue; }
      if (name && listGroups(app.doc).some((g) => g.name.toUpperCase() === name.toUpperCase())) { app.log(`Group "${name}" already exists.`, 'warn'); continue; }
      break;
    }
    const desc = name ? '' : '';
    const sel = await app.getSelection('Select objects');
    if (!sel.length) return;
    const g = app.editor.change('Group', (k) => createGroup(k.doc, name || '*', sel, k.tx, desc));
    app.clearSelection();
    return app.log(g ? `Group "${name || 'unnamed'}" created with ${sel.length} object(s).` : 'Groups need an AutoCAD 2000 or later drawing.', g ? '' : 'warn');
  }
  const g = await pickGroup(app);
  if (!g) return;
  if (o === 'Order') {
    const n = g.members.length;
    const from = await askDist(app, `Enter position number of the object to reorder (0-${n - 1})`);
    const to = await askDist(app, `Replace at position <0-${n - 1}>`);
    const cnt = await askDist(app, 'Number of objects to re-order', 1);
    if (typeof from !== 'number' || typeof to !== 'number' || typeof cnt !== 'number') return;
    app.editor.change('Group order', (k) => {
      k.touch(g.rec);
      const hs = g.rec.groups.filter((x) => x.code === 340);
      const moved = hs.splice(Math.round(from), Math.round(cnt));
      hs.splice(Math.round(to), 0, ...moved);
      g.rec.groups = [...g.rec.groups.filter((x) => x.code !== 340), ...hs];
    });
    return app.log(`Group "${g.name}" reordered.`);
  }
  if (o === 'Add' || o === 'Remove') {
    app.clearSelection();
    const sel = await app.getSelection(o === 'Add' ? 'Select objects to add to group' : 'Select objects to remove from group');
    const n = app.editor.change(o === 'Add' ? 'Add to group' : 'Remove from group', (k) => (o === 'Add' ? addToGroup(g, sel, k.tx) : removeFromGroup(g, sel, k.tx)));
    app.clearSelection();
    return app.log(`${n} object(s) ${o === 'Add' ? 'added to' : 'removed from'} "${g.name}".`);
  }
  if (o === 'Explode') { app.editor.change('Ungroup', (k) => explodeGroup(k.doc, g, k.tx)); return app.log(`Group "${g.name}" exploded.`); }
  if (o === 'REName') {
    const n = ((await app.getText(`Enter new name for group or [?] <${g.name}>`, g.name)) ?? '').trim();
    if (n && n !== g.name) app.editor.change('Rename group', (k) => renameGroup(k.doc, g, n, k.tx));
    return;
  }
  if (o === 'Selectable') {
    const on = await askYesNo(app, `This group is ${g.selectable ? 'selectable' : 'not selectable'}. Do you want to change it?`, true);
    if (on) app.editor.change('Group selectable', (k) => setSelectable(g, !g.selectable, k.tx));
  }
}
async function ungroupCmd(app: App) {
  const g = await pickGroup(app);
  if (!g) return;
  app.editor.change('Ungroup', (k) => explodeGroup(k.doc, g, k.tx));
  app.log(`Group "${g.name}" has been exploded.`);
}

// ---- WBLOCK ----------------------------------------------------------------------------------------------------------
async function wblockCmd(app: App) {
  const def = (app.filePath ?? app.fileName).replace(/\.(dxf|dwg)$/i, '') + '_wblock.dxf';
  const file = ((await app.getText(`Enter name of output file <${def}>`, def)) ?? '').trim() || def;
  const names = app.doc.blocks.map((b) => b.begin.str(2)).filter((n) => n && !n.startsWith('*'));
  const v = ((await app.getText('Enter name of existing block or [= (block=output file)/* (whole drawing)] <define new drawing>')) ?? '').trim();
  let keep: Set<DxfRecord> | null = null;
  let base: P2 = [0, 0];
  let blockName: string | null = null;
  if (v === '*') keep = null;
  else if (v) {
    const want = v === '=' ? file.replace(/^.*[\\/]/, '').replace(/\.dxf$/i, '') : v;
    blockName = names.find((n) => n.toUpperCase() === want.toUpperCase()) ?? null;
    if (!blockName) return app.log(`Block "${want}" not found.`, 'warn');
  } else {
    base = await needPoint(app, 'Specify insertion base point');
    const sel = await app.getSelection('Select objects');
    if (!sel.length) return;
    keep = new Set(sel);
    app.clearSelection();
  }
  // a copy of this drawing with only the chosen objects in model space (tables and blocks stay, as a starting point)
  const copy = parseDxf(writeDxf(app.doc));
  const keepHandles = keep ? new Set([...keep].map((r) => r.handle)) : null;
  if (blockName) {
    const blk = copy.block(blockName)!;
    const ents = copy.entities;
    const ms = copy.modelSpaceHandle;
    // the block's objects become the new drawing's model space
    for (const e of blk.entities) if (ms && e.has(330)) e.set(330, ms);
    ents.splice(0, ents.length, ...blk.entities);
    const bp = blk.begin.point(10);
    base = [bp[0], bp[1]];
  } else if (keepHandles) {
    const ents = copy.entities;
    const kept = ents.filter((e) => keepHandles.has(e.handle));
    ents.splice(0, ents.length, ...kept);
  }
  const w = W(app, base);
  setHeaderGroups(copy, '$INSBASE', [group(10, w[0]), group(20, w[1]), group(30, w[2])], new Tx('Wblock'));
  const data = new TextEncoder().encode(writeDxf(copy));
  if (desktop) {
    const r = await desktop.saveFileAs(file.endsWith('.dxf') ? file : file + '.dxf', data);
    return app.log(r ? `Wrote ${r.path} (${copy.entities.length} object(s)).` : 'Not written.');
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([data], { type: 'application/dxf' }));
  a.download = file.replace(/^.*[\\/]/, '').replace(/(\.dxf)?$/i, '.dxf');
  a.click();
  app.log(`Wrote ${a.download} (${copy.entities.length} object(s)).`);
}

// ---- PURGE -----------------------------------------------------------------------------------------------------------
async function purgeCmd(app: App) {
  const kinds = ['Blocks', 'Dimstyles', 'LAyers', 'LTypes', 'STyles', 'Zero-length geometry', 'Empty text objects', 'All'];
  const o = await app.getPoint(`Enter type of unused objects to purge [${kinds.join('/')}]`, { keywords: kinds });
  if (typeof o !== 'string') return;
  const pattern = o === 'Zero-length geometry' || o === 'Empty text objects' ? '*' : (((await app.getText('Enter name(s) to purge <*>', '*')) ?? '*').trim() || '*');
  const verify = o === 'Zero-length geometry' || o === 'Empty text objects' ? false : await askYesNo(app, 'Verify each name to be purged?', true);
  const re = new RegExp('^' + pattern.split(',').map((p) => p.trim().replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.')).join('|') + '$', 'i');
  const doc = app.doc;
  const all = [...doc.allRecords()];
  const used = (code: number, name: string) => all.some((r) => r.str(code).toUpperCase() === name.toUpperCase());
  const candidates: { kind: string; name: string; remove: (tx: Parameters<Parameters<App['editor']['history']['run']>[1]>[0]) => void }[] = [];
  const table = (t: string, code: number, keep: string[], kind: string) => {
    const tb = doc.table(t);
    if (!tb) return;
    for (const e of tb.entries) {
      const n = e.str(2);
      if (!n || keep.some((k) => k.toUpperCase() === n.toUpperCase()) || !re.test(n) || used(code, n)) continue;
      candidates.push({ kind, name: n, remove: (tx) => { const arr = tx.touchArray(tb.entries); arr.splice(arr.indexOf(e), 1); tx.global = true; } });
    }
  };
  const want = (k: string) => o === 'All' || o === k;
  if (want('LAyers')) table('LAYER', 8, ['0', 'Defpoints', app.currentLayer], 'layer');
  if (want('LTypes')) table('LTYPE', 6, ['ByLayer', 'ByBlock', 'Continuous'], 'linetype');
  if (want('STyles')) table('STYLE', 7, ['Standard'], 'text style');
  if (want('Dimstyles')) table('DIMSTYLE', 3, ['Standard', doc.headerValue('$DIMSTYLE') ?? ''], 'dimension style');
  if (want('Blocks')) {
    for (const b of doc.blocks) {
      const n = b.begin.str(2);
      if (!n || n.startsWith('*') || !re.test(n) || all.some((r) => r.type === 'INSERT' && r.str(2).toUpperCase() === n.toUpperCase())) continue;
      candidates.push({ kind: 'block', name: n, remove: (tx) => {
        const arr = tx.touchArray(doc.blocks); arr.splice(arr.indexOf(b), 1);
        const br = doc.table('BLOCK_RECORD');
        const rec = br?.entries.find((e) => e.str(2).toUpperCase() === n.toUpperCase());
        if (br && rec) { const a2 = tx.touchArray(br.entries); a2.splice(a2.indexOf(rec), 1); }
        tx.global = true;
      } });
    }
  }
  let zero: DxfRecord[] = [];
  if (want('Zero-length geometry')) zero = doc.entities.filter((r) => (r.type === 'LINE' && dist([r.point(10)[0], r.point(10)[1]], [r.point(11)[0], r.point(11)[1]]) < 1e-12) || ((r.type === 'ARC' || r.type === 'CIRCLE') && r.num(40, 0) <= 0));
  if (want('Empty text objects')) zero.push(...doc.entities.filter((r) => (r.type === 'TEXT' || r.type === 'MTEXT') && !(r.get(1) ?? '').trim() && !r.has(3)));
  const chosen: typeof candidates = [];
  for (const c of candidates) if (!verify || (await askYesNo(app, `Purge ${c.kind} "${c.name}"?`, false))) chosen.push(c);
  if (!chosen.length && !zero.length) return app.log('No unreferenced objects found.');
  app.editor.change('Purge', (k) => {
    for (const c of chosen) c.remove(k.tx);
    for (const r of zero) k.remove(r);
    k.doc.invalidateHandles();
  });
  app.log([...chosen.map((c) => `Deleting ${c.kind} "${c.name}".`), zero.length ? `${zero.length} zero-length or empty object(s) deleted.` : ''].filter(Boolean).join(' '));
}

// ---- AREA / DIST / ID ------------------------------------------------------------------------------------------------
async function areaCmd(app: App) {
  let mode: 'single' | 'add' | 'sub' = 'single';
  let total = 0;
  const measurePts = async (): Promise<{ a: number; p: number } | null> => {
    const v = await app.getPoint(mode === 'single' ? 'Specify first corner point or [Object/Add area/Subtract area] <Object>' : 'Specify first corner point or [Object/Subtract area]', {
      keywords: mode === 'single' ? ['Object', 'Add area', 'Subtract area'] : mode === 'add' ? ['Object', 'Subtract area'] : ['Object', 'Add area'], allowEmpty: true,
    });
    if (v === 'Add area') { mode = 'add'; return { a: NaN, p: 0 }; }
    if (v === 'Subtract area') { mode = 'sub'; return { a: NaN, p: 0 }; }
    if (v === null && mode !== 'single') return null;
    if (v === null || v === 'Object') {
      const s = await app.getEntity('Select objects', (r) => ['CIRCLE', 'LWPOLYLINE', 'ARC', 'ELLIPSE', 'LINE'].includes(r.type));
      if (!s) return null;
      const loop = closedLoops(app).find((l) => l.rec === s.rec);
      const segs = entitySegs(s.rec) ?? [];
      const per = segs.reduce((x, g) => x + segLength(g), 0);
      if (!loop) { const poly: P2[] = []; for (const g of segs) for (let i = 0; i < 32; i++) poly.push(segPoint(g, i / 32)); return { a: polyArea(poly), p: per }; }
      return { a: s.rec.type === 'CIRCLE' ? Math.PI * s.rec.num(40, 0) ** 2 : polyArea(loop.poly.length > 64 ? loop.poly : (() => { const pp: P2[] = []; for (const g of segs) for (let i = 0; i < 64; i++) pp.push(segPoint(g, i / 64)); return pp; })()), p: per };
    }
    if (!isPoint(v)) return null;
    const pts: P2[] = [v];
    for (;;) {
      const q = await app.getPoint('Specify next point or [Undo] <Total>', { base: pts[pts.length - 1], allowEmpty: true, keywords: ['Undo'], preview: (p) => [pline(app.ucs, [...pts, p], true)] });
      if (q === null) break;
      if (q === 'Undo') { if (pts.length > 1) pts.pop(); continue; }
      if (isPoint(q)) pts.push(q);
    }
    const per = pts.reduce((x, p, i) => x + dist(p, pts[(i + 1) % pts.length]), 0);
    return { a: polyArea(pts), p: per };
  };
  for (;;) {
    const r = await measurePts();
    if (r === null) break;
    if (Number.isNaN(r.a)) continue;
    app.log(`Area = ${fmt(r.a)}, Perimeter = ${fmt(r.p)}`);
    if (mode === 'single') return;
    total += mode === 'add' ? r.a : -r.a;
    app.log(`Total area = ${fmt(total)}`);
  }
  if (mode !== 'single') app.log(`Total area = ${fmt(total)}`);
}
async function distCmd(app: App) {
  const a = await needPoint(app, 'Specify first point');
  const v = await app.getPoint('Specify second point or [Multiple points]', { base: a, keywords: ['Multiple points'], preview: (p) => [pline(app.ucs, [a, p])] });
  const report = (p: P2, q: P2) => {
    const dx = q[0] - p[0], dy = q[1] - p[1];
    app.log(`Distance = ${fmt(Math.hypot(dx, dy))},  Angle in XY Plane = ${fmt(((Math.atan2(dy, dx) / DEG) + 360) % 360)},  Angle from XY Plane = 0`);
    app.log(`Delta X = ${fmt(dx)},  Delta Y = ${fmt(dy)},  Delta Z = 0`);
  };
  if (isPoint(v)) return report(a, v);
  if (v !== 'Multiple points') return;
  const pts: P2[] = [a];
  for (;;) {
    const q = await app.getPoint('Specify next point or [Undo/Total] <Total>', { base: pts[pts.length - 1], allowEmpty: true, keywords: ['Undo', 'Total'], preview: (p) => [pline(app.ucs, [...pts, p])] });
    if (q === null || q === 'Total') break;
    if (q === 'Undo') { if (pts.length > 1) pts.pop(); continue; }
    if (isPoint(q)) { pts.push(q); app.log(`Distance = ${fmt(pts.slice(1).reduce((x, p, i) => x + dist(pts[i], p), 0))}`); }
  }
  app.log(`Distance = ${fmt(pts.slice(1).reduce((x, p, i) => x + dist(pts[i], p), 0))}`);
}
async function idCmd(app: App) {
  const p = await needPoint(app, 'Specify point');
  const w = W(app, p);
  app.log(`X = ${fmt(p[0])}     Y = ${fmt(p[1])}     Z = ${fmt(w[2])}`);
}

// ---- ZOOM --------------------------------------------------------------------------------------------------------
const zoomHistory = new WeakMap<App, App['view'][]>();
function setView(app: App, v: App['view']) {
  const h = zoomHistory.get(app) ?? [];
  h.push({ ...app.view });
  if (h.length > 50) h.shift();
  zoomHistory.set(app, h);
  app.view = v;
  app.autoFit = false;
  app.redraw();
}
const camBox = (app: App, pts: P2[]): [number, number, number, number] => {
  const c = pts.map((p) => project(app.scene.rot, W(app, p)));
  return [Math.min(...c.map((q) => q[0])), Math.min(...c.map((q) => q[1])), Math.max(...c.map((q) => q[0])), Math.max(...c.map((q) => q[1]))];
};
async function zoomCmd(app: App) {
  const v = await app.getPoint('Specify corner of window, enter a scale factor (nX or nXP), or [All/Center/Dynamic/Extents/Previous/Scale/Window/Object] <real time>', {
    keywords: ['All', 'Center', 'Dynamic', 'Extents', 'Previous', 'Scale', 'Window', 'Object'], allowEmpty: true, rawNumber: true, noSnap: true,
  });
  const scaleBy = (t: string) => {
    const m = /^([\d.]+)\s*(x|xp)?$/i.exec(t.trim());
    if (!m || !(Number(m[1]) > 0)) return false;
    setView(app, { ...app.view, s: app.view.s * Number(m[1]) });
    return true;
  };
  if (v === null) {
    // real time: drag up to zoom in, down to zoom out
    app.zoomMode = true;
    app.log('Press ESC or ENTER to exit, or right-click to display shortcut menu.');
    try { await app.getText('Drag up or down to zoom; Esc or Enter to exit'); } finally { app.zoomMode = false; }
    return;
  }
  if (v === 'All' || v === 'Extents') { const before = { ...app.view }; app.zoomExtents(); const h = zoomHistory.get(app) ?? []; h.push(before); zoomHistory.set(app, h); return; }
  if (v === 'Previous') {
    const h = zoomHistory.get(app);
    const p = h?.pop();
    if (!p) return app.log('No previous view saved.');
    app.view = { ...p, w: app.view.w, h: app.view.h };
    app.autoFit = false;
    return app.redraw();
  }
  if (v === 'Center') {
    const c = await needPoint(app, 'Specify center point', { noSnap: false });
    const hgt = app.view.h / app.view.s;
    const m = ((await app.getText(`Enter magnification or height <${fmt(hgt)}>`, String(hgt))) ?? '').trim();
    const cam = project(app.scene.rot, W(app, c));
    const mx = /^([\d.]+)\s*x$/i.exec(m);
    const s = mx ? app.view.s * Number(mx[1]) : Number(m) > 0 ? app.view.h / Number(m) : app.view.s;
    return setView(app, { ...app.view, cx: cam[0], cy: cam[1], s });
  }
  if (v === 'Scale') {
    const t = (await app.getText('Enter a scale factor (nX or nXP)')) ?? '';
    if (!scaleBy(t)) app.log('Requires a positive number, nX or nXP.', 'warn');
    return;
  }
  if (v === 'Object') {
    const sel = await app.getSelection('Select objects');
    const box: [number, number, number, number] = [Infinity, Infinity, -Infinity, -Infinity];
    for (const r of sel) { const b = app.scene.geomOf(r)?.bbox; if (b) { box[0] = Math.min(box[0], b[0]); box[1] = Math.min(box[1], b[1]); box[2] = Math.max(box[2], b[2]); box[3] = Math.max(box[3], b[3]); } }
    app.clearSelection();
    if (box[0] <= box[2]) setView(app, fitView(app.view, box));
    return;
  }
  let a: P2;
  if (v === 'Window' || v === 'Dynamic') {
    if (v === 'Dynamic') app.log('Dynamic: pick the two corners of the new view.');
    a = await needPoint(app, 'Specify first corner', { noSnap: true });
  } else if (isPoint(v)) a = v;
  else if (typeof v === 'string') { if (!scaleBy(v)) app.log('Invalid option.', 'warn'); return; }
  else return;
  const A = a;
  const b = await needPoint(app, 'Specify opposite corner', { noSnap: true, preview: (p) => [pline(app.ucs, [A, [p[0], A[1]], p, [A[0], p[1]]], true)] });
  setView(app, fitView(app.view, camBox(app, [A, b])));
}

// ---- LAYER (command line, as -LAYER) and layer tools ---------------------------------------------------------------------
function layerChange(app: App, label: string, fn: (layer: DxfRecord) => void, names: string[]) {
  app.editor.history.run(label, (tx) => {
    for (const n of names) {
      const l = app.doc.layer(n);
      if (!l) continue;
      tx.touch(l);
      fn(l);
    }
    tx.global = true;
  });
  app.scene.rebuildAll();
  app.emit(app.onDocument);
  app.redraw();
}
const setOn = (l: DxfRecord, on: boolean) => l.set(62, on ? Math.abs(l.num(62, 7)) : -Math.abs(l.num(62, 7)));
const setFrozen = (l: DxfRecord, f: boolean) => l.set(70, f ? l.num(70, 0) | 1 : l.num(70, 0) & ~1);
const layerNames = (app: App) => (app.doc.table('LAYER')?.entries ?? []).map((e) => e.str(2)).filter(Boolean);
const matchNames = (app: App, pattern: string) => {
  const re = new RegExp('^(' + pattern.split(',').map((p) => p.trim().replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.')).join('|') + ')$', 'i');
  return layerNames(app).filter((n) => re.test(n));
};

async function layerCmd(app: App) {
  app.log(`Current layer:  "${app.currentLayer}"`);
  const opts = ['?', 'Make', 'Set', 'New', 'ON', 'OFF', 'Color', 'Ltype', 'Freeze', 'Thaw', 'LOck', 'Unlock', 'stAte'];
  for (;;) {
    const o = await app.getPoint(`Enter an option [${opts.join('/')}]`, { keywords: opts, allowEmpty: true });
    if (o === null) return;
    if (o === '?') {
      const pat = ((await app.getText('Enter layer name(s) to list <*>', '*')) ?? '*').trim() || '*';
      for (const n of matchNames(app, pat)) {
        const l = app.doc.layer(n)!;
        app.log(`${n.padEnd(20)} ${l.num(62, 7) < 0 ? 'Off' : 'On '} ${l.num(70, 0) & 1 ? 'Frozen' : 'Thawed'} ${l.num(70, 0) & 4 ? 'Locked' : ''}  colour ${Math.abs(l.num(62, 7))}  ${l.str(6, 'Continuous')}`);
      }
      continue;
    }
    if (o === 'Make' || o === 'New') {
      const t = ((await app.getText(o === 'Make' ? `Enter name for new layer (becomes the current layer) <${app.currentLayer}>` : 'Enter name list for new layer(s)', o === 'Make' ? app.currentLayer : '')) ?? '').trim();
      if (!t) continue;
      const names = o === 'Make' ? [t] : t.split(',').map((x) => x.trim()).filter(Boolean);
      app.editor.history.run('New layer', (tx) => { for (const n of names) if (!app.doc.layer(n)) ensureLayer(app.doc, n, tx); });
      if (o === 'Make') app.currentLayer = app.doc.layer(t)?.str(2) ?? t;
      app.scene.rebuildAll();
      app.emit(app.onDocument);
      continue;
    }
    if (o === 'Set') {
      const t = ((await app.getText(`Enter layer name to make current or <select object>`)) ?? '').trim();
      let name = t;
      if (!t) { const s = await app.getEntity('Select object whose layer will become current', () => true); if (!s) continue; name = s.rec.layer; }
      const l = app.doc.layer(name);
      if (!l) { app.log(`Cannot find layer "${name}".`, 'warn'); continue; }
      app.currentLayer = l.str(2);
      app.emit(app.onDocument);
      continue;
    }
    const pat = async (msg: string) => ((await app.getText(msg)) ?? '').trim();
    if (o === 'ON' || o === 'OFF' || o === 'Freeze' || o === 'Thaw') {
      const p = await pat(`Enter name list of layer(s) to ${o === 'ON' ? 'turn on' : o === 'OFF' ? 'turn off' : o.toLowerCase()} or <select objects>`);
      let names: string[];
      if (!p) { app.clearSelection(); names = [...new Set((await app.getSelection('Select objects')).map((r) => r.layer))]; app.clearSelection(); } else names = matchNames(app, p);
      if ((o === 'OFF' || o === 'Freeze') && names.some((n) => n.toUpperCase() === app.currentLayer.toUpperCase())) {
        if (o === 'Freeze') { app.log('Cannot freeze the current layer.', 'warn'); names = names.filter((n) => n.toUpperCase() !== app.currentLayer.toUpperCase()); }
        else if (!(await askYesNo(app, 'Really want layer CURRENT layer off?', false))) names = names.filter((n) => n.toUpperCase() !== app.currentLayer.toUpperCase());
      }
      layerChange(app, `Layer ${o}`, (l) => (o === 'ON' || o === 'OFF' ? setOn(l, o === 'ON') : setFrozen(l, o === 'Freeze')), names);
      continue;
    }
    if (o === 'LOck' || o === 'Unlock') {
      const p = await pat(`Enter name list of layer(s) to ${o === 'LOck' ? 'lock' : 'unlock'} or <select objects>`);
      let names: string[];
      if (!p) { app.clearSelection(); names = [...new Set((await app.getSelection('Select objects')).map((r) => r.layer))]; app.clearSelection(); } else names = matchNames(app, p);
      layerChange(app, `Layer ${o}`, (l) => setLock(l, o === 'LOck'), names);
      continue;
    }
    if (o === 'stAte') { await layerState(app); continue; }
    if (o === 'Color') {
      const c = ((await app.getText('Enter color name or number (1-255)')) ?? '').trim();
      const NAMES: Record<string, number> = { RED: 1, YELLOW: 2, GREEN: 3, CYAN: 4, BLUE: 5, MAGENTA: 6, WHITE: 7 };
      const n = NAMES[c.toUpperCase()] ?? Number(c);
      if (!(n >= 1 && n <= 255)) { app.log('Enter a colour number 1-255 or a name (red, yellow, ...).', 'warn'); continue; }
      const p = (await pat(`Enter name list of layer(s) for color ${n} <${app.currentLayer}>`)) || app.currentLayer;
      layerChange(app, 'Layer colour', (l) => l.set(62, l.num(62, 7) < 0 ? -n : n), matchNames(app, p));
      continue;
    }
    if (o === 'Ltype') {
      const lt = ((await app.getText('Enter a loaded linetype name or [?] <Continuous>', 'Continuous')) ?? '').trim() || 'Continuous';
      const loaded = app.editor.loadLinetype(lt);
      if (!loaded) { app.log(`Linetype "${lt}" not found.`, 'warn'); continue; }
      const p = (await pat(`Enter name list of layer(s) for linetype "${loaded}" <${app.currentLayer}>`)) || app.currentLayer;
      layerChange(app, 'Layer linetype', (l) => l.set(6, loaded), matchNames(app, p));
    }
  }
}

const layIsoSaved = new WeakMap<App, Map<string, number>>();
async function layOnOff(app: App, kind: 'LAYOFF' | 'LAYFRZ') {
  for (;;) {
    const s = await app.getEntityOr(`Select an object on the layer to be ${kind === 'LAYOFF' ? 'turned off' : 'frozen'} or [Undo]`, () => true, ['Undo']);
    if (s === null) return;
    if (s === 'Undo') { app.editor.undo(); continue; }
    if (typeof s === 'string') continue;
    const n = s.rec.layer;
    if (kind === 'LAYFRZ' && n.toUpperCase() === app.currentLayer.toUpperCase()) { app.log('Cannot freeze the current layer.', 'warn'); continue; }
    layerChange(app, kind, (l) => (kind === 'LAYOFF' ? setOn(l, false) : setFrozen(l, true)), [n]);
    app.log(`Layer "${n}" has been ${kind === 'LAYOFF' ? 'turned off' : 'frozen'}.`);
  }
}
async function layisoCmd(app: App) {
  const sel = await app.getSelection('Select objects on the layer(s) to be isolated');
  if (!sel.length) return;
  const keep = new Set(sel.map((r) => r.layer.toUpperCase()));
  const saved = new Map<string, number>();
  for (const n of layerNames(app)) saved.set(n, app.doc.layer(n)!.num(62, 7));
  layIsoSaved.set(app, saved);
  layerChange(app, 'LAYISO', (l) => setOn(l, keep.has(l.str(2).toUpperCase())), layerNames(app));
  const cur = sel[0].layer;
  if (!keep.has(app.currentLayer.toUpperCase())) app.currentLayer = cur;
  app.clearSelection();
  app.log(`${keep.size} layer(s) isolated. Layer "${app.currentLayer}" is current.`);
}
async function layunisoCmd(app: App) {
  const saved = layIsoSaved.get(app);
  if (!saved) return app.log('No isolated layers to restore (use LAYISO first).');
  layerChange(app, 'LAYUNISO', (l) => { const v = saved.get(l.str(2)); if (v !== undefined) l.set(62, v); }, [...saved.keys()]);
  layIsoSaved.delete(app);
  app.log('Layers isolated by LAYISO are restored.');
}
async function laymchCmd(app: App) {
  const sel = await app.getSelection('Select objects to be changed');
  if (!sel.length) return;
  const v = await app.getEntityOr('Select object on destination layer or [Name]', () => true, ['Name']);
  let name: string | null = null;
  if (v === 'Name') name = ((await app.getText('Enter layer name')) ?? '').trim() || null;
  else if (v && typeof v !== 'string') name = v.rec.layer;
  if (!name || !app.doc.layer(name)) return app.log('Layer not found.', 'warn');
  app.editor.setGroup(sel, 8, app.doc.layer(name)!.str(2), 'Layer match');
  app.clearSelection();
  app.log(`${sel.length} object(s) changed to layer "${name}".`);
}
async function laycurCmd(app: App) {
  const sel = await app.getSelection('Select objects to be changed to the current layer');
  if (!sel.length) return;
  app.editor.setGroup(sel, 8, app.currentLayer, 'Change to current layer');
  app.clearSelection();
  app.log(`${sel.length} object(s) changed to layer "${app.currentLayer}" (the current layer).`);
}

// ---- OSNAP / -OSNAP ----------------------------------------------------------------------------------------------------
const SNAP_CODES: Record<string, SnapKind> = { END: 'endpoint', MID: 'midpoint', CEN: 'center', QUA: 'quadrant', INT: 'intersection', INS: 'insertion', NOD: 'node', NEA: 'nearest', PER: 'perpendicular', TAN: 'tangent', EXT: 'extension', PAR: 'parallel' };
async function osnapCl(app: App) {
  const cur = Object.entries(SNAP_CODES).filter(([, k]) => app.opts.snapModes.includes(k)).map(([c]) => c).join(',') || 'NONe';
  const t = ((await app.getText(`Current osnap modes: ${cur}  Enter list of object snap modes`, cur)) ?? '').trim().toUpperCase();
  if (!t) return;
  if (/^(NON|NONE|OFF)$/.test(t)) { app.snapOn = false; app.emit(app.onView); return app.log('<Osnap off>'); }
  const modes = t.split(/[,\s]+/).map((c) => SNAP_CODES[c.slice(0, 3)]).filter(Boolean);
  if (!modes.length) return app.log('Use END, MID, CEN, QUA, INT, INS, NOD, NEA, PER, TAN, EXT, PAR (comma separated) or NONe.', 'warn');
  app.setOption('snapModes', [...new Set(modes)]);
  app.snapOn = true;
  app.emit(app.onView);
}

// ---- SNAP / GRID (command line) -------------------------------------------------------------------------------------
async function snapCmd(app: App) {
  const o = app.opts;
  const v = await app.getPoint(`Specify snap spacing or [ON/OFF/Aspect] <${fmt(o.snapX)}>`, { keywords: ['ON', 'OFF', 'Aspect'], allowEmpty: true, rawNumber: true });
  if (v === null) return;
  if (v === 'ON' || v === 'OFF') { app.gridSnapOn = v === 'ON'; app.emit(app.onView); return app.log(`<Snap ${v === 'ON' ? 'on' : 'off'}>`); }
  if (v === 'Aspect') {
    const x = await askDist(app, 'Specify horizontal spacing', o.snapX);
    const y = await askDist(app, 'Specify vertical spacing', o.snapY);
    if (typeof x === 'number' && x > 0) app.setOption('snapX', x);
    if (typeof y === 'number' && y > 0) app.setOption('snapY', y);
  } else if (typeof v === 'string' && Number(v) > 0) { app.setOption('snapX', Number(v)); app.setOption('snapY', Number(v)); }
  else if (typeof v === 'string') return app.log('Requires a positive number or an option keyword.', 'warn');
  app.gridSnapOn = true;
  app.emit(app.onView);
}
async function gridCmd(app: App) {
  const o = app.opts;
  const v = await app.getPoint(`Specify grid spacing(X) or [ON/OFF/Snap/Major/Aspect] <${fmt(o.gridX)}>`, { keywords: ['ON', 'OFF', 'Snap', 'Major', 'Aspect'], allowEmpty: true, rawNumber: true });
  if (v === null) return;
  if (v === 'ON' || v === 'OFF') { app.gridOn = v === 'ON'; app.emit(app.onView); app.redraw(); return; }
  if (v === 'Snap') { app.setOption('gridX', o.snapX); app.setOption('gridY', o.snapY); }
  else if (v === 'Major') {
    const n = await app.getText(`Specify the number of grid divisions per major grid line <${o.gridMajor}>`, String(o.gridMajor));
    if (n && Number(n) >= 1) app.setOption('gridMajor', Math.round(Number(n)));
  } else if (v === 'Aspect') {
    const x = await askDist(app, 'Specify the horizontal spacing(X)', o.gridX);
    const y = await askDist(app, 'Specify the vertical spacing(Y)', o.gridY);
    if (typeof x === 'number' && x > 0) app.setOption('gridX', x);
    if (typeof y === 'number' && y > 0) app.setOption('gridY', y);
  } else if (typeof v === 'string' && Number(v) > 0) { app.setOption('gridX', Number(v)); app.setOption('gridY', Number(v)); }
  else if (typeof v === 'string') return app.log('Requires a positive number or an option keyword.', 'warn');
  app.gridOn = true;
  app.emit(app.onView);
  app.redraw();
}

// ---- -LWEIGHT / -STYLE (command line) ----------------------------------------------------------------------------------
async function lweightCl(app: App) {
  for (;;) {
    const t = ((await app.getText(`Current lineweight for new objects: ${lwLabel(app.currentLineweight)}  Enter default lineweight for new objects or [?]`)) ?? '').trim();
    if (!t) return;
    if (t === '?') { app.log(`ByLayer, ByBlock, Default, ${LINEWEIGHTS.filter((v) => v >= 0).map((v) => (v / 100).toFixed(2)).join(', ')} (mm)`); continue; }
    const named: Record<string, number> = { BYLAYER: -1, BYBLOCK: -2, DEFAULT: -3 };
    const up = t.toUpperCase().replace(/MM$/, '').trim();
    const v = named[up] ?? (Number(up) >= 0 ? Math.round(Number(up) * 100) : NaN);
    const near = Number.isNaN(v) ? undefined : v < 0 ? v : LINEWEIGHTS.filter((x) => x >= 0).reduce((a, b) => (Math.abs(b - v) < Math.abs(a - v) ? b : a));
    if (near === undefined) { app.log('Enter a lineweight in mm, ByLayer, ByBlock or Default.', 'warn'); continue; }
    app.setCurrentLineweight(near);
    return app.log(`New objects: lineweight ${lwLabel(near)}.`);
  }
}
async function styleCl(app: App) {
  const cur = currentTextStyle(app.doc);
  let name = '';
  for (;;) {
    name = ((await app.getText(`Enter name of text style or [?] <${cur}>`, cur)) ?? '').trim();
    if (name === '?') { app.log(`Text styles: ${listTextStyles(app.doc).join(', ')}`); continue; }
    break;
  }
  if (!name) return;
  const old = readTextStyle(app.doc, name);
  if (!old) app.log(`New style.`);
  const d = old ?? { name, font: 'txt.shx', bigFont: '', height: 0, widthFactor: 1, oblique: 0, backwards: false, upsideDown: false, bold: false, italic: false };
  d.font = ((await app.getText(`Specify full font name or font filename <${d.font}>`, d.font)) ?? '').trim() || d.font;
  const num = async (msg: string, def: number, ok: (n: number) => boolean) => {
    const t = ((await app.getText(`${msg} <${fmt(def)}>`, fmt(def))) ?? '').trim();
    return t && ok(Number(t)) ? Number(t) : def;
  };
  d.height = await num('Specify height of text', d.height, (n) => n >= 0);
  d.widthFactor = await num('Specify width factor', d.widthFactor, (n) => n > 0);
  d.oblique = await num('Specify obliquing angle', d.oblique, (n) => Math.abs(n) <= 85);
  d.backwards = await askYesNo(app, 'Display text backwards?', d.backwards);
  d.upsideDown = await askYesNo(app, 'Display text upside-down?', d.upsideDown);
  try {
    app.editor.styleTx('Text style', (tx) => { writeTextStyle(app.doc, { ...d, name: old?.name ?? name }, tx); setCurrentTextStyle(app.doc, old?.name ?? name, tx); });
    app.log(`"${old?.name ?? name}" is now the current text style.`);
  } catch (e) { app.log((e as Error).message, 'warn'); }
}

// ---- UNDO / U -------------------------------------------------------------------------------------------------------
const undoMarks = new WeakMap<App, number[]>();
const undoGroups = new WeakMap<App, number>();
async function undoCmd(app: App) {
  app.log('Current settings: Auto = On, Control = All, Combine = Yes, Layer = Yes');
  const v = await app.getPoint('Enter the number of operations to undo or [Auto/Control/BEgin/End/Mark/Back] <1>', {
    keywords: ['Auto', 'Control', 'BEgin', 'End', 'Mark', 'Back'], allowEmpty: true, rawNumber: true,
  });
  const undoN = (n: number) => { let k = 0; for (; k < n; k++) { const tx = app.editor.undo(); if (!tx) break; app.log(`Undo ${tx.label}`); } if (!k) app.log('Everything has been undone.'); };
  if (v === null) return undoN(1);
  if (v === 'Mark') {
    const m = undoMarks.get(app) ?? [];
    m.push(app.editor.history.depth);
    undoMarks.set(app, m);
    return app.log('Mark set.');
  }
  if (v === 'Back') {
    const m = undoMarks.get(app) ?? [];
    const to = m.pop() ?? 0;
    if (!m.length && to === 0 && !(await askYesNo(app, 'This will undo everything. OK?', true))) return;
    return undoN(Math.max(0, app.editor.history.depth - to));
  }
  if (v === 'BEgin') { undoGroups.set(app, app.editor.history.depth); return app.log('Group started: what you do until UNDO End is undone in one step.'); }
  if (v === 'End') {
    const from = undoGroups.get(app);
    if (from === undefined) return app.log('No UNDO BEgin to end.', 'warn');
    undoGroups.delete(app);
    const n = app.editor.history.group(from, 'Group');
    return app.log(`Group ended (${n} operation${n === 1 ? '' : 's'}).`);
  }
  if (v === 'Auto' || v === 'Control') return app.log(`${v}: every command is already undone as one step.`);
  const n = Math.round(Number(v));
  if (n > 0) return undoN(n);
  app.log('Requires a positive integer.', 'warn');
}

export const MORE_ZW_COMMANDS: CommandDef[] = [
  { name: 'ELLIPSE', aliases: ['EL'], help: 'Ellipse or elliptical arc: axis endpoints or [Arc/Center], other axis or [Rotation]', run: ellipseCmd },
  { name: 'POLYGON', aliases: ['POL'], help: 'Regular polygon: sides, centre or [Edge], [Inscribed in circle/Circumscribed about circle], radius', run: polygonCmd },
  { name: 'XLINE', aliases: ['XL'], help: 'Construction line: point or [Hor/Ver/Ang/Bisect/Offset], then through points', run: xlineCmd },
  { name: 'RAY', aliases: [], help: 'Ray: start point, then through points', run: rayCmd },
  { name: 'DONUT', aliases: ['DO', 'DOUGHNUT'], help: 'Filled ring: inside and outside diameters, then centres', run: donutCmd },
  { name: 'CHAMFER', aliases: ['CHA'], help: 'Chamfer lines: [Undo/Polyline/Distance/Angle/Trim/mEthod/Multiple]', run: chamferCmd },
  { name: 'BREAK', aliases: ['BR'], help: 'Break an object between two points: object, second point or [First point]', run: breakCmd },
  { name: 'LENGTHEN', aliases: ['LEN'], help: 'Change the length of lines and arcs: [DElta/Percent/Total/DYnamic]', run: lengthenCmd },
  { name: 'DIVIDE', aliases: ['DIV'], help: 'Points (or blocks) dividing an object into equal segments', run: (app) => divideMeasure(app, false) },
  { name: 'MEASURE', aliases: ['ME'], help: 'Points (or blocks) at a set distance along an object', run: (app) => divideMeasure(app, true) },
  { name: 'MATCHPROP', aliases: ['MA', 'PAINTER'], help: 'Copy properties from a source object to destination objects', run: matchpropCmd },
  { name: 'DRAWORDER', aliases: ['DR'], help: 'Draw order: [Above objects/Under objects/Front/Back]', run: draworderCmd },
  { name: 'ERASE', aliases: ['E', 'DEL'], help: 'Erase objects (OOPS brings back the last ones)', run: eraseCmd },
  { name: 'OOPS', aliases: ['OO'], help: 'Restore the objects erased last', run: oopsCmd },
  { name: 'TEXTEDIT', aliases: ['ED', 'DDEDIT', 'MTEDIT'], help: 'Edit text, multiline text or dimension text in the text editor box (also double-click): select objects one after another, [Undo]', run: texteditCmd },
  { name: 'GROUP', aliases: ['G', '-GROUP'], help: 'Groups: [?/Order/Add/Remove/Explode/REName/Selectable/Create]; picking a member selects the group', run: groupCmd },
  { name: 'UNGROUP', aliases: [], help: 'Remove a group (its objects stay)', run: ungroupCmd },
  { name: 'WBLOCK', aliases: ['W', '-WBLOCK'], help: 'Write objects, a block or the whole drawing to a new DXF file', run: wblockCmd },
  { name: 'PURGE', aliases: ['PU', '-PURGE'], help: 'Remove unused blocks, layers, linetypes, text and dimension styles, zero-length and empty objects', run: purgeCmd },
  { name: 'AREA', aliases: ['AA'], help: 'Area and perimeter: points or [Object/Add area/Subtract area]', run: areaCmd },
  { name: 'DIST', aliases: ['DI'], help: 'Distance and angle between points, or [Multiple points]', run: distCmd },
  { name: 'ID', aliases: [], help: 'Coordinates of a point', run: idCmd },
  { name: 'ZOOM', aliases: ['Z', 'ZE'], help: 'Zoom: window, nX, [All/Center/Dynamic/Extents/Previous/Scale/Window/Object], Enter = real time', run: (app) => zoomCmd(app) },
  { name: 'LAYER', aliases: ['LA', 'DDLMODES'], help: 'Layer Manager: new, delete, current, rename, on/off, freeze, lock, colour, linetype, lineweight, plot', run: async (app) => { openLayerManager(app); } },
  { name: '-LAYER', aliases: ['-LA', 'CLAYER'], help: 'Layers at the command line: [?/Make/Set/New/ON/OFF/Color/Ltype/Freeze/Thaw/LOck/Unlock/stAte]', run: layerCmd },
  { name: 'LINETYPE', aliases: ['LT', 'LTYPE', 'DDLTYPE'], help: 'Linetype Manager: load, delete, current, global and object scale', run: async (app) => { openLinetypeManager(app); } },
  { name: 'LWEIGHT', aliases: ['LW', 'LINEWEIGHT'], help: 'Lineweight Settings: current lineweight, units, display, default', run: async (app) => { openLineweightSettings(app); } },
  { name: '-LWEIGHT', aliases: ['-LW', 'CELWEIGHT'], help: 'Lineweight for new objects at the command line', run: lweightCl },
  { name: 'STYLE', aliases: ['ST', 'DDSTYLE'], help: 'Text Style: new, rename, delete, set current; font, height, width factor, oblique', run: async (app) => { openTextStyle(app); } },
  { name: '-STYLE', aliases: [], help: 'Text styles at the command line: name, font, height, width, oblique, backwards, upside-down', run: styleCl },
  { name: 'DSETTINGS', aliases: ['DS', 'SE', 'DDRMODES'], help: 'Drafting Settings: Snap and Grid, Polar Tracking, Object Snap', run: async (app) => { openDrafting(app); } },
  { name: 'SNAP', aliases: ['SN'], help: 'Snap spacing: spacing or [ON/OFF/Aspect] (F9)', run: snapCmd },
  { name: 'GRID', aliases: [], help: 'Grid display: spacing or [ON/OFF/Snap/Major/Aspect] (F7)', run: gridCmd },
  { name: 'LAYOFF', aliases: [], help: 'Turn off the layer of each object you pick', run: (app) => layOnOff(app, 'LAYOFF') },
  { name: 'LAYON', aliases: [], help: 'Turn on every layer', run: async (app) => { layerChange(app, 'LAYON', (l) => setOn(l, true), layerNames(app)); app.log('All layers have been turned on.'); } },
  { name: 'LAYFRZ', aliases: [], help: 'Freeze the layer of each object you pick', run: (app) => layOnOff(app, 'LAYFRZ') },
  { name: 'LAYTHW', aliases: [], help: 'Thaw every layer', run: async (app) => { layerChange(app, 'LAYTHW', (l) => setFrozen(l, false), layerNames(app)); app.log('All layers have been thawed.'); } },
  { name: 'LAYISO', aliases: [], help: 'Isolate the layers of the selected objects (others off)', run: layisoCmd },
  { name: 'LAYUNISO', aliases: [], help: 'Restore the layers turned off by LAYISO', run: layunisoCmd },
  { name: 'LAYMCH', aliases: [], help: 'Change objects to the layer of another object (or a named layer)', run: laymchCmd },
  { name: 'LAYCUR', aliases: [], help: 'Change objects to the current layer', run: laycurCmd },
  { name: 'OSNAP', aliases: ['OS', 'DDOSNAP'], help: 'Object snap settings (Drafting Settings, Object Snap tab)', run: async (app) => { openDrafting(app, 'Object Snap'); } },
  { name: '-OSNAP', aliases: ['-OS'], help: 'Object snap modes at the command line: END,MID,CEN,QUA,INT,INS,NOD,NEA,PER,TAN,EXT,PAR or NONe', run: osnapCl },
  { name: 'BOUNDARY', aliases: ['BO', '-BOUNDARY'], help: 'Closed polylines around the areas you pick inside (from any lines, arcs, circles and polylines)', run: boundaryCmd },
  { name: 'REVCLOUD', aliases: [], help: 'Revision cloud: [Arc length/Object/Rectangular/Polygonal/Freehand/Style]', run: revcloudCmd },
  { name: 'DIMJOGGED', aliases: ['JOG', 'DJO'], help: 'Jogged radius dimension: arc or circle, centre location override, dimension line location, jog location', run: dimjoggedCmd },
  { name: 'DIMBREAK', aliases: [], help: 'Break dimension lines where objects cross them: [Multiple], then objects or [Auto/Manual/Remove]', run: dimbreakCmd },
  { name: 'LAYLCK', aliases: [], help: 'Lock the layer of an object you pick (its objects can no longer be selected for editing)', run: (app) => laylckCmd(app, true) },
  { name: 'LAYULK', aliases: [], help: 'Unlock the layer of an object you pick', run: (app) => laylckCmd(app, false) },
  { name: 'UNDO', aliases: [], help: 'Undo: a number of steps or [Auto/Control/BEgin/End/Mark/Back]', run: undoCmd },
  { name: 'U', aliases: [], help: 'Undo the last operation (Ctrl+Z)', run: async (app) => { const tx = app.editor.undo(); app.log(tx ? `Undo ${tx.label}` : 'Everything has been undone.'); } },
];
export type { Group };
void DRAW_STATE;

// ---- BOUNDARY ------------------------------------------------------------------------------------------------------
async function boundaryCmd(app: App) {
  let made = 0;
  for (;;) {
    const v = await app.getPoint('Pick internal point', { allowEmpty: true });
    if (!isPoint(v)) break;
    const reg = regionAt(app, wxy(app, v));
    if (!reg) { app.log('Valid boundary not found.', 'warn'); continue; }
    const loops = [reg.outer, ...reg.islands];
    app.editor.add(loops.map((vs) => newPolylineVerts(app.doc, vs, true, P(app))), 'Boundary');
    made += loops.length;
  }
  app.log(`BOUNDARY created ${made} polyline${made === 1 ? '' : 's'}`);
}

// ---- REVCLOUD ------------------------------------------------------------------------------------------------------
const CLOUD = { min: 0, max: 0, style: 'Normal' as 'Normal' | 'Calligraphy', type: 'Rectangular' as 'Rectangular' | 'Polygonal' | 'Freehand' };
/** Revision cloud vertices along a closed (or open) path of WCS points: arcs about one arc length long, bulging outward. */
function cloudVerts(path: P2[], closed: boolean, len: number, reverse: boolean): PVert[] {
  const pts = closed ? [...path, path[0]] : path;
  let area = 0;
  for (let i = 0; i < path.length; i++) { const p = path[i], q = path[(i + 1) % path.length]; area += p[0] * q[1] - q[0] * p[1]; }
  const out: P2[] = [pts[0]];
  let carry = 0;
  for (let i = 0; i + 1 < pts.length; i++) {
    const a = pts[i], b = pts[i + 1], L = dist(a, b);
    let t = len - carry;
    while (t < L - 1e-9) { out.push([a[0] + (b[0] - a[0]) * (t / L), a[1] + (b[1] - a[1]) * (t / L)]); t += len; }
    carry = L - (t - len);
  }
  if (closed && out.length > 2 && dist(out[out.length - 1], pts[0]) < len * 0.3) out.pop();
  // outward: to the right of a counter-clockwise path (clockwise arcs), flipped by Reverse
  const sign = (area >= 0 ? -1 : 1) * (reverse ? -1 : 1);
  const b = sign * Math.tan((110 * DEG) / 4);
  return out.map((p, i) => ({ x: p[0], y: p[1], b: closed || i < out.length - 1 ? b : 0 }));
}
async function revcloudCmd(app: App) {
  if (!CLOUD.min) {
    const e = app.scene.computeExtents();
    const d = e ? Math.hypot(e[2] - e[0], e[3] - e[1]) : 100;
    CLOUD.min = CLOUD.max = +(d / 60).toPrecision(2) || 15;
  }
  const len = () => (CLOUD.min + CLOUD.max) / 2;
  const add = (path: P2[], closed: boolean, reverse = false) => {
    const vs = cloudVerts(path, closed, len(), reverse);
    if (vs.length < 2) return app.log('The cloud is too small for this arc length.', 'warn');
    const pl = newPolylineVerts(app.doc, vs, closed, P(app));
    if (CLOUD.style === 'Calligraphy') {
      // calligraphy: each arc starts thin and ends wide
      const w = len() * 0.15;
      pl.groups = pl.groups.flatMap((g) => (g.code === 20 ? [g, group(40, 0), group(41, w)] : [g]));
    }
    app.editor.add([pl], 'Revision cloud');
    app.log('Revision cloud finished.');
  };
  for (;;) {
    app.log(`Minimum arc length: ${fmt(CLOUD.min)}   Maximum arc length: ${fmt(CLOUD.max)}   Style: ${CLOUD.style}   Type: ${CLOUD.type}`);
    const v = await app.getPoint('Specify first corner point or [Arc length/Object/Rectangular/Polygonal/Freehand/Style] <Object>', {
      keywords: ['Arc length', 'Object', 'Rectangular', 'Polygonal', 'Freehand', 'Style'], allowEmpty: true,
    });
    if (v === 'Arc length') {
      const a = await askDist(app, 'Specify minimum length of arc', CLOUD.min);
      const b = await askDist(app, 'Specify maximum length of arc', typeof a === 'number' ? Math.max(a, CLOUD.max) : CLOUD.max);
      if (typeof a === 'number' && typeof b === 'number' && a > 0 && b >= a) Object.assign(CLOUD, { min: a, max: b });
      continue;
    }
    if (v === 'Style') {
      const s = await app.getPoint(`Select arc style [Normal/Calligraphy] <${CLOUD.style}>`, { keywords: ['Normal', 'Calligraphy'], allowEmpty: true });
      if (s === 'Normal' || s === 'Calligraphy') CLOUD.style = s;
      continue;
    }
    if (v === 'Rectangular' || v === 'Polygonal' || v === 'Freehand') { CLOUD.type = v; continue; }
    if (v === null || v === 'Object') {
      const s = await app.getEntity('Select object', (r) => (r.type === 'CIRCLE' || r.type === 'LWPOLYLINE') && planarXY(r));
      if (!s) return;
      const segs = entitySegs(s.rec) ?? [];
      const path: P2[] = [];
      for (const g of segs) { const n = g.k === 'arc' ? Math.max(8, Math.ceil(Math.abs(g.sweep) / (TAU / 64))) : 1; for (let i = 0; i < n; i++) path.push(segPoint(g, i / n)); }
      const closed = s.rec.type === 'CIRCLE' || lwClosed(s.rec);
      if (!closed) { const last = segs.at(-1); if (last) path.push(segPoint(last, 1)); }
      const rev = await askYesNo(app, 'Reverse direction', false);
      const vs = cloudVerts(path, closed, len(), rev);
      app.editor.change('Revision cloud', (k) => {
        const pl = newPolylineVerts(k.doc, vs, closed, { layer: s.rec.layer });
        copyProps(s.rec, pl);
        k.add(pl);
        k.remove(s.rec);
      });
      return app.log('Revision cloud finished.');
    }
    if (!isPoint(v)) return;
    const a = v;
    if (CLOUD.type === 'Rectangular') {
      const rect = (b: P2): P2[] => [a, [b[0], a[1]], b, [a[0], b[1]]];
      const b = await needPoint(app, 'Specify opposite corner', { base: a, preview: (p) => [pline(app.ucs, rect(p), true)] });
      return add(rect(b).map((p) => wxy(app, p)), true);
    }
    if (CLOUD.type === 'Polygonal') {
      const pts: P2[] = [a];
      for (;;) {
        const q = await app.getPoint(pts.length < 2 ? 'Specify next point' : 'Specify next point or [Undo]', { base: pts[pts.length - 1], allowEmpty: pts.length >= 2, keywords: ['Undo'], preview: (p) => [pline(app.ucs, [...pts, p], true)] });
        if (q === null) break;
        if (q === 'Undo') { if (pts.length > 1) pts.pop(); continue; }
        if (isPoint(q)) pts.push(q);
      }
      return add(pts.map((p) => wxy(app, p)), true);
    }
    // freehand: the cloud follows the cursor; it closes when the cursor comes back to the start
    app.log('Guide crosshairs along cloud path...');
    const path: P2[] = [a];
    const L = len();
    let closedUp = false;
    const q = await app.getPoint('Guide crosshairs along cloud path, click or Enter to finish', {
      allowEmpty: true, noSnap: true,
      preview: (p) => {
        const last = path[path.length - 1];
        if (dist(last, p) >= L) path.push(p);
        if (path.length > 4 && dist(p, a) < L * 0.6) closedUp = true;
        return [pline(app.ucs, [...path, p], false)];
      },
    });
    if (isPoint(q) && dist(path[path.length - 1], q) > 1e-9) path.push(q);
    if (path.length < 3) return app.log('Move the cursor along the path of the cloud.', 'warn');
    const closed = closedUp || (isPoint(q) && dist(q, a) < L);
    return add(path.map((p) => wxy(app, p)), closed);
  }
}

// ---- DIMJOGGED -----------------------------------------------------------------------------------------------------
async function dimjoggedCmd(app: App) {
  const sel = await app.getEntity('Select arc or circle', (r) => r.type === 'ARC' || r.type === 'CIRCLE');
  if (!sel) return;
  const { center, radius } = curveOf(sel.rec);
  const C: P2 = [center[0], center[1]];
  const o = await needPoint(app, 'Specify center location override');
  app.log(`Dimension text = ${fmt(radius)}`);
  const ts: { text?: string; textAngle?: number } = {};
  let loc: P2 | null = null;
  while (!loc) {
    const v = await app.getPoint('Specify dimension line location or [Mtext/Text/Angle]', { keywords: ['Mtext', 'Text', 'Angle'] });
    if (v === null) throw new CancelError('');
    if (isPoint(v)) loc = v;
    else if (v === 'Text' || v === 'Mtext') { const t = await app.getText(`Enter dimension text <${fmt(radius)}>`, '<>'); if (t !== null) ts.text = t === '<>' ? undefined : t; }
    else if (v === 'Angle') { const a = await askAngle(app, 'Specify angle of dimension text'); if (typeof a === 'number') ts.textAngle = a / DEG; }
  }
  const L = loc;
  const wo = W(app, o), wl = W(app, L);
  const d = Math.atan2(wl[1] - C[1], wl[0] - C[0]);
  const mid: P2 = [C[0] + Math.cos(d) * radius / 2, C[1] + Math.sin(d) * radius / 2];
  const make1 = (jw: [number, number, number], tx: Parameters<typeof newDimension>[4]) => {
    const rec = newDimension(app.doc, { kind: 'radius', center, radius, textPos: wl, ...ts, ...dimSizing(app) }, app.ucs, P(app), tx);
    ensureAppId(app.doc, JOG_APP, tx);
    writeJog(rec, { center: wo, jog: jw });
    regenDimension(app.doc, rec, tx);
    return rec;
  };
  const j = await needPoint(app, 'Specify jog location', { base: app.ucs.fromWcs([mid[0], mid[1], 0]).slice(0, 2) as P2 });
  const wj = W(app, j);
  app.editor.change('Jogged dimension', (k) => { k.add(make1(wj, k.tx)); });
}

// ---- DIMBREAK ------------------------------------------------------------------------------------------------------
async function dimbreakCmd(app: App) {
  const isDim = (r: DxfRecord) => r.type === 'DIMENSION';
  const s = await app.getEntityOr('Select dimension to add/remove break or [Multiple]', isDim, ['Multiple']);
  if (s === null) return;
  let dims: DxfRecord[];
  if (s === 'Multiple') {
    app.clearSelection();
    dims = (await app.getSelection('Select dimensions')).filter(isDim);
    app.clearSelection();
    if (!dims.length) return;
  } else if (typeof s === 'string') return;
  else dims = [s.rec];
  const set = (br: Parameters<typeof writeBreaks>[1]) => app.editor.change('Dimension break', (k) => {
    if (br) ensureAppId(k.doc, BREAK_APP, k.tx);
    for (const d of dims) { k.touch(d); writeBreaks(d, br); regenDimension(k.doc, d, k.tx); }
  });
  const kws = dims.length > 1 ? ['Remove'] : ['Auto', 'Manual', 'Remove'];
  const handles: string[] = [];
  for (;;) {
    const v = await app.getEntityOr(dims.length > 1 ? 'Select object to break dimensions or [Auto/Remove] <Auto>' : 'Select object to break dimension or [Auto/Manual/Remove] <Auto>', (r) => !dims.includes(r), dims.length > 1 ? ['Auto', 'Remove'] : kws);
    if (v === null) {
      set(handles.length ? { mode: 'objects', handles } : { mode: 'auto' });
      return app.log(`${dims.length} object(s) modified`);
    }
    if (v === 'Auto') { set({ mode: 'auto' }); return app.log(`${dims.length} object(s) modified`); }
    if (v === 'Remove') { set(null); return app.log('Dimension breaks removed.'); }
    if (v === 'Manual') {
      const a = await needPoint(app, 'Specify first break point');
      const b = await needPoint(app, 'Specify second break point', { base: a });
      const prev = readBreaks(dims[0]);
      const pairs = prev && prev.mode === 'manual' ? prev.pairs : [];
      set({ mode: 'manual', pairs: [...pairs, [W(app, a), W(app, b)]] });
      return app.log('1 object modified');
    }
    if (typeof v !== 'string' && v.rec.handle) handles.push(v.rec.handle);
  }
}

// ---- layer lock / states ----------------------------------------------------------------------------------------------
const setLock = (l: DxfRecord, on: boolean) => l.set(70, on ? l.num(70, 0) | 4 : l.num(70, 0) & ~4);
async function laylckCmd(app: App, lock: boolean) {
  const s = await app.getEntity(lock ? 'Select an object on the layer to be locked' : 'Select an object on the layer to be unlocked', () => true);
  if (!s) return;
  layerChange(app, lock ? 'LAYLCK' : 'LAYULK', (l) => setLock(l, lock), [s.rec.layer]);
  app.log(`Layer "${s.rec.layer}" has been ${lock ? 'locked' : 'unlocked'}.`);
}
const layerStates = new WeakMap<object, Map<string, Map<string, [number, number]>>>();
async function layerState(app: App) {
  const states = layerStates.get(app.doc) ?? new Map();
  layerStates.set(app.doc, states);
  const o = await app.getPoint('Enter an option [?/Save/Restore/Delete]', { keywords: ['?', 'Save', 'Restore', 'Delete'] });
  if (o === '?') return app.log(states.size ? `Layer states: ${[...states.keys()].join(', ')}` : 'No layer states saved.');
  const name = ((await app.getText(o === 'Save' ? 'Enter new layer state name' : 'Enter name of layer state')) ?? '').trim();
  if (!name) return;
  if (o === 'Save') {
    states.set(name, new Map(layerNames(app).map((n) => { const l = app.doc.layer(n)!; return [n, [l.num(62, 7), l.num(70, 0)]]; })));
    return app.log(`Layer state "${name}" saved (for this session).`);
  }
  const st = states.get(name);
  if (!st) return app.log(`Layer state "${name}" not found.`, 'warn');
  if (o === 'Delete') { states.delete(name); return app.log(`Layer state "${name}" deleted.`); }
  layerChange(app, 'Restore layer state', (l) => { const v = st.get(l.str(2)); if (v) { l.set(62, v[0]); l.set(70, v[1]); } }, [...st.keys()]);
  app.log(`Layer state "${name}" restored.`);
}
