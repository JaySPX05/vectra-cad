import type { App } from './app';
import type { DxfRecord } from '../dxf/record';
import { h } from './dom';
import { askText, btn, modal } from './dimstyle-dialog';
import { LINEWEIGHTS, lwLabel, pickAci } from './panels';
import { aciSwatchCss, rgbToCss } from '../model/aci';
import { ensureLayer } from '../edit/create';
import { loadedLinetypes, STANDARD_LINETYPES } from '../model/linetypes';
import { setHeaderGroups } from '../model/ucs';
import { group } from '../dxf/groups';
import { check, section } from './drafting';
import { COMMON_FONTS, currentTextStyle, deleteTextStyle, listTextStyles, readTextStyle, renameTextStyle, setCurrentTextStyle, type TextStyleDef, writeTextStyle } from '../model/textstyles';

const stop = (el: HTMLElement) => { el.addEventListener('keydown', (e) => e.stopPropagation()); return el; };
const err = (app: App, f: () => void) => { try { f(); } catch (e) { app.log((e as Error).message, 'warn'); } };
/** A dialog that re-renders whenever the drawing changes, until it is closed. */
function live(app: App, title: string, render: () => HTMLElement, cls: string, buttons: (close: () => void) => HTMLElement[] = (c) => [btn('Close', c, { 'data-ok': true, 'data-cancel': true })]) {
  const body = h('div.modal-body.mgr');
  const fill = () => body.replaceChildren(render());
  fill();
  const onDoc = () => fill();
  app.onDocument.push(onDoc);
  let m: { close: () => void };
  const close = () => { m.close(); const i = app.onDocument.indexOf(onDoc); if (i >= 0) app.onDocument.splice(i, 1); };
  m = modal(title, body, buttons(close), cls);
  return { close, fill, body };
}
const lwSelect = (value: number, onChange: (v: number) => void, label: string, withBy = true) => {
  const s = h('select.inp', { 'aria-label': label }, ...LINEWEIGHTS.filter((v) => withBy || v >= -3 && v !== -1 && v !== -2).map((v) => h('option', { value: String(v) }, lwLabel(v)))) as HTMLSelectElement;
  s.value = String(value);
  s.addEventListener('change', () => onChange(Number(s.value)));
  return s;
};

