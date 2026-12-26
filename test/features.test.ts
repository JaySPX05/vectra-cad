import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseDxf } from '../src/dxf/parser';
import { writeDxf } from '../src/dxf/writer';
import { Scene } from '../src/render/scene';
import { Editor } from '../src/edit/editor';
import { Ucs } from '../src/model/ucs';
import { newArc, newCircle, newLine, newPolyline } from '../src/edit/create';
import { circlePoints, getViewRes, setViewRes } from '../src/geom/tessellate';
import { EMPTY_DXF } from '../src/model/template';
import type { Vec3 } from '../src/dxf/record';

const root = join(__dirname, '..', 'public', 'samples');
const fresh = (src: string | Uint8Array = EMPTY_DXF) => {
  const doc = parseDxf(src);
  const scene = new Scene(doc);
  return { doc, scene, ed: new Editor(doc, scene) };
};
const props = { layer: '0' };
/** Crossing window x in [90, 110], any y in [-30, 60]. */
const win = (p: Vec3) => p[0] >= 90 && p[0] <= 110 && p[1] >= -30 && p[1] <= 60;

describe('STRETCH', () => {
  it('moves only the points inside the window; whole objects inside move', () => {
    const { doc, ed } = fresh();
    const line = newLine(doc, [0, 0], [100, 0], props);
    const inside = newLine(doc, [95, 10], [105, 20], props);
    const pl = newPolyline(doc, [[0, 0], [100, 0], [100, 50], [0, 50]], true, props);
    const far = newCircle(doc, [0, 0], 5, props);
    const near = newCircle(doc, [100, 10], 5, props);
    ed.add([line, inside, pl, far, near], 'test');
    const n = ed.stretch([line, inside, pl, far, near], win, 20, 0);
    expect(n).toEqual({ stretched: 2, moved: 2 });
    expect(line.point(10)).toEqual([0, 0, 0]);
    expect(line.point(11)).toEqual([120, 0, 0]);
    expect(inside.point(10)).toEqual([115, 10, 0]);
    expect(pl.all(10).map(Number)).toEqual([0, 120, 120, 0]);
    expect(far.point(10)).toEqual([0, 0, 0]);
    expect(near.point(10)).toEqual([120, 10, 0]);
    ed.undo();
    expect(line.point(11)).toEqual([100, 0, 0]);
    expect(pl.all(10).map(Number)).toEqual([0, 100, 100, 0]);
  });

  it('an arc keeps its far end and its included angle', () => {
    const { doc, ed } = fresh();
    // semicircle from (100,0) over the top to (0,0): centre (50,0), r 50
    const arc = newArc(doc, [50, 0], 50, 0, 180, props);
    ed.add([arc], 'test');
    ed.stretch([arc], win, 20, 0);
    const c = arc.point(10), r = arc.num(40, 0);
    const end = (a: number): [number, number] => [c[0] + r * Math.cos((a * Math.PI) / 180), c[1] + r * Math.sin((a * Math.PI) / 180)];
    const [s, e] = [end(arc.num(50, 0)), end(arc.num(51, 0))];
    expect(s[0]).toBeCloseTo(120, 6);
    expect(s[1]).toBeCloseTo(0, 6);
    expect(e[0]).toBeCloseTo(0, 6);
    expect(e[1]).toBeCloseTo(0, 6);
    expect(r).toBeCloseTo(60, 6); // still a semicircle
  });

  it('re-measures a dimension whose second point is inside', () => {
    const { ed } = fresh();
    const dim = ed.addDimension({ kind: 'rotated', p1: [0, 0, 0], p2: [100, 0, 0], loc: [50, -20, 0], dir: [1, 0, 0] }, Ucs.WORLD, props);
    ed.stretch([dim], win, 20, 0);
    expect(dim.num(42, 0)).toBeCloseTo(120, 9);
    expect(dim.point(14)).toEqual([120, 0, 0]);
    expect(dim.point(13)).toEqual([0, 0, 0]);
  });
});

