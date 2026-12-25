// 0.3.0 features in headless Edge: ribbon tabs, drawing tabs, STRETCH, LTSCALE / VIEWRES / CURSORSIZE,
// centred + aligned dimension labels (DIMTEDIT), current colour / linetype from the ribbon, UCS OBject.
// Usage: node scripts/browser_features_check.mjs <outDir> [baseUrl]
import { chromium } from 'playwright-core';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

const out = process.argv[2] ?? 'test-output/screens_features';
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
  const [x, y] = await page.evaluate((p) => window.__app.toScreen([p[0], p[1], p[2] ?? 0]), p);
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
    await page.waitForTimeout(80);
  }
};
const ev = (f, arg) => page.evaluate(f, arg);
const ents = (t) => ev((t) => window.__app.doc.entities.filter((e) => e.type === t).length, t);

// ---- ribbon ----------------------------------------------------------------------------------------
for (const t of ['home', 'annotate', 'view']) {
  await page.click(`.rtab[data-tab=${t}]`);
  check(await page.locator(`.rpane[data-tab=${t}]`).isVisible(), `ribbon tab ${t} shows its groups`);
}
const heights = [];
for (const t of ['home', 'annotate', 'view']) {
  await page.click(`.rtab[data-tab=${t}]`);
  heights.push((await page.locator('.ribbon').boundingBox()).height);
}
check(heights.every((v) => v === heights[0]), `ribbon keeps its height on every tab (${heights.join(', ')})`);
await page.click('.rtab[data-tab=home]');

// ---- drawing tabs: a new drawing gets its own tab ---------------------------------------------------------
await page.click('.doctab-new');
await page.waitForTimeout(200);
check((await page.locator('.doctab').count()) === 2, 'New opens a second drawing tab');
await page.keyboard.press('F3'); // object snap off: exact typed points only
await type('RECTANG', '0,0', '100,50');
await type('DIMLINEAR', '0,0', '100,0', '50,-20');
await type('ZOOM', 'E');
await page.waitForTimeout(200);
const tab2 = await ev(() => window.__app.activeTab);
await page.locator('.doctab').first().click();
await page.waitForTimeout(150);
check((await ents('LWPOLYLINE')) === 3, 'switching back shows the first drawing (its own entities)');
await page.locator('.doctab').nth(tab2).click();
await page.waitForTimeout(150);
check((await ents('LWPOLYLINE')) === 1 && (await ents('DIMENSION')) === 1, 'the second drawing kept its rectangle and dimension');
check(await page.locator('.doctab.active .doctab-dirty').isVisible(), 'a modified drawing is marked • on its tab');

// ---- STRETCH: crossing window over the right side ---------------------------------------------------------
await type('STRETCH', '90,-30', '110,60', '', '0,0', '20,0'); // window, Enter ends selection, base, second point
const after = await ev(() => {
  const a = window.__app;
  const pl = a.doc.entities.find((e) => e.type === 'LWPOLYLINE');
  const xs = pl.all(10).map(Number);
  const dim = a.doc.entities.find((e) => e.type === 'DIMENSION');
  return { xs, m: dim.num(42, 0) };
});
check(after.xs.filter((x) => near(x, 120)).length === 2 && after.xs.filter((x) => near(x, 0)).length === 2, `STRETCH moved the 2 right-hand vertices to x=120 (${after.xs.join(', ')})`);
check(near(after.m, 120), `STRETCH re-measured the dimension (${after.m})`);
await shot('01_stretch');
await type('U'); // ZWCAD: U undoes one step; UNDO asks how many
check(near(await ev(() => window.__app.doc.entities.find((e) => e.type === 'DIMENSION').num(42, 0)), 100), 'UNDO restores the stretch');

// ---- MOVE preview must not move the dimension's block -------------------------------------------------------
const blockX = () => ev(() => {
  const a = window.__app;
  const d = a.doc.entities.find((e) => e.type === 'DIMENSION');
  return Math.min(...a.doc.block(d.str(2)).entities.filter((e) => e.type === 'LINE').map((l) => l.point(10)[0]));
});
const bx0 = await blockX();
await type('MOVE');
await click([50, -20]);
await page.keyboard.press('Enter');
await type('0,0');
for (let i = 1; i <= 8; i++) {
  const [x, y] = await at([i * 4, 0]);
  await page.mouse.move(x, y);
  await page.waitForTimeout(25);
}
await type('10,0');
check(near(await blockX(), bx0 + 10, 1e-6), `MOVE preview leaves the dimension block alone (block moved ${(await blockX()) - bx0}, expected 10)`);
await page.keyboard.press('Escape');

// ---- LTSCALE / VIEWRES / CURSORSIZE ----------------------------------------------------------------------
await type('LTS', '2.5');
check(near(await ev(() => window.__app.doc.headerNum('$LTSCALE', 0)), 2.5), 'LTS sets $LTSCALE');
check((await page.locator('input[aria-label="Linetype scale"]').inputValue()) === '2.5', 'the ribbon shows the new LT scale');
await type('VIEWRES', '250');
check((await ev(() => window.__app.scene.geomOf(window.__app.doc.entities[0]) !== undefined)), 'VIEWRES regenerates');
await type('CURSORSIZE', '100');
check((await ev(() => window.__app.cursorSize)) === 100, 'CURSORSIZE 100 = full-screen crosshair');
await page.mouse.move(cv.x + cv.width / 2, cv.y + cv.height / 2);
await shot('02_cursor_100');
await type('CURSORSIZE', '5', 'VIEWRES', '1000');

