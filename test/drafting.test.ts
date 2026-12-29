import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseDxf } from '../src/dxf/parser';
import { Scene } from '../src/render/scene';
import { Editor } from '../src/edit/editor';
import { ensureLayer, newCircle, newLine, newText } from '../src/edit/create';
import { EMPTY_DXF } from '../src/model/template';
import { gridRound, polarTrack } from '../src/geom/tracking';
import { endDirection, findSnap, trackSnaps, type SnapKind } from '../src/ui/snap';
import { currentTextStyle, deleteTextStyle, listTextStyles, readTextStyle, renameTextStyle, setCurrentTextStyle, writeTextStyle } from '../src/model/textstyles';
import { Tx } from '../src/edit/history';

const fresh = (src: string = EMPTY_DXF) => {
  const doc = parseDxf(src);
  const scene = new Scene(doc);
  return { doc, scene, ed: new Editor(doc, scene) };
};
const near = (a: number[], b: number[], e = 1e-6) => a.every((v, i) => Math.abs(v - b[i]) < e);

describe('polar tracking and grid snap', () => {
  it('puts the cursor on the nearest increment ray within the tolerance', () => {
    const h = polarTrack([0, 0], [10, 5.9], 30, [], 0, 0.5);
    expect(h).toBeTruthy();
    expect(h!.angle).toBeCloseTo(30);
    expect(near(h!.p, [Math.cos(Math.PI / 6) * h!.dist, Math.sin(Math.PI / 6) * h!.dist])).toBe(true);
    expect(polarTrack([0, 0], [10, 3], 30, [], 0, 0.5)).toBeNull(); // between rays
  });
  it('uses additional angles and the relative reference', () => {
    expect(polarTrack([0, 0], [10, 1.77], 90, [10], 0, 0.1)!.angle).toBeCloseTo(10);
    // relative to a 45° segment, the 90° ray points at 135°
    expect(polarTrack([0, 0], [-7.07, 7.08], 90, [], 45, 0.2)!.angle).toBeCloseTo(135);
  });
  it('rounds to the snap grid', () => {
    expect(gridRound([12.4, -7.6], 5, 2)).toEqual([10, -8]);
  });
});

describe('perpendicular, tangent, extension, parallel snaps', () => {
  const modes = (...k: SnapKind[]) => new Set<SnapKind>(k);
  it('perpendicular to a line from the base point', () => {
    const { doc, scene, ed } = fresh();
    ed.add([newLine(doc, [0, 0], [100, 0], { layer: '0' })], 't');
    const s = findSnap(scene, 70, 0.2, 1, undefined, modes('perpendicular'), { base: [30, 40, 0] });
    expect(s?.kind).toBe('perpendicular');
    expect(near([s!.x, s!.y], [30, 0])).toBe(true);
  });
  it('tangent to a circle from the base point', () => {
    const { doc, scene, ed } = fresh();
    ed.add([newCircle(doc, [0, 0], 5, { layer: '0' })], 't');
    const s = findSnap(scene, 2.5, 4.4, 1, undefined, modes('tangent'), { base: [10, 0, 0] });
    expect(s?.kind).toBe('tangent');
    // the tangent point is at 60°: r / d = cos(60°)
    expect(near([s!.x, s!.y], [2.5, 5 * Math.sin(Math.PI / 3)])).toBe(true);
  });
  it('extension past an acquired endpoint and parallel through the base point', () => {
    const { doc } = fresh();
    const l = newLine(doc, [0, 0], [10, 10], { layer: '0' });
    const d = endDirection(l, [10, 10])!;
    const cam = (p: number[]) => [p[0], p[1], p[2]] as [number, number, number];
    const ext = trackSnaps([{ kind: 'extension', p: [10, 10, 0], dir: d }], undefined, 20.2, 19.9, 0.5, cam);
    expect(ext[0].kind).toBe('extension');
    expect(near([ext[0].x, ext[0].y], [20.05, 20.05])).toBe(true);
    expect(trackSnaps([{ kind: 'extension', p: [10, 10, 0], dir: d }], undefined, 5, 5, 0.5, cam)).toHaveLength(0); // not before the end
    const par = trackSnaps([{ kind: 'parallel', p: [0, 0, 0], dir: d }], [0, 50, 0], 10, 60.2, 0.5, cam);
    expect(near([par[0].x, par[0].y], [10.1, 60.1])).toBe(true);
  });
});

