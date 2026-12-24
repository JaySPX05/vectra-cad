import type { DxfRecord, Vec3 } from '../dxf/record';
import type { DxfDocument } from '../model/database';
import type { ChangeKit } from './editor';
import { group, type Group } from '../dxf/groups';
import { DxfRecord as Rec } from '../dxf/record';
import { applyDir, type Mat, mul, rotateZ, scale, translate } from '../geom/ocs';
import { similarity, transformEntity, canTransform, type Similarity } from './transform';
import { newArc, newLine, type NewProps } from './create';
import {
  type P2, type Seg, type PVert, bulgeArc, circleToArc, entitySegs, intersectParams, lineLine, lwClosed, lwVerts,
  planarXY, polyPart, polySegs, segDist, segParam, segPoint, setLwVerts, subSeg, vertsFromSegs, writeSeg,
} from './curves';

const EPS = 1e-9;
const TAU = Math.PI * 2;
const DEG = Math.PI / 180;
const uniq = (ts: number[]) => ts.sort((a, b) => a - b).filter((t, i, a) => i === 0 || t - a[i - 1] > 1e-9);

/** Properties a new piece of an entity inherits (layer, colour, linetype, lineweight, ...). */
export function copyProps(from: DxfRecord, to: DxfRecord): void {
  for (const c of [6, 62, 370, 48, 420, 440, 60]) {
    const v = from.get(c);
    if (v !== undefined) to.set(c, v);
  }
}

// ---- TRIM ---------------------------------------------------------------------------------------
/**
 * TRIM the part of `r` picked at `pick` between its nearest intersections with `edges`.
 * Returns false when nothing could be trimmed (no intersection around the pick).
 */
export function trimAt(k: ChangeKit, r: DxfRecord, pick: P2, edges: Seg[]): boolean {
  const segs = entitySegs(r);
  if (!segs?.length) return false;
  const hits = (s: Seg) => edges.flatMap((e) => intersectParams(s, e));
  if (r.type === 'LWPOLYLINE') return trimPolyline(k, r, segs, pick, edges);
  const s = segs[0];
  const full = r.type === 'CIRCLE';
  const ts = uniq(hits(s).filter((t) => (full ? t >= -EPS && t < 1 - EPS : t > EPS && t < 1 - EPS)).map((t) => (t < 0 ? 0 : t)));
  const tp = Math.max(0, Math.min(1, segParam(s, pick)));
  if (full) {
    if (ts.length < 2) return false;
    const hi = ts.find((t) => t > tp) ?? ts[0] + 1;
    const lo = [...ts].reverse().find((t) => t < tp) ?? ts[ts.length - 1] - 1;
    // the kept arc runs from `hi` round to `lo`
    k.touch(r);
    circleToArc(r, k.doc);
    writeSeg(r, { k: 'arc', c: s.k === 'arc' ? s.c : [0, 0], r: s.k === 'arc' ? s.r : 0, a0: TAU * hi, sweep: TAU * (1 - (hi - lo)) });
    return true;
  }
  const lo = [...ts].reverse().find((t) => t < tp) ?? 0;
  const hi = ts.find((t) => t > tp) ?? 1;
  if (lo === 0 && hi === 1) return false;
  const pieces = [lo > EPS ? subSeg(s, 0, lo) : null, hi < 1 - EPS ? subSeg(s, hi, 1) : null].filter(Boolean) as Seg[];
  k.touch(r);
  if (!pieces.length) {
    k.remove(r);
    return true;
  }
  writeSeg(r, pieces[0]);
  if (pieces[1]) {
    const c = k.clone(r);
    writeSeg(c, pieces[1]);
    k.add(c);
  }
  return true;
}

