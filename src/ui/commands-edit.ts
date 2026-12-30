// Modify commands with ZWCAD's step-by-step options (ZWCAD 2026 command reference): MOVE, COPY,
// ROTATE, SCALE, OFFSET, ARRAY / ARRAYRECT / ARRAYPOLAR, ALIGN, TRIM, EXTEND, FILLET, PEDIT, JOIN,
// HATCH, MLEADER, BLOCK, INSERT. Option names and short forms (capital letters) follow ZWCAD.
import { CancelError, type App, type P2 } from './app';
import { type CommandDef, fmt, isPoint, needPoint, pline, props, transformedPreview } from './commands';
import { askAngle, askDist, askYesNo } from './commands-draw';
import { boxCentre, boxSize, closedLoops, dimScaleFactor, EDITABLE, segDistOf, wxy } from './commands-modify';
import { DxfRecord } from '../dxf/record';
import type { Prim3 } from '../render/prims';
import { type Similarity, similarityInUcs, transformEntity } from '../edit/transform';
import { edgesOf, entitySegs, intersectParams, lwClosed, lwVerts, planarXY, segPoint, setLwVerts, type PVert, type Seg } from '../edit/curves';
import { extendAt, filletLines, joinToPolyline, offsetEntity, toPolyline, trimAt } from '../edit/modify';
import { findRegion, type Region } from '../edit/boundary';
import { HATCH_PATTERNS, createNamedBlock, newHatch, newInsert, newLeader } from '../edit/draw';
import { dimStyleFor } from '../dims/style';

const DEG = Math.PI / 180;
const dist = (a: P2, b: P2) => Math.hypot(b[0] - a[0], b[1] - a[1]);
const ang = (a: P2, b: P2) => Math.atan2(b[1] - a[1], b[0] - a[0]);
type SimOpts = Parameters<typeof similarityInUcs>[1];

/** Copies of `recs` transformed by each of `ts`, in one undo step. Returns how many were made. */
function addCopies(app: App, label: string, recs: DxfRecord[], ts: Similarity[]): number {
  return app.editor.change(label, (k) => {
    let n = 0;
    for (const t of ts) {
      for (const r of recs) {
        try {
          const c = k.clone(r);
          transformEntity(c, t, k.doc);
          k.add(c);
          n++;
        } catch { /* cannot be transformed */ }
      }
    }
    return n;
  });
}
const report = (app: App, skipped: string[]) => {
  if (skipped.length) app.log(`Skipped (not transformable): ${[...new Set(skipped)].join(', ')}`, 'warn');
};

/** "Specify base point or [Displacement] <Displacement>" + second point; returns the move vector (UCS). */
async function baseAndSecond(app: App, recs: DxfRecord[], first: string, extraKw: string[] = []): Promise<P2 | string> {
  const kws = ['Displacement', ...extraKw];
  const v = await app.getPoint(`${first} or [${kws.join('/')}] <Displacement>`, { keywords: kws, allowEmpty: true });
  if (typeof v === 'string' && v !== 'Displacement') return v;
  if (v === null || v === 'Displacement') {
    const d = await app.getPoint('Specify displacement <0,0,0>', { allowEmpty: true, noSnap: true });
    return isPoint(d) ? d : [0, 0];
  }
  if (!isPoint(v)) throw new CancelError('');
  const base = v;
  const to = await app.getPoint('Specify second point or <use first point as displacement>', {
    base, allowEmpty: true, preview: (p) => transformedPreview(app, recs, similarityInUcs(app.ucs, { dx: p[0] - base[0], dy: p[1] - base[1] })),
  });
  return isPoint(to) ? [to[0] - base[0], to[1] - base[1]] : base;
}

// ---- MOVE --------------------------------------------------------------------------------------------------------
async function moveCmd(app: App) {
  const sel = await app.getSelection();
  if (!sel.length) return;
  const d = await baseAndSecond(app, sel, 'Specify base point');
  if (typeof d === 'string') return;
  report(app, app.editor.move(sel, d[0], d[1], app.ucs).skipped);
  app.clearSelection();
}

// ---- COPY --------------------------------------------------------------------------------------------------------
let copyMode: 'Single' | 'Multiple' = 'Multiple';
async function copyCmd(app: App) {
  const sel = await app.getSelection();
  if (!sel.length) return;
  app.log(`Current settings:  Copy mode = ${copyMode}`);
  let base: P2 | null = null;
  while (!base) {
    const v = await app.getPoint('Specify base point or [Displacement/mOde] <Displacement>', { keywords: ['Displacement', 'mOde'], allowEmpty: true });
    if (v === 'mOde') {
      const m = await app.getPoint(`Enter a copy mode option [Single/Multiple] <${copyMode}>`, { keywords: ['Single', 'Multiple'], allowEmpty: true });
      if (m === 'Single' || m === 'Multiple') copyMode = m;
      continue;
    }
    if (v === null || v === 'Displacement') {
      const d = await app.getPoint('Specify displacement <0,0,0>', { allowEmpty: true, noSnap: true });
      if (isPoint(d)) app.editor.copy(sel, d[0], d[1], app.ucs);
      return app.clearSelection();
    }
    if (isPoint(v)) base = v;
  }
  const B = base;
  const move = (p: P2) => similarityInUcs(app.ucs, { dx: p[0] - B[0], dy: p[1] - B[1] });
  let made = 0;
  for (;;) {
    const kws = made ? ['Array', 'Exit', 'Undo'] : ['Array'];
    const v = await app.getPoint(made ? 'Specify second point or [Array/Exit/Undo] <Exit>' : 'Specify second point or [Array] <use first point as displacement>', {
      base: B, allowEmpty: true, keywords: kws, preview: (p) => transformedPreview(app, sel, move(p)),
    });
    if (v === null || v === 'Exit') {
      if (v === null && !made) app.editor.copy(sel, B[0], B[1], app.ucs);
      break;
    }
    if (v === 'Undo') {
      if (made) { app.editor.undo(); made--; }
      continue;
    }
    if (v === 'Array') {
      const nv = await askDist(app, 'Enter number of items to array', 2);
      const n = typeof nv === 'number' ? Math.round(nv) : 2;
      if (n < 2) continue;
      let fit = false;
      const arr = (p: P2, f: boolean) => Array.from({ length: n - 1 }, (_, i) => {
        const k = f ? (i + 1) / (n - 1) : i + 1;
        return similarityInUcs(app.ucs, { dx: (p[0] - B[0]) * k, dy: (p[1] - B[1]) * k });
      });
      for (;;) {
        const q = await app.getPoint(fit ? 'Specify second point' : 'Specify second point or [Fit]', {
          base: B, keywords: fit ? [] : ['Fit'], preview: (p) => arr(p, fit).flatMap((t) => transformedPreview(app, sel, t)),
        });
        if (q === 'Fit') { fit = true; continue; }
        if (isPoint(q)) { addCopies(app, 'Copy', sel, arr(q, fit)); made++; }
        break;
      }
      if (copyMode === 'Single') break;
      continue;
    }
    if (!isPoint(v)) continue;
    app.editor.copy(sel, v[0] - B[0], v[1] - B[1], app.ucs);
    made++;
    if (copyMode === 'Single') break;
  }
  app.clearSelection();
}

