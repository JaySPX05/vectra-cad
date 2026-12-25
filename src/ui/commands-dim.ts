// Dimension commands with ZWCAD's step-by-step options (ZWCAD 2026 command reference): DIMLINEAR,
// DIMALIGNED, DIMROTATED, DIMRADIUS, DIMDIAMETER, DIMANGULAR, DIMORDINATE, DIMARC, DIMBASELINE,
// DIMCONTINUE, DIMEDIT, DIMTEDIT, DIMCENTER, DIMOVERRIDE, DIMSPACE, DIMREGEN, -DIMSTYLE.
import { CancelError, type App, type P2 } from './app';
import { type CommandDef, curveOf, dimSizing, fmt, isPoint, needPoint, pline, props, updateDims, W } from './commands';
import { askAngle } from './commands-draw';
import { DxfRecord, type Vec3 } from '../dxf/record';
import type { Prim3 } from '../render/prims';
import { type DimSpec, previewDimension, regenDimension } from '../dims/create';
import { buildDimension } from '../dims/build';
import { arcDimGraphics, newArcDimension } from '../dims/arcdim';
import { dimStyle, dimStyleFor, readDimOverrides, writeDimOverrides, type VarValue } from '../dims/style';
import { VAR_BY_NAME, VAR_BY_CODE, DIM_VARS } from '../dims/vars';
import { listStyles, readStyle, setCurrent, writeStyle } from '../dims/styles-table';
import { newLine } from '../edit/create';
import { apply, ocsToWcs } from '../geom/ocs';
import { lwVerts, bulgeArc } from '../edit/curves';

const DEG = Math.PI / 180;
const TAU = Math.PI * 2;
const isDim = (r: DxfRecord) => r.type === 'DIMENSION';
const u2 = (app: App, p: Vec3): P2 => app.ucs.fromWcs(p).slice(0, 2) as P2;

/** The most recent dimension made by a command (base of DIMBASELINE / DIMCONTINUE). */
let lastDim: DxfRecord | null = null;

function preview(app: App, spec: DimSpec): Prim3[] {
  return app.scene.previewPrims3(previewDimension(app.doc, { ...spec, ...dimSizing(app) }, app.ucs));
}
function create(app: App, spec: DimSpec): DxfRecord {
  const rec = app.editor.addDimension({ ...spec, ...dimSizing(app) }, app.ucs, props(app));
  lastDim = rec;
  const label = app.doc.block(rec.str(2))?.entities.find((e) => e.type === 'MTEXT' || e.type === 'TEXT')?.get(1) ?? '';
  app.log(`Dimension text = ${label.replace(/%%c/gi, '⌀').replace(/%%d/gi, '°').replace(/\\[A-Za-z][^;]*;|[{}]/g, '') || fmt(rec.num(42, 0))}`);
  return rec;
}

/** Text / Mtext / Angle answers shared by every "Specify dimension line location" prompt. */
interface TextState { text?: string; textAngle?: number }
async function textOption(app: App, kw: string, st: TextState, measured: string) {
  if (kw === 'Text' || kw === 'Mtext') {
    const t = await app.getText(`Enter dimension text <${measured}>`, '<>');
    if (t !== null) st.text = t === '<>' ? undefined : t;
  } else if (kw === 'Angle') {
    const a = await askAngle(app, 'Specify angle of dimension text');
    if (typeof a === 'number') st.textAngle = a / DEG;
  }
}

/** Points measured by DIMLINEAR / DIMALIGNED from a picked object. */
type Origins = { p1: P2; p2: P2; circle?: { c: P2; r: number } };
async function extensionOrigins(app: App): Promise<Origins | null> {
  const v = await app.getPoint('Specify first extension line origin or <select object>', { allowEmpty: true });
  if (v === null) {
    const ok = (r: DxfRecord) => ['LINE', 'ARC', 'CIRCLE', 'LWPOLYLINE'].includes(r.type);
    const sel = await app.getEntity('Select object to dimension', ok);
    if (!sel) return null;
    const r = sel.rec;
    if (r.type === 'LINE') return { p1: u2(app, r.point(10)), p2: u2(app, r.point(11)) };
    if (r.type === 'ARC' || r.type === 'CIRCLE') {
      const { center, radius, normal } = curveOf(r);
      const c = u2(app, center);
      if (r.type === 'CIRCLE') return { p1: c, p2: c, circle: { c, r: radius } };
      const cc = r.point(10);
      const end = (deg: number): P2 => u2(app, apply(ocsToWcs(normal), [cc[0] + radius * Math.cos(deg * DEG), cc[1] + radius * Math.sin(deg * DEG), cc[2]]));
      return { p1: end(r.num(50, 0)), p2: end(r.num(51, 0)) };
    }
    // polyline: the segment nearest the pick
    const vs = lwVerts(r);
    const closed = (r.num(70, 0) & 1) === 1;
    let best = 0, bd = Infinity;
    for (let i = 0; i < (closed ? vs.length : vs.length - 1); i++) {
      const a = vs[i], b = vs[(i + 1) % vs.length];
      const s = bulgeArc([a.x, a.y], [b.x, b.y], a.b);
      const m: P2 = s.k === 'line' ? [(a.x + b.x) / 2, (a.y + b.y) / 2] : [s.c[0] + s.r * Math.cos(s.a0 + s.sweep / 2), s.c[1] + s.r * Math.sin(s.a0 + s.sweep / 2)];
      const d = Math.hypot(m[0] - sel.p[0], m[1] - sel.p[1]);
      if (d < bd) { bd = d; best = i; }
    }
    const a = vs[best], b = vs[(best + 1) % vs.length];
    return { p1: u2(app, [a.x, a.y, 0]), p2: u2(app, [b.x, b.y, 0]) };
  }
  if (!isPoint(v)) return null;
  const p2 = await needPoint(app, 'Specify second extension line origin', { base: v, preview: (p) => [pline(app.ucs, [v, p])] });
  return { p1: v, p2 };
}

