// The rest of the ZWCAD commands and options (BOUNDARY, REVCLOUD, DIMJOGGED, DIMBREAK, layer Lock,
// UNDO BEgin/End, GROUP Order, POLYGON / CIRCLE Concentric and Multiple, RAY options, MATCHPROP hatch).
// Usage: node scripts/browser_zwcad_extra_check.mjs <outDir> [baseUrl]
import { chromium } from 'playwright-core';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

const out = process.argv[2] ?? 'test-output/screens_zwcad_extra';
const base = process.argv[3] ?? 'http://localhost:5199/';
mkdirSync(out, { recursive: true });
const browser = await chromium.launch({ channel: 'msedge', headless: true });
const page = await browser.newPage({ viewport: { width: 1500, height: 900 } });
const errors = [];
const fails = [];
page.on('pageerror', (e) => errors.push(e.message));
page.on('console', (m) => m.type() === 'error' && !m.text().includes('404') && errors.push(m.text()));
const check = (ok, what) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) fails.push(what); };
const near = (a, b, e = 1e-6) => Math.abs(a - b) <= e;
await page.goto(base);
await page.waitForTimeout(1500);
const cv = await page.locator('canvas.viewport').boundingBox();
const at = async (p) => { const [x, y] = await page.evaluate((p) => window.__app.toScreen([p[0], p[1], 0]), p); return [cv.x + x, cv.y + y]; };
const click = async (p) => { const [x, y] = await at(p); await page.mouse.move(x - 3, y - 3); await page.mouse.move(x, y); await page.mouse.click(x, y); await page.waitForTimeout(80); };
const type = async (...ts) => { for (const t of ts) { await page.keyboard.type(t); await page.keyboard.press('Enter'); await page.waitForTimeout(60); } };
const ev = (f, a) => page.evaluate(f, a);
const count = (t) => ev((t) => window.__app.doc.entities.filter((e) => e.type === t).length, t);
const verts = (t) => ev((t) => { const e = window.__app.doc.entities.filter((x) => x.type === t).at(-1); const o = []; e.groups.forEach((g, i) => { if (g.code === 10) o.push({ x: +g.value, y: +e.groups[i + 1].value, b: 0 }); if (g.code === 42) o[o.length - 1].b = +g.value; }); return o; }, t);
const area = (vs) => Math.abs(vs.reduce((s, p, i) => { const q = vs[(i + 1) % vs.length]; return s + p.x * q.y - q.x * p.y; }, 0)) / 2;
const fresh = async (cx = 20, cy = 10, s = 12) => {
  await page.click('.doctab-new');
  await page.waitForTimeout(150);
  await ev(([cx, cy, s]) => { const a = window.__app; a.snapOn = false; a.view = { ...a.view, cx, cy, s }; a.autoFit = false; a.redraw(); }, [cx, cy, s]);
  await page.locator('canvas.viewport').click({ position: { x: 5, y: 5 } });
  await page.keyboard.press('Escape');
};

// ---- BOUNDARY and HATCH from separate lines ----------------------------------------------------------------------
await fresh();
await type('LINE', '-1,0', '21,0', '', 'LINE', '20,-1', '20,11', '', 'LINE', '21,10', '-1,10', '', 'LINE', '0,11', '0,-1', '', 'LINE', '10,-2', '10,12', '');
await type('BOUNDARY', '5,5', '');
let v = await verts('LWPOLYLINE');
check(v.length === 4 && near(area(v), 100, 1e-6), `BOUNDARY from separate lines: the left half of the 20 x 10 square (area ${area(v)})`);
await type('HATCH', '15,5', '');
check((await count('HATCH')) === 1, 'HATCH inside an area made of separate lines');

// ---- REVCLOUD --------------------------------------------------------------------------------------------------------
await fresh();
await type('REVCLOUD', 'A', '2', '2', '0,0', '20,10');
v = await verts('LWPOLYLINE');
check(v.length >= 25 && v.length <= 35 && v.every((x) => Math.abs(x.b) > 0.3), `REVCLOUD Rectangular, arcs about 2 long (${v.length} arcs)`);
await type('CIRCLE', '50,5', '5', 'REVCLOUD', 'O');
await click([55, 5]);
await type('N');
check((await count('CIRCLE')) === 0 && (await count('LWPOLYLINE')) === 2, 'REVCLOUD Object turns a circle into a cloud');