// ---- ROTATE ------------------------------------------------------------------------------------------------------
let lastRotation = 0;
async function rotateCmd(app: App) {
  app.log('Current positive angle in UCS:  ANGDIR=counterclockwise  ANGBASE=0');
  const sel = await app.getSelection();
  if (!sel.length) return;
  const base = await needPoint(app, 'Specify base point');
  let copy = false;
  for (;;) {
    const v = await app.getPoint(`Specify rotation angle or [Copy/Reference] <${fmt(lastRotation)}>`, {
      base, rawNumber: true, allowEmpty: true, keywords: ['Copy', 'Reference'],
      preview: (p) => transformedPreview(app, sel, similarityInUcs(app.ucs, { base, angle: ang(base, p) })),
    });
    if (v === 'Copy') { copy = true; app.log('Rotating a copy of the selected objects.'); continue; }
    let angle: number | null = null;
    if (v === 'Reference') {
      const ref = await askAngle(app, 'Specify the reference angle', 0);
      if (typeof ref !== 'number') return;
      const nv = await askAngle(app, 'Specify the new angle or [Points]', 0, base, ['Points']);
      let na: number;
      if (nv === 'Points') {
        const p1 = await needPoint(app, 'Specify first point');
        const p2 = await needPoint(app, 'Specify second point', { base: p1 });
        na = ang(p1, p2);
      } else na = nv as number;
      angle = na - ref;
    } else if (v === null) angle = lastRotation * DEG;
    else if (isPoint(v)) angle = ang(base, v);
    else if (typeof v === 'string' && Number.isFinite(Number(v))) angle = Number(v) * DEG;
    if (angle === null) continue;
    lastRotation = +(angle / DEG).toFixed(10);
    const t = similarityInUcs(app.ucs, { base, angle });
    if (copy) addCopies(app, 'Rotate', sel, [t]);
    else report(app, app.editor.rotate(sel, base, angle, app.ucs).skipped);
    break;
  }
  app.clearSelection();
}

// ---- SCALE -------------------------------------------------------------------------------------------------------
let lastScale = 1;
async function scaleCmd(app: App) {
  const sel = await app.getSelection();
  if (!sel.length) return;
  const base = await needPoint(app, 'Specify base point');
  let copy = false;
  for (;;) {
    const v = await app.getPoint(`Specify scale factor or [Copy/Reference] <${fmt(lastScale)}>`, {
      base, rawNumber: true, allowEmpty: true, keywords: ['Copy', 'Reference'],
      preview: (p) => (dist(base, p) > 0 ? transformedPreview(app, sel, similarityInUcs(app.ucs, { base, scale: dist(base, p) })) : []),
    });
    if (v === 'Copy') { copy = true; app.log('Scaling a copy of the selected objects.'); continue; }
    let k: number | null = null;
    if (v === 'Reference') {
      const ref = await askDist(app, 'Specify reference length', 1);
      if (typeof ref !== 'number' || ref <= 0) return;
      const nv = await askDist(app, 'Specify new length or [Points]', 1, base, ['Points']);
      let nl: number;
      if (nv === 'Points') {
        const p1 = await needPoint(app, 'Specify first point');
        const p2 = await needPoint(app, 'Specify second point', { base: p1 });
        nl = dist(p1, p2);
      } else nl = nv as number;
      k = nl / ref;
    } else if (v === null) k = lastScale;
    else if (isPoint(v)) k = dist(base, v);
    else k = Number(v);
    if (!(k! > 0)) { app.log('Value must be positive and nonzero.', 'warn'); continue; }
    lastScale = k!;
    if (copy) addCopies(app, 'Scale', sel, [similarityInUcs(app.ucs, { base, scale: k! })]);
    else report(app, app.editor.scale(sel, base, k!, app.ucs).skipped);
    break;
  }
  app.clearSelection();
}

// ---- OFFSET ------------------------------------------------------------------------------------------------------
const OFF = { dist: null as number | null, erase: false, layer: 'Source' as 'Source' | 'Current' };
async function offsetCmd(app: App) {
  app.log(`Current settings: Erase source=${OFF.erase ? 'Yes' : 'No'}  Layer=${OFF.layer}  OFFSETGAPTYPE=0`);
  let through = OFF.dist === null;
  for (;;) {
    const def = OFF.dist === null ? 'Through' : fmt(OFF.dist);
    const v = await app.getPoint(`Specify offset distance or [Through/Erase/Layer] <${def}>`, { rawNumber: true, allowEmpty: true, keywords: ['Through', 'Erase', 'Layer'] });
    if (v === 'Erase') { OFF.erase = await askYesNo(app, 'Erase source object after offsetting?', OFF.erase); continue; }
    if (v === 'Layer') {
      const l = await app.getPoint(`Enter layer option for offset objects [Current/Source] <${OFF.layer}>`, { keywords: ['Current', 'Source'], allowEmpty: true });
      if (l === 'Current' || l === 'Source') OFF.layer = l;
      continue;
    }
    if (v === 'Through') { through = true; break; }
    if (v === null) break; // the default
    if (isPoint(v)) {
      const b = await needPoint(app, 'Specify second point', { base: v });
      OFF.dist = dist(v, b);
      through = false;
      break;
    }
    if (Number(v) > 0) { OFF.dist = Number(v); through = false; break; }
    app.log('Value must be positive and nonzero.', 'warn');
  }
  const doOffset = (src: DxfRecord, w: P2): DxfRecord | null => {
    const d = through ? Math.min(...(entitySegs(src) ?? []).map((s) => segDistOf(s, w))) : OFF.dist!;
    return app.editor.change('Offset', (k) => {
      const made = offsetEntity(k, src, d, w);
      if (made && OFF.layer === 'Current') made.set(8, app.currentLayer);
      if (made && OFF.erase) k.remove(src);
      return made;
    });
  };
  let done = 0;
  for (;;) {
    const sel = await app.getEntityOr('Select object to offset or [Exit/Undo] <Exit>', EDITABLE, ['Exit', 'Undo']);
    if (sel === null || sel === 'Exit') return;
    if (sel === 'Undo') { if (done) { app.editor.undo(); done--; } continue; }
    if (typeof sel === 'string') continue;
    let src = sel.rec;
    let multiple = false;
    for (;;) {
      const sideMsg = through ? 'Specify through point' : 'Specify point on side to offset';
      const kws = multiple ? ['Exit', 'Undo'] : ['Exit', 'Multiple', 'Undo'];
      const p = await app.getPoint(`${sideMsg} or [${kws.join('/')}] <${multiple ? 'next object' : 'Exit'}>`, { keywords: kws, allowEmpty: true });
      if (p === 'Exit') return;
      if (p === null) { if (multiple) break; return; }
      if (p === 'Multiple') { multiple = true; continue; }
      if (p === 'Undo') { if (done) { app.editor.undo(); done--; } continue; }
      if (!isPoint(p)) continue;
      const made = doOffset(src, wxy(app, p));
      if (!made) { app.log('Cannot offset that object.', 'warn'); continue; }
      done++;
      if (!multiple) break;
      src = made;
    }
  }
}