describe('linetypes and LTSCALE', () => {
  it('loads a standard linetype, metric-sized, and new objects can use it', () => {
    const { doc, ed } = fresh();
    expect(ed.loadLinetype('center')).toBe('CENTER');
    const lt = doc.tableEntry('LTYPE', 'CENTER')!;
    expect(lt.all(49).map(Number)).toEqual([31.75, -6.35, 6.35, -6.35]); // acadiso.lin
    expect(lt.num(73, 0)).toBe(4);
    const l = newLine(doc, [0, 0], [10, 0], { layer: '0', color: 1, linetype: 'CENTER' });
    expect(l.str(6, '')).toBe('CENTER');
    expect(l.num(62, 256)).toBe(1);
    // the saved file reads back with the linetype and the line using it
    const back = parseDxf(writeDxf(doc));
    expect(back.tableEntry('LTYPE', 'CENTER')?.all(49).length).toBe(4);
    expect(ed.loadLinetype('NOSUCH')).toBeNull();
  });

  it('setLinetype changes objects, ByLayer removes the group, undo restores', () => {
    const { doc, ed } = fresh();
    const l = newLine(doc, [0, 0], [10, 0], props);
    ed.add([l], 'test');
    expect(ed.setLinetype([l], 'HIDDEN')).toBe(true);
    expect(l.str(6, '')).toBe('HIDDEN');
    ed.setLinetype([l], 'BYLAYER');
    expect(l.has(6)).toBe(false);
    ed.undo();
    expect(l.str(6, '')).toBe('HIDDEN');
  });

  it('LTSCALE is written to the header and undoable', () => {
    const { doc, ed } = fresh();
    ed.setLtScale(10);
    expect(doc.headerNum('$LTSCALE', 0)).toBe(10);
    ed.undo();
    expect(doc.headerNum('$LTSCALE', 0)).toBe(1);
  });
});

describe('VIEWRES', () => {
  it('sets the number of segments per circle (1000 = 128)', () => {
    expect(getViewRes()).toBe(1000);
    expect(circlePoints([0, 0, 0], 1).length).toBe(128);
    setViewRes(250);
    expect(circlePoints([0, 0, 0], 1).length).toBe(32);
    setViewRes(1);
    expect(circlePoints([0, 0, 0], 1).length).toBe(8);
    setViewRes(1000);
  });
});

describe('dimension labels', () => {
  it('with DIMTIX a diameter label sits at the centre, a radius label halfway along the line', () => {
    const { ed } = fresh();
    const dia = ed.addDimension({ kind: 'diameter', center: [0, 0, 0], radius: 20, textPos: [60, 30, 0], centreText: true, overrides: { DIMTIX: 1 } }, Ucs.WORLD, props);
    expect(dia.num(70, 0) & 128).toBe(0);
    expect(Math.hypot(...(dia.point(11).slice(0, 2) as [number, number]))).toBeLessThan(5);
    const rad = ed.addDimension({ kind: 'radius', center: [0, 0, 0], radius: 20, textPos: [60, 0, 0], centreText: true, overrides: { DIMTIX: 1 } }, Ucs.WORLD, props);
    expect(rad.point(11)[0]).toBeCloseTo(10, 0);
    // by default the label stays where it was placed, even with DIMTIX (the commands do this)
    const free = ed.addDimension({ kind: 'radius', center: [0, 0, 0], radius: 20, textPos: [60, 0, 0], overrides: { DIMTIX: 1 } }, Ucs.WORLD, props);
    expect(free.num(70, 0) & 128).toBe(128);
    expect(free.point(11)[0]).toBeCloseTo(60, 6);
  });

  it('centreDimText brings a moved label back and keeps it there', () => {
    const { ed } = fresh();
    const dim = ed.addDimension({ kind: 'rotated', p1: [0, 0, 0], p2: [100, 0, 0], loc: [50, -20, 0], dir: [1, 0, 0] }, Ucs.WORLD, props);
    const mid = dim.point(11)[0];
    ed.history.run('drag label', (tx) => {
      tx.touch(dim);
      dim.set(70, dim.num(70, 0) | 128);
      dim.setPoint(11, [150, 40, 0]);
    });
    ed.centreDimText([dim]);
    expect(dim.num(70, 0) & 128).toBe(0);
    expect(dim.point(11)[0]).toBeCloseTo(mid, 9);
  });

  it('a drawing that opens from a sample keeps its own dimension graphics when re-saved', () => {
    // guard for the label overrides: nothing changes in existing dimensions by itself
    const bytes = new Uint8Array(readFileSync(join(root, 'dimensions_leaders.dxf')));
    const { doc } = fresh(bytes);
    expect(writeDxf(doc)).toBe(writeDxf(parseDxf(bytes)));
  });
});

