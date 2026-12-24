import type { DxfRecord, Vec3 } from '../dxf/record';
import type { DxfDocument } from '../model/database';
import type { EntityGeom } from '../render/prims';
import { formatValue, group } from '../dxf/groups';
import { isDefaultExtrusion } from '../geom/ocs';

/**
 * 2D curve geometry for TRIM, EXTEND, FILLET, OFFSET, PEDIT and EXPLODE. Works on entities in the
 * WCS XY plane (default extrusion): LINE, ARC, CIRCLE and LWPOLYLINE (with bulges).
 */
export type P2 = [number, number];
const TAU = Math.PI * 2;
const EPS = 1e-9;

/** A polyline vertex with the bulge of the segment that starts at it. */
export interface PVert { x: number; y: number; b: number }

export type Seg = { k: 'line'; a: P2; b: P2 } | { k: 'arc'; c: P2; r: number; a0: number; sweep: number /* signed, radians */ };

export const planarXY = (r: DxfRecord) => isDefaultExtrusion(r.point(210, [0, 0, 1]));

/** Vertices of an LWPOLYLINE with their bulges. */
export function lwVerts(r: DxfRecord): PVert[] {
  const out: PVert[] = [];
  const gs = r.groups;
  for (let i = 0; i < gs.length; i++) {
    const c = gs[i].code;
    if (c === 10) out.push({ x: Number(gs[i].value), y: gs[i + 1]?.code === 20 ? Number(gs[i + 1].value) : 0, b: 0 });
    else if (c === 42 && out.length) out[out.length - 1].b = Number(gs[i].value) || 0;
  }
  return out;
}

export const lwClosed = (r: DxfRecord) => (r.num(70, 0) & 1) === 1;

/** Replace an LWPOLYLINE's vertices (widths are dropped) and its closed flag. */
export function setLwVerts(r: DxfRecord, verts: PVert[], closed: boolean): void {
  const gs = r.groups;
  const isV = (i: number) => [10, 20, 40, 41, 42, 91].includes(gs[i].code) || (gs[i].code === 30 && i > 0 && gs[i - 1].code === 20);
  const first = gs.findIndex((g) => g.code === 10);
  const keep = gs.filter((_, i) => !isV(i));
  // the vertices go back where they were: after the same non-vertex groups as before
  const at = first < 0 ? keep.length : gs.slice(0, first).filter((_, i) => !isV(i)).length;
  const body = verts.flatMap((v) => [group(10, v.x), group(20, v.y), ...(Math.abs(v.b) > 1e-12 ? [group(42, v.b)] : [])]);
  keep.splice(at, 0, ...body);
  r.groups = keep;
  r.set(90, verts.length);
  r.set(70, (r.num(70, 0) & ~1) | (closed ? 1 : 0));
}

/** Arc through a bulge segment p -> q. */
export function bulgeArc(p: P2, q: P2, b: number): Seg {
  if (Math.abs(b) < 1e-12) return { k: 'line', a: p, b: q };
  const chord = Math.hypot(q[0] - p[0], q[1] - p[1]);
  const theta = 4 * Math.atan(b);
  const r = chord / (2 * Math.sin(theta / 2));
  const mx = (p[0] + q[0]) / 2, my = (p[1] + q[1]) / 2;
  const h = r * Math.cos(theta / 2);
  const ux = (q[0] - p[0]) / chord, uy = (q[1] - p[1]) / chord;
  const c: P2 = [mx - uy * h, my + ux * h];
  return { k: 'arc', c, r: Math.abs(r), a0: Math.atan2(p[1] - c[1], p[0] - c[0]), sweep: theta };
}

/** Segments of a polyline, in order. */
export function polySegs(verts: PVert[], closed: boolean): Seg[] {
  const n = verts.length;
  const out: Seg[] = [];
  for (let i = 0; i < (closed ? n : n - 1); i++) {
    const a = verts[i], b = verts[(i + 1) % n];
    out.push(bulgeArc([a.x, a.y], [b.x, b.y], a.b));
  }
  return out;
}

/** The entity as segments (CIRCLE: one full arc). Null for anything else. */
export function entitySegs(r: DxfRecord): Seg[] | null {
  if (!planarXY(r)) return null;
  switch (r.type) {
    case 'LINE': {
      const a = r.point(10), b = r.point(11);
      return [{ k: 'line', a: [a[0], a[1]], b: [b[0], b[1]] }];
    }
    case 'ARC': {
      const c = r.point(10);
      const a0 = (r.num(50, 0) * Math.PI) / 180;
      let a1 = (r.num(51, 0) * Math.PI) / 180;
      while (a1 <= a0) a1 += TAU;
      return [{ k: 'arc', c: [c[0], c[1]], r: r.num(40, 0), a0, sweep: a1 - a0 }];
    }
    case 'CIRCLE': {
      const c = r.point(10);
      return [{ k: 'arc', c: [c[0], c[1]], r: r.num(40, 0), a0: 0, sweep: TAU }];
    }
    case 'LWPOLYLINE':
      return polySegs(lwVerts(r), lwClosed(r));
  }
  return null;
}