// ---- DIMLINEAR / DIMROTATED / DIMALIGNED ----------------------------------------------------------------------------
async function linearCmd(app: App, kind: 'linear' | 'rotated' | 'aligned') {
  let rot = 0;
  if (kind === 'rotated') {
    const a = await askAngle(app, 'Specify angle of dimension line', 0);
    rot = typeof a === 'number' ? a : 0;
  }
  const o = await extensionOrigins(app);
  if (!o) return;
  let mode: 'auto' | 'H' | 'V' | 'R' = kind === 'rotated' ? 'R' : 'auto';
  const ts: TextState = {};
  const angleFor = (loc: P2): number => {
    if (mode === 'R') return rot;
    if (mode === 'H') return 0;
    if (mode === 'V') return Math.PI / 2;
    // horizontal when the cursor is above / below the points, vertical when beside them (as ZWCAD)
    const { p1, p2 } = o;
    const inX = loc[0] > Math.min(p1[0], p2[0]) && loc[0] < Math.max(p1[0], p2[0]);
    const inY = loc[1] > Math.min(p1[1], p2[1]) && loc[1] < Math.max(p1[1], p2[1]);
    const mx = (p1[0] + p2[0]) / 2, my = (p1[1] + p2[1]) / 2;
    return inX && !inY ? 0 : inY && !inX ? Math.PI / 2 : Math.abs(loc[1] - my) >= Math.abs(loc[0] - mx) ? 0 : Math.PI / 2;
  };
  const pts = (loc: P2): [P2, P2] => {
    if (!o.circle) return [o.p1, o.p2];
    // a circle: the diameter across the dimension direction (aligned: through the cursor's direction)
    const a = kind === 'aligned' ? Math.atan2(loc[1] - o.circle.c[1], loc[0] - o.circle.c[0]) + Math.PI / 2 : angleFor(loc);
    const { c, r } = o.circle;
    return [[c[0] - Math.cos(a) * r, c[1] - Math.sin(a) * r], [c[0] + Math.cos(a) * r, c[1] + Math.sin(a) * r]];
  };
  const spec = (loc: P2): DimSpec => {
    const [p1, p2] = pts(loc);
    if (kind === 'aligned') return { kind: 'aligned', p1: W(app, p1), p2: W(app, p2), loc: W(app, loc), ...ts };
    const a = angleFor(loc);
    return { kind: 'rotated', p1: W(app, p1), p2: W(app, p2), loc: W(app, loc), dir: app.ucs.dirToWcs([Math.cos(a), Math.sin(a), 0]), ...ts };
  };
  const measured = (loc: P2) => {
    const [p1, p2] = pts(loc);
    if (kind === 'aligned') return fmt(Math.hypot(p2[0] - p1[0], p2[1] - p1[1]));
    const a = angleFor(loc);
    return fmt(Math.abs((p2[0] - p1[0]) * Math.cos(a) + (p2[1] - p1[1]) * Math.sin(a)));
  };
  let lastLoc = o.p2;
  const kws = kind === 'linear' ? ['Mtext', 'Text', 'Angle', 'Horizontal', 'Vertical', 'Rotated'] : ['Mtext', 'Text', 'Angle'];
  for (;;) {
    const v = await app.getPoint(`Specify dimension line location or [${kws.join('/')}]`, {
      keywords: kws, preview: (p) => { lastLoc = p; return preview(app, spec(p)); },
    });
    if (v === null) throw new CancelError('');
    if (isPoint(v)) return void create(app, spec(v));
    if (v === 'Horizontal') mode = 'H';
    else if (v === 'Vertical') mode = 'V';
    else if (v === 'Rotated') {
      const a = await askAngle(app, 'Specify angle of dimension line', rot);
      if (typeof a === 'number') { rot = a; mode = 'R'; }
    } else await textOption(app, v, ts, measured(lastLoc));
  }
}

