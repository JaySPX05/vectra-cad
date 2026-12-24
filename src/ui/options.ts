import { DEFAULT_OPTIONS, type App } from './app';
import type { SnapKind } from './snap';
import { h } from './dom';
import { btn, modal } from './dimstyle-dialog';
import { ACAD_VERSIONS } from '../model/database';
import { SAVE_VERSIONS, convertVersion } from '../model/version';
import { getViewRes } from '../geom/tessellate';
import { romansForced, setForceRomans } from '../render/text';

/**
 * Options (OPTIONS / OP), laid out like ZWCAD's: Display, Open and Save (drawing version up / down),
 * Drafting (object snaps), Selection (pickbox, grips) and User Preferences. Changes apply at once and
 * are remembered on this computer.
 */
export function openOptions(app: App, tab = 'Display') {
  const o = () => app.opts;
  const field = (label: string, el: HTMLElement, hint?: string) => h('label.op-row', h('span.op-label', label), el, hint ? h('span.op-hint', hint) : null);
  const check = (label: string, get: () => boolean, set: (v: boolean) => void) => {
    const cb = h('input', { type: 'checkbox', checked: get() }) as HTMLInputElement;
    cb.addEventListener('change', () => set(cb.checked));
    return h('label.op-check', cb, ' ', label);
  };
  const range = (min: number, max: number, get: () => number, set: (v: number) => void) => {
    const r = h('input', { type: 'range', min, max, value: get() }) as HTMLInputElement;
    const n = h('input.inp.op-num', { value: get(), 'aria-label': 'value' }) as HTMLInputElement;
    const apply = (v: number) => {
      const c = Math.min(max, Math.max(min, Math.round(v)));
      r.value = n.value = String(c);
      set(c);
    };
    r.addEventListener('input', () => apply(Number(r.value)));
    n.addEventListener('change', () => apply(Number(n.value) || get()));
    n.addEventListener('keydown', (e) => e.stopPropagation());
    return h('span.op-range', r, n);
  };
  const select = (opts: [string, string][], get: () => string, set: (v: string) => void, label: string) => {
    const s = h('select.inp', { 'aria-label': label }, ...opts.map(([v, l]) => h('option', { value: v }, l))) as HTMLSelectElement;
    s.value = get();
    s.addEventListener('change', () => set(s.value));
    return s;
  };
  const section = (title: string, ...rows: HTMLElement[]) => h('fieldset.op-group', h('legend', title), ...rows);

  const verName = (v: string) => `${ACAD_VERSIONS[v] ?? v} DXF`;
  const SNAPS: [SnapKind, string][] = [['endpoint', 'Endpoint'], ['midpoint', 'Midpoint'], ['center', 'Center'], ['quadrant', 'Quadrant'],
    ['intersection', 'Intersection'], ['insertion', 'Insertion'], ['node', 'Node'], ['nearest', 'Nearest']];
  const setSnap = (k: SnapKind, on: boolean) => app.setOption('snapModes', on ? [...new Set([...o().snapModes, k])] : o().snapModes.filter((m) => m !== k));

  // "this drawing" conversion, right now (undoable)
  const convertNow = h('div.op-convert');
  const fillConvert = () => {
    const cur = app.doc.version;
    const sel = select(SAVE_VERSIONS.map((v) => [v, verName(v)] as [string, string]), () => (SAVE_VERSIONS.includes(cur as never) ? cur : 'AC1032'), () => undefined, 'Convert this drawing to');
    const go = h('button.btn', {
      onclick: () => {
        const r = app.editor.history.run('Convert version', (tx) => convertVersion(app.doc, sel.value, tx));
        for (const w of r.warnings) app.log(w, 'warn');
        if (r.ok) app.log(`Drawing is now ${verName(sel.value)}. Save to write it.`);
        app.dirtyFile = true;
        app.emit(app.onDocument);
        fillConvert();
      },
    }, 'Convert');
    convertNow.replaceChildren(h('span.op-label', `This drawing: ${verName(cur)}`), sel, go,
      ...(cur < 'AC1015' ? [h('span.op-hint', 'R12–R14 drawings keep their version.')] : []));
  };
  fillConvert();

  const pages: Record<string, () => HTMLElement> = {
    Display: () => h('div',
      section('Window elements',
        field('Background', select([['dark', 'Dark'], ['light', 'Light']], () => (app.dark ? 'dark' : 'light'), (v) => {
          app.dark = v === 'dark';
          document.documentElement.dataset.theme = v;
          app.emit(app.onView);
          app.redraw();
        }, 'Background')),
        field('Crosshair size (%)', range(1, 100, () => app.cursorSize, (v) => app.setCursorSize(v)), 'CURSORSIZE'),
        check('Show the UCS icon', () => app.ucsIconOn, (v) => { app.ucsIconOn = v; app.redraw(); }),
        check('UCS icon at the origin', () => app.ucsIconAtOrigin, (v) => { app.ucsIconAtOrigin = v; app.redraw(); }),
      ),
      section('Display resolution',
        field('Arc and circle smoothness', range(1, 20000, () => getViewRes(), (v) => app.setViewRes(v)), 'VIEWRES, default 1000'),
        check('Show lineweights', () => app.lineweights, (v) => { app.lineweights = v; app.emit(app.onView); app.redraw(); }),
        check('Draw all text in Roman Simplex (romans.shx)', () => romansForced(), (v) => {
          setForceRomans(v);
          try { localStorage.setItem('vectra.romans', v ? '1' : '0'); } catch { /* not remembered */ }
          app.scene.rebuildAll();
          app.redraw();
        }),
      )),
    'Open and Save': () => h('div',
      section('File save',
        field('Save as', select([['', "Each drawing's own version"], ...SAVE_VERSIONS.map((v) => [v, verName(v)] as [string, string])], () => o().saveVersion, (v) => app.setOption('saveVersion', v), 'Save as'),
          'Saving converts the drawing up or down to this version'),
        convertNow,
      ),
      section('New drawings',
        field('Units', select([['mm', 'Millimetres (metric)'], ['in', 'Inches (imperial)']], () => o().newUnits, (v) => app.setOption('newUnits', v as 'mm' | 'in'), 'Units')),
      ),
      h('p.op-hint', 'Open and Save As start in the folder used last (desktop app).')),
    Drafting: () => h('div',
      section('Object snap',
        check('Object snap on (F3)', () => app.snapOn, (v) => { app.snapOn = v; app.emit(app.onView); }),
        h('div.op-snaps', ...SNAPS.map(([k, l]) => check(l, () => o().snapModes.includes(k), (v) => setSnap(k, v)))),
        field('Aperture size (pixels)', range(2, 30, () => o().aperture, (v) => app.setOption('aperture', v))),
      ),
      section('Drawing aids', check('Ortho mode (F8)', () => app.orthoOn, (v) => { app.orthoOn = v; app.emit(app.onView); }))),
    Selection: () => h('div',
      section('Pickbox', field('Pickbox size (pixels)', range(1, 20, () => o().pickbox, (v) => app.setOption('pickbox', v)))),
      section('Grips',
        field('Grip size (pixels)', range(2, 12, () => o().gripSize, (v) => app.setOption('gripSize', v))),
        field('Show grips for up to', range(1, 500, () => o().gripLimit, (v) => app.setOption('gripLimit', v)), 'selected objects'),
      ),
      section('Preview', check('Highlight objects under the cursor', () => o().hover, (v) => app.setOption('hover', v)))),
    'User Preferences': () => h('div',
      section('Windows standard behaviour', check('Right-click acts as Enter (finish / repeat the command)', () => o().rightClickEnter, (v) => app.setOption('rightClickEnter', v))),
      section('Dimensions', check('New dimensions: label aligned with and centred in the dimension line', () => app.dimLabelCentred, (v) => app.setDimLabelCentred(v))),
      h('div.btn-row', h('button.btn', {
        onclick: () => {
          for (const k of Object.keys(DEFAULT_OPTIONS) as (keyof typeof DEFAULT_OPTIONS)[]) app.setOption(k, DEFAULT_OPTIONS[k] as never);
          show(current);
        },
      }, 'Reset all to defaults'))),
  };

  const names = Object.keys(pages);
  let current = names.includes(tab) ? tab : names[0];
  const tabBar = h('div.ds-tabs', { role: 'tablist' }, ...names.map((t) => h('button.ds-tab', { role: 'tab', type: 'button', 'data-tab': t, onclick: () => show(t) }, t)));
  const host = h('div.op-page');
  function show(t: string) {
    current = t;
    tabBar.querySelectorAll('.ds-tab').forEach((b) => b.classList.toggle('active', (b as HTMLElement).dataset.tab === t));
    if (t === 'Open and Save') fillConvert();
    host.replaceChildren(pages[t]());
  }
  show(current);
  const m = modal('Options', h('div.modal-body.op', tabBar, host), [btn('OK', () => m.close(), { 'data-ok': true, 'data-cancel': true })], '.op-modal');
}
