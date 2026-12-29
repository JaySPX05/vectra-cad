// 0.4.0 commands in headless Edge, driven through the command line like a user:
// STRETCH (windows, pick, Displacement), MIRROR, ARRAY, ALIGN, OFFSET, TRIM, EXTEND, FILLET, EXPLODE, PEDIT,
// SPLINE, POINT, HATCH, CENTERMARK, MLEADER, PAN, BLOCK, INSERT, QSELECT, OPTIONS, PAGESETUP, version conversion.
// Usage: node scripts/browser_commands_check.mjs <outDir> [baseUrl]
import { chromium } from 'playwright-core';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

const out = process.argv[2] ?? 'test-output/screens_commands';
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
const shot = (n) => page.screenshot({ path: join(out, n + '.png') });
const cv = await page.locator('canvas.viewport').boundingBox();
const at = async (p) => {
  const [x, y] = await page.evaluate((p) => window.__app.toScreen([p[0], p[1], 0]), p);
  return [cv.x + x, cv.y + y];
};
const click = async (p) => {
  const [x, y] = await at(p);
  await page.mouse.move(x - 3, y - 3);
  await page.mouse.move(x, y);
  await page.mouse.click(x, y);
  await page.waitForTimeout(80);
};
const type = async (...ts) => {
  for (const t of ts) {
    await page.keyboard.type(t);
    await page.keyboard.press('Enter');
    await page.waitForTimeout(70);
  }
};
const ev = (f, a) => page.evaluate(f, a);
const count = (t) => ev((t) => window.__app.doc.entities.filter((e) => e.type === t).length, t);
const last = (t) => ev((t) => { const e = window.__app.doc.entities.filter((x) => x.type === t).at(-1); return e && { pts: [e.point(10), e.point(11)], groups: e.groups.map((g) => [g.code, g.value.trim()]) }; }, t);
const fresh = async () => {
  await page.click('.doctab-new');
  await page.waitForTimeout(150);
  await ev(() => { window.__app.snapOn = false; });
  await ev(() => { const a = window.__app; a.view = { ...a.view, cx: 50, cy: 25, s: 5 }; a.autoFit = false; a.redraw(); });
};

// ---- STRETCH like ZWCAD: two windows, Enter, Displacement ------------------------------------------------
await fresh();
await type('RECTANG', '0,0', '100,50', 'LINE', '0,70', '100,70', '');
await type('STRETCH', '90,-10', '110,60', '90,60', '110,80', '', 'D', '15,0');
const xs = await ev(() => window.__app.doc.entities.find((e) => e.type === 'LWPOLYLINE').all(10).map(Number));
const ln = await ev(() => window.__app.doc.entities.find((e) => e.type === 'LINE').point(11)[0]);
check(xs.filter((x) => near(x, 115)).length === 2 && near(ln, 115), `STRETCH with two windows and Displacement 15,0 (${xs}, line end ${ln})`);
// the selection box is drawn while picking the opposite corner
await type('STRETCH', '120,-10');
const [mx, my] = await at([140, 30]);
await page.mouse.move(mx, my);
await page.waitForTimeout(80);
await shot('01_stretch_box');
await page.keyboard.press('Escape');
await page.keyboard.press('Escape');

// ---- MIRROR / ARRAY / ALIGN ----------------------------------------------------------------------
await fresh();
await type('LINE', '10,0', '30,0', '');
await ev(() => { const a = window.__app; a.select(a.doc.entities, 'replace'); });
await type('MIRROR', '0,-10', '0,10', 'N');
check((await count('LINE')) === 2 && near((await last('LINE')).pts[0][0], -10), 'MIRROR keeps the source and adds a mirrored copy');
await ev(() => { const a = window.__app; a.select([a.doc.entities[0]], 'replace'); });
await type('ARRAY', 'R', 'COU', '3', '2', 'S', '40', '10', ''); // ZWCAD ARRAYRECT: COUnt (columns, rows), Spacing (columns, rows), Enter = eXit
check((await count('LINE')) === 2 + 5, 'ARRAY rectangular 2 x 3 adds 5 copies');
await ev(() => { const a = window.__app; a.select([a.doc.entities[0]], 'replace'); });
await type('ALIGN', '10,0', '0,100', '30,0', '0,120', '', 'N'); // third source point: Enter = continue
const al = await ev(() => { const e = window.__app.doc.entities[0]; return [e.point(10), e.point(11)].map((p) => p.slice(0, 2).map((v) => +v.toFixed(6))); });
check(JSON.stringify(al) === '[[0,100],[0,120]]', `ALIGN moves and rotates onto the destination points (${JSON.stringify(al)})`);