// ---- DIMRADIUS / DIMDIAMETER ---------------------------------------------------------------------------------------
async function radialCmd(app: App, kind: 'radius' | 'diameter') {
  const sel = await app.getEntity(`Select arc or circle`, (r) => r.type === 'ARC' || r.type === 'CIRCLE');
  if (!sel) return;
  const { center, radius } = curveOf(sel.rec);
  const value = kind === 'radius' ? radius : radius * 2;
  app.log(`Dimension text = ${fmt(value)}`);
  const ts: TextState = {};
  const spec = (p: P2): DimSpec => ({ kind, center, radius, textPos: W(app, p), ...ts });
  for (;;) {
    const v = await app.getPoint('Specify dimension line location or [Mtext/Text/Angle]', { keywords: ['Mtext', 'Text', 'Angle'], preview: (p) => preview(app, spec(p)) });
    if (v === null) throw new CancelError('');
    if (isPoint(v)) {
      const rec = app.editor.addDimension({ ...spec(v), ...dimSizing(app) }, app.ucs, props(app));
      lastDim = rec;
      return;
    }
    await textOption(app, v, ts, fmt(value));
  }
}

// ---- DIMANGULAR ----------------------------------------------------------------------------------------------------
async function angularCmd(app: App) {
  const isLine = (r: DxfRecord) => r.type === 'LINE';
  const sel = await app.getEntity('Select arc, circle, line, or <specify vertex>', (r) => r.type === 'ARC' || r.type === 'CIRCLE' || isLine(r), true);
  let make: (loc: P2) => DimSpec;
  if (!sel) {
    const v = await needPoint(app, 'Specify angle vertex');
    const a = await needPoint(app, 'Specify first angle endpoint', { base: v, preview: (p) => [pline(app.ucs, [v, p])] });
    const b = await needPoint(app, 'Specify second angle endpoint', { base: v, preview: (p) => [pline(app.ucs, [a, v, p])] });
    make = (loc) => ({ kind: 'angular3', vertex: W(app, v), p1: W(app, a), p2: W(app, b), loc: W(app, loc) });
  } else if (sel.rec.type === 'ARC') {
    const { center, radius, normal } = curveOf(sel.rec);
    const c = sel.rec.point(10);
    const end = (deg: number): Vec3 => apply(ocsToWcs(normal), [c[0] + radius * Math.cos(deg * DEG), c[1] + radius * Math.sin(deg * DEG), c[2]]);
    const p1 = end(sel.rec.num(50, 0)), p2 = end(sel.rec.num(51, 0));
    make = (loc) => ({ kind: 'angular3', vertex: center, p1, p2, loc: W(app, loc) });
  } else if (sel.rec.type === 'CIRCLE') {
    const { center } = curveOf(sel.rec);
    const c2 = u2(app, center);
    const b = await needPoint(app, 'Specify second angle endpoint', { base: c2, preview: (p) => [pline(app.ucs, [sel.p, c2, p])] });
    make = (loc) => ({ kind: 'angular3', vertex: center, p1: W(app, sel.p), p2: W(app, b), loc: W(app, loc) });
  } else {
    const sel2 = await app.getEntity('Select second line', isLine);
    if (!sel2) return;
    const l1 = sel.rec, l2 = sel2.rec;
    make = (loc) => ({ kind: 'angular2', l1a: l1.point(10), l1b: l1.point(11), l2a: l2.point(10), l2b: l2.point(11), loc: W(app, loc) });
  }
  const ts: TextState = {};
  for (;;) {
    const v = await app.getPoint('Specify dimension arc line location or [Mtext/Text/Angle]', {
      keywords: ['Mtext', 'Text', 'Angle'], preview: (p) => preview(app, { ...make(p), ...ts }),
    });
    if (v === null) throw new CancelError('');
    if (isPoint(v)) return void create(app, { ...make(v), ...ts });
    await textOption(app, v, ts, '<>');
  }
}

// ---- DIMORDINATE ---------------------------------------------------------------------------------------------------
async function ordinateCmd(app: App) {
  const f = await needPoint(app, 'Specify feature location');
  let forced: boolean | null = null;
  const ts: TextState = {};
  const xDatum = (p: P2) => forced ?? Math.abs(p[1] - f[1]) >= Math.abs(p[0] - f[0]);
  const spec = (p: P2): DimSpec => ({ kind: 'ordinate', feature: W(app, f), leaderEnd: W(app, p), xDatum: xDatum(p), ...ts });
  for (;;) {
    const v = await app.getPoint('Specify leader endpoint or [Xdatum/Ydatum/Mtext/Text/Angle]', {
      base: f, keywords: ['Xdatum', 'Ydatum', 'Mtext', 'Text', 'Angle'], preview: (p) => preview(app, spec(p)),
    });
    if (v === null) throw new CancelError('');
    if (isPoint(v)) return void create(app, spec(v));
    if (v === 'Xdatum') forced = true;
    else if (v === 'Ydatum') forced = false;
    else await textOption(app, v, ts, '<>');
  }
}

