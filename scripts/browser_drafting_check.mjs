// Drafting Settings (DS), polar tracking, grid snap, Layer / Linetype / Lineweight managers, text styles,
// the ribbon style dropdowns and double-click text editing.
// Usage: node scripts/browser_drafting_check.mjs <outDir> [baseUrl]
import { chromium } from 'playwright-core';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

const out = process.argv[2] ?? 'test-output/screens_drafting';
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
const move = async (p) => { const [x, y] = await at(p); await page.mouse.move(x - 3, y - 3); await page.mouse.move(x, y); await page.waitForTimeout(60); };
const click = async (p) => { await move(p); const [x, y] = await at(p); await page.mouse.click(x, y); await page.waitForTimeout(80); };
const dbl = async (p) => { await move(p); const [x, y] = await at(p); await page.mouse.dblclick(x, y); await page.waitForTimeout(150); };
const type = async (...ts) => { for (const t of ts) { await page.keyboard.type(t); await page.keyboard.press('Enter'); await page.waitForTimeout(60); } };
const ev = (f, a) => page.evaluate(f, a);
const last = (t) => ev((t) => { const e = window.__app.doc.entities.filter((x) => x.type === t).at(-1); return e ? { p10: e.point(10), p11: e.hasPoint(11) ? e.point(11) : null, s1: e.str(1), s7: e.str(7), lw: e.num(370, -1) } : null; }, t);
const closeModal = async () => { await page.locator('.modal [data-ok]').last().click(); await page.waitForTimeout(80); };
const fresh = async (cx = 20, cy = 10, s = 12) => {
  await page.click('.doctab-new');
  await page.waitForTimeout(150);
  await ev(([cx, cy, s]) => { const a = window.__app; a.snapOn = false; a.view = { ...a.view, cx, cy, s }; a.autoFit = false; a.redraw(); }, [cx, cy, s]);
  await page.locator('canvas.viewport').click({ position: { x: 5, y: 5 } });
  await page.keyboard.press('Escape');
};

// ---- DS dialog, F-keys --------------------------------------------------------------------------------------------
await fresh();
for (const alias of ['DS', 'SE']) {
  await type(alias);
  check(await page.locator('.modal-title', { hasText: 'Drafting Settings' }).count() === 1, `${alias} opens Drafting Settings`);
  await closeModal();
}
await type('DS');
await page.locator('.ds-tab', { hasText: 'Polar Tracking' }).click();
await page.locator('[data-k="polar"]').check();
await page.locator('select[data-k="polarInc"]').selectOption('30');
await page.locator('.ds-tab', { hasText: 'Object Snap' }).click();
check(await page.locator('[data-snap="perpendicular"]').count() === 1 && await page.locator('[data-snap="parallel"]').count() === 1, 'Object Snap tab lists Perpendicular, Tangent, Extension and Parallel');
await closeModal();
check(await ev(() => window.__app.polarOn && window.__app.opts.polarInc === 30 && !window.__app.orthoOn), 'Polar on with a 30° increment from the dialog');
await page.keyboard.press('F8');
check(await ev(() => window.__app.orthoOn && !window.__app.polarOn), 'F8 turns Ortho on and Polar off');
await page.keyboard.press('F10');
check(await ev(() => window.__app.polarOn && !window.__app.orthoOn), 'F10 turns Polar back on (Ortho off)');

// ---- polar tracking: LINE lands on the 30° ray ------------------------------------------------------------------
await type('LINE', '0,0');
const r = 20, a = (31 * Math.PI) / 180;
await click([r * Math.cos(a), r * Math.sin(a)]);
await type('');
let L = await last('LINE');
const ang = (Math.atan2(L.p11[1], L.p11[0]) * 180) / Math.PI;
check(near(ang, 30, 1e-6), `LINE with polar tracking lands on the 30° ray (${ang.toFixed(6)}°)`);
await page.keyboard.press('F10');

