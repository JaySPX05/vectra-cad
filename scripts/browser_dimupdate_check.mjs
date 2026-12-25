// Dimension settings are kept (also after a restart) and DIMUPDATE applies them to all dimensions.
// Usage: node scripts/browser_dimupdate_check.mjs <outDir> [baseUrl]
import { chromium } from 'playwright-core';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

const out = process.argv[2] ?? 'test-output/screens_dimupdate';
const base = process.argv[3] ?? 'http://localhost:5199/';
mkdirSync(out, { recursive: true });
const browser = await chromium.launch({ channel: 'msedge', headless: true });
const context = await browser.newContext({ viewport: { width: 1500, height: 900 } });
const page = await context.newPage();
const errors = [];
const fails = [];
page.on('pageerror', (e) => errors.push(e.message));
page.on('console', (m) => m.type() === 'error' && !m.text().includes('404') && errors.push(m.text()));
const check = (ok, what) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) fails.push(what); };
const type = async (...ts) => {
  for (const t of ts) {
    await page.keyboard.type(t);
    await page.keyboard.press('Enter');
    await page.waitForTimeout(70);
  }
};
const ev = (f, a) => page.evaluate(f, a);
// label heights of all dimensions (the MTEXT in each dimension block)
const heights = () => ev(() => {
  const a = window.__app;
  return a.doc.entities.filter((e) => e.type === 'DIMENSION').map((d) => +a.doc.block(d.str(2)).entities.find((e) => e.type === 'MTEXT').num(40, 0).toFixed(4));
});
// DIMDEC override stored on each dimension (DSTYLE XDATA: 1070 271, 1070 <value>)
const decimals = () => ev(() => window.__app.doc.entities.filter((e) => e.type === 'DIMENSION').map((d) => {
  const i = d.groups.findIndex((g, k) => g.code === 1070 && g.value.trim() === '271' && d.groups[k + 1]?.code === 1070);
  return i < 0 ? null : Number(d.groups[i + 1].value);
}));
const start = async () => {
  await page.goto(base);
  await page.waitForTimeout(1200);
  await ev(() => { window.__app.snapOn = false; });
  await page.locator('canvas.viewport').click({ position: { x: 5, y: 5 } });
  await page.keyboard.press('Escape');
};

await start();
await type('LINE', '0,0', '100,0', '100,50', '');
await type('DIMLINEAR', '0,0', '100,0', '50,-15');
await type('DIMLINEAR', '100,0', '100,50', '115,25');
await type('DIMALIGNED', '0,0', '100,50', '40,40');
const before = await heights();

// DIMTXT with nothing selected: offered for all dimensions (Enter = Yes)
await type('DIMTXT', '6', '');
check((await heights()).every((v) => Math.abs(v - 6) < 1e-6), `DIMTXT 6 + "Update all? <Yes>" changes every dimension (${before} -> ${await heights()})`);
// Dimension Style Manager override, then DIMUPDATE with Enter = all
await ev(() => { window.__app.dimOverrides = { DIMDEC: 1 }; });
await type('DIMUPDATE', '');
check((await decimals()).every((n) => n === 1), `DIMUPDATE Enter: every dimension takes the override DIMDEC 1 (${await decimals()})`);
check((await heights()).every((v) => Math.abs(v - 6) < 1e-6), 'DIMUPDATE keeps the DIMTXT height 6');
// a new dimension gets them too
await type('DIMLINEAR', '0,0', '0,50', '-15,25');
check((await heights()).at(-1) === 6 && (await decimals()).at(-1) === 1, 'a new dimension uses the same settings');

// restart the app: the settings are still there
await start();
const kept = await ev(() => ({ t: window.__app.dimTextHeight, o: window.__app.dimOverrides }));
check(kept.t === 6 && kept.o.DIMDEC === 1, `settings kept after restarting the app (${JSON.stringify(kept)})`);
await type('DIMLINEAR', '0,0', '80,0', '40,-15');
check((await heights())[0] === 6 && (await decimals())[0] === 1, 'a new dimension after the restart uses them');

// change them and use DIMUPDATE ALL; one dimension selected first gets only that one
await type('DIMLINEAR', '0,0', '0,40', '-15,20');
await type('DIMTXT', '3', 'N');
check(JSON.stringify(await heights()) === '[6,6]', 'answering No leaves existing dimensions as they are');
await ev(() => { const a = window.__app; a.select([a.doc.entities.find((e) => e.type === 'DIMENSION')], 'replace'); });
await type('DIMUPDATE');
check(JSON.stringify(await heights()) === '[3,6]', `DIMUPDATE with a selection updates only that dimension (${await heights()})`);
await type('DIMUPDATE', 'ALL', '');
check(JSON.stringify(await heights()) === '[3,3]', `DIMUPDATE ALL updates the rest (${await heights()})`);
await page.keyboard.press('Control+z');
await page.waitForTimeout(100);
check(JSON.stringify(await heights()) === '[3,6]', 'Undo reverts the update');
// DIMUPDATEALL: all at once, no prompt
await page.keyboard.press('Control+z');
await page.waitForTimeout(100);
await type('DIMUPDATEALL');
check(JSON.stringify(await heights()) === '[3,3]', `DIMUPDATEALL updates every dimension without asking (${await heights()})`);
await page.keyboard.press('Control+z');
await page.waitForTimeout(100);
// manager button
await type('DIMSTYLE');
await page.locator('.modal button', { hasText: 'Update all dimensions' }).click();
await page.waitForTimeout(100);
check(JSON.stringify(await heights()) === '[3,3]', 'Dimension Style Manager: "Update all dimensions" button');
await page.screenshot({ path: join(out, '01_manager.png') });
await page.locator('.modal button', { hasText: 'Close' }).click();
// reset for other runs in the same profile
await ev(() => { window.__app.dimTextHeight = 'auto'; window.__app.dimOverrides = {}; });

console.log(errors.length ? `ERRORS: ${errors.join(' | ')}` : 'ERRORS: none');
await browser.close();
if (fails.length || errors.length) process.exit(1);
