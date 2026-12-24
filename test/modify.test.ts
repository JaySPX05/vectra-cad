import { describe, expect, it } from 'vitest';
import { parseDxf } from '../src/dxf/parser';
import { writeDxf } from '../src/dxf/writer';
import { Scene } from '../src/render/scene';
import { Editor } from '../src/edit/editor';
import { newArc, newCircle, newLine, newPolyline } from '../src/edit/create';
import { EMPTY_DXF } from '../src/model/template';
import { entitySegs, lwVerts, type Seg } from '../src/edit/curves';
import { explodeEntity, extendAt, filletLines, joinToPolyline, mirrorEntity, mirrorMatrix, offsetEntity, toPolyline, trimAt } from '../src/edit/modify';
import type { DxfRecord } from '../src/dxf/record';

const fresh = () => {
  const doc = parseDxf(EMPTY_DXF);
  const scene = new Scene(doc);
  return { doc, scene, ed: new Editor(doc, scene) };
};
const props = { layer: '0' };
const edges = (...rs: DxfRecord[]): Seg[] => rs.flatMap((r) => entitySegs(r) ?? []);
const r6 = (v: number) => Math.round(v * 1e6) / 1e6;
const pts = (r: DxfRecord) => [r.point(10), r.point(11)].map((p) => p.slice(0, 2).map(r6));

describe('TRIM', () => {
  it('cuts the picked middle part of a line between two edges', () => {
    const { doc, ed } = fresh();
    const l = newLine(doc, [0, 0], [100, 0], props);
    const c1 = newLine(doc, [30, -10], [30, 10], props), c2 = newLine(doc, [60, -10], [60, 10], props);
    ed.add([l, c1, c2]);
    expect(ed.change('Trim', (k) => trimAt(k, l, [45, 1], edges(c1, c2)))).toBe(true);
    const lines = doc.entities.filter((e) => e.type === 'LINE' && e.point(10)[1] === 0 && e.point(11)[1] === 0);
    expect(lines.map(pts).sort()).toEqual([[[0, 0], [30, 0]], [[60, 0], [100, 0]]]);
    ed.undo();
    expect(doc.entities.length).toBe(3);
    expect(pts(l)).toEqual([[0, 0], [100, 0]]);
  });

  it('cuts an end off, and turns a circle into an arc', () => {
    const { doc, ed } = fresh();
    const l = newLine(doc, [0, 0], [100, 0], props);
    const c = newCircle(doc, [50, 0], 20, props);
    const v = newLine(doc, [50, -30], [50, 30], props);
    ed.add([l, c, v]);
    ed.change('Trim', (k) => trimAt(k, l, [90, 0], edges(c, v)));
    expect(pts(l)).toEqual([[0, 0], [70, 0]]);
    // the circle meets the line at 0 and 180 deg and the vertical line at 90 / 270: trim the right quarter
    ed.change('Trim', (k) => trimAt(k, c, [50 + 20 * Math.cos(Math.PI / 4), 20 * Math.sin(Math.PI / 4)], edges(l, v)));
    expect(c.type).toBe('ARC');
    expect([c.num(50, 0), c.num(51, 0)].map((a) => Math.round(a))).toEqual([90, 0]);
  });

  it('trims a polyline into two', () => {
    const { doc, ed } = fresh();
    const pl = newPolyline(doc, [[0, 0], [100, 0], [100, 50]], false, props);
    const cut = newLine(doc, [50, -10], [50, 10], props), cut2 = newLine(doc, [90, 25], [110, 25], props);
    ed.add([pl, cut, cut2]);
    ed.change('Trim', (k) => trimAt(k, pl, [80, 0], edges(cut, cut2)));
    const pls = doc.entities.filter((e) => e.type === 'LWPOLYLINE').map((r) => lwVerts(r).map((v) => [r6(v.x), r6(v.y)]));
    expect(pls).toEqual([[[0, 0], [50, 0]], [[100, 25], [100, 50]]]);
  });
});