// ---- DIMARC --------------------------------------------------------------------------------------------------------
async function arcLengthCmd(app: App) {
  if (app.doc.version < 'AC1018') return app.log('Arc length dimensions need a drawing of AutoCAD 2004 format or later (Options → Open and Save).', 'warn');
  const sel = await app.getEntity('Select arc or polyline arc segment', (r) => r.type === 'ARC' || r.type === 'LWPOLYLINE');
  if (!sel) return;
  let c: P2, r: number, a0: number, a1: number;
  if (sel.rec.type === 'ARC') {
    const cc = sel.rec.point(10);
    c = [cc[0], cc[1]];
    r = sel.rec.num(40, 0);
    a0 = sel.rec.num(50, 0) * DEG;
    a1 = sel.rec.num(51, 0) * DEG;
  } else {
    const vs = lwVerts(sel.rec);
    const n = vs.length, closed = (sel.rec.num(70, 0) & 1) === 1;
    let arc: ReturnType<typeof bulgeArc> | null = null, bd = Infinity;
    for (let i = 0; i < (closed ? n : n - 1); i++) {
      const s = bulgeArc([vs[i].x, vs[i].y], [vs[(i + 1) % n].x, vs[(i + 1) % n].y], vs[i].b);
      if (s.k !== 'arc') continue;
      const d = Math.abs(Math.hypot(sel.p[0] - s.c[0], sel.p[1] - s.c[1]) - s.r);
      if (d < bd) { bd = d; arc = s; }
    }
    if (!arc || arc.k !== 'arc') return app.log('Select an arc or a polyline arc segment.', 'warn');
    c = arc.c;
    r = arc.r;
    [a0, a1] = arc.sweep > 0 ? [arc.a0, arc.a0 + arc.sweep] : [arc.a0 + arc.sweep, arc.a0];
  }
  const ts: TextState = {};
  let partial = false;
  const st = dimStyle(app.doc);
  const mk = (loc: P2) => ({ c, r, a0, a1, loc: app.ucs.toWcs(loc).slice(0, 2) as P2, partial, ...ts });
  const prev = (loc: P2): Prim3[] => {
    try {
      // drawn into a throw-away transaction
      return app.scene.previewPrims3(arcDimGraphics(app.doc, mk(loc), st).ents);
    } catch { return []; }
  };
  for (;;) {
    const v = await app.getPoint('Specify arc length dimension location or [Mtext/Text/Angle/Partial/Leader]', {
      keywords: ['Mtext', 'Text', 'Angle', 'Partial', 'Leader'], preview: prev,
    });
    if (v === null) throw new CancelError('');
    if (isPoint(v)) {
      const rec = app.editor.change('Arc length dimension', (k) => {
        const d = newArcDimension(k.doc, mk(v), st, props(app), k.tx);
        k.add(d);
        return d;
      });
      app.log(`Dimension text = ${fmt(r * (((a1 - a0) % TAU + TAU) % TAU || TAU))}`);
      lastDim = rec;
      return;
    }
    if (v === 'Partial') {
      const ang = (p: P2) => { const w = app.ucs.toWcs(p); return Math.atan2(w[1] - c[1], w[0] - c[0]); };
      const p1 = await needPoint(app, 'Specify first point for arc length dimension');
      const p2 = await needPoint(app, 'Specify second point for arc length dimension');
      const b0 = ang(p1), b1 = ang(p2);
      // keep the part inside the arc, counter-clockwise
      const inArc = (a: number) => (((a - a0) % TAU) + TAU) % TAU <= (((a1 - a0) % TAU) + TAU) % TAU + 1e-9;
      if (!inArc(b0) || !inArc(b1)) { app.log('Points must be on the arc.', 'warn'); continue; }
      [a0, a1] = (((b1 - a0) % TAU) + TAU) % TAU >= (((b0 - a0) % TAU) + TAU) % TAU ? [b0, b1] : [b1, b0];
      partial = true;
    } else if (v === 'Leader') app.log('Leaders on arc length dimensions are not available; the dimension is drawn without one.');
    else await textOption(app, v, ts, fmt(r * ((((a1 - a0) % TAU) + TAU) % TAU)));
  }
}