export function segPoint(s: Seg, t: number): P2 {
  if (s.k === 'line') return [s.a[0] + (s.b[0] - s.a[0]) * t, s.a[1] + (s.b[1] - s.a[1]) * t];
  const a = s.a0 + s.sweep * t;
  return [s.c[0] + s.r * Math.cos(a), s.c[1] + s.r * Math.sin(a)];
}

/** Parameter of the point on `s` (or its extension) nearest to p: line t, arc fraction of the sweep (may be outside 0..1). */
export function segParam(s: Seg, p: P2): number {
  if (s.k === 'line') {
    const dx = s.b[0] - s.a[0], dy = s.b[1] - s.a[1];
    const l2 = dx * dx + dy * dy;
    return l2 ? ((p[0] - s.a[0]) * dx + (p[1] - s.a[1]) * dy) / l2 : 0;
  }
  let d = Math.atan2(p[1] - s.c[1], p[0] - s.c[0]) - s.a0;
  if (s.sweep < 0) d = -d;
  d = ((d % TAU) + TAU) % TAU;
  const sw = Math.abs(s.sweep);
  // a point past the end is closer to "a bit beyond 1" than to "almost 2*pi before 0"
  if (d > sw && sw < TAU - EPS && d - sw > (TAU - d)) d -= TAU;
  return d / sw;
}

export function segDist(s: Seg, p: P2): number {
  const t = Math.max(0, Math.min(1, segParam(s, p)));
  const q = segPoint(s, t);
  return Math.hypot(p[0] - q[0], p[1] - q[1]);
}

/** Parameters on `s` where it meets segment / arc `o`. With `extend`, `s` is taken as an infinite line or full circle. */
export function intersectParams(s: Seg, o: Seg, extend = false): number[] {
  const pts: P2[] = [];
  if (s.k === 'line' && o.k === 'line') {
    const p = lineLine(s.a, s.b, o.a, o.b);
    if (p) pts.push(p);
  } else if (s.k === 'line' || o.k === 'line') {
    const [l, a] = s.k === 'line' ? [s, o as Extract<Seg, { k: 'arc' }>] : [o as Extract<Seg, { k: 'line' }>, s];
    pts.push(...lineCircle(l.a, l.b, a.c, a.r));
  } else pts.push(...circleCircle(s.c, s.r, (o as Extract<Seg, { k: 'arc' }>).c, (o as Extract<Seg, { k: 'arc' }>).r));
  const out: number[] = [];
  for (const p of pts) {
    const to = segParam(o, p);
    if (to < -EPS || to > 1 + EPS) continue; // must lie on the other object itself
    const ts = segParam(s, p);
    if (!extend && (ts < -EPS || ts > 1 + EPS)) continue;
    if (s.k === 'arc' && Math.hypot(...(sub(segPoint(s, ts), p))) > 1e-6 * Math.max(1, s.r)) continue;
    out.push(ts);
  }
  return out;
}

const sub = (a: P2, b: P2): P2 => [a[0] - b[0], a[1] - b[1]];

/** Intersection of the infinite lines a-b and c-d. */
export function lineLine(a: P2, b: P2, c: P2, d: P2): P2 | null {
  const r = sub(b, a), s = sub(d, c);
  const den = r[0] * s[1] - r[1] * s[0];
  if (Math.abs(den) < 1e-12 * (Math.hypot(...r) * Math.hypot(...s) || 1)) return null;
  const t = ((c[0] - a[0]) * s[1] - (c[1] - a[1]) * s[0]) / den;
  return [a[0] + r[0] * t, a[1] + r[1] * t];
}

function lineCircle(a: P2, b: P2, c: P2, rad: number): P2[] {
  const d = sub(b, a), f = sub(a, c);
  const A = d[0] * d[0] + d[1] * d[1];
  if (A < 1e-24) return [];
  const B = 2 * (f[0] * d[0] + f[1] * d[1]), C = f[0] * f[0] + f[1] * f[1] - rad * rad;
  let disc = B * B - 4 * A * C;
  if (disc < -1e-12 * A * rad * rad) return [];
  disc = Math.max(0, disc);
  const q = Math.sqrt(disc);
  const ts = q < 1e-15 ? [-B / (2 * A)] : [(-B - q) / (2 * A), (-B + q) / (2 * A)];
  return ts.map((t) => [a[0] + d[0] * t, a[1] + d[1] * t] as P2);
}

