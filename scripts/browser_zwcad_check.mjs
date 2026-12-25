// ZWCAD-style command steps (phase 1: draw + modify), typed on the command line like a user, with
// the resulting geometry checked. Usage: node scripts/browser_zwcad_check.mjs <outDir> [baseUrl]
import { chromium } from 'playwright-core';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

const out = process.argv[2] ?? 'test-output/screens_zwcad';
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
const nearP = (p, q, e = 1e-6) => near(p[0], q[0], e) && near(p[1], q[1], e);
await page.goto(base);
await page.waitForTimeout(1500);
const cv = await page.locator('canvas.viewport').boundingBox();
const at = async (p) => { const [x, y] = await page.evaluate((p) => window.__app.toScreen([p[0], p[1], 0]), p); return [cv.x + x, cv.y + y]; };
const click = async (p) => { const [x, y] = await at(p); await page.mouse.move(x - 3, y - 3); await page.mouse.move(x, y); await page.mouse.click(x, y); await page.waitForTimeout(80); };
const type = async (...ts) => { for (const t of ts) { await page.keyboard.type(t); await page.keyboard.press('Enter'); await page.waitForTimeout(60); } };
const ev = (f, a) => page.evaluate(f, a);
const ents = (t) => ev((t) => window.__app.doc.entities.filter((e) => !t || e.type === t).map((e) => ({ type: e.type, g: e.groups.map((g) => [g.code, g.value.trim()]) })), t);
const pt = (e, code) => [Number(e.g.find((g) => g[0] === code)[1]), Number(e.g.find((g) => g[0] === code + 10)[1])];
const val = (e, code, def) => { const g = e.g.find((x) => x[0] === code); return g ? (Number.isFinite(Number(g[1])) ? Number(g[1]) : g[1]) : def; };
const verts = (e) => { const out = []; e.g.forEach((g, i) => { if (g[0] === 10) out.push({ x: Number(g[1]), y: Number(e.g[i + 1][1]), b: 0 }); if (g[0] === 42) out[out.length - 1].b = Number(g[1]); }); return out; };
const fresh = async () => {
  await page.click('.doctab-new');
  await page.waitForTimeout(150);
  await ev(() => { const a = window.__app; a.snapOn = false; a.view = { ...a.view, cx: 20, cy: 10, s: 12 }; a.autoFit = false; a.redraw(); });
  await page.locator('canvas.viewport').click({ position: { x: 5, y: 5 } });
  await page.keyboard.press('Escape');
};
const sel = (filter) => ev((f) => { const a = window.__app; a.select(a.doc.entities.filter(new Function('e', 'return ' + f)), 'replace'); }, filter);

// ---- LINE: Angle / Length / Close; Enter continues from the last point ------------------------------------------
await fresh();
await type('LINE', '0,0', 'A', '30', '10', 'L', '5', '90', 'C');
let L = await ents('LINE');
const p1 = [10 * Math.cos(Math.PI / 6), 5];
check(L.length === 3 && nearP(pt(L[0], 11), p1) && nearP(pt(L[1], 11), [p1[0], 10]) && nearP(pt(L[2], 11), [0, 0]), 'LINE [Angle/Length/Close]');
await type('LINE', '50,0', '60,0', '', 'LINE', '', '60,10', '');
L = await ents('LINE');
check(nearP(pt(L.at(-1), 10), [60, 0]), 'LINE: Enter at "Specify first point" continues from the last point');

// ---- PLINE: Width, Arc (tangent), Line, Close ------------------------------------------------------------------------
await fresh();
await type('PLINE', '0,0', 'W', '1', '1', '10,0', 'A', '10,10', 'L', '0,10', 'C');
let pl = (await ents('LWPOLYLINE')).at(-1);
let v = pl && verts(pl);
check(!!pl && v.length === 4 && near(v[1].b, 1) && val(pl, 43) === 1 && (val(pl, 70) & 1) === 1, `PLINE [Width/Arc/Line/Close]: tangent semicircle, width 1, closed (${JSON.stringify(v)})`);
await type('PLINE', '30,0', 'A', 'S', '35,5', '40,0', 'CE', '35,0', '30,0', '');
pl = (await ents('LWPOLYLINE')).at(-1);
v = verts(pl);
check(v.length === 3 && near(Math.abs(v[0].b), 1, 1e-9) && near(Math.abs(v[1].b), 1, 1e-9), `PLINE arc options Second pt and CEnter (${JSON.stringify(v.map((x) => +x.b.toFixed(6)))})`);

