import type { App } from './app';
import type { DxfRecord } from '../dxf/record';
import type { CommandLine } from './commands';
import { h } from './dom';
import { colorLabel, pickAci } from './panels';
import { aciSwatchCss } from '../model/aci';
import { loadedLinetypes, STANDARD_LINETYPES } from '../model/linetypes';

/**
 * AutoCAD-style ribbon: tabs (Home, Annotate, View...) of labelled groups ("Draw", "Modify"...).
 * The chosen tab is remembered.
 */
export interface RibbonTab {
  id: string;
  label: string;
  groups: HTMLElement[];
}

const TAB_KEY = 'vectra.ribbonTab';

export function ribbonGroup(label: string, ...items: (HTMLElement | null)[]): HTMLElement {
  return h('div.rgroup', h('div.rgroup-body', ...items), h('div.rgroup-label', label));
}

/** A button that runs a command; `data-cmd` lets tests find it. */
export function cmdButton(cmd: CommandLine, name: string, label: string, title: string): HTMLElement {
  return h('button.tbtn.tool', { title, 'data-cmd': name, onclick: () => cmd.run(name) }, label);
}

/** The tab strip (for the top bar) and the ribbon body showing the active tab's groups. */
export function buildRibbon(tabs: RibbonTab[]): { strip: HTMLElement; body: HTMLElement } {
  let active = tabs[0].id;
  try {
    const saved = localStorage.getItem(TAB_KEY);
    if (saved && tabs.some((t) => t.id === saved)) active = saved;
  } catch { /* storage blocked: default */ }
  const body = h('div.ribbon');
  const buttons = tabs.map((t) => h('button.rtab', { 'data-tab': t.id, role: 'tab', onclick: () => show(t.id) }, t.label));
  const strip = h('nav.rtabs', { role: 'tablist', 'aria-label': 'Ribbon' }, ...buttons);
  const panes = tabs.map((t) => h('div.rpane', { 'data-tab': t.id, role: 'tabpanel' }, ...t.groups));
  body.append(...panes);
  function show(id: string) {
    active = id;
    try { localStorage.setItem(TAB_KEY, id); } catch { /* not remembered */ }
    buttons.forEach((b, i) => {
      b.classList.toggle('active', tabs[i].id === id);
      b.setAttribute('aria-selected', String(tabs[i].id === id));
    });
    panes.forEach((p, i) => (p.hidden = tabs[i].id !== id));
  }
  show(active);
  return { strip, body };
}

/**
 * Home > Properties: layer, colour, linetype and linetype scale, like AutoCAD's ribbon panel.
 * With objects selected it shows and changes theirs; otherwise it sets what new objects get.
 */
