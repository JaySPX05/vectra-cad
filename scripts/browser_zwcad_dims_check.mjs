// ZWCAD-style dimension commands (phase 2), typed like a user, results checked.
// Usage: node scripts/browser_zwcad_dims_check.mjs <outDir> [baseUrl]
import { chromium } from 'playwright-core';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

const out = process.argv[2] ?? 'test-output/screens_zwcad_dims';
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
const dims = (t = 'DIMENSION') => ev((t) => window.__app.doc.entities.filter((e) => e.type === t).map((e) => ({ m: e.num(42, 0), p13: e.point(13), p14: e.point(14), p10: e.point(10), g: e.groups.map((g) => [g.code, g.value.trim()]) })), t);
const gv = (d, code) => { const g = d.g.find((x) => x[0] === code); return g && Number(g[1]); };
const xd = (d, code) => { const i = d.g.findIndex((g, k) => g[0] === 1070 && g[1] === String(code) && d.g[k + 1]?.[0] >= 1040); return i < 0 ? undefined : Number(d.g[i + 1][1]); };
const selectLast = (t = 'DIMENSION') => ev((t) => { const a = window.__app; a.select([a.doc.entities.filter((e) => e.type === t).at(-1)], 'replace'); }, t);
const fresh = async () => {
  await page.click('.doctab-new');
  await page.waitForTimeout(150);
  await ev(() => { const a = window.__app; a.snapOn = false; a.dimScale = 1; a.dimTextHeight = 'auto'; a.dimOverrides = {}; a.view = { ...a.view, cx: 25, cy: 20, s: 10 }; a.autoFit = false; a.redraw(); });
  await page.locator('canvas.viewport').click({ position: { x: 5, y: 5 } });
  await page.keyboard.press('Escape');
};

// ---- DIMLINEAR: <select object>, Text, Angle; a circle; DIMROTATED ----------------------------------------------
await fresh();
await type('LINE', '0,0', '20,0', '');
await type('DIMLINEAR', '');
await click([10, 0]);
await type('T', 'HOLE <>', 'A', '30', '10,-8');
let D = await dims();
check(D.length === 1 && near(D[0].m, 20) && D[0].g.some((g) => g[0] === 1 && g[1] === 'HOLE <>') && gv(D[0], 53) === 30, 'DIMLINEAR <select object> + [Text] + [Angle]');
await type('CIRCLE', '50,0', '5', 'DIMLINEAR', '');
await click([55, 0]);
await type('50,10');
D = await dims();
check(near(D.at(-1).m, 10), `DIMLINEAR on a circle measures its diameter (${D.at(-1).m})`);
await type('DIMROTATED', '45', '0,20', '10,30', '0,35');
D = await dims();
check(near(D.at(-1).m, Math.SQRT2 * 10), `DIMROTATED 45 (${D.at(-1).m})`);

// ---- DIMBASELINE / DIMCONTINUE ---------------------------------------------------------------------------------------
await fresh();
await type('DIMLINEAR', '0,0', '10,0', '5,-5');
await type('DIMBASELINE', '20,0', '30,0', '');
D = await dims();
check(D.length === 3 && D.every((d) => near(d.p13[0], 0) && near(d.p13[1], 0)) && D[1].p10[1] < D[0].p10[1] - 1 && D[2].p10[1] < D[1].p10[1] - 1, `DIMBASELINE: same first origin, each one spaced further out (${D.map((d) => d.p10[1].toFixed(2))})`);
await type('DIMCONTINUE', '40,0', '');
D = await dims();
check(near(D[3].p13[0], 30) && near(D[3].m, 10) && near(D[3].p10[1], D[2].p10[1]), 'DIMCONTINUE: from the last dimension\'s second origin, same dimension line');