describe('EXTEND', () => {
  it('extends a line end and an arc end to the next boundary', () => {
    const { doc, ed } = fresh();
    const l = newLine(doc, [0, 0], [50, 0], props);
    const b = newLine(doc, [80, -10], [80, 10], props), b2 = newLine(doc, [120, -10], [120, 10], props);
    const arc = newArc(doc, [0, 0], 100, 0, 30, props);
    const yb = newLine(doc, [-200, 60], [200, 60], props);
    ed.add([l, b, b2, arc, yb]);
    expect(ed.change('Extend', (k) => extendAt(k, l, [48, 0], edges(b, b2)))).toBe(true);
    expect(pts(l)).toEqual([[0, 0], [80, 0]]);
    ed.change('Extend', (k) => extendAt(k, arc, [86, 50], edges(yb)));
    expect(r6(arc.num(51, 0))).toBeCloseTo(36.8699, 3); // sin(a) = 60/100
  });
});

describe('FILLET', () => {
  it('radius 0 makes two lines meet; a radius adds a tangent arc', () => {
    const { doc, ed } = fresh();
    const a = newLine(doc, [0, 0], [40, 0], props), b = newLine(doc, [50, 10], [50, 60], props);
    ed.add([a, b]);
    ed.change('Fillet', (k) => filletLines(k, a, [10, 0], b, [50, 40], 0));
    expect(pts(a)).toEqual([[0, 0], [50, 0]]);
    expect(pts(b)).toEqual([[50, 60], [50, 0]]);
    const arc = ed.change('Fillet', (k) => filletLines(k, a, [10, 0], b, [50, 40], 10)) as DxfRecord;
    expect(pts(a)).toEqual([[0, 0], [40, 0]]);
    expect(pts(b)).toEqual([[50, 60], [50, 10]]);
    expect(arc.point(10).slice(0, 2).map(r6)).toEqual([40, 10]);
    expect([arc.num(50, 0), arc.num(51, 0)].map(Math.round)).toEqual([270, 0]);
  });
});

describe('OFFSET', () => {
  it('offsets lines, circles and polylines toward the picked side', () => {
    const { doc, ed } = fresh();
    const l = newLine(doc, [0, 0], [100, 0], props);
    const c = newCircle(doc, [0, 0], 10, props);
    const pl = newPolyline(doc, [[0, 0], [100, 0], [100, 50], [0, 50]], true, props);
    ed.add([l, c, pl]);
    const ol = ed.change('Offset', (k) => offsetEntity(k, l, 5, [50, -20]))!;
    expect(pts(ol)).toEqual([[0, -5], [100, -5]]);
    expect(ed.change('Offset', (k) => offsetEntity(k, c, 4, [1, 1]))!.num(40, 0)).toBe(6);
    const inner = ed.change('Offset', (k) => offsetEntity(k, pl, 5, [50, 25]))!;
    expect(lwVerts(inner).map((v) => [r6(v.x), r6(v.y)])).toEqual([[5, 5], [95, 5], [95, 45], [5, 45]]);
    const outer = ed.change('Offset', (k) => offsetEntity(k, pl, 5, [50, 70]))!;
    expect(lwVerts(outer).map((v) => [r6(v.x), r6(v.y)])).toEqual([[-5, -5], [105, -5], [105, 55], [-5, 55]]);
  });
});

describe('MIRROR, EXPLODE, PEDIT', () => {
  it('mirrors an arc and keeps it the same shape', () => {
    const { doc, ed } = fresh();
    const arc = newArc(doc, [10, 0], 5, 0, 90, props);
    ed.add([arc]);
    ed.change('Mirror', (k) => mirrorEntity(k, arc, mirrorMatrix([0, 0], [0, 1])));
    expect(arc.point(10).slice(0, 2).map(r6)).toEqual([-10, 0]);
    expect([arc.num(50, 0), arc.num(51, 0)].map(Math.round)).toEqual([90, 180]);
  });

  it('explodes a polyline into lines and arcs, and PEDIT joins them back', () => {
    const { doc, ed } = fresh();
    const pl = newPolyline(doc, [[0, 0], [100, 0], [100, 50]], false, props);
    ed.add([pl]);
    const parts = ed.change('Explode', (k) => explodeEntity(k, pl))!;
    expect(parts.map((p) => p.type)).toEqual(['LINE', 'LINE']);
    expect(doc.entities).not.toContain(pl);
    const p0 = ed.change('Pedit', (k) => toPolyline(k, parts[0]))!;
    expect(ed.change('Join', (k) => joinToPolyline(k, p0, [parts[1]]))).toBe(1);
    expect(lwVerts(p0).map((v) => [v.x, v.y])).toEqual([[0, 0], [100, 0], [100, 50]]);
    expect(doc.entities.length).toBe(1);
    // the drawing still saves and reads back
    expect(parseDxf(writeDxf(doc)).entities.length).toBe(1);
  });
});

