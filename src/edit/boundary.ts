import { intersectParams, segPoint, type P2, type PVert, type Seg } from './curves';

/**
 * Find the closed area around a point from any lines, arcs, circles and polylines (BOUNDARY, HATCH):
 * every segment is split where it crosses another, the pieces become a planar graph, and its faces
 * are walked keeping the area on the left. The smallest face around the point is the boundary;
 * closed shapes inside it that don't touch it are islands.
 */
export interface Region { outer: PVert[]; islands: PVert[][]; area: number }

const TAU = Math.PI * 2;
interface Edge { s: Seg; a: number; b: number }
interface Half { e: Edge; rev: boolean; from: number; to: number; ang: number; next?: Half; twin?: Half; used?: boolean }

function tangent(s: Seg, atStart: boolean, rev: boolean): number {
  let a: number;
  if (s.k === 'line') a = Math.atan2(s.b[1] - s.a[1], s.b[0] - s.a[0]);
  else {
    const t = atStart ? s.a0 : s.a0 + s.sweep;
    a = t + Math.sign(s.sweep) * Math.PI / 2;
  }
  return rev ? a + Math.PI : a;
}
const norm = (a: number) => ((a % TAU) + TAU) % TAU;

/** Polygon (sampled) of a face, and its vertices with bulges. */
function faceOf(hs: Half[]): { poly: P2[]; verts: PVert[]; area: number } {
  const poly: P2[] = [], verts: PVert[] = [];
  for (const h of hs) {
    const s = h.e.s;
    const p0 = segPoint(s, h.rev ? 1 : 0);
    const bul = s.k === 'arc' ? Math.tan((h.rev ? -s.sweep : s.sweep) / 4) : 0;
    verts.push({ x: p0[0], y: p0[1], b: bul });
    const n = s.k === 'arc' ? Math.max(2, Math.ceil(Math.abs(s.sweep) / (TAU / 64))) : 1;
    for (let i = 0; i < n; i++) poly.push(segPoint(s, h.rev ? 1 - i / n : i / n));
  }
  let area = 0;
  for (let i = 0; i < poly.length; i++) { const p = poly[i], q = poly[(i + 1) % poly.length]; area += p[0] * q[1] - q[0] * p[1]; }
  return { poly, verts, area: area / 2 };
}
export const pointInPoly = (p: P2, poly: P2[]) => {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i], [xj, yj] = poly[j];
    if (yi > p[1] !== yj > p[1] && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
};