// ---- DIMBASELINE / DIMCONTINUE ----------------------------------------------------------------------------------------
async function chainCmd(app: App, baseline: boolean) {
  const okBase = (r: DxfRecord) => isDim(r) && [0, 1, 5, 6].includes(r.num(70, 0) & 7);
  let base = lastDim && app.doc.entities.includes(lastDim) && okBase(lastDim) ? lastDim : null;
  const pickBase = async () => {
    const s = await app.getEntity(baseline ? 'Select base dimension' : 'Select continued dimension', okBase);
    base = s?.rec ?? null;
  };
  if (!base) await pickBase();
  const made: DxfRecord[] = [];
  while (base) {
    const B: DxfRecord = base;
    const type = B.num(70, 0) & 7;
    const st = dimStyleFor(app.doc, B);
    const step = baseline ? Number(st.v.DIMDLI) * st.scale : 0;
    const p13 = B.point(13), p14 = B.point(14), p10 = B.point(10);
    const specFor = (q: P2): DimSpec | null => {
      const w = W(app, q);
      if (type === 0 || type === 1) {
        const dir: Vec3 = type === 0 ? [Math.cos(B.num(50, 0) * DEG), Math.sin(B.num(50, 0) * DEG), 0] : (() => { const d = Math.hypot(p14[0] - p13[0], p14[1] - p13[1]) || 1; return [(p14[0] - p13[0]) / d, (p14[1] - p13[1]) / d, 0] as Vec3; })();
        // the dimension line of the base, moved one baseline spacing away from the origins (baseline)
        const nrm: [number, number] = [-dir[1], dir[0]];
        const side = Math.sign((p10[0] - p13[0]) * nrm[0] + (p10[1] - p13[1]) * nrm[1]) || 1;
        const loc: Vec3 = [p10[0] + nrm[0] * side * step, p10[1] + nrm[1] * side * step, p10[2]];
        const from = baseline ? p13 : p14;
        return type === 0 ? { kind: 'rotated', p1: from, p2: w, loc, dir } : { kind: 'aligned', p1: from, p2: w, loc };
      }
      if (type === 5) {
        const v = B.point(15);
        const r = Math.hypot(p10[0] - v[0], p10[1] - v[1]) + step;
        const from = baseline ? p13 : p14;
        const a = Math.atan2(w[1] - v[1], w[0] - v[0]), af = Math.atan2(from[1] - v[1], from[0] - v[0]);
        let mid = af + ((((a - af) % TAU) + TAU) % TAU) / 2;
        if (!Number.isFinite(mid)) mid = af;
        return { kind: 'angular3', vertex: v, p1: from, p2: w, loc: [v[0] + Math.cos(mid) * r, v[1] + Math.sin(mid) * r, v[2]] };
      }
      if (type === 6) {
        // the same datum and leader direction, a new feature
        const off: Vec3 = [p14[0] - p13[0], p14[1] - p13[1], 0];
        return { kind: 'ordinate', feature: w, leaderEnd: [w[0] + off[0], w[1] + off[1], w[2]], xDatum: (B.num(70, 0) & 64) !== 0 };
      }
      return null;
    };
    const msg = type === 6 ? 'Specify feature location or [Undo/Select] <Select>' : 'Specify second extension line origin or [Undo/Select] <Select>';
    const v = await app.getPoint(msg, { keywords: ['Undo', 'Select'], allowEmpty: true, preview: (p) => { const s = specFor(p); return s ? preview(app, s) : []; } });
    if (v === null || v === 'Select') {
      if (v === null && made.length) return;
      await pickBase();
      continue;
    }
    if (v === 'Undo') {
      if (made.length) {
        app.editor.undo();
        made.pop();
        base = made.at(-1) ?? base;
      }
      continue;
    }
    if (!isPoint(v)) continue;
    const s = specFor(v);
    if (!s) return app.log('That dimension cannot be continued.', 'warn');
    const rec = create(app, s);
    made.push(rec);
    base = rec;
  }
}

// ---- DIMEDIT / DIMTEDIT ------------------------------------------------------------------------------------------
/** Edit dimensions in one undo step, regenerating each. */
function editDims(app: App, label: string, dims: DxfRecord[], fn: (r: DxfRecord) => void) {
  app.editor.change(label, (k) => {
    for (const r of dims) {
      k.touch(r);
      fn(r);
      regenDimension(k.doc, r, k.tx);
    }
  });
}
const dropCode = (r: DxfRecord, code: number) => { r.groups = r.groups.filter((g) => g.code !== code); };
async function selectDims(app: App, msg = 'Select objects'): Promise<DxfRecord[]> {
  const pre = [...app.selection].filter(isDim);
  const dims = pre.length ? pre : (await app.getSelection(msg)).filter(isDim);
  app.clearSelection();
  return dims;
}

async function dimeditCmd(app: App) {
  const o = await app.getPoint('Enter type of dimension editing [Home/New/Rotate/Oblique] <Home>', { keywords: ['Home', 'New', 'Rotate', 'Oblique'], allowEmpty: true });
  const kind = typeof o === 'string' ? o : 'Home';
  if (kind === 'Home') {
    const dims = await selectDims(app);
    if (dims.length) editDims(app, 'Dimension edit', dims, (r) => { r.set(70, r.num(70, 0) & ~128); dropCode(r, 53); });
    return app.log(`${dims.length} dimension(s) restored to their home position.`);
  }
  if (kind === 'New') {
    const t = await app.getText('Enter dimension text <>', '<>');
    if (t === null) return;
    const dims = await selectDims(app);
    if (dims.length) editDims(app, 'Dimension text', dims, (r) => r.set(1, t === '<>' ? '' : t));
    return;
  }
  if (kind === 'Rotate') {
    const a = await askAngle(app, 'Specify angle for dimension text');
    if (typeof a !== 'number') return;
    const dims = await selectDims(app);
    if (dims.length) editDims(app, 'Rotate dimension text', dims, (r) => r.set(53, a / DEG));
    return;
  }
  // Oblique: objects first, then the angle (Enter = none)
  const dims = (await selectDims(app)).filter((r) => (r.num(70, 0) & 7) <= 1);
  if (!dims.length) return;
  const v = await app.getPoint('Enter obliquing angle (press ENTER for none)', { rawNumber: true, allowEmpty: true });
  editDims(app, 'Oblique', dims, (r) => {
    if (v === null) dropCode(r, 52);
    else {
      const a = isPoint(v) ? Math.atan2(v[1], v[0]) / DEG : Number(v);
      if (Number.isFinite(a)) r.set(52, a);
    }
  });
}

