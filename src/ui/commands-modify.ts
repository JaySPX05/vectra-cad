import type { App, P2 } from './app';
import { type CommandDef, dimScaleFor, fmt, isPoint, needPoint, pline, props, transformedPreview } from './commands';
import type { DxfRecord } from '../dxf/record';
import type { Prim3 } from '../render/prims';
import { similarityInUcs, transformEntity } from '../edit/transform';
import { edgesOf, entitySegs, lwClosed, lwVerts, planarXY, polySegs, segPoint, setLwVerts, type PVert, type Seg } from '../edit/curves';
import { explodeEntity, extendAt, filletLines, joinToPolyline, mirrorEntity, mirrorMatrix, offsetEntity, toPolyline, trimAt } from '../edit/modify';
import { HATCH_PATTERNS, createNamedBlock, newHatch, newInsert, newLeader, newPoint, newSpline } from '../edit/draw';
import { newLine } from '../edit/create';
import { ensureLinetype } from '../model/linetypes';
import { dimStyleFor } from '../dims/style';
import { DxfRecord as Rec } from '../dxf/record';
import { openQuickSelect } from './qselect';
import { openOptions } from './options';
import { exportPdf, openPageSetup, printDrawing } from './print';

const DEG = Math.PI / 180;

/** Entities these commands edit in 2D: in the WCS XY plane. */
export const EDITABLE = (r: DxfRecord) => ['LINE', 'ARC', 'CIRCLE', 'LWPOLYLINE'].includes(r.type) && planarXY(r);

/** Cutting edges / boundaries: the selection, or (Enter) every visible object. */
async function pickEdges(app: App, what: string): Promise<{ recs: Set<DxfRecord>; edges: (except: DxfRecord) => Seg[] }> {
  app.clearSelection();
  const sel = await app.getSelection(`Select ${what} (Enter = all objects)`);
  const recs = new Set(sel.length ? sel : app.scene.items.map((g) => g.rec));
  app.clearSelection();
  return {
    recs,
    // recomputed each time: trimming changes the objects
    edges: (except) => [...recs].filter((r) => r !== except && app.scene.geomOf(r)).flatMap((r) => edgesOf(app.scene.geomOf(r)!)),
  };
}

export const wxy = (app: App, p: P2): P2 => {
  const w = app.ucs.toWcs(p);
  return [w[0], w[1]];
};
const yes = (v: string | null, def: boolean) => (v === null || !v.trim() ? def : /^y/i.test(v.trim()));
const num = async (app: App, msg: string, def: number) => {
  const v = ((await app.getText(`${msg} <${fmt(def)}>`, String(def))) ?? '').trim();
  const n = Number(v || def);
  return Number.isFinite(n) ? n : def;
};

/** Closed boundaries (closed polylines and circles) as polyline vertex loops in WCS. */
export function closedLoops(app: App): { rec: DxfRecord; verts: PVert[]; poly: P2[] }[] {
  const out: { rec: DxfRecord; verts: PVert[]; poly: P2[] }[] = [];
  for (const g of app.scene.items) {
    const r = g.rec;
    if (!planarXY(r)) continue;
    let verts: PVert[] | null = null;
    if (r.type === 'CIRCLE') {
      const c = r.point(10), rad = r.num(40, 0);
      verts = [{ x: c[0] + rad, y: c[1], b: 1 }, { x: c[0] - rad, y: c[1], b: 1 }];
    } else if (r.type === 'LWPOLYLINE' && lwClosed(r)) verts = lwVerts(r);
    if (!verts || verts.length < 2) continue;
    const poly: P2[] = [];
    for (const s of polySegs(verts, true)) for (let i = 0; i < 16; i++) poly.push(segPoint(s, i / 16));
    out.push({ rec: r, verts, poly });
  }
  return out;
}
export const inPoly = (p: P2, poly: P2[]) => {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i], [xj, yj] = poly[j];
    if (yi > p[1] !== yj > p[1] && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
};
export const polyArea = (poly: P2[]) => Math.abs(poly.reduce((s, p, i) => { const q = poly[(i + 1) % poly.length]; return s + p[0] * q[1] - q[0] * p[1]; }, 0)) / 2;