// ---- RECTANG: Fillet, Dimensions, Area, Square, Rotation --------------------------------------------------------------
await fresh();
await type('RECTANG', 'F', '2', '0,0', '10,5');
pl = (await ents('LWPOLYLINE')).at(-1);
v = verts(pl);
check(v.length === 8 && v.filter((x) => near(Math.abs(x.b), Math.tan(Math.PI / 8))).length === 4, 'RECTANG Fillet 2: 4 rounded corners');
await type('RECTANG', 'F', '0', '20,0', 'D', '12', '6', '40,10');
v = verts((await ents('LWPOLYLINE')).at(-1));
check(v.length === 4 && nearP([v[2].x, v[2].y], [32, 6]), `RECTANG Dimensions 12 x 6 (${JSON.stringify(v[2])})`);
await type('RECTANG', '50,0', 'A', '50', 'L', '10');
v = verts((await ents('LWPOLYLINE')).at(-1));
check(nearP([v[2].x, v[2].y], [60, 5]), 'RECTANG Area 50 with Length 10 -> 10 x 5');
await type('RECTANG', 'S', '0,20', '10,20');
v = verts((await ents('LWPOLYLINE')).at(-1));
check(v.length === 4 && nearP([v[2].x, v[2].y], [10, 30]), 'RECTANG Square from one side');
await type('RECTANG', '20,20', 'R', '90', '25,30');
v = verts((await ents('LWPOLYLINE')).at(-1));
check(nearP([v[1].x, v[1].y], [20, 30]) && nearP([v[2].x, v[2].y], [25, 30]), `RECTANG Rotation 90: first side along +Y (${JSON.stringify(v)})`);
await type('RECTANG', 'R', '0', '0,60', '1,61'); // ZWCAD keeps the rotation for the next rectangle: back to 0

// ---- CIRCLE: 3P, 2P, default radius, Diameter, Ttr ----------------------------------------------------------------------
await fresh();
await type('CIRCLE', '3P', '0,0', '10,0', '5,5');
let C = await ents('CIRCLE');
check(nearP(pt(C[0], 10), [5, 0]) && near(val(C[0], 40), 5), 'CIRCLE 3P');
await type('CIRCLE', '2P', '0,20', '0,30', 'CIRCLE', '20,20', '', 'CIRCLE', '40,20', 'D', '8');
C = await ents('CIRCLE');
check(nearP(pt(C[1], 10), [0, 25]) && near(val(C[1], 40), 5) && near(val(C[2], 40), 5) && near(val(C[3], 40), 4), 'CIRCLE 2P, Enter = last radius, Diameter');
await type('LINE', '-10,-10', '30,-10', '', 'LINE', '-10,-10', '-10,30', '');
await type('CIRCLE', 'T');
await click([10, -10]);
await click([-10, 10]);
await type('3');
C = await ents('CIRCLE');
check(nearP(pt(C.at(-1), 10), [-7, -7]) && near(val(C.at(-1), 40), 3), `CIRCLE Ttr: tangent to both lines (${JSON.stringify(pt(C.at(-1), 10))})`);

// ---- ARC: 3 points, Start-Center-End / Angle / chord Length, Start-End-Radius / Direction, Center first ---------------------------
await fresh();
await type('ARC', '0,0', '5,5', '10,0');
await type('ARC', '20,0', 'C', '10,0', '10,10');
await type('ARC', '20,0', 'C', '10,0', 'A', '-90');
await type('ARC', '0,20', 'E', '10,20', 'R', '5');
await type('ARC', '0,40', 'E', '10,40', 'D', '90');
await type('ARC', 'C', '30,30', '35,30', 'L', '5');
const A = (await ents('ARC')).map((e) => ({ c: pt(e, 10), r: val(e, 40), a: [val(e, 50), val(e, 51)].map((x) => Math.round(x * 1e6) / 1e6) }));
check(nearP(A[0].c, [5, 0]) && near(A[0].r, 5) && A[0].a[0] === 0 && A[0].a[1] === 180, `ARC 3 points (${JSON.stringify(A[0])})`);
check(near(A[1].r, 10) && A[1].a[0] === 0 && A[1].a[1] === 90, `ARC Start, Center, End (${JSON.stringify(A[1])})`);
check(A[2].a[0] === 270 && A[2].a[1] === 0, `ARC Start, Center, Angle -90 (${JSON.stringify(A[2])})`);
check(nearP(A[3].c, [5, 20]) && near(A[3].r, 5), `ARC Start, End, Radius (${JSON.stringify(A[3])})`);
check(nearP(A[4].c, [5, 40]) && A[4].a[0] === 0 && A[4].a[1] === 180, `ARC Start, End, Direction 90 (${JSON.stringify(A[4])})`);
check(A[5].a[0] === 0 && near(A[5].a[1], 60), `ARC Center, Start, chord Length 5 = 60 degrees (${JSON.stringify(A[5])})`);

// ---- TEXT (Justify MC, two lines) and MTEXT ---------------------------------------------------------------------------
await fresh();
await type('TEXT', 'J', 'MC', '50,50', '3', '0', 'Hello', 'World', '');
const T = await ents('TEXT');
check(T.length === 2 && val(T[0], 72) === 1 && val(T[0], 73) === 2 && nearP(pt(T[0], 11), [50, 50]) && near(pt(T[1], 11)[1], 50 - 3 * 1.6667, 1e-3), 'TEXT Justify MC, one text per line');
await type('MTEXT', '0,0', 'H', '4', '30,-10', 'Line one', 'Line two', '');
const M = await ents('MTEXT');
check(M.length === 1 && val(M[0], 1) === 'Line one\\PLine two' && val(M[0], 40) === 4 && val(M[0], 41) === 30, 'MTEXT (T): Height option, width from the corners, two lines');