// ---- OFFSET / TRIM / EXTEND / FILLET ---------------------------------------------------------------------
await fresh();
await type('LINE', '0,0', '100,0', '', 'LINE', '50,-20', '50,20', '', 'LINE', '0,30', '60,30', '', 'LINE', '80,-20', '80,40', '');
await type('OFFSET', '5');
await click([20, 0]);
await type('20,-10', '');
check((await ev(() => window.__app.doc.entities.filter((e) => e.type === 'LINE' && Math.abs(e.point(10)[1] + 5) < 1e-9).length)) === 1, 'OFFSET 5 toward the picked side');
await type('TRIM', '');
await click([25, 0]);
await type('');
check((await ev(() => window.__app.doc.entities.some((e) => e.type === 'LINE' && Math.abs(e.point(10)[0] - 50) < 1e-9 && Math.abs(e.point(11)[0] - 100) < 1e-9 && e.point(10)[1] === 0))), 'TRIM (all objects as edges) removed the picked part');
await type('EXTEND', '');
await click([58, 30]);
await type('');
check((await ev(() => window.__app.doc.entities.some((e) => e.type === 'LINE' && e.point(10)[1] === 30 && Math.abs(e.point(11)[0] - 80) < 1e-9))), 'EXTEND to the next boundary');
await type('FILLET', 'R', '5');
await click([70, 30]);
await click([80, 35]);
check((await count('ARC')) === 1, 'FILLET with radius 5 adds an arc');
await shot('02_trim_extend_fillet');

// ---- EXPLODE / PEDIT ------------------------------------------------------------------------------------------
await fresh();
await type('RECTANG', '0,0', '40,20');
await ev(() => { const a = window.__app; a.select(a.doc.entities, 'replace'); });
await type('EXPLODE');
check((await count('LINE')) === 4 && (await count('LWPOLYLINE')) === 0, 'EXPLODE turns a rectangle into 4 lines');
await type('PEDIT');
await click([20, 0]);
await type('Y', 'J');
await ev(() => { const a = window.__app; a.select(a.doc.entities.filter((e) => e.type === 'LINE'), 'replace'); });
await page.keyboard.press('Enter');
await page.waitForTimeout(80);
await type('X');
check((await count('LWPOLYLINE')) === 1 && (await count('LINE')) === 0 && (await ev(() => window.__app.doc.entities[0].num(70, 0) & 1)) === 1, 'PEDIT Join rebuilds one closed polyline');

// ---- SPLINE / POINT / HATCH / CENTERMARK / MLEADER -----------------------------------------------------------------
await fresh();
await type('SPLINE', '0,0', '20,20', '40,0', '60,20', '');
const sp = await last('SPLINE');
check(!!sp && sp.groups.filter(([c]) => c === 11).length === 4 && sp.groups.filter(([c]) => c === 10).length === 4, 'SPLINE through 4 points (4 control + 4 fit points)');
await type('POINT', 'M', '0,40', '10,40', '20,40', ''); // ZWCAD: POINT places one point; Multiple places several
check((await count('POINT')) === 3, 'POINT Multiple places several points until Enter');
await type('RECTANG', '0,-60', '80,-20', 'CIRCLE', '40,-40', '8');
await type('HATCH', 'ANSI31', '1', '0', '10,-30', '');
const ht = await last('HATCH');
check(!!ht && ht.groups.find(([c]) => c === 91)?.[1] === '2', 'HATCH by picking inside: outer boundary plus the circle as an island');
await type('ZOOM', 'E', 'CENTERMARK');
await click([48, -40]);
await type('');
check((await ev(() => window.__app.doc.entities.filter((e) => e.type === 'LINE' && e.str(6, '') === 'CENTER').length)) === 2, 'CENTERMARK adds two centre lines');
await type('MLEADER', '80,-20', '100,0', 'Weld here'); // ZWCAD default: 2 leader points (arrowhead, landing)
check((await count('LEADER')) === 1 && (await ev(() => window.__app.doc.entities.some((e) => e.type === 'MTEXT' && e.str(1) === 'Weld here'))), 'MLEADER makes a leader and its text');
await type('ZOOM', 'E');
await shot('03_draw');