export const MORE_COMMANDS: CommandDef[] = [
  {
    name: 'MIRROR', aliases: ['MI'], help: 'Mirror objects about a line (text stays readable)',
    async run(app) {
      const recs = await app.getSelection();
      if (!recs.length) return;
      const a = await needPoint(app, 'Specify first point of mirror line');
      const mat = (p: P2) => mirrorMatrix(wxy(app, a), wxy(app, p));
      const b = await needPoint(app, 'Specify second point of mirror line', {
        base: a, preview: (p) => (Math.hypot(p[0] - a[0], p[1] - a[1]) > 1e-9 ? transformedPreview(app, recs, { m: mat(p), s: 1, theta: 0 }) : []),
      });
      const erase = yes(await app.getText('Erase source objects? [Yes/No] <N>', 'N'), false);
      const m = mat(b);
      const n = app.editor.change('Mirror', (k) => {
        let c = 0;
        for (const r of recs) {
          const t = erase ? k.touch(r) : k.clone(r);
          if (mirrorEntity(k, t, m)) {
            if (!erase) k.add(t);
            c++;
          }
        }
        return c;
      });
      app.clearSelection();
      app.log(`${n} object(s) mirrored.`);
    },
  },
  {
    name: 'ARRAY', aliases: ['AR', 'ARRAYRECT', 'ARRAYPOLAR'], help: 'Copies in rows and columns (Rectangular) or around a centre (Polar)',
    async run(app, cl) {
      const recs = await app.getSelection();
      if (!recs.length) return;
      const kind = cl.lastAlias === 'ARRAYPOLAR' ? 'P' : cl.lastAlias === 'ARRAYRECT' ? 'R'
        : (((await app.getText('Enter array type [Rectangular/Polar] <Rectangular>', 'R')) ?? 'R').trim().toUpperCase()[0] ?? 'R');
      const ts: Parameters<typeof similarityInUcs>[1][] = [];
      if (kind === 'P') {
        const c = await needPoint(app, 'Specify center point of array');
        const n = Math.max(2, Math.round(await num(app, 'Enter number of items', 6)));
        const fill = await num(app, 'Specify the angle to fill (+=ccw, -=cw)', 360);
        const rot = yes(await app.getText('Rotate arrayed objects? [Yes/No] <Y>', 'Y'), true);
        const step = (Math.abs(fill) >= 360 ? fill / n : fill / (n - 1)) * DEG;
        for (let i = 1; i < n; i++) {
          const a = step * i;
          // without rotation the copies only move along the circle
          ts.push(rot ? { base: c, angle: a } : (() => {
            const b = boxCentre(app, recs) ?? c;
            const dx = b[0] - c[0], dy = b[1] - c[1];
            return { dx: dx * Math.cos(a) - dy * Math.sin(a) - dx, dy: dx * Math.sin(a) + dy * Math.cos(a) - dy };
          })());
        }
      } else {
        const rows = Math.max(1, Math.round(await num(app, 'Enter the number of rows', 3)));
        const cols = Math.max(1, Math.round(await num(app, 'Enter the number of columns', 4)));
        const b = boxSize(app, recs);
        const dy = rows > 1 ? await num(app, 'Specify the distance between rows', +(b[1] * 1.5).toPrecision(4)) : 0;
        const dx = cols > 1 ? await num(app, 'Specify the distance between columns', +(b[0] * 1.5).toPrecision(4)) : 0;
        for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) if (r || c) ts.push({ dx: c * dx, dy: r * dy });
      }
      const made = app.editor.change('Array', (k) => {
        let n = 0;
        for (const o of ts) {
          const t = similarityInUcs(app.ucs, o);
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
      app.clearSelection();
      app.log(`${made} copies made.`);
    },
  },
  {
    name: 'ALIGN', aliases: ['AL'], help: 'Move and rotate objects so source points land on destination points (optionally scale)',
    async run(app) {
      const recs = await app.getSelection();
      if (!recs.length) return;
      const s1 = await needPoint(app, 'Specify first source point');
      const d1 = await needPoint(app, 'Specify first destination point', { base: s1 });
      const s2 = await app.getPoint('Specify second source point or <continue>', { allowEmpty: true });
      let opts: Parameters<typeof similarityInUcs>[1] = { dx: d1[0] - s1[0], dy: d1[1] - s1[1] };
      if (isPoint(s2)) {
        const d2 = await needPoint(app, 'Specify second destination point', { base: s2 });
        const a = Math.atan2(d2[1] - d1[1], d2[0] - d1[0]) - Math.atan2(s2[1] - s1[1], s2[0] - s1[0]);
        const sc = yes(await app.getText('Scale objects based on alignment points? [Yes/No] <N>', 'N'), false)
          ? Math.hypot(d2[0] - d1[0], d2[1] - d1[1]) / (Math.hypot(s2[0] - s1[0], s2[1] - s1[1]) || 1) : 1;
        // about s1, then move s1 onto d1
        opts = { base: s1, angle: a, scale: sc, dx: d1[0] - s1[0], dy: d1[1] - s1[1] };
      }
      const r = app.editor.transform('Align', recs, similarityInUcs(app.ucs, opts));
      if (r.skipped.length) app.log(`${r.skipped.join(', ')} cannot be aligned.`, 'warn');
      app.clearSelection();
    },
  },
  {
    name: 'OFFSET', aliases: ['O'], help: 'Parallel copy of a line, arc, circle or polyline at a distance (or Through a point)',
    async run(app) {
      const last = lastOffset.get(app) ?? 10;
      const v = ((await app.getText(`Specify offset distance or [Through] <${fmt(last)}>`, String(last))) ?? '').trim();
      const through = /^t/i.test(v);
      const dist = through ? 0 : Number(v || last);
      if (!through && !(dist > 0)) return app.log('The distance must be positive.', 'warn');
      if (!through) lastOffset.set(app, dist);
      for (;;) {
        const sel = await app.getEntity('Select object to offset or <exit>', EDITABLE, true);
        if (!sel) return;
        const p = await needPoint(app, through ? 'Specify through point' : 'Specify point on side to offset');
        const w = wxy(app, p);
        const d = through ? Math.min(...(entitySegs(sel.rec) ?? []).map((s) => segDistOf(s, w))) : dist;
        const made = app.editor.change('Offset', (k) => offsetEntity(k, sel.rec, d, w));
        if (!made) app.log('Cannot offset that object by this distance.', 'warn');
      }
    },
  },
  {
    name: 'TRIM', aliases: ['TR'], help: 'Trim objects at cutting edges: pick the part to remove',
    async run(app) {
      const { edges } = await pickEdges(app, 'cutting edges');
      for (;;) {
        const sel = await app.getEntity('Select object to trim or <exit>', EDITABLE, true);
        if (!sel) return;
        const ok = app.editor.change('Trim', (k) => trimAt(k, sel.rec, wxy(app, sel.p), edges(sel.rec)));
        if (!ok) app.log('Object does not intersect a cutting edge there.', 'warn');
      }
    },
  },
  {
    name: 'EXTEND', aliases: ['EX'], help: 'Extend lines, arcs and open polylines to boundary edges: pick near the end to extend',
    async run(app) {
      const { edges } = await pickEdges(app, 'boundary edges');
      for (;;) {
        const sel = await app.getEntity('Select object to extend or <exit>', (r) => EDITABLE(r) && r.type !== 'CIRCLE', true);
        if (!sel) return;
        const ok = app.editor.change('Extend', (k) => extendAt(k, sel.rec, wxy(app, sel.p), edges(sel.rec)));
        if (!ok) app.log('No boundary in that direction.', 'warn');
      }
    },
  },
  {
    name: 'FILLET', aliases: ['F'], help: 'Round (or with radius 0, close) the corner between two lines',
    async run(app) {
      for (;;) {
        const r = filletRadius.get(app) ?? 0;
        const a = await app.getEntityOr(`Select first line or [Radius] (radius = ${fmt(r)})`, (x) => x.type === 'LINE' && planarXY(x), ['Radius']);
        if (a === null) return;
        if (a === 'Radius') {
          filletRadius.set(app, Math.max(0, await num(app, 'Specify fillet radius', r)));
          continue;
        }
        if (typeof a === 'string') continue;
        const b = await app.getEntity('Select second line', (x) => x.type === 'LINE' && planarXY(x) && x !== a.rec);
        if (!b) return;
        const res = app.editor.change('Fillet', (k) => filletLines(k, a.rec, wxy(app, a.p), b.rec, wxy(app, b.p), r));
        if (res === false) app.log('Lines are parallel, or the radius is too large.', 'warn');
        return;
      }
    },
  },
  {
    name: 'EXPLODE', aliases: ['X'], help: 'Break polylines into lines and arcs, and blocks / dimensions into their objects',
    async run(app) {
      const recs = await app.getSelection();
      if (!recs.length) return;
      const res = app.editor.change('Explode', (k) => {
        let n = 0, skipped = 0;
        for (const r of recs) {
          const out = explodeEntity(k, r);
          if (out) n++;
          else skipped++;
        }
        return { n, skipped };
      });
      app.clearSelection();
      app.log(`${res.n} object(s) exploded.${res.skipped ? ` ${res.skipped} could not be exploded.` : ''}`);
    },
  },
  {
    name: 'PEDIT', aliases: ['PE'], help: 'Edit a polyline: Close, Open, Join lines/arcs to it, Width (lines and arcs can be turned into one)',
    async run(app) {
      const sel = await app.getEntity('Select polyline', (r) => (r.type === 'LWPOLYLINE' || r.type === 'LINE' || r.type === 'ARC') && planarXY(r));
      if (!sel) return;
      let pl = sel.rec;
      if (pl.type !== 'LWPOLYLINE') {
        if (!yes(await app.getText('Object selected is not a polyline. Do you want to turn it into one? <Y>', 'Y'), true)) return;
        const made = app.editor.change('Pedit', (k) => toPolyline(k, pl));
        if (!made) return;
        pl = made;
      }
      for (;;) {
        const o = ((await app.getText('Enter an option [Close/Open/Join/Width/eXit] <eXit>', 'X')) ?? 'X').trim().toUpperCase();
        if (!o || o.startsWith('X') || o.startsWith('E')) return;
        if (o.startsWith('C') || o.startsWith('O')) {
          const closed = o.startsWith('C');
          app.editor.change(closed ? 'Close' : 'Open', (k) => {
            k.touch(pl);
            pl.set(70, (pl.num(70, 0) & ~1) | (closed ? 1 : 0));
          });
        } else if (o.startsWith('J')) {
          app.clearSelection();
          const others = await app.getSelection('Select objects to join');
          const n = app.editor.change('Join', (k) => joinToPolyline(k, pl, others));
          app.clearSelection();
          app.log(`${n} segment(s) added to the polyline.`);
        } else if (o.startsWith('W')) {
          const w = await num(app, 'Specify new width for all segments', pl.num(43, 0));
          app.editor.change('Width', (k) => {
            k.touch(pl);
            setLwVerts(pl, lwVerts(pl), lwClosed(pl)); // drops per-vertex widths
            pl.set(43, Math.max(0, w));
          });
        }
      }
    },
  },
  {
    name: 'SPLINE', aliases: ['SPL'], help: 'Smooth curve through the points you pick (Enter to finish)',
    async run(app) {
      if (app.doc.version < 'AC1012') return app.log('SPLINE needs a drawing of AutoCAD R13 or later.', 'warn');
      const pts: P2[] = [await needPoint(app, 'Specify first point')];
      for (;;) {
        const v = await app.getPoint(pts.length < 2 ? 'Enter next point' : 'Enter next point or [Undo] <finish>', {
          base: pts[pts.length - 1], allowEmpty: true, keywords: ['Undo'],
          preview: (p) => splinePreview(app, [...pts, p]),
        });
        if (v === 'Undo') {
          if (pts.length > 1) pts.pop();
          continue;
        }
        if (!isPoint(v)) break;
        pts.push(v);
      }
      if (pts.length < 2) return;
      app.editor.add([newSpline(app.doc, pts.map((p) => wxy(app, p)), props(app))], 'Spline');
    },
  },
  {
    name: 'POINT', aliases: ['PO', 'MPOINT'], help: 'Points: click as many as you like (Enter or Esc to finish)',
    async run(app) {
      for (;;) {
        const v = await app.getPoint('Specify a point <finish>', { allowEmpty: true });
        if (!isPoint(v)) return;
        app.editor.add([newPoint(app.doc, wxy(app, v), props(app))], 'Point');
      }
    },
  },
  {
    name: 'HATCH', aliases: ['H', 'BHATCH'], help: 'Fill a closed area with a pattern: pick inside it, or select closed objects',
    async run(app) {
      const names = Object.keys(HATCH_PATTERNS);
      const prev = lastHatch.get(app) ?? { pattern: 'ANSI31', scale: 1, angle: 0 };
      const pv = ((await app.getText(`Enter a pattern name [${names.join('/')}] <${prev.pattern}>`, prev.pattern)) ?? '').trim().toUpperCase() || prev.pattern;
      const pattern = names.find((n) => n === pv) ?? null;
      if (!pattern) return app.log(`Unknown pattern "${pv}". Available: ${names.join(', ')}.`, 'warn');
      const scale = pattern === 'SOLID' ? 1 : await num(app, 'Specify a scale for the pattern', prev.scale);
      const angle = pattern === 'SOLID' ? 0 : await num(app, 'Specify an angle for the pattern', prev.angle);
      lastHatch.set(app, { pattern, scale, angle });
      const loops = closedLoops(app);
      for (;;) {
        const v = await app.getPoint('Pick internal point or [Select objects] <finish>', { keywords: ['Select'], allowEmpty: true });
        if (v === null) return;
        let chosen: { verts: PVert[]; outer: boolean }[] = [];
        let seed: P2 | undefined;
        if (v === 'Select') {
          const sel = new Set(await app.getSelection('Select closed polylines or circles'));
          chosen = loops.filter((l) => sel.has(l.rec)).map((l, i) => ({ verts: l.verts, outer: i === 0 }));
          app.clearSelection();
        } else if (isPoint(v)) {
          seed = wxy(app, v);
          const around = loops.filter((l) => inPoly(seed!, l.poly)).sort((a, b) => polyArea(a.poly) - polyArea(b.poly));
          const outer = around[0];
          if (!outer) {
            app.log('No closed boundary (closed polyline or circle) around that point.', 'warn');
            continue;
          }
          // islands: closed boundaries inside the outer one that don't contain the point
          const islands = loops.filter((l) => l !== outer && !inPoly(seed!, l.poly) && l.poly.every((p) => inPoly(p, outer.poly)));
          chosen = [{ verts: outer.verts, outer: true }, ...islands.map((l) => ({ verts: l.verts, outer: false }))];
        }
        if (!chosen.length) continue;
        app.editor.add([newHatch(app.doc, chosen, pattern, scale, angle, props(app), seed)], 'Hatch');
      }
    },
  },
  {
    name: 'CENTERMARK', aliases: ['CM', 'CENTER', 'DIMCENTER', 'DCE'], help: 'Centre lines across circles and arcs (CENTER linetype)',
    async run(app) {
      for (;;) {
        const sel = await app.getEntity('Select circle or arc to add center mark <exit>', (r) => (r.type === 'CIRCLE' || r.type === 'ARC') && planarXY(r), true);
        if (!sel) return;
        const c = sel.rec.point(10), rad = sel.rec.num(40, 0);
        const L = rad * 1.25;
        app.editor.change('Center mark', (k) => {
          const lt = ensureLinetype(k.doc, 'CENTER', k.tx) ?? undefined;
          for (const [dx, dy] of [[1, 0], [0, 1]]) {
            const l = newLine(k.doc, [c[0] - dx * L, c[1] - dy * L], [c[0] + dx * L, c[1] + dy * L], { ...props(app), linetype: lt });
            // short dashes for small circles: scale the linetype to the circle
            // CENTER repeats every 50.8 mm (metric): fit about two repeats on each line
            if (lt) l.set(48, +Math.min(1, (2 * L) / (2 * 50.8)).toPrecision(3));
            k.add(l);
          }
        });
      }
    },
  },
  {
    name: 'MLEADER', aliases: ['MLD', 'LEADER', 'LE', 'QLEADER'], help: 'Leader: arrow point, then landing point(s), then the text',
    async run(app) {
      const pts: P2[] = [await needPoint(app, 'Specify leader arrowhead location')];
      for (;;) {
        const v = await app.getPoint(pts.length < 2 ? 'Specify leader landing location' : 'Specify next point <enter text>', {
          base: pts[pts.length - 1], allowEmpty: pts.length >= 2, preview: (p) => [pline(app.ucs, [...pts, p])],
        });
        if (!isPoint(v)) break;
        pts.push(v);
      }
      const text = (await app.getText('Enter the leader text')) ?? '';
      if (!text.trim()) return;
      const st = dimStyleFor(app.doc, new Rec('DIMENSION', []));
      const k = dimScaleFactor(app);
      app.editor.change('Leader', (kit) => {
        for (const e of newLeader(kit.doc, pts.map((p) => wxy(app, p)), text, st.txt * k, st.asz * k, st.name, props(app), kit.tx)) kit.add(e);
      });
    },
  },
  {
    name: 'PAN', aliases: ['P'], help: 'Pan mode: drag with the left button to move the view (Esc or Enter ends)',
    async run(app) {
      app.panMode = true;
      app.log('Pan: drag to move the view. Press Esc or Enter to exit.');
      try {
        await app.getText('Press Esc or Enter to exit');
      } finally {
        app.panMode = false;
      }
    },
  },
  {
    name: 'BLOCK', aliases: ['B', '-BLOCK', 'BMAKE'], help: 'Make a named block from objects (they are replaced by a reference to it)',
    async run(app) {
      const name = ((await app.getText('Enter block name')) ?? '').trim();
      if (!name) return;
      if (!/^[^<>/\\":;?*|,=`]+$/.test(name)) return app.log('A block name cannot contain < > / \\ " : ; ? * | , = `', 'warn');
      if (app.doc.block(name)) return app.log(`Block "${name}" already exists.`, 'warn');
      const base = await needPoint(app, 'Specify insertion base point');
      // objects selected before BLOCK are used; otherwise they are asked for
      const recs = (await app.getSelection('Select objects')).filter((r) => r.type !== 'VIEWPORT');
      if (!recs.length) return;
      const keep = ((await app.getText('Objects: [Retain/Convert to block/Delete] <Convert>', 'C')) ?? 'C').trim().toUpperCase()[0] ?? 'C';
      const b = wxy(app, base);
      const ok = app.editor.change('Block', (k) => {
        // the block keeps copies (Retain) or the objects themselves (Convert / Delete)
        const ents = keep === 'R' ? recs.map((r) => k.clone(r)) : recs;
        if (keep !== 'R') for (const r of recs) k.remove(r);
        const blk = createNamedBlock(k.doc, name, b, ents, k.tx, () => undefined);
        if (!blk) return false;
        if (keep === 'C') k.add(newInsert(k.doc, name, b, 1, 0, props(app)));
        return true;
      });
      app.clearSelection();
      app.log(ok ? `Block "${name}" created with ${recs.length} object(s).` : 'Could not create the block.', ok ? '' : 'warn');
    },
  },
  {
    name: 'INSERT', aliases: ['I', '-INSERT', 'DDINSERT', 'INSERTURL'], help: 'Insert a block: name, insertion point, scale, rotation',
    async run(app) {
      const names = app.doc.blocks.map((b) => b.begin.str(2)).filter((n) => n && !n.startsWith('*'));
      if (!names.length) return app.log('This drawing has no blocks. Make one with BLOCK.', 'warn');
      const def = lastInsert.get(app) ?? names[0];
      const v = ((await app.getText(`Enter block name [${names.slice(0, 12).join('/')}${names.length > 12 ? '/…' : ''}] <${def}>`, def)) ?? '').trim() || def;
      const name = names.find((n) => n.toUpperCase() === v.toUpperCase());
      if (!name) return app.log(`No block named "${v}".`, 'warn');
      lastInsert.set(app, name);
      const preview = (p: P2) => app.scene.previewPrims3([newInsert(app.doc, name, wxy(app, p), 1, 0, { layer: app.currentLayer })]);
      const p = await needPoint(app, 'Specify insertion point', { preview });
      const s = await num(app, 'Specify scale factor', 1);
      const rot = await num(app, 'Specify rotation angle', 0);
      app.editor.add([newInsert(app.doc, name, wxy(app, p), s || 1, rot, props(app))], 'Insert');
    },
  },
  {
    name: 'QSELECT', aliases: ['QS'], help: 'Quick Select: select objects by type and property (colour, layer, linetype, block name...)',
    async run(app) {
      openQuickSelect(app);
    },
  },
  {
    name: 'OPTIONS', aliases: ['OP', 'PREFERENCES', 'CONFIG'], help: 'Options: files, display, open and save (drawing version), drafting, selection, user preferences',
    async run(app) {
      openOptions(app);
    },
  },
  {
    name: 'PAGESETUP', aliases: ['PSETUP', 'PRINTSETUP'], help: 'Print setup: paper size, orientation, area, scale, colours',
    async run(app) {
      openPageSetup(app);
    },
  },
  {
    name: 'PLOT', aliases: ['PRINT', 'PRI'], help: 'Print the drawing (Ctrl+P) with the page setup',
    async run(app) {
      await printDrawing(app);
    },
  },
  {
    name: 'EXPORTPDF', aliases: ['PDF', 'PLOTPDF', 'EPDF'], help: 'Convert the drawing to a PDF file with the page setup',
    async run(app) {
      await exportPdf(app);
    },
  },
];

// per-drawing session memories (like AutoCAD's last-used values)
const lastOffset = new WeakMap<App, number>();
const filletRadius = new WeakMap<App, number>();
const lastHatch = new WeakMap<App, { pattern: string; scale: number; angle: number }>();
const lastInsert = new WeakMap<App, string>();

export function segDistOf(s: Seg, p: P2): number {
  if (s.k === 'arc') return Math.abs(Math.hypot(p[0] - s.c[0], p[1] - s.c[1]) - s.r);
  const dx = s.b[0] - s.a[0], dy = s.b[1] - s.a[1];
  const l = Math.hypot(dx, dy) || 1;
  return Math.abs((p[0] - s.a[0]) * dy - (p[1] - s.a[1]) * dx) / l;
}

function boxOf(app: App, recs: DxfRecord[]): [number, number, number, number] | null {
  const b: [number, number, number, number] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const r of recs) {
    for (const p of app.scene.geomOf(r)?.prims3 ?? []) {
      if (p.k !== 'line') continue;
      for (let i = 0; i < p.pts.length; i += 3) {
        const u = app.ucs.fromWcs([p.pts[i], p.pts[i + 1], p.pts[i + 2]]);
        b[0] = Math.min(b[0], u[0]); b[1] = Math.min(b[1], u[1]); b[2] = Math.max(b[2], u[0]); b[3] = Math.max(b[3], u[1]);
      }
    }
  }
  return b[0] <= b[2] ? b : null;
}
export const boxSize = (app: App, recs: DxfRecord[]): P2 => {
  const b = boxOf(app, recs);
  return b ? [b[2] - b[0] || 1, b[3] - b[1] || 1] : [1, 1];
};
export const boxCentre = (app: App, recs: DxfRecord[]): P2 | null => {
  const b = boxOf(app, recs);
  return b ? [(b[0] + b[2]) / 2, (b[1] + b[3]) / 2] : null;
};

function splinePreview(app: App, pts: P2[]): Prim3[] {
  if (pts.length < 2) return [];
  try {
    return app.scene.previewPrims3([newSpline(app.doc, pts.map((p) => wxy(app, p)), { layer: app.currentLayer })]);
  } catch {
    return [pline(app.ucs, pts)];
  }
}

/** The DIMSCALE new dimensions would get, so leaders match them. */
export const dimScaleFactor = (app: App): number => dimScaleFor(app) ?? 1;