export function propertiesGroup(app: App): HTMLElement {
  const layerSel = h('select.inp.toolbar-select', { title: 'Layer of the selection, or the current layer for new objects' }) as HTMLSelectElement;
  const colorBtn = h('button.inp.color-btn.rprop', { title: 'Colour of the selection, or for new objects (COLOR)' }) as HTMLButtonElement;
  const ltSel = h('select.inp.toolbar-select', { title: 'Linetype of the selection, or for new objects (LINETYPE)' }) as HTMLSelectElement;
  const ltsIn = h('input.inp.rnum', { title: 'Global linetype scale (LTSCALE)', 'aria-label': 'Linetype scale', size: 5 }) as HTMLInputElement;

  const sel = () => [...app.selection];
  /** The selection's common value, null if it varies; undefined with nothing selected. */
  const common = <T>(f: (r: DxfRecord) => T): T | null | undefined => {
    const s = sel();
    if (!s.length) return undefined;
    const v = f(s[0]);
    return s.every((r) => f(r) === v) ? v : null;
  };

  const sync = () => {
    if (!app.doc) return;
    const s = sel();
    // layer
    const lay = common((r) => r.layer);
    layerSel.replaceChildren(
      ...(lay === null ? [h('option', { value: '' }, '*VARIES*')] : []),
      ...(app.doc.table('LAYER')?.entries ?? []).map((l) => h('option', { value: l.str(2) }, l.str(2))),
    );
    layerSel.value = lay === undefined ? app.currentLayer : lay ?? '';
    // colour
    const aci = s.length ? common((r) => (r.has(420) ? -1 : r.num(62, 256))) : app.currentColor;
    colorBtn.replaceChildren();
    if (aci === null) colorBtn.append('*VARIES*');
    else if (aci === -1) colorBtn.append('True colour');
    else {
      const css = aci === 0 || aci === 256 ? 'transparent' : aciSwatchCss(aci!);
      colorBtn.append(h('span.swatch', { style: `background:${css}` }), colorLabel(aci!));
    }
    // linetype
    const loaded = loadedLinetypes(app.doc);
    const lt = s.length ? common((r) => r.str(6, 'BYLAYER').toUpperCase()) : app.currentLinetype.toUpperCase();
    const unloaded = STANDARD_LINETYPES.filter((d) => !loaded.some((n) => n.toUpperCase() === d.name));
    ltSel.replaceChildren(
      ...(lt === null ? [h('option', { value: '' }, '*VARIES*')] : []),
      h('option', { value: 'BYLAYER' }, 'ByLayer'), h('option', { value: 'BYBLOCK' }, 'ByBlock'),
      ...loaded.map((n) => h('option', { value: n }, n)),
      ...(unloaded.length ? [h('optgroup', { label: 'Load' }, ...unloaded.map((d) => h('option', { value: d.name }, d.name)))] : []),
    );
    ltSel.value = lt === null ? '' : ['BYLAYER', 'BYBLOCK'].includes(lt!) ? lt! : loaded.find((n) => n.toUpperCase() === lt) ?? 'BYLAYER';
    if (document.activeElement !== ltsIn) ltsIn.value = String(+(app.doc.headerNum('$LTSCALE', 1) || 1).toPrecision(6));
  };

  layerSel.addEventListener('change', () => {
    const v = layerSel.value;
    layerSel.blur();
    if (!v) return;
    if (app.selection.size) app.editor.setGroup(sel(), 8, v, 'Change layer');
    else {
      app.currentLayer = v;
      app.emit(app.onDocument);
    }
  });
  colorBtn.addEventListener('click', () => pickAci(colorBtn, true, (v) => {
    if (app.selection.size) app.editor.setGroup(sel(), 62, v === 256 ? null : v, 'Change color');
    else app.setCurrentColor(v);
  }));
  ltSel.addEventListener('change', () => {
    const v = ltSel.value;
    ltSel.blur();
    if (!v) return;
    if (app.selection.size) {
      if (!app.editor.setLinetype(sel(), v)) app.log(`Linetype ${v} could not be loaded.`, 'warn');
      return;
    }
    const name = /^by(layer|block)$/i.test(v) ? v : app.editor.loadLinetype(v);
    if (!name) return app.log(`Linetype ${v} could not be loaded.`, 'warn');
    app.setCurrentLinetype(name);
  });
  ltsIn.addEventListener('keydown', (e) => {
    e.stopPropagation(); // typing here is not for the command line
    if (e.key === 'Enter') ltsIn.blur();
  });
  ltsIn.addEventListener('change', () => {
    const n = Number(ltsIn.value);
    if (n > 0) app.editor.setLtScale(n);
    else sync();
  });
  app.onDocument.push(sync);
  app.onSelection.push(sync);

  const g = ribbonGroup('Properties',
    h('label.rfield', h('span', 'Layer'), layerSel),
    h('label.rfield', h('span', 'Colour'), colorBtn),
    h('label.rfield', h('span', 'Linetype'), ltSel),
    h('label.rfield', h('span', 'LT scale'), ltsIn));
  g.classList.add('props');
  return g;
}

/** A number box for a setting (crosshair size, VIEWRES...). */
export function numberField(label: string, title: string, get: () => number, set: (v: number) => void, min: number, max: number): { el: HTMLElement; sync: () => void } {
  const inp = h('input.inp.rnum', { title, 'aria-label': label, size: 5, inputmode: 'numeric' }) as HTMLInputElement;
  const sync = () => { if (document.activeElement !== inp) inp.value = String(get()); };
  inp.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Enter') inp.blur();
  });
  inp.addEventListener('change', () => {
    const n = Number(inp.value);
    if (n >= min && n <= max) set(n);
    sync();
  });
  sync();
  return { el: h('label.rfield', h('span', label), inp), sync };
}