// ---- Layer Manager (LAYER / LA) ----------------------------------------------------------------------------------
export function openLayerManager(app: App) {
  let selected = app.currentLayer;
  let filter = '';
  let renaming: string | null = null;
  const render = () => {
    const layers = (app.doc.table('LAYER')?.entries ?? []).filter((l) => !filter || l.str(2).toUpperCase().includes(filter.toUpperCase()));
    const cur = app.currentLayer.toUpperCase();
    const ltNames = ['Continuous', ...loadedLinetypes(app.doc).filter((n) => !/^continuous$/i.test(n)), ...STANDARD_LINETYPES.map((d) => d.name).filter((n) => !loadedLinetypes(app.doc).some((l) => l.toUpperCase() === n))];
    const row = (l: DxfRecord) => {
      const name = l.str(2), c = l.num(62, 7), f = l.num(70, 0);
      const on = c >= 0, frozen = (f & 1) !== 0, locked = (f & 4) !== 0, plot = l.num(290, 1) !== 0;
      const isCur = name.toUpperCase() === cur;
      const set = (ch: Parameters<App['editor']['setLayerState']>[1]) => app.editor.setLayerState(name, ch);
      const toggle = (label: string, v: boolean, onTxt: string, offTxt: string, f2: () => void) =>
        h('td', h('button.icon' + (v ? '.on' : '.off'), { title: label, 'aria-label': `${label} ${name}`, 'data-col': label, onclick: (e: Event) => { e.stopPropagation(); f2(); } }, v ? onTxt : offTxt));
      const sw = h('button.swatch-btn', { title: 'Colour', 'data-col': 'Color', style: `background:${l.has(420) ? rgbToCss(l.num(420, 0)) : aciSwatchCss(Math.abs(c))}` });
      sw.addEventListener('click', (e) => { e.stopPropagation(); pickAci(sw, false, (aci) => set({ color: aci })); });
      const lt = h('select.inp', { 'aria-label': `Linetype ${name}`, 'data-col': 'Linetype' }, ...ltNames.map((n) => h('option', { value: n }, n))) as HTMLSelectElement;
      lt.value = ltNames.find((n) => n.toUpperCase() === l.str(6, 'Continuous').toUpperCase()) ?? 'Continuous';
      lt.addEventListener('change', () => set({ linetype: lt.value }));
      const lw = lwSelect(l.num(370, -3), (v) => set({ lineweight: v }), `Lineweight ${name}`, false);
      lw.dataset.col = 'Lineweight';
      let nameCell: HTMLElement;
      if (renaming === name) {
        const inp = stop(h('input.inp', { value: name, 'aria-label': 'Layer name' })) as HTMLInputElement;
        const done = (ok: boolean) => {
          renaming = null;
          if (ok && inp.value.trim() && inp.value.trim() !== name) err(app, () => { app.editor.renameLayer(name, inp.value.trim()); if (isCur) app.currentLayer = inp.value.trim(); selected = inp.value.trim(); });
          ui.fill();
        };
        inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') done(true); if (e.key === 'Escape') { e.preventDefault(); done(false); } });
        inp.addEventListener('blur', () => renaming === name && done(true));
        setTimeout(() => { inp.focus(); inp.select(); });
        nameCell = h('td', inp);
      } else nameCell = h('td.lm-name', { ondblclick: () => { renaming = name; ui.fill(); } }, name);
      return h('tr' + (name.toUpperCase() === selected.toUpperCase() ? '.sel' : ''), { 'data-layer': name, onclick: () => { selected = name; ui.fill(); } },
        h('td', isCur ? '✔' : ''), nameCell,
        toggle('On', on, '◉', '○', () => set({ on: !on })),
        toggle('Freeze', frozen, '❄', '☀', () => (isCur && !frozen ? app.log('The current layer cannot be frozen.', 'warn') : set({ frozen: !frozen }))),
        toggle('Lock', locked, '🔒', '🔓', () => set({ locked: !locked })),
        h('td', sw), h('td', lt), h('td', lw),
        toggle('Plot', plot, '🖶', '⊘', () => set({ plot: !plot })));
    };
    const search = stop(h('input.inp', { placeholder: 'Search for layer', value: filter, 'aria-label': 'Search for layer' })) as HTMLInputElement;
    search.addEventListener('input', () => { filter = search.value; const pos = search.selectionStart; ui.fill(); const s2 = ui.body.querySelector('input[aria-label="Search for layer"]') as HTMLInputElement; s2.focus(); s2.setSelectionRange(pos, pos); });
    const newLayer = () => {
      let n = 1;
      while (app.doc.layer(`Layer${n}`)) n++;
      const name = `Layer${n}`;
      app.editor.styleTx('New layer', (tx) => ensureLayer(app.doc, name, tx));
      selected = name;
      renaming = name;
      app.emit(app.onDocument);
    };
    return h('div.lm',
      h('div.lm-bar',
        btn('New Layer', newLayer, { 'data-act': 'new' }),
        btn('Delete Layer', () => err(app, () => {
          if (selected.toUpperCase() === cur) throw new Error('The current layer cannot be deleted.');
          app.editor.deleteLayer(selected);
          selected = app.currentLayer;
        }), { 'data-act': 'delete' }),
        btn('Set Current', () => {
          const l = app.doc.layer(selected);
          if (!l) return;
          if (l.num(70, 0) & 1) return app.log('A frozen layer cannot be made current.', 'warn');
          app.currentLayer = l.str(2);
          app.emit(app.onDocument);
        }, { 'data-act': 'current' }),
        h('span.lm-sp'), search),
      h('div.lm-table', h('table',
        h('thead', h('tr', ...['Current', 'Name', 'On', 'Freeze', 'Lock', 'Color', 'Linetype', 'Lineweight', 'Plot'].map((t) => h('th', t)))),
        h('tbody', ...layers.map(row)))),
      h('div.ds-hint', `Current layer: ${app.currentLayer}  ·  ${layers.length} layer(s)  ·  double-click a name to rename it`));
  };
  const ui = live(app, 'Layer Manager', render, '.lm-modal');
  return ui;
}