function trimPolyline(k: ChangeKit, r: DxfRecord, segs: Seg[], pick: P2, edges: Seg[]): boolean {
  const n = segs.length;
  const closed = lwClosed(r);
  const params: number[] = [];
  segs.forEach((s, i) => {
    for (const e of edges) for (const t of intersectParams(s, e)) params.push(i + Math.max(0, Math.min(1, t)));
  });
  const ps = uniq(params).filter((p) => closed || (p > EPS && p < n - EPS));
  let best = Infinity, tp = 0;
  segs.forEach((s, i) => {
    const d = segDist(s, pick);
    if (d < best) [best, tp] = [d, i + Math.max(0, Math.min(1, segParam(s, pick)))];
  });
  let parts: Seg[][];
  if (closed) {
    if (ps.length < 2) return false;
    const hi = ps.find((p) => p > tp) ?? ps[0] + n;
    const lo = [...ps].reverse().find((p) => p < tp) ?? ps[ps.length - 1] - n;
    // keep the rest: from hi once round to lo (on the segment list taken twice)
    parts = [polyPart([...segs, ...segs], hi, lo + n)];
  } else {
    const lo = [...ps].reverse().find((p) => p < tp) ?? 0;
    const hi = ps.find((p) => p > tp) ?? n;
    if (lo === 0 && hi === n) return false;
    parts = [polyPart(segs, 0, lo), polyPart(segs, hi, n)].filter((p) => p.length);
  }
  k.touch(r);
  if (!parts.length || !parts[0].length) {
    k.remove(r);
    return true;
  }
  setLwVerts(r, vertsFromSegs(parts[0], false), false);
  if (parts[1]?.length) {
    const c = k.clone(r);
    setLwVerts(c, vertsFromSegs(parts[1], false), false);
    k.add(c);
  }
  return true;
}

// ---- EXTEND -------------------------------------------------------------------------------------
/** EXTEND the end of `r` nearest `pick` to the next boundary edge. */
export function extendAt(k: ChangeKit, r: DxfRecord, pick: P2, edges: Seg[]): boolean {
  if (r.type === 'LINE') {
    const s = entitySegs(r)![0] as Extract<Seg, { k: 'line' }>;
    const atEnd = segParam(s, pick) >= 0.5;
    const ts = edges.flatMap((e) => intersectParams(s, e, true));
    const t = atEnd ? Math.min(...ts.filter((v) => v > 1 + EPS)) : Math.max(...ts.filter((v) => v < -EPS));
    if (!Number.isFinite(t)) return false;
    k.touch(r);
    const p = segPoint(s, t);
    r.setPoint(atEnd ? 11 : 10, [p[0], p[1], r.point(atEnd ? 11 : 10)[2]]);
    return true;
  }
  if (r.type === 'ARC') {
    const s = entitySegs(r)![0] as Extract<Seg, { k: 'arc' }>;
    const end = s.a0 + s.sweep;
    const pe = segPoint(s, 1), ps = segPoint(s, 0);
    const atEnd = Math.hypot(pick[0] - pe[0], pick[1] - pe[1]) <= Math.hypot(pick[0] - ps[0], pick[1] - ps[1]);
    const full: Seg = { k: 'arc', c: s.c, r: s.r, a0: 0, sweep: TAU };
    let best = Infinity;
    for (const e of edges) {
      for (const t of intersectParams(full, e)) {
        const a = TAU * t;
        const d = atEnd ? (((a - end) % TAU) + TAU) % TAU : (((s.a0 - a) % TAU) + TAU) % TAU;
        if (d > EPS && d < TAU - s.sweep - EPS && d < best) best = d;
      }
    }
    if (!Number.isFinite(best)) return false;
    k.touch(r);
    writeSeg(r, atEnd ? { ...s, sweep: s.sweep + best } : { ...s, a0: s.a0 - best, sweep: s.sweep + best });
    return true;
  }
  if (r.type === 'LWPOLYLINE' && !lwClosed(r)) {
    const v = lwVerts(r);
    if (v.length < 2) return false;
    const atEnd = Math.hypot(pick[0] - v[v.length - 1].x, pick[1] - v[v.length - 1].y) <= Math.hypot(pick[0] - v[0].x, pick[1] - v[0].y);
    const [i0, i1] = atEnd ? [v.length - 2, v.length - 1] : [1, 0];
    if (Math.abs(v[atEnd ? i0 : 0].b) > 1e-12) return false; // only a straight end segment extends
    const s: Seg = { k: 'line', a: [v[i0].x, v[i0].y], b: [v[i1].x, v[i1].y] };
    const ts = edges.flatMap((e) => intersectParams(s, e, true)).filter((t) => t > 1 + EPS);
    if (!ts.length) return false;
    const p = segPoint(s, Math.min(...ts));
    k.touch(r);
    v[i1] = { ...v[i1], x: p[0], y: p[1] };
    setLwVerts(r, v, false);
    return true;
  }
  return false;
}