// ---- DIMJOGGED, DIMBREAK ---------------------------------------------------------------------------------------------
await fresh(10, 0, 6);
await type('CIRCLE', '0,0', '20');
await type('DIMJOGGED');
await click([20, 0]);
await type('40,40', '25,-15', '10,10');
await type('REVCLOUD', 'A', '4', '4', '-35,-30', '-5,-10', 'ZOOM', 'E');
await page.screenshot({ path: join(out, '00_jog_cloud.png') });
const J = await ev(() => { const a = window.__app; const d = a.doc.entities.find((e) => e.type === 'DIMENSION'); const b = a.doc.block(d.str(2)); return { m: d.num(42, 0), jog: d.groups.some((g) => g.code === 1001 && g.value.trim() === 'VECTRA_JOG'), lines: b.entities.filter((e) => e.type === 'LINE').length }; });
check(near(J.m, 20) && J.jog && J.lines >= 3, `DIMJOGGED: radius 20 with a jogged dimension line (${JSON.stringify(J)})`);
await fresh();
await type('DIMLINEAR', '0,0', '20,0', '10,-10', 'LINE', '4,-20', '4,5', ''); // crosses the dimension line away from the text
const lines0 = await ev(() => { const a = window.__app; const d = a.doc.entities.find((e) => e.type === 'DIMENSION'); return a.doc.block(d.str(2)).entities.filter((e) => e.type === 'LINE').length; });
await type('DIMBREAK');
await click([16, -10]);
await type('');
const lines1 = await ev(() => { const a = window.__app; const d = a.doc.entities.find((e) => e.type === 'DIMENSION'); return a.doc.block(d.str(2)).entities.filter((e) => e.type === 'LINE').length; });
check(lines1 > lines0, `DIMBREAK Auto: the dimension line is broken where the line crosses it (${lines0} -> ${lines1} lines)`);
await type('DIMBREAK');
await click([16, -10]);
await type('R');
check((await ev(() => { const a = window.__app; const d = a.doc.entities.find((e) => e.type === 'DIMENSION'); return a.doc.block(d.str(2)).entities.filter((e) => e.type === 'LINE').length; })) === lines0, 'DIMBREAK Remove');

// ---- layer Lock, UNDO BEgin/End, GROUP Order -----------------------------------------------------------------------------
await fresh();
await type('-LAYER', 'M', 'L1', '');
await type('LINE', '0,0', '10,0', '', 'LINE', '0,5', '10,5', '');
await type('-LAYER', 'S', '0', 'LO', 'L1', '');
await type('LINE', '0,10', '10,10', '');
await ev(() => { const a = window.__app; a.select(a.doc.entities, 'replace'); });
check((await ev(() => window.__app.selection.size)) === 1, 'LAYER LOck: objects on the locked layer are left out of the selection');
await ev(() => window.__app.clearSelection());
await type('-LAYER', 'U', 'L1', '');
await ev(() => { const a = window.__app; a.select(a.doc.entities, 'replace'); });
check((await ev(() => window.__app.selection.size)) === 3, 'LAYER Unlock');
await ev(() => window.__app.clearSelection());
const n0 = await count('LINE');
await type('UNDO', 'BE', 'LINE', '0,20', '5,20', '', 'LINE', '0,25', '5,25', '', 'UNDO', 'E', 'U');
check((await count('LINE')) === n0, 'UNDO BEgin / End: two commands undone in one step');
await ev(() => { const a = window.__app; a.select(a.doc.entities.filter((e) => e.type === 'LINE'), 'replace'); });
await type('GROUP', 'C', 'G1');
const before = await ev(() => window.__app.doc.objects.find((o) => o.type === 'GROUP').all(340).join(','));
await type('GROUP', 'O', 'N', 'G1', '0', '2', '1');
const after = await ev(() => window.__app.doc.objects.find((o) => o.type === 'GROUP').all(340).join(','));
check(before.split(',').length === 3 && after.split(',')[2] === before.split(',')[0], `GROUP Order (${before} -> ${after})`);

// ---- POLYGON Multiple / Concentric, CIRCLE Concentric, RAY Horizontal ----------------------------------------------------
await fresh(20, 40, 5);
await type('POLYGON', '4', 'M', '0,50', 'I', '5', '20,50', '40,50', '');
check((await count('LWPOLYLINE')) === 3, 'POLYGON Multiple: three of the same size');
await type('POLYGON', '6', 'C', '0,80', 'I', '5', '10', '');
check((await count('LWPOLYLINE')) === 5, 'POLYGON Concentric: two around one centre');
await type('CIRCLE', 'C', '0,100', '5', 'O', '2', '', '');
await page.keyboard.press('Escape');
const radii = await ev(() => window.__app.doc.entities.filter((e) => e.type === 'CIRCLE').map((e) => e.num(40, 0)));
check(JSON.stringify(radii) === '[5,7,9]', `CIRCLE Concentric with Offset 2 (${radii})`);
await type('RAY', 'H', '0,0', '0,5', '');
check((await count('RAY')) === 2, 'RAY Horizontal from two start points');

// ---- MATCHPROP on hatches --------------------------------------------------------------------------------------------
await fresh();
await type('RECTANG', '0,0', '10,10', 'RECTANG', '20,0', '30,10');
await type('HATCH', 'P', 'ANSI31', '1', '0', '5,5', '');
await type('HATCH', 'P', 'ANSI37', '1', '45', '25,5', '');
await type('MATCHPROP');
await click([2, 8]);
await click([22, 8]);
await type('');
const pats = await ev(() => window.__app.doc.entities.filter((e) => e.type === 'HATCH').map((e) => e.str(2)));
check(pats[0] === pats[1] && pats[0] === 'ANSI31', `MATCHPROP copies the hatch pattern (${pats})`);
await page.screenshot({ path: join(out, '01_extra.png') });

console.log(errors.length ? `ERRORS: ${errors.join(' | ')}` : 'ERRORS: none');
await browser.close();
if (fails.length || errors.length) process.exit(1);