describe('text styles', () => {
  it('creates, makes current, renames (with its text) and refuses to delete one in use', () => {
    const { doc } = fresh();
    const tx = new Tx('t');
    writeTextStyle(doc, { name: 'Notes', font: 'arial.ttf', bigFont: '', height: 3.5, widthFactor: 0.8, oblique: 10, backwards: false, upsideDown: false, bold: true, italic: false }, tx);
    expect(listTextStyles(doc)).toEqual(['Standard', 'Notes']);
    const r = readTextStyle(doc, 'notes')!;
    expect([r.font, r.height, r.widthFactor, r.oblique, r.bold]).toEqual(['arial.ttf', 3.5, 0.8, 10, true]);
    const t = newText(doc, [0, 0], 2.5, 'hello', 0, { layer: '0' }, undefined, 'Notes');
    doc.entities.push(t);
    expect(() => deleteTextStyle(doc, 'Notes', tx)).toThrow(/in use/);
    setCurrentTextStyle(doc, 'Notes', tx);
    renameTextStyle(doc, 'Notes', 'Labels', tx);
    expect(t.str(7)).toBe('Labels');
    expect(currentTextStyle(doc)).toBe('Labels');
    doc.entities.pop();
    setCurrentTextStyle(doc, 'Standard', tx);
    deleteTextStyle(doc, 'Labels', tx);
    expect(listTextStyles(doc)).toEqual(['Standard']);
    expect(() => deleteTextStyle(doc, 'Standard', tx)).toThrow();
  });
  it('works in an R12 drawing (no handles or subclass markers)', () => {
    const src = readFileSync(join(__dirname, '..', 'public', 'samples', 'r12_legacy.dxf'), 'utf8');
    const { doc } = fresh(src);
    writeTextStyle(doc, { name: 'OLD', font: 'romans.shx', bigFont: '', height: 0, widthFactor: 1, oblique: 0, backwards: true, upsideDown: false, bold: false, italic: false }, new Tx('t'));
    const rec = doc.tableEntry('STYLE', 'OLD')!;
    expect(rec.has(100)).toBe(false);
    expect(rec.has(5)).toBe(doc.usesHandles);
    expect(readTextStyle(doc, 'OLD')!.backwards).toBe(true);
  });
});

describe('layers and new-object properties', () => {
  it('sets lock, lineweight and plot on a layer', () => {
    const { doc, ed } = fresh();
    ed.setLayerState('0', { locked: true, lineweight: 50, plot: false });
    expect(doc.layer('0')!.num(70, 0) & 4).toBe(4);
    expect(doc.layer('0')!.num(370, 0)).toBe(50);
    expect(doc.layer('0')!.num(290, 1)).toBe(0);
  });
  it('rename moves objects; undo brings the old name back', () => {
    const { doc, ed } = fresh();
    const line = newLine(doc, [0, 0], [1, 1], { layer: '0' });
    ed.add([line], 'line');
    ed.styleTx('layer', (t) => { ensureLayer(doc, 'Walls', t); t.touch(line); line.set(8, 'Walls'); });
    ed.renameLayer('Walls', 'Partitions');
    expect(line.layer).toBe('Partitions');
    expect(doc.layer('Partitions')).toBeTruthy();
    expect(() => ed.deleteLayer('Partitions')).toThrow(/objects/);
    ed.undo();
    expect(line.layer).toBe('Walls');
    expect(() => ed.deleteLayer('0')).toThrow();
  });
  it('new objects get lineweight 370 and linetype scale 48', () => {
    const { doc } = fresh();
    const l = newLine(doc, [0, 0], [1, 0], { layer: '0', lineweight: 35, ltscale: 2 });
    expect(l.num(370, 0)).toBe(35);
    expect(l.num(48, 0)).toBe(2);
    const b = newLine(doc, [0, 0], [1, 0], { layer: '0', lineweight: -1, ltscale: 1 });
    expect(b.has(370) || b.has(48)).toBe(false);
  });
});