// ---- FILLET -------------------------------------------------------------------------------------
/** FILLET two lines with radius r (0 = make them meet at their intersection). Returns the new arc, or null. */
export function filletLines(k: ChangeKit, l1: DxfRecord, p1: P2, l2: DxfRecord, p2: P2, radius: number): DxfRecord | null | false {
  const s1 = entitySegs(l1)?.[0], s2 = entitySegs(l2)?.[0];
  if (s1?.k !== 'line' || s2?.k !== 'line') return false;
  const X = lineLine(s1.a, s1.b, s2.a, s2.b);
  if (!X) return false;
  /** Unit direction from X toward the kept (picked) side, and the far end on that side. */
  const side = (s: Extract<Seg, { k: 'line' }>, p: P2) => {
    const q = segPoint(s, segParam(s, p));
    let d: P2 = [q[0] - X[0], q[1] - X[1]];
    const ends = [s.a, s.b];
    if (Math.hypot(...d) < 1e-12) d = [ends[0][0] - X[0], ends[0][1] - X[1]];
    const l = Math.hypot(...d);
    const u: P2 = [d[0] / l, d[1] / l];
    const far = ends.reduce((a, b) => ((b[0] - X[0]) * u[0] + (b[1] - X[1]) * u[1] > (a[0] - X[0]) * u[0] + (a[1] - X[1]) * u[1] ? b : a));
    return { u, far };
  };
  const a = side(s1, p1), b = side(s2, p2);
  const set = (r: DxfRecord, far: P2, to: P2) => {
    k.touch(r);
    writeSeg(r, { k: 'line', a: far, b: to });
  };
  if (radius <= 0) {
    set(l1, a.far, X);
    set(l2, b.far, X);
    return null;
  }
  const cosT = a.u[0] * b.u[0] + a.u[1] * b.u[1];
  const theta = Math.acos(Math.max(-1, Math.min(1, cosT)));
  if (theta < 1e-6 || Math.PI - theta < 1e-6) return false;
  const d = radius / Math.tan(theta / 2);
  const T1: P2 = [X[0] + a.u[0] * d, X[1] + a.u[1] * d];
  const T2: P2 = [X[0] + b.u[0] * d, X[1] + b.u[1] * d];
  const bis = [a.u[0] + b.u[0], a.u[1] + b.u[1]];
  const bl = Math.hypot(bis[0], bis[1]);
  const h = radius / Math.sin(theta / 2);
  const C: P2 = [X[0] + (bis[0] / bl) * h, X[1] + (bis[1] / bl) * h];
  set(l1, a.far, T1);
  set(l2, b.far, T2);
  const ang = (p: P2) => Math.atan2(p[1] - C[1], p[0] - C[0]);
  let s = ang(T1), e = ang(T2);
  if (((e - s) % TAU + TAU) % TAU > Math.PI) [s, e] = [e, s];
  const arc = newArc(k.doc, C, radius, s / DEG, e / DEG, { layer: l1.layer });
  copyProps(l1, arc);
  return k.add(arc);
}

// ---- OFFSET -------------------------------------------------------------------------------------
/** OFFSET a copy of `r` by `dist` toward the side of `towards`. Returns the copy, or null. */
export function offsetEntity(k: ChangeKit, r: DxfRecord, dist: number, towards: P2): DxfRecord | null {
  if (!planarXY(r)) return null;
  if (r.type === 'CIRCLE' || r.type === 'ARC') {
    const c = r.point(10), rad = r.num(40, 0);
    const inside = Math.hypot(towards[0] - c[0], towards[1] - c[1]) < rad;
    const nr = inside ? rad - dist : rad + dist;
    if (nr <= EPS) return null;
    const out = k.clone(r);
    out.set(40, nr);
    return k.add(out);
  }
  const segs = entitySegs(r);
  if (!segs?.length || (r.type !== 'LINE' && r.type !== 'LWPOLYLINE')) return null;
  // which side: left or right of the travel direction of the nearest segment
  let best = Infinity, sign = 1;
  for (const s of segs) {
    const dd = segDist(s, towards);
    if (dd >= best) continue;
    best = dd;
    if (s.k === 'line') sign = (s.b[0] - s.a[0]) * (towards[1] - s.a[1]) - (s.b[1] - s.a[1]) * (towards[0] - s.a[0]) >= 0 ? 1 : -1;
    else {
      const inside = Math.hypot(towards[0] - s.c[0], towards[1] - s.c[1]) < s.r;
      sign = inside === s.sweep > 0 ? 1 : -1; // the centre is on the left of a counter-clockwise arc
    }
  }
  const off = segs.map((s) => offsetSeg(s, sign * dist));
  if (off.some((s) => !s)) return null;
  const closed = r.type === 'LWPOLYLINE' && lwClosed(r);
  const os = off as Seg[];
  for (let i = 0; i < os.length - (closed ? 0 : 1); i++) joinSegs(os, i, (i + 1) % os.length);
  const out = k.clone(r);
  if (r.type === 'LINE') writeSeg(out, os[0]);
  else setLwVerts(out, vertsFromSegs(os, closed), closed);
  return k.add(out);
}