export function findRegion(input: Seg[], pick: P2, tol = 1e-7): Region | null {
  // 1. split at intersections
  const segs = input.filter((s) => (s.k === 'line' ? Math.hypot(s.b[0] - s.a[0], s.b[1] - s.a[1]) > tol : s.r > tol && Math.abs(s.sweep) > 1e-9));
  const cuts: number[][] = segs.map(() => [0, 1]);
  // lines lying on top of each other: each is split where the other one ends
  const onLine = (s: Seg, p: P2) => {
    if (s.k !== 'line') return null;
    const dx = s.b[0] - s.a[0], dy = s.b[1] - s.a[1], l2 = dx * dx + dy * dy;
    const t = ((p[0] - s.a[0]) * dx + (p[1] - s.a[1]) * dy) / l2;
    const off = Math.abs((p[0] - s.a[0]) * dy - (p[1] - s.a[1]) * dx) / Math.sqrt(l2);
    return off < 1e-6 && t > 1e-9 && t < 1 - 1e-9 ? t : null;
  };
  for (let i = 0; i < segs.length; i++) {
    for (let j = 0; j < segs.length; j++) {
      const o = segs[j];
      if (i === j || o.k !== 'line') continue;
      for (const p of [o.a, o.b]) { const t = onLine(segs[i], p); if (t !== null) cuts[i].push(t); }
    }
  }
  for (let i = 0; i < segs.length; i++) {
    for (let j = i + 1; j < segs.length; j++) {
      for (const t of intersectParams(segs[i], segs[j])) {
        if (t < -1e-9 || t > 1 + 1e-9) continue;
        const p = segPoint(segs[i], t);
        // the same point on the other segment
        const u = intersectParams(segs[j], segs[i]).find((x) => { const q = segPoint(segs[j], x); return Math.hypot(q[0] - p[0], q[1] - p[1]) < 1e-6; });
        cuts[i].push(Math.max(0, Math.min(1, t)));
        if (u !== undefined) cuts[j].push(Math.max(0, Math.min(1, u)));
      }
    }
  }
  // 2. nodes (snapped) and edges
  const nodes: P2[] = [];
  const nodeOf = (p: P2) => {
    const snap = Math.max(tol, 1e-6);
    for (let i = 0; i < nodes.length; i++) if (Math.abs(nodes[i][0] - p[0]) < snap && Math.abs(nodes[i][1] - p[1]) < snap) return i;
    nodes.push(p);
    return nodes.length - 1;
  };
  const edges: Edge[] = [];
  segs.forEach((s, i) => {
    const ts = [...new Set(cuts[i].map((t) => +t.toFixed(12)))].sort((x, y) => x - y);
    const full = s.k === 'arc' && Math.abs(Math.abs(s.sweep) - TAU) < 1e-9;
    if (full && ts.length === 2) ts.splice(1, 0, 0.5); // a lone circle: two halves so it forms a face
    for (let k = 0; k + 1 < ts.length; k++) {
      const t0 = ts[k], t1 = ts[k + 1];
      if (t1 - t0 < 1e-9) continue;
      const sub: Seg = s.k === 'line' ? { k: 'line', a: segPoint(s, t0), b: segPoint(s, t1) } : { k: 'arc', c: s.c, r: s.r, a0: s.a0 + s.sweep * t0, sweep: s.sweep * (t1 - t0) };
      const a = nodeOf(segPoint(sub, 0)), b = nodeOf(segPoint(sub, 1));
      if (a === b && sub.k === 'line') continue;
      // the same piece twice (overlapping objects): keep one
      const mid = segPoint(sub, 0.5);
      if (edges.some((e) => ((e.a === a && e.b === b) || (e.a === b && e.b === a)) && Math.hypot(segPoint(e.s, 0.5)[0] - mid[0], segPoint(e.s, 0.5)[1] - mid[1]) < 1e-6)) continue;
      edges.push({ s: sub, a, b });
    }
  });
  // 3. half-edges sorted around each node
  const out: Half[][] = nodes.map(() => []);
  for (const e of edges) {
    const h1: Half = { e, rev: false, from: e.a, to: e.b, ang: norm(tangent(e.s, true, false)) };
    const h2: Half = { e, rev: true, from: e.b, to: e.a, ang: norm(tangent(e.s, false, true)) };
    h1.twin = h2; h2.twin = h1;
    out[e.a].push(h1);
    out[e.b].push(h2);
  }
  for (const l of out) l.sort((x, y) => x.ang - y.ang);
  // next: at the end node, the outgoing edge just clockwise from the way back (keeps the face on the left)
  for (const l of out) for (const h of l) {
    const at = out[h.to], back = h.twin!;
    const i = at.indexOf(back);
    h.next = at[(i - 1 + at.length) % at.length];
  }
  // 4. faces
  const faces: { hs: Half[]; poly: P2[]; verts: PVert[]; area: number; comp: number }[] = [];
  const comp = new Array(nodes.length).fill(-1);
  let nc = 0;
  for (let i = 0; i < nodes.length; i++) {
    if (comp[i] >= 0) continue;
    const stack = [i];
    comp[i] = nc;
    while (stack.length) { const n = stack.pop()!; for (const h of out[n]) if (comp[h.to] < 0) { comp[h.to] = nc; stack.push(h.to); } }
    nc++;
  }
  for (const l of out) for (const h of l) {
    if (h.used) continue;
    const hs: Half[] = [];
    let c: Half | undefined = h;
    for (let guard = 0; c && !c.used && guard < 100000; guard++) { c.used = true; hs.push(c); c = c.next; }
    if (hs.length < 1) continue;
    const f = faceOf(hs);
    faces.push({ hs, ...f, comp: comp[h.from] });
  }
  // 5. the smallest bounded (counter-clockwise) face around the point
  const around = faces.filter((f) => f.area > 1e-12 && pointInPoly(pick, f.poly)).sort((a, b) => a.area - b.area);
  const outer = around[0];
  if (!outer) return null;
  // islands: other pieces inside, by their outside edge (the clockwise face with the largest area)
  const islands: PVert[][] = [];
  for (let c = 0; c < nc; c++) {
    if (c === outer.comp) continue;
    const shell = faces.filter((f) => f.comp === c && f.area < 0).sort((a, b) => a.area - b.area)[0];
    if (!shell || pointInPoly(pick, shell.poly)) continue;
    if (shell.poly.every((p) => pointInPoly(p, outer.poly))) islands.push(shell.verts);
  }
  return { outer: outer.verts, islands, area: outer.area };
}