// ---- MOVE Displacement, COPY Array Fit, ROTATE / SCALE Reference -------------------------------------------------------
await fresh();
await type('LINE', '0,0', '10,0', '');
await sel("e.type === 'LINE'");
await type('MOVE', 'D', '5,5');
L = await ents('LINE');
check(nearP(pt(L[0], 10), [5, 5]), 'MOVE [Displacement] 5,5');
await sel("e.type === 'LINE'");
await type('COPY', '0,0', 'A', '4', 'F', '30,0', '');
L = await ents('LINE');
check(L.length === 4 && nearP(pt(L[3], 10), [35, 5]) && nearP(pt(L[1], 10), [15, 5]), 'COPY [Array] 4 items with [Fit]');
await fresh();
await type('LINE', '0,0', '10,10', '');
await sel("e.type === 'LINE'");
await type('ROTATE', '0,0', 'R', '45', '90');
L = await ents('LINE');
check(nearP(pt(L[0], 11), [0, Math.SQRT2 * 10]), 'ROTATE [Reference] 45 -> 90');
await sel("e.type === 'LINE'");
await type('ROTATE', '0,0', 'C', '-90');
L = await ents('LINE');
check(L.length === 2 && nearP(pt(L[1], 11), [Math.SQRT2 * 10, 0]), 'ROTATE [Copy] keeps the original');
await sel("e.type === 'LINE'");
await type('SCALE', '0,0', 'R', '10', '25');
L = await ents('LINE');
check(near(Math.hypot(...pt(L[0], 11)), Math.SQRT2 * 25), 'SCALE [Reference] 10 -> 25');

// ---- OFFSET Erase, TRIM Fence, FILLET Polyline, PEDIT, JOIN -------------------------------------------------------------
await fresh();
await type('LINE', '0,0', '40,0', '');
await type('OFFSET', 'E', 'Y', '5');
await click([20, 0]);
await type('20,10', '');
L = await ents('LINE');
check(L.length === 1 && near(pt(L[0], 10)[1], 5), 'OFFSET [Erase] Yes: the source is removed');
await type('LINE', '10,-10', '10,20', '', 'LINE', '30,-10', '30,20', '');
await type('TRIM', '', 'F', '20,0', '20,10', '', '');
L = (await ents('LINE')).filter((e) => near(pt(e, 10)[1], 5) && near(pt(e, 11)[1], 5));
check(L.length === 2, `TRIM [Fence]: the middle part between the two edges is gone (${L.length} pieces)`);
await fresh();
await type('RECTANG', '0,0', '20,10');
await type('FILLET', 'R', '2', 'P');
await click([10, 0]);
v = verts((await ents('LWPOLYLINE'))[0]);
check(v.length === 8 && v.filter((x) => Math.abs(x.b) > 0.1).length === 4, 'FILLET [Polyline] radius 2: all 4 corners');
await type('PEDIT');
await click([10, 0]);
await type('D', 'R', '');
v = verts((await ents('LWPOLYLINE'))[0]);
check(v.length === 8 && v.every((x) => x.b === 0), 'PEDIT [Decurve] then [Reverse]');
await type('LINE', '0,30', '10,30', '', 'LINE', '10,30', '25,30', '');
await sel("e.type === 'LINE'");
await type('JOIN');
L = await ents('LINE');
check(L.length === 1 && nearP(pt(L[0], 10), [0, 30]) && nearP(pt(L[0], 11), [25, 30]), 'JOIN (J): collinear lines become one line');

// ---- ARRAYPOLAR, HATCH with two picks, INSERT Scale option --------------------------------------------------------------
await fresh();
await type('LINE', '10,0', '15,0', '');
await sel("e.type === 'LINE'");
await type('ARRAYPOLAR', '0,0', 'I', '4', '');
L = await ents('LINE');
check(L.length === 4 && nearP(pt(L[2], 10), [-10, 0]), 'ARRAYPOLAR [Items] 4');
await type('RECTANG', '30,0', '40,10', 'RECTANG', '50,0', '60,10');
await type('HATCH', '35,5', '55,5', '');
const H = await ents('HATCH');
check(H.length === 1 && val(H[0], 91) === 2, 'HATCH: two internal points, Enter makes one hatch with both boundaries');
await sel("e.type === 'LINE'");
await type('BLOCK', 'SPOKES', '0,0', '');
await type('INSERT', 'SPOKES', 'S', '2', '100,0', '30');
const I = (await ents('INSERT')).at(-1);
check(!!I && val(I, 41) === 2 && val(I, 42) === 2 && near(val(I, 50), 30), 'INSERT [Scale] 2 before the point, then rotation 30');
await page.screenshot({ path: join(out, '01_zwcad.png') });

console.log(errors.length ? `ERRORS: ${errors.join(' | ')}` : 'ERRORS: none');
await browser.close();
if (fails.length || errors.length) process.exit(1);