/** A segment moved `d` to the left of its direction of travel (negative: right). */
function offsetSeg(s: Seg, d: number): Seg | null {
  if (s.k === 'line') {
    const dx = s.b[0] - s.a[0], dy = s.b[1] - s.a[1];
    const l = Math.hypot(dx, dy) || 1;
    const n: P2 = [(-dy / l) * d, (dx / l) * d];
    return { k: 'line', a: [s.a[0] + n[0], s.a[1] + n[1]], b: [s.b[0] + n[0], s.b[1] + n[1]] };
  }
  const nr = s.r - Math.sign(s.sweep) * d;
  return nr > EPS ? { ...s, r: nr } : null;
}

/** Make offset segments i and j meet: at the intersection of their extensions nearest the old joint. */
function joinSegs(os: Seg[], i: number, j: number) {
  const a = os[i], b = os[j];
  const ea = segPoint(a, 1), sb = segPoint(b, 0);
  if (Math.hypot(ea[0] - sb[0], ea[1] - sb[1]) < 1e-9) return;
  const mid: P2 = [(ea[0] + sb[0]) / 2, (ea[1] + sb[1]) / 2];
  const full = (s: Seg): Seg => (s.k === 'line' ? s : { ...s, a0: 0, sweep: TAU });
  const cands = intersectParams(full(a), full(b), true).map((t) => segPoint(full(a), t));
  if (a.k === 'line' && b.k === 'line') {
    const x = lineLine(a.a, a.b, b.a, b.b);
    if (x) cands.push(x);
  }
  const x = cands.sort((p, q) => Math.hypot(p[0] - mid[0], p[1] - mid[1]) - Math.hypot(q[0] - mid[0], q[1] - mid[1]))[0] ?? mid;
  os[i] = moveEnd(a, x, true);
  os[j] = moveEnd(b, x, false);
}

function moveEnd(s: Seg, p: P2, end: boolean): Seg {
  if (s.k === 'line') return end ? { ...s, b: p } : { ...s, a: p };
  const ang = Math.atan2(p[1] - s.c[1], p[0] - s.c[0]);
  if (end) {
    let sw = ang - s.a0;
    while (Math.sign(sw) !== Math.sign(s.sweep) && Math.abs(sw) > 1e-12) sw += Math.sign(s.sweep) * TAU;
    return { ...s, sweep: sw };
  }
  const e = s.a0 + s.sweep;
  let sw = e - ang;
  while (Math.sign(sw) !== Math.sign(s.sweep) && Math.abs(sw) > 1e-12) sw += Math.sign(s.sweep) * TAU;
  return { ...s, a0: ang, sweep: sw };
}

// ---- MIRROR -------------------------------------------------------------------------------------
/** Reflection across the line a-b in the WCS XY plane. */
export function mirrorMatrix(a: P2, b: P2): Mat {
  const phi = Math.atan2(b[1] - a[1], b[0] - a[0]);
  return mul(translate(a[0], a[1]), mul(rotateZ(phi), mul(scale(1, -1, 1), mul(rotateZ(-phi), translate(-a[0], -a[1])))));
}