// ---- ARRAY / ARRAYRECT / ARRAYPOLAR (non-associative) ----------------------------------------------------------------
async function arrayRect(app: App, sel: DxfRecord[]) {
  const sz = boxSize(app, sel);
  let cols = 4, rows = 3, dx = +(sz[0] * 1.5).toPrecision(4), dy = +(sz[1] * 1.5).toPrecision(4);
  app.log('Type = Rectangular  Associative = No');
  const offsets = (): SimOpts[] => {
    const out: SimOpts[] = [];
    for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) if (r || c) out.push({ dx: c * dx, dy: r * dy });
    return out;
  };
  const askCount = async (what: string, def: number) => { const v = await askDist(app, `Enter number of ${what} or [Expression]`, def, undefined, ['Expression']); return typeof v === 'number' && v >= 1 ? Math.round(v) : def; };
  const askSpacing = async (what: string, def: number, count: number, total = true) => {
    const v = await askDist(app, `Specify the distance between ${what}${total ? ' or [Total/Expression]' : ' or [Unit cell]'}`, def, undefined, total ? ['Total', 'Expression'] : ['Unit cell']);
    if (v === 'Total') { const t = await askDist(app, `Specify the distance between first and last ${what.replace(/s$/, '')}`, def * (count - 1)); return typeof t === 'number' && count > 1 ? t / (count - 1) : def; }
    if (v === 'Unit cell') {
      const a = await needPoint(app, 'Specify first corner of unit cell');
      const b = await needPoint(app, 'Specify opposite corner', { base: a });
      dy = b[1] - a[1];
      return b[0] - a[0];
    }
    return typeof v === 'number' ? v : def;
  };
  for (;;) {
    const v = await app.getPoint('Select grip to edit array or [ASsociative/Base point/COUnt/Spacing/COLumns/Rows/Levels/eXit] <eXit>', {
      keywords: ['ASsociative', 'Base point', 'COUnt', 'Spacing', 'COLumns', 'Rows', 'Levels', 'eXit'], allowEmpty: true,
      preview: () => offsets().flatMap((o) => transformedPreview(app, sel, similarityInUcs(app.ucs, o))),
    });
    if (v === null || v === 'eXit' || isPoint(v)) break;
    if (v === 'COUnt') { cols = await askCount('columns', cols); rows = await askCount('rows', rows); }
    else if (v === 'Spacing') { dx = await askSpacing('columns', dx, cols, false); dy = await askSpacing('rows', dy, rows, true); }
    else if (v === 'COLumns') { cols = await askCount('columns', cols); dx = await askSpacing('columns', dx, cols); }
    else if (v === 'Rows') {
      rows = await askCount('rows', rows); dy = await askSpacing('rows', dy, rows);
      await askDist(app, 'Specify the incrementing elevation between rows or [Expression]', 0, undefined, ['Expression']);
    } else if (v === 'ASsociative') {
      if (await askYesNo(app, 'Create associative array?', false)) app.log('Associative arrays are not available; the copies are separate objects.', 'warn');
    } else if (v === 'Base point') await app.getPoint('Specify base point or [Key point] <centroid>', { keywords: ['Key point'], allowEmpty: true });
    else if (v === 'Levels') app.log('Levels (3D) are not available in Vectra CAD.', 'warn');
  }
  const n = addCopies(app, 'Array', sel, offsets().map((o) => similarityInUcs(app.ucs, o)));
  app.log(`${n} copies made.`);
}

async function arrayPolar(app: App, sel: DxfRecord[]) {
  app.log('Type = Polar  Associative = No');
  let c: P2 | null = null;
  while (!c) {
    const v = await app.getPoint('Specify center point of array or [Base point/Axis of rotation]', { keywords: ['Base point', 'Axis of rotation'] });
    if (v === null) throw new CancelError('');
    if (isPoint(v)) c = v;
    else if (v === 'Base point') await app.getPoint('Specify base point or [Key point] <centroid>', { keywords: ['Key point'], allowEmpty: true });
    else app.log('Axis of rotation (3D) is not available; pick the centre point.', 'warn');
  }
  const C = c;
  let items = 6, fill = 360, rotate = true, rows = 1, rowDist = +(boxSize(app, sel)[0] * 1.5).toPrecision(4);
  const centre = boxCentre(app, sel) ?? C;
  const transforms = (): SimOpts[] => {
    const out: SimOpts[] = [];
    const step = (Math.abs(fill) >= 360 ? fill / items : fill / Math.max(1, items - 1)) * DEG;
    const r0 = dist(C, centre), a0 = ang(C, centre);
    for (let row = 0; row < rows; row++) {
      // further rows move outwards from the centre
      const push = row * rowDist;
      const pdx = r0 > 1e-12 ? Math.cos(a0) * push : push, pdy = r0 > 1e-12 ? Math.sin(a0) * push : 0;
      for (let i = 0; i < items; i++) {
        if (!i && !row) continue;
        const a = step * i;
        if (rotate) {
          // move outwards first, then rotate about the centre
          const qx = pdx * Math.cos(a) - pdy * Math.sin(a), qy = pdx * Math.sin(a) + pdy * Math.cos(a);
          out.push({ base: C, angle: a, dx: qx, dy: qy });
        } else {
          const dx = centre[0] - C[0] + pdx, dy = centre[1] - C[1] + pdy;
          out.push({ dx: dx * Math.cos(a) - dy * Math.sin(a) - (centre[0] - C[0]), dy: dx * Math.sin(a) + dy * Math.cos(a) - (centre[1] - C[1]) });
        }
      }
    }
    return out;
  };
  for (;;) {
    const v = await app.getPoint('Select grip to edit array or [ASsociative/Base point/Items/Angle between/Fill angle/ROWs/Levels/ROTate items/eXit] <eXit>', {
      keywords: ['ASsociative', 'Base point', 'Items', 'Angle between', 'Fill angle', 'ROWs', 'Levels', 'ROTate items', 'eXit'], allowEmpty: true,
      preview: () => transforms().flatMap((o) => transformedPreview(app, sel, similarityInUcs(app.ucs, o))),
    });
    if (v === null || v === 'eXit' || isPoint(v)) break;
    if (v === 'Items') { const n = await askDist(app, 'Enter number of items in array or [Expression]', items, undefined, ['Expression']); if (typeof n === 'number' && n >= 2) items = Math.round(n); }
    else if (v === 'Angle between') {
      const between = Math.abs(fill) >= 360 ? fill / items : fill / Math.max(1, items - 1);
      const a = await askAngle(app, 'Specify the angle between items or [EXpression]', between * DEG, undefined, ['EXpression']);
      if (typeof a === 'number') fill = Math.max(-360, Math.min(360, (a / DEG) * (Math.abs(fill) >= 360 ? items : items - 1)));
    } else if (v === 'Fill angle') { const a = await askAngle(app, 'Specify the angle to fill (+=ccw, -=cw) or [EXpression]', fill * DEG, undefined, ['EXpression']); if (typeof a === 'number') fill = a / DEG; }
    else if (v === 'ROWs') {
      const n = await askDist(app, 'Enter number of rows or [Expression]', rows, undefined, ['Expression']); if (typeof n === 'number' && n >= 1) rows = Math.round(n);
      const d = await askDist(app, 'Specify the distance between rows or [Total/Expression]', rowDist, undefined, ['Total', 'Expression']); if (typeof d === 'number') rowDist = d;
    } else if (v === 'ROTate items') rotate = await askYesNo(app, 'Rotate arrayed items?', rotate);
    else if (v === 'ASsociative') { if (await askYesNo(app, 'Create associative array?', false)) app.log('Associative arrays are not available; the copies are separate objects.', 'warn'); }
    else if (v === 'Base point') await app.getPoint('Specify base point or [Key point] <centroid>', { keywords: ['Key point'], allowEmpty: true });
    else if (v === 'Levels') app.log('Levels (3D) are not available in Vectra CAD.', 'warn');
  }
  const n = addCopies(app, 'Array', sel, transforms().map((o) => similarityInUcs(app.ucs, o)));
  app.log(`${n} copies made.`);
}