// ---- Linetype Manager (LINETYPE / LT) ----------------------------------------------------------------------------
function ltPreview(pattern: number[]): HTMLCanvasElement {
  const c = h('canvas', { width: 120, height: 14 }) as HTMLCanvasElement;
  const ctx = c.getContext('2d');
  if (!ctx) return c;
  ctx.strokeStyle = getComputedStyle(document.documentElement).getPropertyValue('--text') || '#ccc';
  ctx.lineWidth = 1.5;
  const total = pattern.reduce((s, v) => s + Math.abs(v), 0);
  if (!pattern.length || total <= 0) { ctx.beginPath(); ctx.moveTo(0, 7); ctx.lineTo(120, 7); ctx.stroke(); return c; }
  const k = 40 / total; // one repeat in 40 px
  let x = 0;
  ctx.beginPath();
  while (x < 120) for (const v of pattern) {
    const w = Math.abs(v) * k;
    if (v > 0) { ctx.moveTo(x, 7); ctx.lineTo(Math.min(120, x + w), 7); }
    else if (v === 0) { ctx.moveTo(x, 6); ctx.lineTo(x + 0.01, 8); ctx.moveTo(x - 0.75, 7); ctx.lineTo(x + 0.75, 7); }
    x += w || 0.5;
    if (x >= 120) break;
  }
  ctx.stroke();
  return c;
}
function linetypeInUse(app: App, name: string): boolean {
  const up = name.toUpperCase();
  const uses = (list: DxfRecord[]) => list.some((e) => e.str(6).toUpperCase() === up);
  return app.currentLinetype.toUpperCase() === up || uses(app.doc.entities) || app.doc.blocks.some((b) => uses(b.entities)) || uses(app.doc.table('LAYER')?.entries ?? []);
}
export function openLinetypeManager(app: App) {
  let selected = app.currentLinetype;
  let details = false;
  const render = () => {
    const entries = (app.doc.table('LTYPE')?.entries ?? []).filter((e) => e.str(2));
    const pattern = (e: DxfRecord) => e.all(49).map(Number);
    const rows = [
      { name: 'ByLayer', desc: '', pat: [] as number[] }, { name: 'ByBlock', desc: '', pat: [] as number[] },
      ...entries.filter((e) => !/^by(layer|block)$/i.test(e.str(2))).map((e) => ({ name: e.str(2), desc: e.str(3), pat: pattern(e) })),
    ];
    const cur = app.currentLinetype.toUpperCase();
    const ltsIn = stop(h('input.inp.op-num', { value: String(app.doc.headerNum('$LTSCALE', 1) || 1), 'aria-label': 'Global scale factor' })) as HTMLInputElement;
    ltsIn.addEventListener('change', () => { const v = Number(ltsIn.value); if (v > 0) app.editor.setLtScale(v); });
    const celts = stop(h('input.inp.op-num', { value: String(app.doc.headerNum('$CELTSCALE', 1) || 1), 'aria-label': 'Current object scale' })) as HTMLInputElement;
    celts.addEventListener('change', () => { const v = Number(celts.value); if (v > 0) app.editor.styleTx('CELTSCALE', (tx) => setHeaderGroups(app.doc, '$CELTSCALE', [group(40, v)], tx)); });
    return h('div.lm',
      h('div.lm-bar',
        btn('Load…', () => openLoadLinetypes(app), { 'data-act': 'load' }),
        btn('Delete', () => {
          if (/^(bylayer|byblock|continuous)$/i.test(selected)) return app.log(`${selected} cannot be deleted.`, 'warn');
          if (linetypeInUse(app, selected)) return app.log(`Linetype "${selected}" is current or in use and cannot be deleted.`, 'warn');
          const table = app.doc.table('LTYPE');
          const rec = app.doc.tableEntry('LTYPE', selected);
          if (!table || !rec) return;
          app.editor.styleTx('Delete linetype', (tx) => { const arr = tx.touchArray(table.entries); arr.splice(arr.indexOf(rec), 1); app.doc.invalidateHandles(); });
          selected = 'ByLayer';
        }, { 'data-act': 'delete' }),
        btn('Current', () => { app.setCurrentLinetype(/^by(layer|block)$/i.test(selected) ? selected.toUpperCase() : selected); }, { 'data-act': 'current' }),
        btn(details ? 'Hide details' : 'Show details', () => { details = !details; ui.fill(); })),
      h('div.lm-table', h('table',
        h('thead', h('tr', h('th', 'Linetype'), h('th', 'Appearance'), h('th', 'Description'))),
        h('tbody', ...rows.map((r) => h('tr' + (r.name.toUpperCase() === selected.toUpperCase() ? '.sel' : ''), { 'data-lt': r.name, onclick: () => { selected = r.name; ui.fill(); } },
          h('td', (r.name.toUpperCase() === cur ? '✔ ' : '') + r.name), h('td', r.name.startsWith('By') ? '' : ltPreview(r.pat)), h('td', r.desc)))))),
      details ? section('Details',
        h('label.op-row', h('span.op-label', 'Global scale factor (LTSCALE)'), ltsIn),
        h('label.op-row', h('span.op-label', 'Current object scale (CELTSCALE)'), celts)) : null,
      h('div.ds-hint', `Current linetype: ${app.currentLinetype}`));
  };
  const ui = live(app, 'Linetype Manager', render, '.lm-modal.lt-modal');
  return ui;
}
function openLoadLinetypes(app: App) {
  const loaded = new Set(loadedLinetypes(app.doc).map((n) => n.toUpperCase()));
  const avail = STANDARD_LINETYPES.filter((d) => !loaded.has(d.name));
  if (!avail.length) return app.log('All standard linetypes are loaded.');
  const picked = new Set<string>();
  const body = h('div.modal-body', h('div.lm-table', h('table', h('thead', h('tr', h('th', ''), h('th', 'Linetype'), h('th', 'Appearance'))),
    h('tbody', ...avail.map((d) => h('tr', h('td', h('input', { type: 'checkbox', 'aria-label': d.name, onchange: (e: Event) => ((e.target as HTMLInputElement).checked ? picked.add(d.name) : picked.delete(d.name)) })),
      h('td', d.name), h('td', ltPreview(d.pattern))))))));
  const m = modal('Load Linetypes', body, [
    btn('OK', () => { m.close(); for (const n of picked) app.editor.loadLinetype(n); app.emit(app.onDocument); }, { 'data-ok': true }),
    btn('Cancel', () => m.close(), { 'data-cancel': true }),
  ], '.small');
}