/** MIRROR an entity in place. Text stays readable (AutoCAD's MIRRTEXT 0). */
export function mirrorEntity(k: ChangeKit, r: DxfRecord, m: Mat): boolean {
  if (!canTransform(r)) return false;
  const t: Similarity = { m, s: 1, theta: 0 };
  const textRot = (x: DxfRecord) => (x.has(50) ? x.num(50, 0) : null);
  const keep = r.type === 'MTEXT' ? { r50: textRot(r), d11: r.hasPoint(11) ? r.point(11) : null } : null;
  const attRots = r.children.map(textRot);
  const r50 = textRot(r);
  const dimDir = r.type === 'DIMENSION' && r.has(50) ? applyDir(m, [Math.cos(r.num(50, 0) * DEG), Math.sin(r.num(50, 0) * DEG), 0]) : null;
  const ell = r.type === 'ELLIPSE' ? [r.num(41, 0), r.num(42, TAU)] : null;
  transformEntity(r, t, k.doc);
  switch (r.type) {
    case 'TEXT':
    case 'ATTDEF':
    case 'ATTRIB':
      if (r50 !== null) r.set(50, r50);
      else r.remove(50);
      break;
    case 'MTEXT':
      if (keep?.d11) r.setPoint(11, keep.d11);
      if (keep?.r50 !== null && keep?.r50 !== undefined) r.set(50, keep.r50);
      break;
    case 'INSERT':
      r.set(50, (r.num(50, 0) + 180) % 360);
      r.set(41, -r.num(41, 1));
      r.children.forEach((c, i) => {
        if (c.type === 'ATTRIB') attRots[i] === null ? c.remove(50) : c.set(50, attRots[i]!);
      });
      break;
    case 'DIMENSION':
      if (dimDir) r.set(50, Math.atan2(dimDir[1], dimDir[0]) / DEG);
      k.regen(r);
      break;
    case 'ELLIPSE':
      if (ell) {
        r.set(41, (TAU - ell[1] + TAU) % TAU);
        r.set(42, (TAU - ell[0] + TAU) % TAU || TAU);
      }
      break;
  }
  return true;
}

// ---- EXPLODE ------------------------------------------------------------------------------------
/** EXPLODE one level: polylines -> lines and arcs; blocks and dimensions -> their entities. Null if not explodable. */
export function explodeEntity(k: ChangeKit, r: DxfRecord): DxfRecord[] | null {
  const doc = k.doc;
  const props: NewProps = { layer: r.layer };
  const piece = (s: Seg): DxfRecord => {
    const e = s.k === 'line'
      ? newLine(doc, s.a, s.b, props)
      : (() => {
        const [a0, a1] = s.sweep >= 0 ? [s.a0, s.a0 + s.sweep] : [s.a0 + s.sweep, s.a0];
        return newArc(doc, s.c, s.r, a0 / DEG, a1 / DEG, props);
      })();
    copyProps(r, e);
    return e;
  };
  if (r.type === 'LWPOLYLINE') {
    if (!planarXY(r)) return null;
    const out = polySegs(lwVerts(r), lwClosed(r)).map(piece);
    k.remove(r);
    return out.map(k.add);
  }
  if (r.type === 'INSERT' || r.type === 'DIMENSION') {
    const blk = doc.block(r.str(2));
    if (!blk) return null;
    let t: Similarity;
    if (r.type === 'DIMENSION') t = similarity({});
    else {
      if (!planarXY(r)) return null;
      const sx = r.num(41, 1), sy = r.num(42, 1);
      if (Math.abs(Math.abs(sx) - Math.abs(sy)) > 1e-9 * Math.max(1, Math.abs(sx))) return null; // non-uniform scale
      const ins = r.point(10), base = blk.begin.point(10), rot = r.num(50, 0) * DEG;
      const m = mul(translate(ins[0], ins[1], ins[2]), mul(rotateZ(rot), mul(scale(sx, sy, Math.abs(sx)), translate(-base[0], -base[1], -base[2]))));
      t = { m, s: Math.abs(sx), theta: rot };
    }
    const owner = doc.modelSpaceHandle;
    const out: DxfRecord[] = [];
    for (const e of blk.entities) {
      if (e.type === 'ATTDEF' || !canTransform(e)) continue;
      const c = k.clone(e);
      if (owner && c.has(330)) c.set(330, owner);
      transformEntity(c, t, doc);
      // ByBlock properties and layer 0 take the block reference's
      if (c.layer === '0') c.set(8, r.layer);
      if (c.num(62, 256) === 0) r.has(62) ? c.set(62, r.num(62, 256)) : c.remove(62);
      if (/^byblock$/i.test(c.str(6, ''))) r.has(6) ? c.set(6, r.str(6)) : c.remove(6);
      out.push(k.add(c));
    }
    k.remove(r);
    return out;
  }
  return null;
}