async function arrayCmd(app: App, kind?: 'R' | 'P') {
  const sel = await app.getSelection();
  if (!sel.length) return;
  if (!kind) {
    const t = await app.getPoint('Enter array type [Rectangular/PAth/POlar] <Rectangular>', { keywords: ['Rectangular', 'PAth', 'POlar'], allowEmpty: true });
    if (t === 'PAth') return app.log('Path arrays are not available in Vectra CAD yet.', 'warn');
    kind = t === 'POlar' ? 'P' : 'R';
  }
  await (kind === 'P' ? arrayPolar(app, sel) : arrayRect(app, sel));
  app.clearSelection();
}

// ---- ALIGN -------------------------------------------------------------------------------------------------------
async function alignCmd(app: App) {
  const recs = await app.getSelection();
  if (!recs.length) return;
  const s1 = await needPoint(app, 'Specify first source point');
  const d1 = await needPoint(app, 'Specify first destination point', { base: s1 });
  const s2 = await app.getPoint('Specify second source point', { allowEmpty: true });
  let opts: SimOpts = { dx: d1[0] - s1[0], dy: d1[1] - s1[1] };
  if (isPoint(s2)) {
    const d2 = await needPoint(app, 'Specify second destination point', { base: s2 });
    const s3 = await app.getPoint('Specify third source point or <continue>', { allowEmpty: true });
    if (isPoint(s3)) await needPoint(app, 'Specify third destination point', { base: s3 }); // 3D: only the first two pairs matter in the plan
    const a = ang(d1, d2) - ang(s1, s2);
    const sc = (await askYesNo(app, 'Scale objects based on alignment points?', false)) ? dist(d1, d2) / (dist(s1, s2) || 1) : 1;
    opts = { base: s1, angle: a, scale: sc, dx: d1[0] - s1[0], dy: d1[1] - s1[1] };
  }
  const r = app.editor.transform('Align', recs, similarityInUcs(app.ucs, opts));
  report(app, r.skipped);
  app.clearSelection();
}

// ---- TRIM / EXTEND --------------------------------------------------------------------------------------------------
const EDGE = { extend: false };
/** Edges, with Edge = Extend: lines lengthened far and arcs as full circles. */
function edgeSegs(app: App, recs: Set<DxfRecord> | null, except: DxfRecord): Seg[] {
  const src = recs ? [...recs] : app.scene.items.map((g) => g.rec);
  const segs = src.filter((r) => r !== except && app.scene.geomOf(r)).flatMap((r) => edgesOf(app.scene.geomOf(r)!));
  if (!EDGE.extend) return segs;
  return segs.map((s) => {
    if (s.k === 'arc') return { ...s, a0: 0, sweep: Math.PI * 2 };
    const d = dist(s.a, s.b) || 1, ux = (s.b[0] - s.a[0]) / d, uy = (s.b[1] - s.a[1]) / d, L = 1e7;
    return { k: 'line', a: [s.a[0] - ux * L, s.a[1] - uy * L], b: [s.b[0] + ux * L, s.b[1] + uy * L] } as Seg;
  });
}
/** Points where a fence (polyline of UCS points) crosses an object, in WCS. */
function fenceHits(app: App, r: DxfRecord, fence: P2[]): P2[] {
  const segs = entitySegs(r);
  if (!segs) return [];
  const out: P2[] = [];
  for (let i = 0; i + 1 < fence.length; i++) {
    const f: Seg = { k: 'line', a: wxy(app, fence[i]), b: wxy(app, fence[i + 1]) };
    for (const s of segs) for (const t of intersectParams(f, s)) out.push(segPoint(f, t));
  }
  return out;
}
/** A point of an object inside a crossing box (WCS box), or null. */
function pointInBox(r: DxfRecord, box: [number, number, number, number]): P2 | null {
  for (const s of entitySegs(r) ?? []) {
    for (let i = 1; i < 32; i++) {
      const p = segPoint(s, i / 32);
      if (p[0] >= box[0] && p[0] <= box[2] && p[1] >= box[1] && p[1] <= box[3]) return p;
    }
  }
  return null;
}
async function fencePoints(app: App): Promise<P2[]> {
  const pts: P2[] = [await needPoint(app, 'Specify first fence point')];
  for (;;) {
    const v = await app.getPoint('Specify next fence point or [Undo]', { base: pts[pts.length - 1], keywords: ['Undo'], allowEmpty: true, preview: (p) => [pline(app.ucs, [...pts, p])] });
    if (v === null) return pts;
    if (v === 'Undo') { if (pts.length > 1) pts.pop(); continue; }
    if (isPoint(v)) pts.push(v);
  }
}
async function crossingBox(app: App): Promise<[number, number, number, number]> {
  const a = await needPoint(app, 'Specify first corner', { noSnap: true });
  const b = await needPoint(app, 'Specify opposite corner', { boxFrom: a, crossing: true, noSnap: true });
  const wa = wxy(app, a), wb = wxy(app, b);
  return [Math.min(wa[0], wb[0]), Math.min(wa[1], wb[1]), Math.max(wa[0], wb[0]), Math.max(wa[1], wb[1])];
}

async function trimExtend(app: App, trim: boolean) {
  const what = trim ? 'trim' : 'extend';
  app.log(`Current settings: Projection=UCS, Edge=${EDGE.extend ? 'Extend' : 'None'}`);
  app.log(trim ? 'Select cutting edges ...' : 'Select boundary edges ...');
  app.clearSelection();
  const sel = await app.getSelection('Select objects or <select all>');
  const edgesFrom: Set<DxfRecord> | null = sel.length ? new Set(sel) : null;
  app.clearSelection();
  const ok = (r: DxfRecord) => EDITABLE(r) && (trim || r.type !== 'CIRCLE');
  const apply = (r: DxfRecord, wPick: P2): boolean =>
    !!app.editor.change(trim ? 'Trim' : 'Extend', (k) => (trim ? trimAt : extendAt)(k, r, wPick, edgeSegs(app, edgesFrom, r)));
  let done = 0;
  const kws = trim ? ['Fence', 'Crossing', 'Project', 'Edge', 'eRase', 'Undo'] : ['Fence', 'Crossing', 'Project', 'Edge', 'Undo'];
  for (;;) {
    const v = await app.getEntityOr(`Select object to ${what} or [${kws.join('/')}]`, ok, kws);
    if (v === null) return;
    if (typeof v !== 'string') {
      if (apply(v.rec, wxy(app, v.p))) done++;
      else app.log(trim ? 'Object does not intersect a cutting edge.' : 'Object does not intersect a boundary edge.', 'warn');
      continue;
    }
    if (v === 'Undo') {
      if (done) { app.editor.undo(); done--; } else app.log('All operations have been undone.');
    } else if (v === 'Edge') {
      const e = await app.getPoint(`Enter an implied edge extension mode [Extend/No extend] <${EDGE.extend ? 'Extend' : 'No extend'}>`, { keywords: ['Extend', 'No extend'], allowEmpty: true });
      if (e === 'Extend' || e === 'No extend') EDGE.extend = e === 'Extend';
    } else if (v === 'Project') {
      await app.getPoint('Enter a projection option [None/Ucs/View] <Ucs>', { keywords: ['None', 'Ucs', 'View'], allowEmpty: true });
    } else if (v === 'eRase') {
      const er = await app.getSelection('Select objects to erase or <exit>');
      if (er.length) { app.editor.erase(er); done++; }
      app.clearSelection();
    } else if (v === 'Fence') {
      const fence = await fencePoints(app);
      for (const g of [...app.scene.items]) {
        if (!ok(g.rec)) continue;
        for (const hit of fenceHits(app, g.rec, fence)) if (apply(g.rec, hit)) { done++; break; }
      }
    } else if (v === 'Crossing') {
      const box = await crossingBox(app);
      for (const g of [...app.scene.items]) {
        if (!ok(g.rec)) continue;
        const p = pointInBox(g.rec, box);
        if (p && apply(g.rec, p)) done++;
      }
    }
  }
}

