import type { App } from './app';
import type { DxfRecord } from '../dxf/record';
import { h } from './dom';
import { btn, modal } from './dimstyle-dialog';
import { colorLabel } from './panels';

/** A property Quick Select can filter on: how to read it and whether it is a number. */
interface QProp { label: string; get: (r: DxfRecord) => string | number; numeric?: boolean; types?: string[] }

const PROPS: QProp[] = [
  { label: 'Color', get: (r) => colorLabel(r.num(62, 256)) },
  { label: 'Layer', get: (r) => r.layer },
  { label: 'Linetype', get: (r) => r.str(6, 'ByLayer') },
  { label: 'Lineweight', get: (r) => r.num(370, -1), numeric: true },
  { label: 'Linetype scale', get: (r) => r.num(48, 1), numeric: true },
  { label: 'Object type', get: (r) => r.type },
  { label: 'Block name', get: (r) => r.str(2), types: ['INSERT'] },
  { label: 'Contents', get: (r) => r.str(1), types: ['TEXT', 'MTEXT', 'ATTRIB', 'ATTDEF'] },
  { label: 'Radius', get: (r) => r.num(40, 0), numeric: true, types: ['CIRCLE', 'ARC'] },
  { label: 'Dimension style', get: (r) => r.str(3, 'Standard'), types: ['DIMENSION'] },
  { label: 'Measurement', get: (r) => r.num(42, 0), numeric: true, types: ['DIMENSION'] },
];

const OPS = [['=', '= Equals'], ['<>', '<> Not equal'], ['>', '> Greater than'], ['<', '< Less than'], ['*', '* Wildcard match'], ['all', 'Select all']] as const;

/** Wildcards like AutoCAD: * any text, ? one character, # one digit. */
const wild = (pat: string) => new RegExp('^' + pat.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.').replace(/#/g, '\\d') + '$', 'i');

export function openQuickSelect(app: App) {
  const pool = (applyTo: string) => (applyTo === 'sel' && app.selection.size ? [...app.selection] : app.scene.items.map((g) => g.rec));
  const applySel = h('select.inp', { 'aria-label': 'Apply to' },
    h('option', { value: 'all' }, 'Entire drawing'),
    ...(app.selection.size ? [h('option', { value: 'sel' }, `Current selection (${app.selection.size})`)] : [])) as HTMLSelectElement;
  const typeSel = h('select.inp', { 'aria-label': 'Object type' }) as HTMLSelectElement;
  const propSel = h('select.inp', { 'aria-label': 'Properties', size: 7 }) as HTMLSelectElement;
  const opSel = h('select.inp', { 'aria-label': 'Operator' }, ...OPS.map(([v, l]) => h('option', { value: v }, l))) as HTMLSelectElement;
  const valSel = h('select.inp', { 'aria-label': 'Value' }) as HTMLSelectElement;
  const valIn = h('input.inp', { 'aria-label': 'Value', placeholder: 'value', hidden: true }) as HTMLInputElement;
  const include = h('input', { type: 'radio', name: 'qs-how', checked: true }) as HTMLInputElement;
  const exclude = h('input', { type: 'radio', name: 'qs-how' }) as HTMLInputElement;
  const append = h('input', { type: 'checkbox' }) as HTMLInputElement;
  const status = h('div.ds-hint');

  const fillTypes = () => {
    const counts = new Map<string, number>();
    for (const r of pool(applySel.value)) counts.set(r.type, (counts.get(r.type) ?? 0) + 1);
    const cur = typeSel.value;
    typeSel.replaceChildren(h('option', { value: '' }, 'Multiple (all types)'), ...[...counts].sort().map(([t, n]) => h('option', { value: t }, `${t} (${n})`)));
    typeSel.value = counts.has(cur) ? cur : '';
    fillProps();
  };
  const fillProps = () => {
    const t = typeSel.value;
    const cur = propSel.value;
    const list = PROPS.filter((p) => !p.types || (t && p.types.includes(t)));
    propSel.replaceChildren(...list.map((p) => h('option', { value: p.label }, p.label)));
    propSel.value = list.some((p) => p.label === cur) ? cur : list[0].label;
    fillValues();
  };
  const prop = () => PROPS.find((p) => p.label === propSel.value)!;
  const candidates = () => pool(applySel.value).filter((r) => !typeSel.value || r.type === typeSel.value);
  const fillValues = () => {
    const p = prop();
    const vals = [...new Set(candidates().map((r) => String(p.get(r))))].sort((a, b) => (p.numeric ? Number(a) - Number(b) : a.localeCompare(b)));
    valSel.replaceChildren(...vals.map((v) => h('option', { value: v }, v)));
    // numbers and wildcards are typed; other values are picked from what the drawing has
    const typed = p.numeric && (opSel.value === '>' || opSel.value === '<') || opSel.value === '*';
    valSel.hidden = typed || opSel.value === 'all';
    valIn.hidden = !typed;
    status.textContent = `${candidates().length} object(s) of this type.`;
  };
  applySel.addEventListener('change', fillTypes);
  typeSel.addEventListener('change', fillProps);
  propSel.addEventListener('change', fillValues);
  opSel.addEventListener('change', fillValues);
  valIn.addEventListener('keydown', (e) => e.stopPropagation());

  const run = () => {
    const p = prop();
    const op = opSel.value;
    const v = valIn.hidden ? valSel.value : valIn.value.trim();
    const test = (r: DxfRecord) => {
      if (op === 'all') return true;
      const x = p.get(r);
      if (op === '*') return wild(v || '*').test(String(x));
      if (op === '>' || op === '<') return p.numeric && Number.isFinite(Number(v)) ? (op === '>' ? Number(x) > Number(v) : Number(x) < Number(v)) : false;
      const eq = p.numeric ? Math.abs(Number(x) - Number(v)) < 1e-9 : String(x).toUpperCase() === v.toUpperCase();
      return op === '=' ? eq : !eq;
    };
    const cands = candidates();
    const hit = cands.filter(test);
    const result = include.checked ? hit : pool(applySel.value).filter((r) => !hit.includes(r));
    app.select(result, append.checked ? 'add' : 'replace');
    app.log(`${result.length} item(s) selected.`);
    m.close();
  };

  const row = (label: string, el: HTMLElement) => h('label.qs-row', h('span', label), el);
  const body = h('div.modal-body.qs',
    row('Apply to:', applySel), row('Object type:', typeSel), row('Properties:', propSel), row('Operator:', opSel),
    row('Value:', h('span.qs-val', valSel, valIn)),
    h('div.qs-how', h('label', include, ' Include in new selection set'), h('label', exclude, ' Exclude from new selection set')),
    h('label', append, ' Append to current selection set'), status);
  const m = modal('Quick Select', body, [btn('OK', run, { 'data-ok': true }), btn('Cancel', () => m.close(), { 'data-cancel': true })], '.qs-modal');
  fillTypes();
}