async function dimteditCmd(app: App) {
  // one dimension selected beforehand is used, as in ZWCAD / AutoCAD
  const pre = [...app.selection].filter(isDim);
  const r = pre.length === 1 ? pre[0] : (await app.getEntity('Select dimension', isDim))?.rec;
  app.clearSelection();
  if (!r) return;
  const withText = (p: P2) => {
    const c = r.clone();
    c.set(2, '*PREVIEW');
    c.setPoint(11, W(app, p));
    c.set(70, c.num(70, 0) | 128);
    return app.scene.previewPrims3(buildDimension(app.doc, c, dimStyleFor(app.doc, c))?.entities ?? []);
  };
  const v = await app.getPoint('Specify new location for dimension text or [Left/Right/Center/Home/Angle]', {
    keywords: ['Left', 'Right', 'Center', 'Home', 'Angle'], preview: withText,
  });
  if (v === null) return;
  const setJust = (j: number | null) => editDims(app, 'Dimension text', [r], (d) => {
    d.set(70, d.num(70, 0) & ~128);
    const map = new Map<number, VarValue>([...readDimOverrides(d)].map(([k, x]) => [k, Number.isFinite(Number(x)) ? Number(x) : x]));
    const code = VAR_BY_NAME.get('DIMJUST')!.code;
    if (j === null) map.delete(code); else map.set(code, j);
    writeDimOverrides(d, map);
  });
  if (isPoint(v)) editDims(app, 'Dimension text', [r], (d) => { d.setPoint(11, W(app, v)); d.set(70, d.num(70, 0) | 128); });
  else if (v === 'Left') setJust(1);
  else if (v === 'Right') setJust(2);
  else if (v === 'Center') setJust(0);
  else if (v === 'Home') editDims(app, 'Dimension text', [r], (d) => { d.set(70, d.num(70, 0) & ~128); dropCode(d, 53); });
  else if (v === 'Angle') {
    const a = await askAngle(app, 'Specify angle for dimension text');
    if (typeof a === 'number') editDims(app, 'Dimension text', [r], (d) => d.set(53, a / DEG));
  }
}

// ---- DIMCENTER ------------------------------------------------------------------------------------------------------
async function dimcenterCmd(app: App) {
  const sel = await app.getEntity('Select arc or circle', (r) => r.type === 'ARC' || r.type === 'CIRCLE');
  if (!sel) return;
  const st = dimStyle(app.doc);
  const cen = Number(st.v.DIMCEN) * st.scale;
  if (!cen) return app.log('DIMCEN is 0: no center mark (set it in the dimension style).', 'warn');
  const { center, radius } = curveOf(sel.rec);
  const c = u2(app, center), m = Math.abs(cen);
  const lines: [P2, P2][] = [[[c[0] - m, c[1]], [c[0] + m, c[1]]], [[c[0], c[1] - m], [c[0], c[1] + m]]];
  // DIMCEN < 0: centre lines too, from beyond the mark to past the curve
  if (cen < 0) for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) lines.push([[c[0] + dx * 2 * m, c[1] + dy * 2 * m], [c[0] + dx * (radius + m), c[1] + dy * (radius + m)]]);
  app.editor.add(lines.map(([a, b]) => newLine(app.doc, a, b, props(app), app.ucs)), 'Center mark');
}

// ---- DIMOVERRIDE ----------------------------------------------------------------------------------------------------
async function dimoverrideCmd(app: App) {
  const changes: [number, number][] = [];
  for (;;) {
    const v = ((await app.getText(changes.length ? 'Enter dimension variable name to override' : 'Enter dimension variable name to override or [Clear overrides]')) ?? '').trim().toUpperCase();
    if (!v) break;
    if (!changes.length && (v === 'C' || v === 'CLEAR' || v === 'CLEAR OVERRIDES')) {
      const dims = await selectDims(app);
      if (dims.length) editDims(app, 'Clear overrides', dims, (r) => writeDimOverrides(r, new Map()));
      return app.log(`Overrides cleared on ${dims.length} dimension(s).`);
    }
    const dv = VAR_BY_NAME.get(v);
    if (!dv) { app.log(`Unknown dimension variable "${v}".`, 'warn'); continue; }
    if (['style', 'ltype', 'arrow', 'string'].includes(dv.kind)) { app.log(`${v} can be changed in the Dimension Style Manager.`, 'warn'); continue; }
    const cur = dimStyle(app.doc).v[v];
    const nv = ((await app.getText(`Enter new value for dimension variable <${cur}>`, String(cur))) ?? '').trim();
    const n = Number(nv);
    if (!Number.isFinite(n)) { app.log('Enter a number.', 'warn'); continue; }
    changes.push([dv.code, dv.kind === 'real' && v === 'DIMJOGANG' ? n * DEG : n]);
  }
  if (!changes.length) return;
  const dims = await selectDims(app);
  if (dims.length) app.editor.setDimOverrides(dims, changes, 'Dimension override');
  app.log(`${changes.length} override(s) applied to ${dims.length} dimension(s).`);
}