// ---- FILLET ------------------------------------------------------------------------------------------------------
const FIL = { radius: 0, trim: true };
/** Fillet every corner between two straight segments of a polyline. Returns how many. */
function filletPolyline(pl: DxfRecord, r: number): PVert[] | null {
  const vs = lwVerts(pl);
  const closed = lwClosed(pl);
  const n = vs.length;
  const out: PVert[] = [];
  let count = 0;
  for (let i = 0; i < n; i++) {
    const cur = vs[i];
    const hasPrev = closed || i > 0, hasNext = closed || i < n - 1;
    const prev = vs[(i - 1 + n) % n], next = vs[(i + 1) % n];
    if (!hasPrev || !hasNext || Math.abs(prev.b) > 1e-12 || Math.abs(cur.b) > 1e-12 || r <= 0) { out.push({ ...cur }); continue; }
    const a1 = Math.atan2(cur.y - prev.y, cur.x - prev.x), a2 = Math.atan2(next.y - cur.y, next.x - cur.x);
    let turn = a2 - a1;
    while (turn > Math.PI) turn -= 2 * Math.PI;
    while (turn < -Math.PI) turn += 2 * Math.PI;
    const t = r * Math.tan(Math.abs(turn) / 2);
    const l1 = Math.hypot(cur.x - prev.x, cur.y - prev.y), l2 = Math.hypot(next.x - cur.x, next.y - cur.y);
    if (Math.abs(turn) < 1e-9 || t > l1 / 2 + 1e-9 || t > l2 / 2 + 1e-9) { out.push({ ...cur }); continue; }
    out.push({ x: cur.x - Math.cos(a1) * t, y: cur.y - Math.sin(a1) * t, b: Math.tan(turn / 4) }, { x: cur.x + Math.cos(a2) * t, y: cur.y + Math.sin(a2) * t, b: 0 });
    count++;
  }
  return count ? out : null;
}

async function filletCmd(app: App) {
  app.log(`Current settings: Mode = ${FIL.trim ? 'TRIM' : 'NOTRIM'}, Radius = ${fmt(FIL.radius)}`);
  const isLine = (x: DxfRecord) => x.type === 'LINE' && planarXY(x);
  let multiple = false, done = 0;
  for (;;) {
    const a = await app.getEntityOr('Select first object or [Undo/Polyline/Radius/Trim/Multiple]', isLine, ['Undo', 'Polyline', 'Radius', 'Trim', 'Multiple']);
    if (a === null) return;
    if (a === 'Radius') { const r = await askDist(app, 'Specify fillet radius', FIL.radius); if (typeof r === 'number' && r >= 0) FIL.radius = r; continue; }
    if (a === 'Trim') {
      const t = await app.getPoint(`Enter Trim mode option [Trim/No trim] <${FIL.trim ? 'Trim' : 'No trim'}>`, { keywords: ['Trim', 'No trim'], allowEmpty: true });
      if (t === 'Trim' || t === 'No trim') FIL.trim = t === 'Trim';
      continue;
    }
    if (a === 'Multiple') { multiple = true; continue; }
    if (a === 'Undo') { if (done) { app.editor.undo(); done--; } else app.log('Command has been completely undone.'); continue; }
    if (a === 'Polyline') {
      const pe = await app.getEntity('Select 2D polyline', (x) => x.type === 'LWPOLYLINE' && planarXY(x));
      if (!pe) continue;
      const nv = filletPolyline(pe.rec, FIL.radius);
      if (!nv) { app.log('0 lines were filleted.'); continue; }
      const corners = nv.length - lwVerts(pe.rec).length;
      app.editor.change('Fillet', (k) => { k.touch(pe.rec); setLwVerts(pe.rec, nv, lwClosed(pe.rec)); });
      app.log(`${corners} lines were filleted.`);
      done++;
      if (!multiple) return;
      continue;
    }
    if (typeof a === 'string') continue;
    let b: { rec: DxfRecord; p: P2 } | string | null;
    for (;;) {
      b = await app.getEntityOr('Select second object or shift-select to apply corner or [Radius]', (x) => isLine(x) && x !== a.rec, ['Radius']);
      if (b !== 'Radius') break;
      const r = await askDist(app, 'Specify fillet radius', FIL.radius);
      if (typeof r === 'number' && r >= 0) FIL.radius = r;
    }
    if (!b || typeof b === 'string') return;
    const B = b;
    const res = app.editor.change('Fillet', (k) => {
      if (FIL.trim) return filletLines(k, a.rec, wxy(app, a.p), B.rec, wxy(app, B.p), FIL.radius);
      // No trim: work on copies that are not added, keep only the arc
      const arc = filletLines(k, k.clone(a.rec), wxy(app, a.p), k.clone(B.rec), wxy(app, B.p), FIL.radius);
      return arc;
    });
    if (res === false) app.log('Lines are parallel, or the radius is too large.', 'warn');
    else done++;
    if (!multiple) return;
  }
}