function circleCircle(c1: P2, r1: number, c2: P2, r2: number): P2[] {
  const d = Math.hypot(c2[0] - c1[0], c2[1] - c1[1]);
  if (d < 1e-12 || d > r1 + r2 + 1e-9 || d < Math.abs(r1 - r2) - 1e-9) return [];
  const a = (r1 * r1 - r2 * r2 + d * d) / (2 * d);
  const h = Math.sqrt(Math.max(0, r1 * r1 - a * a));
  const ux = (c2[0] - c1[0]) / d, uy = (c2[1] - c1[1]) / d;
  const m: P2 = [c1[0] + ux * a, c1[1] + uy * a];
  return h < 1e-12 ? [m] : [[m[0] - uy * h, m[1] + ux * h], [m[0] + uy * h, m[1] - ux * h]];
}

/** Any drawn entity as straight segments (from its world geometry), for cutting edges and boundaries. */
export function edgesOf(g: EntityGeom): Seg[] {
  const out: Seg[] = [];
  const exact = entitySegs(g.rec);
  if (exact) return exact;
  for (const p of g.prims3) {
    if (p.k !== 'line') continue;
    const n = p.pts.length / 3;
    for (let i = 0; i + 1 < n + (p.closed ? 1 : 0); i++) {
      const j = (i + 1) % n;
      out.push({ k: 'line', a: [p.pts[i * 3], p.pts[i * 3 + 1]], b: [p.pts[j * 3], p.pts[j * 3 + 1]] });
    }
  }
  return out;
}

/** Sub-arc / sub-line of a segment between parameters t0 < t1. */
export function subSeg(s: Seg, t0: number, t1: number): Seg {
  if (s.k === 'line') return { k: 'line', a: segPoint(s, t0), b: segPoint(s, t1) };
  return { k: 'arc', c: s.c, r: s.r, a0: s.a0 + s.sweep * t0, sweep: s.sweep * (t1 - t0) };
}

const bulgeOf = (s: Seg) => (s.k === 'line' ? 0 : Math.tan(s.sweep / 4));
const startOf = (s: Seg) => segPoint(s, 0);

/** Polyline vertices from consecutive segments. */
export function vertsFromSegs(segs: Seg[], closed: boolean): PVert[] {
  const out: PVert[] = segs.map((s) => ({ x: startOf(s)[0], y: startOf(s)[1], b: bulgeOf(s) }));
  if (!closed && segs.length) {
    const e = segPoint(segs[segs.length - 1], 1);
    out.push({ x: e[0], y: e[1], b: 0 });
  }
  return out;
}

/** Part of a polyline between global parameters s0 < s1 (segment index + fraction). */
export function polyPart(segs: Seg[], s0: number, s1: number): Seg[] {
  const out: Seg[] = [];
  for (let i = Math.floor(s0); i < Math.ceil(s1) && i < segs.length; i++) {
    const a = Math.max(0, s0 - i), b = Math.min(1, s1 - i);
    if (b - a > EPS) out.push(subSeg(segs[i], a, b));
  }
  return out;
}

/** Write a segment back into a LINE or ARC record (WCS, default extrusion). */
export function writeSeg(r: DxfRecord, s: Seg): void {
  if (s.k === 'line') {
    r.setPoint(10, [s.a[0], s.a[1], r.point(10)[2]]);
    r.setPoint(11, [s.b[0], s.b[1], r.point(11)[2]]);
    return;
  }
  const [a0, a1] = s.sweep >= 0 ? [s.a0, s.a0 + s.sweep] : [s.a0 + s.sweep, s.a0];
  const deg = (a: number) => {
    const d = ((((a * 180) / Math.PI) % 360) + 360) % 360;
    return Math.abs(d - 360) < 1e-9 ? 0 : d;
  };
  r.setPoint(10, [s.c[0], s.c[1], r.point(10)[2]]);
  r.set(40, s.r);
  r.set(50, deg(a0));
  r.set(51, deg(a1));
}

/** Turn a CIRCLE record into an ARC in place (same handle and properties). */
export function circleToArc(r: DxfRecord, doc: DxfDocument): void {
  r.type = 'ARC';
  if (doc.isModern && !r.groups.some((g) => g.code === 100 && g.value.trim() === 'AcDbArc')) r.groups.push(group(100, 'AcDbArc'));
  if (!r.has(50)) r.groups.push({ code: 50, value: formatValue(50, 0) }, { code: 51, value: formatValue(51, 0) });
}

export const toP2 = (p: Vec3): P2 => [p[0], p[1]];