// ---- Lineweight Settings (LWEIGHT / LW) --------------------------------------------------------------------------
export function openLineweightSettings(app: App) {
  let units: 'mm' | 'in' = 'mm';
  try { if (localStorage.getItem('vectra.lwUnits') === 'in') units = 'in'; } catch { /* default */ }
  let current = app.currentLineweight;
  const label = (v: number) => (v < 0 ? lwLabel(v) : units === 'in' ? `${(v / 2540).toFixed(3)} in` : `${(v / 100).toFixed(2)} mm`);
  const render = () => {
    const def = app.doc.headerNum('$LWDEFAULT', 25);
    const list = h('div.ds-list.lw-list', ...LINEWEIGHTS.map((v) => h('div.ds-item' + (v === current ? '.sel' : ''), { 'data-lw': String(v), onclick: () => { current = v; ui.fill(); } }, label(v === -3 ? -3 : v) + (v === -3 ? ` (${label(def)})` : ''))));
    const defSel = h('select.inp', { 'aria-label': 'Default lineweight' }, ...LINEWEIGHTS.filter((v) => v >= 0).map((v) => h('option', { value: String(v) }, label(v)))) as HTMLSelectElement;
    defSel.value = String(def);
    defSel.addEventListener('change', () => app.editor.styleTx('LWDEFAULT', (tx) => setHeaderGroups(app.doc, '$LWDEFAULT', [group(70, Number(defSel.value))], tx)));
    return h('div.lw',
      section('Lineweights', list, h('div.ds-hint', `Current lineweight: ${label(current)}`)),
      section('Units for listing',
        h('label.op-check', h('input', { type: 'radio', name: 'lwu', checked: units === 'mm', onchange: () => { units = 'mm'; try { localStorage.setItem('vectra.lwUnits', 'mm'); } catch { /* */ } ui.fill(); } }), ' Millimeters (mm)'),
        h('label.op-check', h('input', { type: 'radio', name: 'lwu', checked: units === 'in', onchange: () => { units = 'in'; try { localStorage.setItem('vectra.lwUnits', 'in'); } catch { /* */ } ui.fill(); } }), ' Inches (in)')),
      section('Display',
        check('Display Lineweight (LWDISPLAY)', () => app.lineweights, (v) => { app.lineweights = v; app.emit(app.onView); app.redraw(); }),
        h('label.op-row', h('span.op-label', 'Default'), defSel)));
  };
  const ui = live(app, 'Lineweight Settings', render, '.small', (close) => [
    btn('OK', () => { app.setCurrentLineweight(current); close(); }, { 'data-ok': true }),
    btn('Cancel', close, { 'data-cancel': true }),
  ]);
  return ui;
}