// ---- PEDIT -------------------------------------------------------------------------------------------------------
async function peditCmd(app: App) {
  const plOk = (r: DxfRecord) => (r.type === 'LWPOLYLINE' || r.type === 'LINE' || r.type === 'ARC') && planarXY(r);
  const s = await app.getEntityOr('Select polyline or [Multiple]', plOk, ['Multiple']);
  if (s === null) return;
  let pls: DxfRecord[] = [];
  if (s === 'Multiple') {
    app.clearSelection();
    const sel = (await app.getSelection('Select objects')).filter(plOk);
    app.clearSelection();
    if (!sel.length) return;
    const conv = sel.some((r) => r.type !== 'LWPOLYLINE') ? await askYesNo(app, 'Convert Lines, Arcs and Splines to polylines?', true) : false;
    for (const r of sel) {
      if (r.type === 'LWPOLYLINE') pls.push(r);
      else if (conv) { const m = app.editor.change('Pedit', (k) => toPolyline(k, r)); if (m) pls.push(m); }
    }
  } else if (typeof s !== 'string') {
    let pl = s.rec;
    if (pl.type !== 'LWPOLYLINE') {
      if (!(await askYesNo(app, 'Object selected is not a polyline. Do you want to turn it into one?', true))) return;
      const made = app.editor.change('Pedit', (k) => toPolyline(k, pl));
      if (!made) return;
      pl = made;
    }
    pls = [pl];
  }
  if (!pls.length) return;
  let steps = 0;
  const edit = (label: string, fn: (pl: DxfRecord) => void) => {
    app.editor.change(label, (k) => { for (const pl of pls) { k.touch(pl); fn(pl); } });
    steps++;
  };
  for (;;) {
    const closed = pls.length === 1 && lwClosed(pls[0]);
    const first = pls.length > 1 ? 'Close/Open' : closed ? 'Open' : 'Close';
    const opts = [...first.split('/'), 'Join', 'Width', 'Edit vertex', 'Fit', 'Spline', 'Decurve', 'Ltype gen', 'Reverse', 'Undo'];
    const o = await app.getPoint(`Enter an option [${opts.join('/')}]`, { keywords: opts, allowEmpty: true });
    if (o === null) return;
    if (o === 'Close' || o === 'Open') edit(o, (pl) => pl.set(70, (pl.num(70, 0) & ~1) | (o === 'Close' ? 1 : 0)));
    else if (o === 'Join') {
      app.clearSelection();
      const others = await app.getSelection('Select objects');
      app.clearSelection();
      const n = app.editor.change('Join', (k) => joinToPolyline(k, pls[0], others));
      steps++;
      app.log(`${n} segments added to polyline`);
    } else if (o === 'Width') {
      const w = await askDist(app, 'Specify new width for all segments', pls[0].num(43, 0));
      if (typeof w === 'number') edit('Width', (pl) => { setLwVerts(pl, lwVerts(pl), lwClosed(pl)); pl.set(43, Math.max(0, w)); });
    } else if (o === 'Decurve') edit('Decurve', (pl) => setLwVerts(pl, lwVerts(pl).map((v) => ({ ...v, b: 0 })), lwClosed(pl)));
    else if (o === 'Reverse') {
      edit('Reverse', (pl) => {
        const vs = lwVerts(pl), c = lwClosed(pl), n = vs.length;
        // reversed order; each segment's bulge moves to its new start vertex and changes sign
        const rv: PVert[] = vs.map((_, i) => {
          const v = vs[n - 1 - i];
          const segStart = c ? vs[(n - 2 - i + n) % n] : vs[n - 2 - i];
          return { x: v.x, y: v.y, b: segStart && (c || i < n - 1) ? -segStart.b : 0 };
        });
        setLwVerts(pl, rv, c);
      });
      app.log('Polyline direction has been reversed.');
    } else if (o === 'Ltype gen') {
      const cur = (pls[0].num(70, 0) & 128) !== 0;
      const v = await app.getPoint(`Enter polyline linetype generation option [ON/OFF] <${cur ? 'On' : 'Off'}>`, { keywords: ['ON', 'OFF'], allowEmpty: true });
      if (v === 'ON' || v === 'OFF') edit('Ltype gen', (pl) => pl.set(70, (pl.num(70, 0) & ~128) | (v === 'ON' ? 128 : 0)));
    } else if (o === 'Undo') {
      if (steps) { app.editor.undo(); steps--; } else app.log('Nothing to undo in PEDIT.');
    } else app.log(`${o} is not available in Vectra CAD yet.`, 'warn');
  }
}

// ---- JOIN --------------------------------------------------------------------------------------------------------
const EPS = 1e-6;
function lineOf(r: DxfRecord): { a: P2; b: P2 } { return { a: [r.point(10)[0], r.point(10)[1]], b: [r.point(11)[0], r.point(11)[1]] }; }
const collinear = (l: { a: P2; b: P2 }, m: { a: P2; b: P2 }) => {
  const d = dist(l.a, l.b) || 1;
  const off = (p: P2) => Math.abs((p[0] - l.a[0]) * (l.b[1] - l.a[1]) - (p[1] - l.a[1]) * (l.b[0] - l.a[0])) / d;
  return off(m.a) < EPS * Math.max(1, d) && off(m.b) < EPS * Math.max(1, d);
};
async function joinCmd(app: App) {
  const sel = (await app.getSelection('Select source object or multiple objects to join at once')).filter((r) => planarXY(r) && ['LINE', 'ARC', 'LWPOLYLINE'].includes(r.type));
  app.clearSelection();
  if (!sel.length) return;
  let objs = sel;
  if (sel.length === 1) {
    const more = (await app.getSelection('Select objects to join')).filter((r) => r !== sel[0] && planarXY(r) && ['LINE', 'ARC', 'LWPOLYLINE'].includes(r.type));
    app.clearSelection();
    objs = [sel[0], ...more];
  }
  if (objs.length < 2) return app.log('0 objects joined.');
  const src = objs[0];
  // all collinear lines that touch or overlap -> one line
  if (objs.every((r) => r.type === 'LINE')) {
    const L = lineOf(src);
    if (objs.every((r) => collinear(L, lineOf(r)))) {
      const d = dist(L.a, L.b) || 1, ux = (L.b[0] - L.a[0]) / d, uy = (L.b[1] - L.a[1]) / d;
      const ts = objs.map((r) => { const m = lineOf(r); return [((m.a[0] - L.a[0]) * ux + (m.a[1] - L.a[1]) * uy), ((m.b[0] - L.a[0]) * ux + (m.b[1] - L.a[1]) * uy)].sort((x, y) => x - y); }).sort((x, y) => x[0] - y[0]);
      let end = ts[0][1];
      for (const t of ts.slice(1)) { if (t[0] > end + EPS) return app.log('Lines must touch or overlap to be joined into one line.', 'warn'); end = Math.max(end, t[1]); }
      const t0 = ts[0][0];
      app.editor.change('Join', (k) => {
        k.touch(src);
        src.setPoint(10, [L.a[0] + ux * t0, L.a[1] + uy * t0, src.point(10)[2]]);
        src.setPoint(11, [L.a[0] + ux * end, L.a[1] + uy * end, src.point(11)[2]]);
        for (const r of objs.slice(1)) k.remove(r);
      });
      return app.log(`${objs.length - 1} lines joined to source`);
    }
  }
  // arcs on the same circle -> one arc
  if (objs.every((r) => r.type === 'ARC')) {
    const c = src.point(10), r0 = src.num(40, 0);
    if (objs.every((r) => dist([r.point(10)[0], r.point(10)[1]], [c[0], c[1]]) < EPS && Math.abs(r.num(40, 0) - r0) < EPS)) {
      const spans = objs.map((r) => { const a = r.num(50, 0); let b = r.num(51, 0); if (b <= a) b += 360; return [a, b]; }).sort((x, y) => x[0] - y[0]);
      let [a0, a1] = spans[0];
      for (const [s, e] of spans.slice(1)) { if (s > a1 + 1e-6) return app.log('Arcs must touch or overlap to be joined.', 'warn'); a1 = Math.max(a1, e); }
      app.editor.change('Join', (k) => {
        k.touch(src);
        src.set(50, a0 % 360);
        src.set(51, a1 % 360);
        for (const r of objs.slice(1)) k.remove(r);
      });
      return app.log(`${objs.length - 1} arcs joined to source`);
    }
  }
  // otherwise one polyline from objects that meet end to end
  const n = app.editor.change('Join', (k) => {
    const pl = src.type === 'LWPOLYLINE' ? src : toPolyline(k, src);
    if (!pl) return 0;
    return joinToPolyline(k, pl, objs.slice(1));
  });
  app.log(n ? `${n + 1} objects converted to 1 polyline` : 'Objects must meet end to end to be joined.', n ? '' : 'warn');
}

/**
 * The closed area around a WCS point, from the lines, arcs, circles and polylines in view
 * (or anywhere, when nothing in view encloses it).
 */
export function regionAt(app: App, w: P2): Region | null {
  const v = app.view, vb: [number, number, number, number] = [v.cx - v.w / 2 / v.s, v.cy - v.h / 2 / v.s, v.cx + v.w / 2 / v.s, v.cy + v.h / 2 / v.s];
  const collect = (inView: boolean) => app.scene.items.filter((g) => EDITABLE(g.rec) && (!inView || (g.bbox && !(g.bbox[2] < vb[0] || g.bbox[0] > vb[2] || g.bbox[3] < vb[1] || g.bbox[1] > vb[3])))).flatMap((g) => entitySegs(g.rec) ?? []);
  return findRegion(collect(true), w) ?? findRegion(collect(false), w);
}