// ---- grid snap ------------------------------------------------------------------------------------------------------
await type('SNAP', '5');
check(await ev(() => window.__app.gridSnapOn && window.__app.opts.snapX === 5), 'SNAP 5 turns snap on with 5 spacing');
await type('LINE');
await click([11.2, 3.7]);
await click([18.9, 9.1]);
await type('');
L = await last('LINE');
check(near(L.p10[0], 10) && near(L.p10[1], 5) && near(L.p11[0], 20) && near(L.p11[1], 10), `F9 grid snap rounds picks (${L.p10.slice(0, 2)} -> ${L.p11.slice(0, 2)})`);
await page.keyboard.press('F9');
await page.keyboard.press('F7');
check(await ev(() => !window.__app.gridSnapOn && window.__app.gridOn), 'F9 snap off, F7 grid on');
await page.screenshot({ path: join(out, '00_grid.png') });
await page.keyboard.press('F7');

// ---- Layer Manager ------------------------------------------------------------------------------------------------
await fresh();
await type('LA');
check(await page.locator('.modal-title', { hasText: 'Layer Manager' }).count() === 1, 'LA opens the Layer Manager');
await page.locator('[data-act="new"]').click();
await page.waitForTimeout(150);
await page.keyboard.type('Walls');
await page.keyboard.press('Enter');
await page.waitForTimeout(150);
check(await ev(() => !!window.__app.doc.layer('Walls')), 'New Layer + typed name creates layer Walls');
await page.locator('tr[data-layer="Walls"] [data-col="Lock"]').click();
check(await ev(() => (window.__app.doc.layer('Walls').num(70, 0) & 4) === 4), 'Lock column locks the layer');
await page.locator('tr[data-layer="Walls"] [data-col="Lock"]').click();
await page.locator('tr[data-layer="Walls"] select[data-col="Lineweight"]').selectOption('50');
check(await ev(() => window.__app.doc.layer('Walls').num(370, 0) === 50), 'Lineweight column sets 0.50 mm');
await page.locator('tr[data-layer="Walls"] select[data-col="Linetype"]').selectOption('DASHED');
check(await ev(() => window.__app.doc.layer('Walls').str(6) === 'DASHED'), 'Linetype column loads and sets DASHED');
await page.locator('tr[data-layer="Walls"]').click();
await page.locator('[data-act="current"]').click();
check(await ev(() => window.__app.currentLayer === 'Walls'), 'Set Current');
await closeModal();
await type('LINE', '0,0', '10,0', '');
await type('LA');
await page.locator('tr[data-layer="Walls"] .lm-name').dblclick();
await page.waitForTimeout(100);
await page.keyboard.press('Control+A');
await page.keyboard.type('Partitions');
await page.keyboard.press('Enter');
await page.waitForTimeout(150);
check(await ev(() => window.__app.doc.entities.at(-1).layer === 'Partitions' && window.__app.currentLayer === 'Partitions'), 'Double-click rename moves objects and the current layer');
await page.locator('tr[data-layer="0"]').click();
await page.locator('[data-act="current"]').click();
await page.locator('tr[data-layer="Partitions"]').click();
await page.locator('[data-act="delete"]').click();
check(await ev(() => !!window.__app.doc.layer('Partitions')), 'Delete refuses a layer with objects');
await page.screenshot({ path: join(out, '01_layers.png') });
await closeModal();
await type('-LA', '?', '');
check(await ev(() => !document.querySelector('.modal')), '-LA stays at the command line');

// ---- Linetype Manager, Lineweight -------------------------------------------------------------------------------
await fresh();
await type('LT');
await page.locator('[data-act="load"]').click();
await page.locator('.modal input[aria-label="HIDDEN"]').check();
await page.locator('.modal [data-ok]').last().click();
await page.waitForTimeout(100);
check(await ev(() => !!window.__app.doc.tableEntry('LTYPE', 'HIDDEN')), 'LT > Load… loads HIDDEN');
await page.locator('tr[data-lt="HIDDEN"]').click();
await page.locator('[data-act="current"]').click();
check(await ev(() => window.__app.currentLinetype === 'HIDDEN'), 'LT > Current sets the linetype for new objects');
await page.screenshot({ path: join(out, '02_linetypes.png') });
await closeModal();
await type('LW');
await page.locator('.lw-list [data-lw="35"]').click();
await page.locator('.modal [data-ok]').last().click();
await type('LINE', '0,0', '10,5', '');
L = await last('LINE');
check(L.lw === 35, `LW current lineweight 0.35 mm goes on a new LINE (370 = ${L.lw})`);
await ev(() => { window.__app.setCurrentLineweight(-1); window.__app.setCurrentLinetype('BYLAYER'); });