// ---- DIMSPACE -------------------------------------------------------------------------------------------------------
async function dimspaceCmd(app: App) {
  const lin = (r: DxfRecord) => isDim(r) && (r.num(70, 0) & 7) <= 1;
  const b = await app.getEntity('Select base dimension', lin);
  if (!b) return;
  app.clearSelection();
  const others = (await app.getSelection('Select dimensions to space')).filter((r) => lin(r) && r !== b.rec);
  app.clearSelection();
  if (!others.length) return;
  const st = dimStyleFor(app.doc, b.rec);
  const v = await app.getPoint('Enter value or [Auto] <Auto>', { rawNumber: true, allowEmpty: true, keywords: ['Auto'] });
  const gap = typeof v === 'string' && Number(v) > 0 ? Number(v) : st.txt * 2; // Auto: twice the text height
  const B = b.rec, p10 = B.point(10), p13 = B.point(13), p14 = B.point(14);
  const ang = (B.num(70, 0) & 7) === 0 ? B.num(50, 0) * DEG : Math.atan2(p14[1] - p13[1], p14[0] - p13[0]);
  const nrm: [number, number] = [-Math.sin(ang), Math.cos(ang)];
  const off = (r: DxfRecord) => { const p = r.point(10); return (p[0] - p10[0]) * nrm[0] + (p[1] - p10[1]) * nrm[1]; };
  const side = Math.sign(others.reduce((s, r) => s + off(r), 0)) || 1;
  const sorted = [...others].sort((a, c) => Math.abs(off(a)) - Math.abs(off(c)));
  editDims(app, 'Dimension space', sorted, (r) => {
    const i = sorted.indexOf(r) + 1;
    const p = r.point(10), d = side * gap * i - off(r);
    r.setPoint(10, [p[0] + nrm[0] * d, p[1] + nrm[1] * d, p[2]]);
    if (r.num(70, 0) & 128) { const t = r.point(11); r.setPoint(11, [t[0] + nrm[0] * d, t[1] + nrm[1] * d, t[2]]); }
  });
  app.log(`${sorted.length} dimension(s) spaced ${fmt(gap)} apart.`);
}

// ---- DIMREGEN / -DIMSTYLE --------------------------------------------------------------------------------------------
async function dimregenCmd(app: App) {
  const dims = app.doc.entities.filter(isDim);
  if (dims.length) editDims(app, 'Regenerate dimensions', dims, () => undefined);
  app.log(`${dims.length} dimension(s) regenerated.`);
}