import { dimStyleFor } from '../src/dims/style';

describe('DIMUPDATE', () => {
  it('gives every dimension the current style settings, replacing its own overrides', () => {
    const { doc, ed } = fresh();
    const a = ed.addDimension({ kind: 'rotated', p1: [0, 0, 0], p2: [100, 0, 0], loc: [50, -20, 0], dir: [1, 0, 0], textHeight: 7 }, Ucs.WORLD, props);
    const b = ed.addDimension({ kind: 'aligned', p1: [0, 0, 0], p2: [0, 80, 0], loc: [-20, 40, 0], scale: 3 }, Ucs.WORLD, props);
    ed.setDimensionText(b, 'HOLE <>');
    expect(ed.updateDimensions([a, b, newLine(doc, [0, 0], [1, 1], props)], 'Standard', { textHeight: 5, overrides: { DIMDEC: 1 } })).toBe(2);
    for (const d of [a, b]) {
      const st = dimStyleFor(doc, d);
      expect(st.txt).toBeCloseTo(5, 9);
      expect(st.dec).toBe(1);
      expect(st.scale).toBe(1); // b's own DIMSCALE 3 is gone
    }
    expect(b.get(1)).toBe('HOLE <>'); // text override kept
    ed.undo();
    expect(dimStyleFor(doc, a).txt).toBeCloseTo(7, 9);
    expect(dimStyleFor(doc, b).scale).toBe(3);
  });
});

import { gripsFor } from '../src/edit/grips';

describe('moving a dimension value', () => {
  const setup = () => {
    const { doc, ed } = fresh();
    const d = ed.addDimension({ kind: 'rotated', p1: [0, 0, 0], p2: [100, 0, 0], loc: [50, -15, 0], dir: [1, 0, 0] }, Ucs.WORLD, props);
    const arrows = () => doc.block(d.str(2))!.entities.filter((e) => e.type === 'SOLID').map((e) => +e.point(10)[1].toFixed(6));
    return { doc, ed, d, arrows };
  };

  it('dragging the value grip takes the dimension line and arrows along (DIMTMOVE 0)', () => {
    const { ed, d, arrows } = setup();
    const g = gripsFor(d).find((x) => x.id === 'd11')!;
    ed.grip(d, g, g.x + 10, g.y - 20);
    expect(d.point(10)[1]).toBeCloseTo(-35, 6); // line moved across by -20 ...
    expect(d.point(10)[0]).toBeCloseTo(100, 6); // ... not along
    expect(arrows().every((y) => Math.abs(y + 35) < 1e-6)).toBe(true);
    expect(d.point(11)[0]).toBeCloseTo(60, 6); // the value is where it was dropped
  });

  it('STRETCH with only the value in the window moves value, line and arrows', () => {
    const { ed, d, arrows } = setup();
    const t = d.point(11);
    const r = ed.stretch([d], (p) => Math.abs(p[0] - t[0]) < 5 && Math.abs(p[1] - t[1]) < 5, 0, -10);
    expect(r.stretched).toBe(1);
    expect(d.point(10)[1]).toBeCloseTo(-25, 6);
    expect(arrows().every((y) => Math.abs(y + 25) < 1e-6)).toBe(true);
    expect(d.num(42, 0)).toBeCloseTo(100, 9); // still measures the same points
  });

  it('a value moved with the line already moved does not shift it twice', () => {
    const { ed, d } = setup();
    // window over the whole dimension line (point 10 and the value) but not the extension line origins
    ed.stretch([d], (p) => p[1] < -5, 0, -10);
    expect(d.point(10)[1]).toBeCloseTo(-25, 6);
  });
});

import { linetypePicture, STANDARD_LINETYPES } from '../src/model/linetypes';
import { HATCH_PATTERNS } from '../src/edit/draw';
describe('own pattern descriptions', () => {
  it('draws linetype pictures from the dash lengths', () => {
    expect(linetypePicture([0.5, -0.25], 12)).toBe('___  ___  __');
    expect(linetypePicture([0, -0.25], 6)).toBe('.  .');
    expect(STANDARD_LINETYPES.find((l) => l.name === 'DASHDOT')!.desc).toMatch(/^___  \.  ___/);
    expect(Object.values(HATCH_PATTERNS).every((p) => !/iron|brick|masonry/i.test(p.desc))).toBe(true);
  });
});