// ---- DIMARC ---------------------------------------------------------------------------------------------------------
await type('ARC', 'C', '0,50', '10,50', '0,60', 'ZOOM', 'E');
await type('DIMARC');
await click([10 * Math.cos(Math.PI / 4), 50 + 10 * Math.sin(Math.PI / 4)]);
await type('12,63');
await type('ZOOM', 'E');
await page.screenshot({ path: join(out, '00_arc_baseline.png') });
const AD = await dims('ARC_DIMENSION');
check(AD.length === 1 && near(AD[0].m, Math.PI * 5, 1e-6) && gv(AD[0], 70) === 37, `DIMARC: arc length dimension of a quarter circle r10 (${AD[0]?.m})`);

// ---- DIMEDIT Rotate / Oblique, DIMTEDIT Left, DIMOVERRIDE -----------------------------------------------------------------
await fresh();
await type('DIMLINEAR', '0,0', '20,0', '10,-8');
await selectLast();
await type('DIMEDIT', 'R', '15');
D = await dims();
check(gv(D[0], 53) === 15, 'DIMEDIT [Rotate] 15');
await selectLast();
await type('DIMEDIT', 'O');
await type('60');
D = await dims();
check(gv(D[0], 52) === 60, 'DIMEDIT [Oblique] 60');
await selectLast();
await type('DIMEDIT', 'H');
D = await dims();
check(gv(D[0], 53) === undefined, 'DIMEDIT [Home] removes the text rotation');
await selectLast();
await type('DIMTEDIT', 'L');
D = await dims();
check(xd(D[0], 280) === 1, 'DIMTEDIT [Left]');
await type('DIMOVERRIDE', 'DIMDEC', '1', '');
await selectLast();
await page.keyboard.press('Enter');
await page.waitForTimeout(100);
D = await dims();
check(xd(D[0], 271) === 1, 'DIMOVERRIDE DIMDEC 1 on the selected dimension');

// ---- DIMSPACE, DIMCENTER, -DIMSTYLE, DIMREGEN -------------------------------------------------------------------------
await fresh();
await type('DIMLINEAR', '0,0', '20,0', '10,-5', 'DIMLINEAR', '0,0', '20,0', '10,-7', 'DIMLINEAR', '0,0', '20,0', '10,-20');
await type('DIMSPACE');
await click([2, -5]);
await ev(() => { const a = window.__app; a.select(a.doc.entities.filter((e) => e.type === 'DIMENSION').slice(1), 'replace'); });
await page.keyboard.press('Enter');
await page.waitForTimeout(80);
await type('8');
D = await dims();
check(near(D[1].p10[1], -13) && near(D[2].p10[1], -21), `DIMSPACE 8 (${D.map((d) => d.p10[1].toFixed(2))})`);
const before = (await ev(() => window.__app.doc.entities.filter((e) => e.type === 'LINE').length));
await type('CIRCLE', '50,0', '6', 'DIMCENTER');
await click([56, 0]);
check((await ev(() => window.__app.doc.entities.filter((e) => e.type === 'LINE').length)) === before + 2, 'DIMCENTER adds a center mark (DIMCEN)');
await type('-DIMSTYLE', 'S', 'MYSTYLE');
check((await ev(() => window.__app.doc.headerValue('$DIMSTYLE'))) === 'MYSTYLE' && (await ev(() => !!window.__app.doc.tableEntry('DIMSTYLE', 'MYSTYLE'))), '-DIMSTYLE [Save] makes a new current style');
const firstStyle = await ev(() => window.__app.doc.table('DIMSTYLE').entries.map((e) => e.str(2)).find((n) => n && n !== 'MYSTYLE') ?? 'Standard');
await type('-DIMSTYLE', 'R', firstStyle);
check((await ev(() => window.__app.doc.headerValue('$DIMSTYLE'))) === firstStyle, `-DIMSTYLE [Restore] ${firstStyle}`);
await type('DIMREGEN');
check((await ev(() => [...document.querySelectorAll('.cmd-log > *')].at(-1)?.textContent ?? '')).includes('regenerated'), 'DIMREGEN');
await type('ZOOM', 'E');
await page.screenshot({ path: join(out, '01_dims.png') });

console.log(errors.length ? `ERRORS: ${errors.join(' | ')}` : 'ERRORS: none');
await browser.close();
if (fails.length || errors.length) process.exit(1);