// ---- BLOCK / INSERT / QSELECT ------------------------------------------------------------------------------------
const before = await ev(() => window.__app.doc.entities.length);
await ev(() => { const a = window.__app; a.select(a.doc.entities.filter((e) => e.type === 'POINT'), 'replace'); });
await type('BLOCK', 'PTS', '0,40', 'C');
check((await ev(() => !!window.__app.doc.block('PTS'))) && (await count('POINT')) === 0 && (await count('INSERT')) === 1, `BLOCK converts 3 points into block PTS (${before} -> ${await ev(() => window.__app.doc.entities.length)} entities)`);
await type('INSERT', 'PTS', '0,60', '2', '', '0'); // X scale 2, Y scale = X, rotation 0
check((await count('INSERT')) === 2, 'INSERT places the block again');
await type('QSELECT');
await page.selectOption('[aria-label="Object type"]', 'INSERT');
await page.selectOption('[aria-label="Properties"]', 'Block name');
await page.locator('.modal button', { hasText: 'OK' }).click();
check((await ev(() => window.__app.selection.size)) === 2, 'QSELECT selects both inserts of block PTS');
await ev(() => window.__app.clearSelection());

// ---- PAN, OPTIONS, version, page setup ------------------------------------------------------------------------
const cx0 = await ev(() => window.__app.view.cx);
await type('PAN');
const [px, py] = await at([0, 0]);
await page.mouse.move(px, py);
await page.mouse.down();
await page.mouse.move(px + 100, py, { steps: 4 });
await page.mouse.up();
await page.keyboard.press('Escape');
check(!near(await ev(() => window.__app.view.cx), cx0, 1e-6), 'PAN mode moves the view with a left drag');
await type('OSNAP'); // snap modes now live in Drafting Settings > Object Snap
await page.locator('.op-check', { hasText: 'Midpoint' }).locator('input').uncheck();
await page.locator('.modal [data-ok]').last().click();
await type('OPTIONS');
await page.click('.ds-tab[data-tab="Open and Save"]');
await page.selectOption('[aria-label="Convert this drawing to"]', 'AC1018');
await page.locator('.op-convert button', { hasText: 'Convert' }).click();
check((await ev(() => window.__app.doc.version)) === 'AC1018', 'OPTIONS converts the drawing to AutoCAD 2004');
check(!(await ev(() => window.__app.opts.snapModes.includes('midpoint'))), 'OSNAP turns the midpoint snap off');
await shot('04_options');
await page.locator('.modal button', { hasText: 'OK' }).click();
await ev(() => window.__app.setOption('snapModes', ['endpoint', 'midpoint', 'center', 'quadrant', 'intersection', 'insertion', 'node']));
await type('PAGESETUP');
await page.waitForTimeout(300);
check(await page.locator('canvas.ps-preview').isVisible(), 'PAGESETUP shows a preview of the page');
await shot('05_pagesetup');
// Window < : the corners snap to endpoints (picked a little off the rectangle's corners 80,-20 and 0,-60)
await ev(() => { window.__app.snapOn = true; window.__app.setOption('snapModes', ['endpoint']); });
await page.locator('.modal button', { hasText: 'Window' }).click();
await page.waitForTimeout(100);
const [wx1, wy1] = await at([80.4, -20.3]);
await page.mouse.move(wx1 - 4, wy1);
await page.mouse.move(wx1, wy1);
await page.waitForTimeout(80);
await page.mouse.click(wx1, wy1);
await page.waitForTimeout(80);
const c1 = await ev(() => window.__app.lastPoint);
const [wx2, wy2] = await at([0.3, -60.4]);
await page.mouse.move(wx2 + 4, wy2);
await page.mouse.move(wx2, wy2);
await page.waitForTimeout(80);
await page.mouse.click(wx2, wy2);
await page.waitForTimeout(200);
const c2 = await ev(() => window.__app.lastPoint);
check(JSON.stringify([c1, c2].map((p) => p.map((v) => +v.toFixed(6)))) === '[[80,-20],[0,-60]]', `print window corners snap to endpoints (${JSON.stringify([c1, c2])})`);
check((await page.locator('[aria-label="What to print"]').inputValue()) === 'window', 'the dialog comes back set to Window');
await page.locator('.modal button', { hasText: 'Cancel' }).click();
await ev(() => window.__app.setOption('snapModes', ['endpoint', 'midpoint', 'center', 'quadrant', 'intersection', 'insertion', 'node']));

console.log(errors.length ? `ERRORS: ${errors.join(' | ')}` : 'ERRORS: none');
await browser.close();
if (fails.length || errors.length) process.exit(1);