// ---- dimension labels: aligned + centred by default -----------------------------------------------------------
await type('CIRCLE', '200,0', '20', 'ZOOM', 'E');
await type('DIMDIAMETER');
await click([220, 0]);
await click([212, 9]); // the label goes where it is placed
const dia = await ev(() => {
  const d = window.__app.doc.entities.filter((e) => e.type === 'DIMENSION').at(-1);
  return { flags: d.num(70, 0), t: d.point(11) };
});
check((dia.flags & 128) !== 0 && Math.hypot(dia.t[0] - 212, dia.t[1] - 9) < 3, `diameter label sits where it was placed (text at ${dia.t.map((v) => v.toFixed(1))})`);
// imperial drawing: its style keeps text horizontal; new dimensions still get aligned labels
await page.selectOption('.toolbar-select', 'r12_legacy.dxf');
await page.waitForTimeout(800);
check((await page.locator('.doctab').count()) === 3, 'opening a sample adds a tab');
await type('LINE', '0,0', '40,30', '');
await type('DIMALIGNED', '0,0', '40,30', '10,20');
const al = await ev(() => {
  const a = window.__app;
  const d = a.doc.entities.filter((e) => e.type === 'DIMENSION').at(-1);
  const t = a.doc.block(d.str(2)).entities.find((e) => e.type === 'MTEXT' || e.type === 'TEXT');
  return { rot: t.num(50, 0), ang: t.has(11) && t.type === 'MTEXT' ? Math.atan2(t.point(11)[1], t.point(11)[0]) * 180 / Math.PI : t.num(50, 0) };
});
check(near(Math.abs(al.ang), 36.8699, 0.01), `aligned label follows the 3-4-5 line (${al.ang.toFixed(2)}°)`);
// a label dragged off-centre comes back with DIMTEDIT
await ev(() => {
  const a = window.__app;
  const d = a.doc.entities.filter((e) => e.type === 'DIMENSION').at(-1);
  a.editor.history.run('test', (tx) => { tx.touch(d); d.set(70, d.num(70, 0) | 128); d.setPoint(11, [80, 80, 0]); });
  a.select([d], 'replace');
});
await type('DIMTEDIT', 'C'); // ZWCAD: [Left/Right/Center/Home/Angle]
const back = await ev(() => {
  const d = window.__app.doc.entities.filter((e) => e.type === 'DIMENSION').at(-1);
  return { flags: d.num(70, 0), t: d.point(11) };
});
// the dimension line runs 10 units off the measured line, so its middle is at (14, 23)
check(!(back.flags & 128) && Math.hypot(back.t[0] - 14, back.t[1] - 23) < 3, `DIMTEDIT centres the label again (${back.t.map((v) => v.toFixed(1))})`);
await type('ZOOM', 'E');
await shot('03_dims');

// ---- current colour and linetype from the ribbon ----------------------------------------------------------------
await page.keyboard.press('Escape');
await page.click('.rtab[data-tab=home]');
await page.locator('.rgroup.props .color-btn').click();
await page.locator('.popover button[title="ACI 1"]').first().click();
await page.selectOption('select[title^="Linetype of"]', 'CENTER');
await type('LINE', '0,-40', '60,-40', '');
const ln = await ev(() => {
  const a = window.__app;
  const l = a.doc.entities.filter((e) => e.type === 'LINE').at(-1);
  return { c: l.num(62, 256), lt: l.str(6, ''), loaded: !!a.doc.tableEntry('LTYPE', 'CENTER') };
});
check(ln.c === 1 && ln.lt === 'CENTER' && ln.loaded, `new line got colour 1 and the loaded CENTER linetype (${JSON.stringify(ln)})`);
// with a selection the same controls change it
await ev(() => { const a = window.__app; a.select([a.doc.entities.filter((e) => e.type === 'LINE').at(-1)], 'replace'); });
await page.selectOption('select[title^="Linetype of"]', 'BYLAYER');
check((await ev(() => window.__app.doc.entities.filter((e) => e.type === 'LINE').at(-1).has(6))) === false, 'the ribbon changes the selected line back to ByLayer');
await page.keyboard.press('Escape');

// ---- UCS OBject -----------------------------------------------------------------------------------------------------
await type('ZOOM', 'E', 'UCS', 'OB');
await click([55, -40]); // near the line's right end
const ucs = await ev(() => ({ o: window.__app.ucs.origin, x: window.__app.ucs.x }));
check(near(ucs.o[0], 60) && near(ucs.o[1], -40) && near(ucs.x[0], -1), `UCS OBject: origin at the nearer end, X along the line (${JSON.stringify(ucs)})`);
await type('UCS', 'W');

// ---- closing a modified drawing asks first ---------------------------------------------------------------------------
await page.keyboard.press('Control+w');
await page.waitForTimeout(150);
check(await page.locator('.modal', { hasText: 'Save changes to' }).isVisible(), 'Ctrl+W on a modified drawing asks to save');
await page.locator('.modal button', { hasText: 'Cancel' }).click();
check((await page.locator('.doctab').count()) === 3, 'Cancel keeps the drawing open');
await page.keyboard.press('Control+w');
await page.locator('.modal button', { hasText: "Don't Save" }).click();
await page.waitForTimeout(150);
check((await page.locator('.doctab').count()) === 2, "Don't Save closes it");
await shot('04_tabs');

console.log(errors.length ? `ERRORS: ${errors.join(' | ')}` : 'ERRORS: none');
await browser.close();
if (fails.length || errors.length) process.exit(1);