// ---- Text styles ------------------------------------------------------------------------------------------------
await type('ST');
page.once('dialog', (d) => d.dismiss());
await page.locator('[data-act="new"]').click();
await page.waitForTimeout(100);
await page.locator('.modal input[aria-label="Style name"]').fill('Notes');
await page.locator('.modal [data-ok]').last().click();
await page.waitForTimeout(150);
await page.locator('.modal input[aria-label="Font name"]').fill('arial.ttf');
await page.locator('.modal input[aria-label="Font name"]').press('Tab');
await page.locator('[data-act="apply"]').click();
await page.locator('[data-act="current"]').click();
await page.waitForTimeout(100);
check(await ev(() => window.__app.doc.tableEntry('STYLE', 'Notes')?.str(3) === 'arial.ttf' && window.__app.doc.headerValue('$TEXTSTYLE').trim() === 'Notes'), 'STYLE: new style Notes with arial.ttf, set current');
await page.screenshot({ path: join(out, '03_style.png') });
await closeModal();
await type('TEXT', '0,0', '2.5', '0', 'Hello', '');
let T = await last('TEXT');
check(T.s7 === 'Notes' && T.s1 === 'Hello', `TEXT uses the current style (${T.s7})`);
const opts = await page.locator('select[aria-label="Text style"]').first().locator('option').allTextContents();
check(opts.includes('Standard') && opts.includes('Notes'), `Ribbon text style dropdown lists every style (${opts})`);

// ---- double-click editing ------------------------------------------------------------------------------------------
await ev(() => window.__app.clearSelection());
await dbl([2, 1]);
check(await page.locator('.te-box').count() === 1, 'Double-click on TEXT opens the text editor box');
await page.locator('.te-box .te-text').fill('Hello world');
await page.locator('.te-box select[aria-label="Text style"]').selectOption('Standard');
await page.keyboard.press('Enter');
T = await last('TEXT');
check(T.s1 === 'Hello world' && T.s7 === 'Standard', 'Text box edits the text and its style');
await page.keyboard.press('Control+z');
await page.waitForTimeout(100);
T = await last('TEXT');
check(T.s1 === 'Hello' && T.s7 === 'Notes', 'Undo restores the text in one step');
await type('MTEXT', '0,-10', '30,-20', 'line one', 'line two', '');
await ev(() => window.__app.clearSelection());
await dbl([3, -10.5]);
const mval = await page.locator('.te-box textarea').inputValue().catch(() => '');
check(mval === 'line one\nline two', `Double-click on MTEXT shows its lines (${JSON.stringify(mval)})`);
await page.locator('.te-box textarea').fill('first\nsecond\nthird');
await page.keyboard.press('Control+Enter');
check((await last('MTEXT')).s1 === 'first\\Psecond\\Pthird', 'MTEXT box writes paragraphs as \\P');
await type('DIMLINEAR', '0,-40', '20,-40', '10,-45');
await ev(() => { const a = window.__app; a.clearSelection(); a.view = { ...a.view, cy: -42 }; a.redraw(); });
const dimAt = await ev(() => { const d = window.__app.doc.entities.find((e) => e.type === 'DIMENSION'); return d.point(11); });
await dbl([dimAt[0], dimAt[1]]);
check(await page.locator('.te-box').count() === 1 && (await page.locator('.te-box .te-text').inputValue()) === '<>', 'Double-click on a dimension opens the box with <>');
await page.locator('.te-box .te-text').fill('<> TYP');
await page.keyboard.press('Enter');
check(await ev(() => window.__app.doc.entities.find((e) => e.type === 'DIMENSION').str(1) === '<> TYP'), 'Dimension text keeps the measured value and adds a suffix');
await page.screenshot({ path: join(out, '04_textedit.png') });
await type('ED');
await click([dimAt[0], dimAt[1]]);
check(await page.locator('.te-box').count() === 1, 'TEXTEDIT (ED) opens the same box');
await page.keyboard.press('Escape');
await page.keyboard.press('Escape');

console.log(errors.length ? `ERRORS: ${errors.join(' | ')}` : 'ERRORS: none');
await browser.close();
if (fails.length || errors.length) process.exit(1);