// ---- PEDIT --------------------------------------------------------------------------------------
/** Turn a LINE or ARC into an LWPOLYLINE in place of it. */
export function toPolyline(k: ChangeKit, r: DxfRecord): DxfRecord | null {
  const s = entitySegs(r)?.[0];
  if (!s || (r.type !== 'LINE' && r.type !== 'ARC')) return null;
  const pl = newPolylineVerts(k.doc, vertsFromSegs([s], false), false, { layer: r.layer });
  copyProps(r, pl);
  k.remove(r);
  return k.add(pl);
}

/** PEDIT Join: add lines, arcs and polylines that touch the polyline's ends. Returns how many were joined. */
export function joinToPolyline(k: ChangeKit, pl: DxfRecord, others: DxfRecord[]): number {
  if (lwClosed(pl)) return 0;
  let segs = polySegs(lwVerts(pl), false);
  const size = Math.max(1, ...segs.map((s) => Math.hypot(...(sub(segPoint(s, 1), segPoint(s, 0))))));
  const tol = 1e-6 * size;
  const close = (p: P2, q: P2) => Math.hypot(p[0] - q[0], p[1] - q[1]) <= tol;
  const rev = (s: Seg): Seg => (s.k === 'line' ? { k: 'line', a: s.b, b: s.a } : { ...s, a0: s.a0 + s.sweep, sweep: -s.sweep });
  const pool = others.filter((o) => o !== pl).map((o) => ({ o, segs: entitySegs(o) })).filter((x) => x.segs && x.o.type !== 'CIRCLE' && !(x.o.type === 'LWPOLYLINE' && lwClosed(x.o)));
  let joined = 0;
  for (let again = true; again;) {
    again = false;
    for (const x of pool) {
      if (!x.segs) continue;
      const s0 = segPoint(segs[0], 0), s1 = segPoint(segs[segs.length - 1], 1);
      const a = segPoint(x.segs[0], 0), b = segPoint(x.segs[x.segs.length - 1], 1);
      let add: Seg[] | null = null, front = false;
      if (close(s1, a)) add = x.segs;
      else if (close(s1, b)) add = x.segs.map(rev).reverse();
      else if (close(s0, b)) [add, front] = [x.segs, true];
      else if (close(s0, a)) [add, front] = [x.segs.map(rev).reverse(), true];
      if (!add) continue;
      segs = front ? [...add, ...segs] : [...segs, ...add];
      k.remove(x.o);
      x.segs = null;
      joined++;
      again = true;
    }
  }
  if (!joined) return 0;
  k.touch(pl);
  const s0 = segPoint(segs[0], 0), s1 = segPoint(segs[segs.length - 1], 1);
  const closedNow = close(s0, s1);
  setLwVerts(pl, vertsFromSegs(segs, closedNow), closedNow);
  return joined;
}

const sub = (a: P2, b: P2): P2 => [a[0] - b[0], a[1] - b[1]];

/** A new LWPOLYLINE from vertices with bulges (R2000+). */
export function newPolylineVerts(doc: DxfDocument, verts: PVert[], closed: boolean, props: NewProps): DxfRecord {
  const gs: Group[] = [];
  if (doc.usesHandles) gs.push(group(5, doc.newHandle()));
  if (doc.isModern) {
    const owner = doc.modelSpaceHandle;
    if (owner) gs.push(group(330, owner));
    gs.push(group(100, 'AcDbEntity'));
  }
  gs.push(group(8, props.layer));
  if (props.linetype && !/^bylayer$/i.test(props.linetype)) gs.push(group(6, props.linetype));
  if (props.color !== undefined && props.color !== 256) gs.push(group(62, props.color));
  if (doc.isModern) gs.push(group(100, 'AcDbPolyline'));
  gs.push(group(90, verts.length), group(70, closed ? 1 : 0));
  for (const v of verts) gs.push(group(10, v.x), group(20, v.y), ...(Math.abs(v.b) > 1e-12 ? [group(42, v.b)] : []));
  return new Rec('LWPOLYLINE', gs);
}

export { bulgeArc };
export type { Vec3 };