// ---- HATCH (command-line form, as -HATCH) ---------------------------------------------------------------------------
const HAT = { pattern: 'ANSI31', scale: 1, angle: 0 };
async function hatchCmd(app: App) {
  const names = Object.keys(HATCH_PATTERNS);
  const loops = closedLoops(app);
  const chosen: { verts: PVert[]; outer: boolean }[] = [];
  let seed: P2 | undefined;
  for (;;) {
    const v = await app.getPoint('Specify internal point or [Properties/Select objects]', { keywords: ['Properties', 'Select objects'], allowEmpty: true });
    if (v === null) break;
    if (v === 'Properties') {
      for (;;) {
        const pv = ((await app.getText(`Enter a pattern name or [?/Solid] <${HAT.pattern}>`, HAT.pattern)) ?? '').trim().toUpperCase();
        if (pv === '?') { app.log(`Patterns: ${names.map((n) => `${n} (${HATCH_PATTERNS[n].desc})`).join(', ')}`); continue; }
        const p = pv === 'S' ? 'SOLID' : names.find((n) => n === pv);
        if (!p) { app.log(`Pattern "${pv}" not found.`, 'warn'); continue; }
        HAT.pattern = p;
        break;
      }
      if (HAT.pattern !== 'SOLID') {
        const s = await askDist(app, 'Specify a scale for the pattern', HAT.scale);
        if (typeof s === 'number' && s > 0) HAT.scale = s;
        const a = await askAngle(app, 'Specify an angle for the pattern', HAT.angle * DEG);
        if (typeof a === 'number') HAT.angle = a / DEG;
      }
      continue;
    }
    if (v === 'Select objects') {
      const sel = new Set(await app.getSelection('Select objects'));
      app.clearSelection();
      for (const l of loops.filter((x) => sel.has(x.rec))) chosen.push({ verts: l.verts, outer: !chosen.length });
      continue;
    }
    if (!isPoint(v)) continue;
    const w = wxy(app, v);
    const reg = regionAt(app, w);
    if (!reg) { app.log('Valid hatch boundary not found.', 'warn'); continue; }
    seed ??= w;
    chosen.push({ verts: reg.outer, outer: true }, ...reg.islands.map((verts) => ({ verts, outer: false })));
    app.log('Analyzing the selected data... Selected boundary added.');
  }
  if (!chosen.length) return;
  app.editor.add([newHatch(app.doc, chosen, HAT.pattern, HAT.scale, HAT.angle, props(app), seed)], 'Hatch');
}

// ---- MLEADER -----------------------------------------------------------------------------------------------------
let maxPoints = 2;
async function mleaderCmd(app: App) {
  let order: 'arrow' | 'landing' | 'content' = 'arrow';
  let first: P2 | null = null;
  while (!first) {
    const msg = order === 'arrow' ? 'Specify leader arrowhead location or [leader Landing first/Content first/Options] <Options>'
      : order === 'landing' ? 'Specify leader landing location or [leader arrowHead first/Content first/Options] <Options>'
      : 'Specify first corner of text or [leader arrowHead first/leader Landing first/Options] <Options>';
    const kws = order === 'arrow' ? ['leader Landing first', 'Content first', 'Options'] : order === 'landing' ? ['leader arrowHead first', 'Content first', 'Options'] : ['leader arrowHead first', 'leader Landing first', 'Options'];
    const v = await app.getPoint(msg, { keywords: kws, allowEmpty: true });
    if (v === 'leader Landing first') order = 'landing';
    else if (v === 'leader arrowHead first') order = 'arrow';
    else if (v === 'Content first') order = 'content';
    else if (v === null || v === 'Options') {
      const o = await app.getPoint('Enter an option [Leader type/leader lAnding/Content type/Maxpoints/First angle/Second angle/eXit options] <eXit options>', {
        keywords: ['Leader type', 'leader lAnding', 'Content type', 'Maxpoints', 'First angle', 'Second angle', 'eXit options'], allowEmpty: true,
      });
      if (o === 'Maxpoints') { const n = await askDist(app, 'Enter the maximum points for leader line', maxPoints); if (typeof n === 'number' && n >= 2) maxPoints = Math.round(n); }
      else if (typeof o === 'string' && o !== 'eXit options') app.log(`${o}: straight leaders with text are used.`);
    } else if (isPoint(v)) first = v;
  }
  let pts: P2[];
  let text: string | null = null;
  if (order === 'arrow') {
    pts = [first];
    while (pts.length < maxPoints) {
      const v = await app.getPoint(pts.length < 2 ? 'Specify leader landing location' : 'Specify next point', {
        base: pts[pts.length - 1], allowEmpty: pts.length >= 2, preview: (p) => [pline(app.ucs, [...pts, p])],
      });
      if (!isPoint(v)) break;
      pts.push(v);
    }
  } else if (order === 'landing') {
    const a = await needPoint(app, 'Specify leader arrowhead location', { base: first, preview: (p) => [pline(app.ucs, [p, first!])] });
    pts = [a, first];
  } else {
    text = (await app.getText('Enter the leader text')) ?? '';
    const a = await needPoint(app, 'Specify leader arrowhead location', { base: first, preview: (p) => [pline(app.ucs, [p, first!])] });
    pts = [a, first];
  }
  text ??= (await app.getText('Enter the leader text')) ?? '';
  if (!text.trim() || pts.length < 2) return;
  const st = dimStyleFor(app.doc, new DxfRecord('DIMENSION', []));
  const k = dimScaleFactor(app);
  app.editor.change('Leader', (kit) => {
    for (const e of newLeader(kit.doc, pts.map((p) => wxy(app, p)), text!, st.txt * k, st.asz * k, st.name, props(app), kit.tx)) kit.add(e);
  });
}

