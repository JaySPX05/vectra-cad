import { describe, expect, it } from 'vitest';
import { tokenize, DxfFormatError } from '../src/dxf/tokenizer';
import { parseDxf } from '../src/dxf/parser';
import { EMPTY_DXF } from '../src/model/template';
import { newCircle, newLine } from '../src/edit/create';
import { Scene } from '../src/render/scene';
import { Editor } from '../src/edit/editor';

describe('tokenizer', () => {
  it('reads LF, CRLF and bare CR line breaks, and spaces around codes', () => {
    const want = [{ code: 0, value: 'SECTION' }, { code: 2, value: ' HEADER' }, { code: -5, value: 'x' }];
    for (const nl of ['\n', '\r\n', '\r']) {
      expect(tokenize(['  0', 'SECTION', '2', ' HEADER', ' -5 ', 'x', '', ''].join(nl))).toEqual(want);
    }
    expect(tokenize(String.fromCharCode(0xfeff) + '0\nEOF\n')).toEqual([{ code: 0, value: 'EOF' }]);
    expect(tokenize('0\nEOF\ndangling')).toEqual([{ code: 0, value: 'EOF' }]);
  });

  it('rejects lines that are not group codes', () => {
    expect(() => tokenize('0\nSECTION\nabc\nx\n')).toThrow(DxfFormatError);
    expect(() => tokenize('0\nSECTION\n  \nx\n')).toThrow(/line 3/);
    expect(() => tokenize('1.5\nx\n')).toThrow(DxfFormatError);
  });
});

describe('large drawings', () => {
  const big = () => {
    const doc = parseDxf(EMPTY_DXF);
    for (let i = 0; i < 3000; i++) doc.entities.push(newLine(doc, [i * 10, 0], [i * 10, 5], { layer: '0' }));
    const small = newCircle(doc, [100, 100], 2, { layer: '0' });
    const large = newCircle(doc, [15000, 0], 10000, { layer: '0' });
    doc.entities.push(small, large);
    return { doc, small, large };
  };
  const count = (sc: Scene, r: object) => {
    const p = sc.geomOf(r as never)!.prims3[0];
    return p.k === 'line' ? p.pts.length / 3 : 0;
  };

  it('small circles get fewer segments, big ones keep VIEWRES', () => {
    const { doc, small, large } = big();
    const sc = new Scene(doc);
    expect(count(sc, small)).toBe(16);
    expect(count(sc, large)).toBe(128);
    // small drawings are unchanged
    const tiny = parseDxf(EMPTY_DXF);
    const c = newCircle(tiny, [0, 0], 2, { layer: '0' });
    tiny.entities.push(c);
    expect(count(new Scene(tiny), c)).toBe(128);
  });

  it('erase, undo and redo work on a drawing with 300,000 entities', () => {
    const doc = parseDxf(EMPTY_DXF);
    for (let i = 0; i < 300000; i++) doc.entities.push(newLine(doc, [i, 0], [i, 1], { layer: '0' }));
    const ed = new Editor(doc, new Scene(doc));
    const victim = doc.entities[1234];
    ed.erase([victim]);
    expect(doc.entities.length).toBe(299999);
    ed.undo();
    expect(doc.entities.length).toBe(300000);
    expect(doc.entities[1234]).toBe(victim);
    ed.redo();
    expect(doc.entities).not.toContain(victim);
  }, 60000);

  it('Scene.create builds the same scene in slices', async () => {
    const { doc } = big();
    const a = new Scene(doc), b = await Scene.create(doc);
    expect(b.items.length).toBe(a.items.length);
    expect(b.extents).toEqual(a.extents);
    expect(b.items.map((g) => g.prims.length)).toEqual(a.items.map((g) => g.prims.length));
    expect(b.pick(100, 5, 1)?.rec).toBe(a.pick(100, 5, 1)?.rec);
  });
});

import { findRegion } from '../src/edit/boundary';
import type { Seg } from '../src/edit/curves';

describe('boundary from separate lines and arcs', () => {
  const L = (a: [number, number], b: [number, number]): Seg => ({ k: 'line', a, b });
  // a square made of four overlapping lines, split by a vertical line, with a circle inside the left half
  const segs: Seg[] = [L([-1, 0], [11, 0]), L([10, -1], [10, 11]), L([11, 10], [-1, 10]), L([0, 11], [0, -1]), L([5, -2], [5, 12]),
    { k: 'arc', c: [2.5, 5], r: 1, a0: 0, sweep: Math.PI * 2 }];
  const area = (vs: { x: number; y: number }[]) => Math.abs(vs.reduce((s, p, i) => { const q = vs[(i + 1) % vs.length]; return s + p.x * q.y - q.x * p.y; }, 0)) / 2;

  it('finds the closed area around a point, with an island', () => {
    const left = findRegion(segs, [1, 1])!;
    expect(left).not.toBeNull();
    expect(left.area).toBeCloseTo(50, 6);
    expect(left.islands.length).toBe(1);
    const right = findRegion(segs, [8, 8])!;
    expect(right.area).toBeCloseTo(50, 6);
    expect(right.islands.length).toBe(0);
    expect(area(right.outer)).toBeCloseTo(50, 6);
  });

  it('inside the circle, and outside everything', () => {
    expect(findRegion(segs, [2.5, 5])!.area).toBeCloseTo(Math.PI, 1); // area of the sampled circle
    expect(findRegion(segs, [20, 20])).toBeNull();
  });
});