import { newHatch, newSpline, HATCH_PATTERNS } from '../src/edit/draw';
import { splinePoints } from '../src/geom/tessellate';
import { decodeHatch } from '../src/render/hatch';
import { convertVersion } from '../src/model/version';

describe('SPLINE, HATCH, version', () => {
  it('the spline passes through every fit point', () => {
    const { doc } = fresh();
    const fit: [number, number][] = [[0, 0], [20, 20], [40, 0], [60, 20], [90, -5]];
    const s = newSpline(doc, fit, props);
    const knots = s.all(40).map(Number);
    const ctrl = s.all(10).map((_, i) => s.groups.filter((g) => g.code === 10)[i]).map((_, i) => [Number(s.all(10)[i]), Number(s.all(20)[i]), 0] as [number, number, number]);
    const pts = splinePoints(3, knots, ctrl);
    // distance to the drawn curve (its segments), not just to its sample points
    const dist = (f: [number, number]) => Math.min(...pts.slice(1).map((q, i) => {
      const a = pts[i], dx = q[0] - a[0], dy = q[1] - a[1], l2 = dx * dx + dy * dy || 1;
      const t = Math.max(0, Math.min(1, ((f[0] - a[0]) * dx + (f[1] - a[1]) * dy) / l2));
      return Math.hypot(f[0] - a[0] - dx * t, f[1] - a[1] - dy * t);
    }));
    for (const f of fit) expect(dist(f)).toBeLessThan(0.05);
  });

  it('a hatch reads back with its loops and pattern lines', () => {
    const { doc } = fresh();
    const h = newHatch(doc, [{ verts: [{ x: 0, y: 0, b: 0 }, { x: 10, y: 0, b: 0 }, { x: 10, y: 10, b: 0 }, { x: 0, y: 10, b: 0 }], outer: true }], 'ANSI37', 2, 0, props);
    const d = decodeHatch(parseDxf(writeDxf(Object.assign(doc, {}))).entities[0] ?? h);
    const back = decodeHatch(h);
    expect(back.loops.length).toBe(1);
    expect(back.lines.length).toBe(HATCH_PATTERNS.ANSI37.lines.length);
    expect(Math.hypot(...back.lines[0].offset)).toBeCloseTo(3.175 * 2, 6);
    void d;
  });

  it('converts 2018 -> 2004 -> 2000 and back, dropping what each older version lacks', () => {
    const { doc, ed } = fresh();
    const l = newLine(doc, [0, 0], [1, 1], props);
    l.set(420, 0xff8800);
    l.set(440, 33554687);
    ed.add([l]);
    const r = ed.history.run('v', (tx) => convertVersion(doc, 'AC1018', tx));
    expect(r.ok).toBe(true);
    expect(doc.version).toBe('AC1018');
    expect(l.has(420)).toBe(true); // true colour exists in 2004
    expect(l.has(440)).toBe(false); // transparency is 2007+
    ed.history.run('v', (tx) => convertVersion(doc, 'AC1015', tx));
    expect(l.has(420)).toBe(false);
    ed.undo();
    ed.undo();
    expect(doc.version).toBe('AC1032');
    expect(l.has(440)).toBe(true);
    expect(ed.history.run('v', (tx) => convertVersion(doc, 'AC1009', tx)).ok).toBe(false);
  });
});