// ---- BLOCK -------------------------------------------------------------------------------------------------------
async function blockCmd(app: App) {
  const names = () => app.doc.blocks.map((b) => b.begin.str(2)).filter((n) => n && !n.startsWith('*'));
  let name = '';
  for (;;) {
    name = ((await app.getText('Enter block name or [?]')) ?? '').trim();
    if (!name) return;
    if (name === '?') { app.log(`Defined blocks: ${names().join(', ') || '(none)'}`); continue; }
    if (!/^[^<>/\\":;?*|,=`]+$/.test(name)) { app.log('Invalid block name.', 'warn'); continue; }
    if (app.doc.block(name)) { app.log(`Block "${name}" already exists.`, 'warn'); continue; }
    break;
  }
  let base: P2 | null = null;
  while (!base) {
    const v = await app.getPoint('Specify insertion base point or [Annotative]', { keywords: ['Annotative'] });
    if (v === null) throw new CancelError('');
    if (v === 'Annotative') { await askYesNo(app, 'Create annotative block?', false); continue; }
    if (isPoint(v)) base = v;
  }
  const recs = (await app.getSelection('Select objects')).filter((r) => r.type !== 'VIEWPORT');
  if (!recs.length) return;
  const keepV = await app.getPoint('Specify an option for the selected objects [Retain/Convert to block/Delete] <Convert to block>', { keywords: ['Retain', 'Convert to block', 'Delete'], allowEmpty: true });
  const keep = keepV === 'Retain' ? 'R' : keepV === 'Delete' ? 'D' : 'C';
  const b = wxy(app, base);
  const ok = app.editor.change('Block', (k) => {
    const ents = keep === 'R' ? recs.map((r) => k.clone(r)) : recs;
    if (keep !== 'R') for (const r of recs) k.remove(r);
    const blk = createNamedBlock(k.doc, name, b, ents, k.tx, () => undefined);
    if (!blk) return false;
    if (keep === 'C') k.add(newInsert(k.doc, name, b, 1, 0, props(app)));
    return true;
  });
  app.clearSelection();
  app.log(ok ? `Block "${name}" created with ${recs.length} object(s).` : 'Could not create the block.', ok ? '' : 'warn');
}

// ---- INSERT ------------------------------------------------------------------------------------------------------
let lastBlock = '';
async function insertCmd(app: App) {
  const names = app.doc.blocks.map((b) => b.begin.str(2)).filter((n) => n && !n.startsWith('*'));
  if (!names.length) return app.log('This drawing has no blocks. Make one with BLOCK.', 'warn');
  const def = names.includes(lastBlock) ? lastBlock : names[0];
  let name: string | undefined;
  while (!name) {
    const v = ((await app.getText(`Enter block name or [?] <${def}>`, def)) ?? '').trim() || def;
    if (v === '?') { app.log(`Defined blocks: ${names.join(', ')}`); continue; }
    name = names.find((n) => n.toUpperCase() === v.toUpperCase());
    if (!name) { app.log(`Block "${v}" not found.`, 'warn'); return; }
  }
  lastBlock = name;
  let sx: number | null = null, sy: number | null = null, rot: number | null = null;
  const mk = (p: P2) => {
    const r = newInsert(app.doc, name!, wxy(app, p), 1, 0, props(app));
    const x = sx ?? 1, y = sy ?? sx ?? 1;
    if (x !== 1 || y !== 1) { r.set(41, x); r.set(42, y); r.set(43, x); }
    if (rot) r.set(50, rot / DEG);
    return r;
  };
  let p: P2 | null = null;
  while (!p) {
    const v = await app.getPoint('Specify insertion point or [Basepoint/Scale/X/Y/Z/Rotate]', {
      keywords: ['Basepoint', 'Scale', 'X', 'Y', 'Z', 'Rotate'], preview: (q) => app.scene.previewPrims3([mk(q)]),
    });
    if (v === null) throw new CancelError('');
    if (isPoint(v)) p = v;
    else if (v === 'Scale') { const s = await askDist(app, 'Specify scale factor for XYZ axes', 1); if (typeof s === 'number' && s) sx = sy = s; }
    else if (v === 'X') { const s = await askDist(app, 'Specify X scale factor', 1); if (typeof s === 'number' && s) sx = s; }
    else if (v === 'Y') { const s = await askDist(app, 'Specify Y scale factor', 1); if (typeof s === 'number' && s) sy = s; }
    else if (v === 'Z') await askDist(app, 'Specify Z scale factor', 1);
    else if (v === 'Rotate') { const a = await askAngle(app, 'Specify rotation angle', 0); if (typeof a === 'number') rot = a; }
    else if (v === 'Basepoint') app.log('The block keeps its own base point.');
  }
  if (sx === null) {
    const s = await askDist(app, 'Enter X scale factor, specify opposite corner, or [Corner/XYZ]', 1, undefined, ['Corner', 'XYZ']);
    sx = typeof s === 'number' && s ? s : 1;
    const y = await app.getPoint('Enter Y scale factor <use X scale factor>', { rawNumber: true, allowEmpty: true });
    sy = typeof y === 'string' && Number(y) ? Number(y) : sx;
  }
  if (rot === null) {
    const a = await askAngle(app, 'Specify rotation angle', 0, p);
    rot = typeof a === 'number' ? a : 0;
  }
  app.editor.add([mk(p)], 'Insert');
}

export const EDIT_COMMANDS: CommandDef[] = [
  { name: 'REDRAW', aliases: ['R', 'REDRAWALL', 'RA'], help: 'Refresh the display', run: async (app) => { app.redraw(); } },
  { name: 'MOVE', aliases: ['M'], help: 'Move: base point or [Displacement], then the second point', run: moveCmd },
  { name: 'COPY', aliases: ['CO', 'CP'], help: 'Copy: [Displacement/mOde], second points [Array/Exit/Undo]', run: copyCmd },
  { name: 'ROTATE', aliases: ['RO'], help: 'Rotate about a base point: angle or [Copy/Reference]', run: rotateCmd },
  { name: 'SCALE', aliases: ['SC'], help: 'Scale about a base point: factor or [Copy/Reference]', run: scaleCmd },
  { name: 'OFFSET', aliases: ['O'], help: 'Offset: distance or [Through/Erase/Layer], then objects [Exit/Multiple/Undo]', run: offsetCmd },
  { name: 'ARRAY', aliases: ['AR'], help: 'Array: [Rectangular/PAth/POlar]', run: (app) => arrayCmd(app) },
  { name: 'ARRAYRECT', aliases: [], help: 'Rectangular array: [COUnt/Spacing/COLumns/Rows/eXit]', run: (app) => arrayCmd(app, 'R') },
  { name: 'ARRAYPOLAR', aliases: [], help: 'Polar array: centre, then [Items/Angle between/Fill angle/ROWs/ROTate items/eXit]', run: (app) => arrayCmd(app, 'P') },
  { name: 'ALIGN', aliases: ['AL'], help: 'Align with one or two pairs of points; optionally scale', run: alignCmd },
  { name: 'TRIM', aliases: ['TR'], help: 'Trim: cutting edges (Enter = all), then pick or [Fence/Crossing/Project/Edge/eRase/Undo]', run: (app) => trimExtend(app, true) },
  { name: 'EXTEND', aliases: ['EX'], help: 'Extend: boundary edges (Enter = all), then pick or [Fence/Crossing/Project/Edge/Undo]', run: (app) => trimExtend(app, false) },
  { name: 'FILLET', aliases: ['F'], help: 'Fillet lines: [Undo/Polyline/Radius/Trim/Multiple]', run: filletCmd },
  { name: 'PEDIT', aliases: ['PE'], help: 'Edit polylines: [Close/Open/Join/Width/Decurve/Ltype gen/Reverse/Undo], or [Multiple]', run: peditCmd },
  { name: 'JOIN', aliases: ['J'], help: 'Join collinear lines, arcs on one circle, or objects meeting end to end into a polyline', run: joinCmd },
  { name: 'HATCH', aliases: ['H', '-HATCH'], help: 'Hatch: pick internal points or [Properties/Select objects], Enter to finish', run: hatchCmd },
  { name: 'BHATCH', aliases: ['BH'], help: 'Hatch (same as HATCH)', run: hatchCmd },
  { name: 'MLEADER', aliases: ['MLD'], help: 'Leader: arrowhead, landing, text; or [leader Landing first/Content first/Options]', run: mleaderCmd },
  { name: 'QLEADER', aliases: ['LE'], help: 'Leader with text (same steps as MLEADER)', run: mleaderCmd },
  { name: 'LEADER', aliases: ['LEAD'], help: 'Leader with text (same steps as MLEADER)', run: mleaderCmd },
  { name: 'BLOCK', aliases: ['B', 'BLO', 'BMAKE', 'BMOD', '-BLOCK'], help: 'Make a block: name or [?], base point, objects, [Retain/Convert to block/Delete]', run: blockCmd },
  { name: 'INSERT', aliases: ['I', '-INSERT', 'DDINSERT', 'INSERTURL'], help: 'Insert a block: name or [?], point or [Basepoint/Scale/X/Y/Z/Rotate], scale, rotation', run: insertCmd },
];
export type { Prim3 };