async function dimstyleCl(app: App) {
  const cur = dimStyle(app.doc).name;
  const ov = Object.keys(app.dimOverrides).length;
  app.log(`Current dimension style:  ${cur}${ov ? '  (with overrides)' : ''}  Annotative: No`);
  const o = await app.getPoint('Enter a dimension style option [ANnotative/Save/Restore/STatus/Variables/Apply/?] <Restore>', {
    keywords: ['ANnotative', 'Save', 'Restore', 'STatus', 'Variables', 'Apply', '?'], allowEmpty: true,
  });
  // the default style counts even when the drawing has no DIMSTYLE record for it (new drawings)
  const styles = () => [...new Set([...listStyles(app.doc), 'Standard', cur])];
  const listAll = () => app.log(`Dimension styles: ${styles().map((s) => (s === cur ? `${s} (current)` : s)).join(', ')}`);
  const showVars = (name: string, extra: Record<string, VarValue> = {}) => {
    const v = { ...readStyle(app.doc, name), ...extra };
    for (const dv of DIM_VARS) if (v[dv.name] !== undefined) app.log(`${dv.name.padEnd(10)} ${String(v[dv.name]).padEnd(12)} ${dv.label}`);
  };
  /** "Enter a dimension style name, [?] or <select dimension>" */
  const styleName = async (): Promise<string | null> => {
    for (;;) {
      const t = (await app.getText('Enter a dimension style name, [?] or <select dimension>')) ?? '';
      if (t.trim() === '?') { listAll(); continue; }
      if (!t.trim()) { const s = await app.getEntity('Select dimension', isDim); return s ? s.rec.str(3) || cur : null; }
      const hit = styles().find((s) => s.toUpperCase() === t.trim().toUpperCase());
      if (!hit) { app.log(`Dimension style "${t.trim()}" not found.`, 'warn'); continue; }
      return hit;
    }
  };
  if (o === '?') return listAll();
  if (o === 'ANnotative') return app.log('Annotative dimension styles are not available in Vectra CAD.', 'warn');
  if (o === 'STatus') return showVars(cur, app.dimOverrides);
  if (o === 'Variables') { const n = await styleName(); if (n) showVars(n); return; }
  if (o === 'Apply') {
    const dims = await selectDims(app);
    if (dims.length) updateDims(app, dims);
    return;
  }
  if (o === 'Save') {
    const name = ((await app.getText('Enter name for new dimension style or [?]')) ?? '').trim();
    if (!name) return;
    if (name === '?') return listAll();
    if (/[<>/\\":;?*|=`]/.test(name)) return app.log('Invalid style name.', 'warn');
    app.editor.history.run('Save dimension style', (tx) => {
      writeStyle(app.doc, name, { ...readStyle(app.doc, cur), ...app.dimOverrides }, tx);
      setCurrent(app.doc, name, tx);
    });
    app.dimOverrides = {};
    return app.log(`Dimension style "${name}" saved and made current.`);
  }
  // Restore (default)
  const n = await styleName();
  if (!n || n === cur) return;
  app.editor.history.run('Dimension style', (tx) => setCurrent(app.doc, n, tx));
  app.log(`Current dimension style: ${n}`);
}

export const DIM_COMMANDS: CommandDef[] = [
  { name: 'DIMLINEAR', aliases: ['DLI', 'DIMLIN'], help: 'Linear dimension: origins or <select object>, then [Mtext/Text/Angle/Horizontal/Vertical/Rotated]', run: (app) => linearCmd(app, 'linear') },
  { name: 'DIMROTATED', aliases: [], help: 'Rotated linear dimension: angle of the dimension line, then origins and location', run: (app) => linearCmd(app, 'rotated') },
  { name: 'DIMALIGNED', aliases: ['DAL', 'DIMALI'], help: 'Aligned dimension: origins or <select object>, then [Mtext/Text/Angle]', run: (app) => linearCmd(app, 'aligned') },
  { name: 'DIMRADIUS', aliases: ['DRA', 'DIMRAD'], help: 'Radius dimension: select arc or circle, then [Mtext/Text/Angle]', run: (app) => radialCmd(app, 'radius') },
  { name: 'DIMDIAMETER', aliases: ['DDI', 'DIMDIA'], help: 'Diameter dimension: select arc or circle, then [Mtext/Text/Angle]', run: (app) => radialCmd(app, 'diameter') },
  { name: 'DIMANGULAR', aliases: ['DAN', 'DIMANG'], help: 'Angular dimension: arc, circle, two lines or <specify vertex>, then [Mtext/Text/Angle]', run: angularCmd },
  { name: 'DIMORDINATE', aliases: ['DOR', 'DIMORD'], help: 'Ordinate dimension: feature, then leader end or [Xdatum/Ydatum/Mtext/Text/Angle]', run: ordinateCmd },
  { name: 'DIMARC', aliases: ['DAR'], help: 'Arc length dimension: arc or polyline arc, then [Mtext/Text/Angle/Partial/Leader]', run: arcLengthCmd },
  { name: 'DIMBASELINE', aliases: ['DBA', 'DIMBASE'], help: 'Baseline dimensions from the last (or a selected) dimension: [Undo/Select]', run: (app) => chainCmd(app, true) },
  { name: 'DIMCONTINUE', aliases: ['DCO', 'DIMCONT'], help: 'Continued dimensions from the last (or a selected) dimension: [Undo/Select]', run: (app) => chainCmd(app, false) },
  { name: 'DIMEDIT', aliases: ['DED', 'DIMED'], help: 'Edit dimensions: [Home/New/Rotate/Oblique]', run: dimeditCmd },
  { name: 'DIMTEDIT', aliases: ['DIMTED'], help: 'Move or rotate a dimension\'s text: new location or [Left/Right/Center/Home/Angle]', run: dimteditCmd },
  { name: 'DIMCENTER', aliases: ['DCE'], help: 'Center mark of an arc or circle, sized by the style (DIMCEN; negative adds centre lines)', run: dimcenterCmd },
  { name: 'DIMOVERRIDE', aliases: ['DOV', 'DIMOVER'], help: 'Override dimension variables on selected dimensions, or [Clear overrides]', run: dimoverrideCmd },
  { name: 'DIMSPACE', aliases: [], help: 'Space parallel linear dimensions evenly from a base dimension: value or [Auto]', run: dimspaceCmd },
  { name: 'DIMREGEN', aliases: [], help: 'Regenerate every dimension', run: dimregenCmd },
  { name: '-DIMSTYLE', aliases: [], help: 'Dimension styles at the command line: [ANnotative/Save/Restore/STatus/Variables/Apply/?]', run: dimstyleCl },
];
export { VAR_BY_CODE };