// ---- Text Style (STYLE / ST) -------------------------------------------------------------------------------------
export function openTextStyle(app: App) {
  let selected = currentTextStyle(app.doc);
  let draft: TextStyleDef | null = null;
  const render = () => {
    const names = listTextStyles(app.doc);
    if (!names.some((n) => n.toUpperCase() === selected.toUpperCase())) selected = currentTextStyle(app.doc);
    const d = draft && draft.name.toUpperCase() === selected.toUpperCase() ? draft : (draft = readTextStyle(app.doc, selected));
    if (!d) return h('div.empty', 'This drawing has no text styles.');
    const apply = () => err(app, () => { app.editor.styleTx('Text style', (tx) => writeTextStyle(app.doc, d, tx)); });
    const field = (label: string, el: HTMLElement) => h('label.op-row', h('span.op-label', label), el);
    const fonts = h('datalist', { id: 'vc-fonts' }, ...COMMON_FONTS.map((f) => h('option', { value: f })));
    const font = stop(h('input.inp', { value: d.font, list: 'vc-fonts', 'aria-label': 'Font name' })) as HTMLInputElement;
    font.addEventListener('change', () => { d.font = font.value.trim() || 'txt.shx'; ui.fill(); });
    const num = (label: string, k: 'height' | 'widthFactor' | 'oblique', min: number) => {
      const n = stop(h('input.inp.op-num', { value: String(d[k]), 'aria-label': label })) as HTMLInputElement;
      n.addEventListener('change', () => { const v = Number(n.value); if (Number.isFinite(v) && v >= min) d[k] = v; n.value = String(d[k]); preview(); });
      return field(label, n);
    };
    const ttf = /\.(ttf|ttc|otf)$/i.test(d.font);
    const pv = h('canvas.ts-preview', { width: 300, height: 70 }) as HTMLCanvasElement;
    const preview = () => {
      const ctx = pv.getContext('2d');
      if (!ctx) return;
      ctx.clearRect(0, 0, pv.width, pv.height);
      ctx.save();
      ctx.fillStyle = getComputedStyle(document.documentElement).getPropertyValue('--text') || '#ccc';
      const fam = d.font.replace(/\.(ttf|ttc|otf|shx)$/i, '');
      ctx.font = `${d.italic ? 'italic ' : ''}${d.bold ? 'bold ' : ''}30px '${ttf ? fam : 'Segoe UI'}', Arial, sans-serif`;
      ctx.translate(10, 48);
      ctx.transform(d.widthFactor * (d.backwards ? -1 : 1), 0, -Math.tan((d.oblique * Math.PI) / 180), d.upsideDown ? -1 : 1, d.backwards ? 280 : 0, 0);
      ctx.fillText('AaBbCc 123', 0, 0);
      ctx.restore();
    };
    setTimeout(preview);
    const list = h('div.ds-list', ...names.map((n) => h('div.ds-item' + (n.toUpperCase() === selected.toUpperCase() ? '.sel' : ''), { 'data-style': n, onclick: () => { selected = n; draft = null; ui.fill(); } }, n)));
    return h('div.ds-manager-main',
      h('div.ds-col', h('div.ds-sub', 'Styles:'), list, h('div.ds-hint', `Current: ${currentTextStyle(app.doc)}`)),
      h('div.ds-col.grow',
        section('Font', fonts, field('Font name', font),
          ttf ? h('div.op-row', check('Bold', () => d.bold, (v) => { d.bold = v; preview(); }), check('Italic', () => d.italic, (v) => { d.italic = v; preview(); })) : null,
          num('Height (0 = ask)', 'height', 0)),
        section('Effects', num('Width factor', 'widthFactor', 0.01), num('Oblique angle', 'oblique', -85),
          h('div.op-row', check('Backwards', () => d.backwards, (v) => { d.backwards = v; preview(); }), check('Upside down', () => d.upsideDown, (v) => { d.upsideDown = v; preview(); }))),
        pv,
        h('div.btn-row',
          btn('Set Current', () => { apply(); app.editor.styleTx('Current text style', (tx) => setCurrentTextStyle(app.doc, selected, tx)); app.emit(app.onDocument); ui.fill(); }, { 'data-act': 'current' }),
          btn('New…', async () => {
            let n = 1;
            while (app.doc.tableEntry('STYLE', `style${n}`)) n++;
            const name = ((await askText('New Text Style', 'Style name', `style${n}`)) ?? '').trim();
            if (!name) return;
            err(app, () => {
              if (app.doc.tableEntry('STYLE', name)) throw new Error(`A text style named "${name}" already exists.`);
              app.editor.styleTx('New text style', (tx) => writeTextStyle(app.doc, { ...d, name }, tx));
              selected = name;
              draft = null;
            });
            ui.fill();
          }, { 'data-act': 'new' }),
          btn('Rename…', async () => {
            const to = ((await askText('Rename Text Style', 'New name', selected)) ?? '').trim();
            if (!to || to === selected) return;
            err(app, () => { app.editor.styleTx('Rename text style', (tx) => renameTextStyle(app.doc, selected, to, tx)); selected = to; draft = null; });
            ui.fill();
          }, { 'data-act': 'rename' }),
          btn('Delete', () => { err(app, () => { app.editor.styleTx('Delete text style', (tx) => deleteTextStyle(app.doc, selected, tx)); draft = null; }); ui.fill(); }, { 'data-act': 'delete' }),
          btn('Apply', apply, { 'data-act': 'apply' }))));
  };
  const ui = live(app, 'Text Style', render, '.ts-modal');
  return ui;
}
