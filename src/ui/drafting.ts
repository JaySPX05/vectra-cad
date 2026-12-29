import type { App } from './app';
import type { SnapKind } from './snap';
import { h } from './dom';
import { btn, modal } from './dimstyle-dialog';

/** Small form helpers shared by the drafting and manager dialogs. */
export const check = (label: string, get: () => boolean, set: (v: boolean) => void, attrs: Record<string, string> = {}) => {
  const cb = h('input', { type: 'checkbox', checked: get(), ...attrs }) as HTMLInputElement;
  cb.addEventListener('change', () => set(cb.checked));
  return h('label.op-check', cb, ' ', label);
};
export const numIn = (label: string, get: () => number, set: (v: number) => void, min = 0, attrs: Record<string, string> = {}) => {
  const n = h('input.inp.op-num', { value: String(get()), 'aria-label': label, ...attrs }) as HTMLInputElement;
  n.addEventListener('keydown', (e) => e.stopPropagation()); // typing here is not for the command line
  n.addEventListener('change', () => {
    const v = Number(n.value);
    if (Number.isFinite(v) && v >= min) set(v);
    n.value = String(get());
  });
  return h('label.op-row', h('span.op-label', label), n);
};
export const section = (title: string, ...rows: (HTMLElement | null)[]) => h('fieldset.op-group', h('legend', title), ...rows);
export function tabs(pages: Record<string, () => HTMLElement>, first: string): HTMLElement {
  const names = Object.keys(pages);
  const host = h('div.op-page');
  const bar = h('div.ds-tabs', { role: 'tablist' }, ...names.map((t) => h('button.ds-tab', { role: 'tab', type: 'button', 'data-tab': t, onclick: () => show(t) }, t)));
  function show(t: string) {
    bar.querySelectorAll('.ds-tab').forEach((b) => b.classList.toggle('active', (b as HTMLElement).dataset.tab === t));
    host.replaceChildren(pages[t]());
  }
  show(names.includes(first) ? first : names[0]);
  return h('div.modal-body.op', bar, host);
}

export const SNAP_NAMES: [SnapKind, string][] = [
  ['endpoint', 'Endpoint'], ['midpoint', 'Midpoint'], ['center', 'Center'], ['node', 'Node'], ['quadrant', 'Quadrant'],
  ['intersection', 'Intersection'], ['extension', 'Extension'], ['insertion', 'Insertion'], ['perpendicular', 'Perpendicular'],
  ['tangent', 'Tangent'], ['nearest', 'Nearest'], ['parallel', 'Parallel'],
];
const INCREMENTS = [90, 60, 45, 30, 22.5, 18, 15, 10, 5];

/**
 * Drafting Settings (DSETTINGS / DS / SE), laid out like ZWCAD's: Snap and Grid, Polar Tracking and
 * Object Snap. Changes apply at once and are remembered on this computer.
 */
export function openDrafting(app: App, tab = 'Snap and Grid') {
  const o = () => app.opts;
  const refresh = () => { app.emit(app.onView); app.redraw(); };
  const pages: Record<string, () => HTMLElement> = {
    'Snap and Grid': () => h('div',
      section('Snap',
        check('Snap On (F9)', () => app.gridSnapOn, (v) => { app.gridSnapOn = v; refresh(); }, { 'data-k': 'snap' }),
        numIn('Snap X spacing', () => o().snapX, (v) => app.setOption('snapX', v), 1e-9, { 'data-k': 'snapX' }),
        numIn('Snap Y spacing', () => o().snapY, (v) => app.setOption('snapY', v), 1e-9, { 'data-k': 'snapY' })),
      section('Grid',
        check('Grid On (F7)', () => app.gridOn, (v) => { app.gridOn = v; refresh(); }, { 'data-k': 'grid' }),
        numIn('Grid X spacing', () => o().gridX, (v) => app.setOption('gridX', v), 1e-9),
        numIn('Grid Y spacing', () => o().gridY, (v) => app.setOption('gridY', v), 1e-9),
        numIn('Major line every', () => o().gridMajor, (v) => app.setOption('gridMajor', Math.round(v)), 1),
        h('p.op-hint', 'The grid is shown in the plan view of the World UCS.'))),
    'Polar Tracking': () => {
      const inc = h('select.inp', { 'aria-label': 'Increment angle', 'data-k': 'polarInc' },
        ...[...new Set([...INCREMENTS, o().polarInc])].map((a) => h('option', { value: String(a) }, String(a)))) as HTMLSelectElement;
      inc.value = String(o().polarInc);
      inc.addEventListener('change', () => app.setOption('polarInc', Number(inc.value)));
      const list = h('div.ds-list.op-angles');
      const fill = () => list.replaceChildren(...o().polarExtra.map((a) => h('div.ds-item', { 'data-a': String(a), onclick: (e: Event) => { list.querySelectorAll('.sel').forEach((x) => x.classList.remove('sel')); (e.currentTarget as HTMLElement).classList.add('sel'); } }, `${a}`)));
      fill();
      const add = h('input.inp.op-num', { 'aria-label': 'New additional angle' }) as HTMLInputElement;
      add.addEventListener('keydown', (e) => e.stopPropagation());
      const doAdd = () => {
        const a = Number(add.value);
        if (!add.value.trim() || !Number.isFinite(a)) return;
        app.setOption('polarExtra', [...new Set([...o().polarExtra, ((a % 360) + 360) % 360])].sort((x, y) => x - y));
        add.value = '';
        fill();
      };
      return h('div',
        section('Polar tracking',
          check('Polar Tracking On (F10)', () => app.polarOn, (v) => app.setPolar(v), { 'data-k': 'polar' }),
          h('label.op-row', h('span.op-label', 'Increment angle'), inc),
          h('div.op-row', h('span.op-label', 'Additional angles'), list,
            h('div.ds-col', add, btn('New', doAdd), btn('Delete', () => {
              const sel = list.querySelector('.sel') as HTMLElement | null;
              if (!sel) return;
              app.setOption('polarExtra', o().polarExtra.filter((a) => String(a) !== sel.dataset.a));
              fill();
            })))),
        section('Polar angle measurement',
          h('label.op-check', h('input', { type: 'radio', name: 'polarref', checked: !o().polarRelative, onchange: () => app.setOption('polarRelative', false) }), ' Absolute'),
          h('label.op-check', h('input', { type: 'radio', name: 'polarref', checked: o().polarRelative, onchange: () => app.setOption('polarRelative', true) }), ' Relative to last segment')),
        h('p.op-hint', 'Polar tracking and Ortho mode cannot be on together.'));
    },
    'Object Snap': () => {
      const boxes = h('div.op-snaps', ...SNAP_NAMES.map(([k, l]) => check(l, () => o().snapModes.includes(k), (v) => {
        app.setOption('snapModes', v ? [...new Set([...o().snapModes, k])] : o().snapModes.filter((m) => m !== k));
      }, { 'data-snap': k })));
      const setAll = (on: boolean) => {
        app.setOption('snapModes', on ? SNAP_NAMES.map(([k]) => k) : []);
        boxes.querySelectorAll('input').forEach((i) => ((i as HTMLInputElement).checked = on));
      };
      return h('div',
        section('Object snap',
          check('Object Snap On (F3)', () => app.snapOn, (v) => { app.snapOn = v; refresh(); }, { 'data-k': 'osnap' }),
          boxes,
          h('div.btn-row', btn('Select All', () => setAll(true)), btn('Clear All', () => setAll(false)))),
        h('p.op-hint', 'Extension and Parallel: rest the cursor on an endpoint or a line to acquire it (+); rest on it again to let it go. Perpendicular and Tangent work from the last point.'));
    },
  };
  const m = modal('Drafting Settings', tabs(pages, tab), [btn('OK', () => m.close(), { 'data-ok': true, 'data-cancel': true })], '.op-modal');
  return m;
}
