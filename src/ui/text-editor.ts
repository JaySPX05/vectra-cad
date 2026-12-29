import type { App } from './app';
import type { DxfRecord } from '../dxf/record';
import { h } from './dom';
import { worldToScreen } from '../render/canvas';
import { listTextStyles } from '../model/textstyles';
import { dimStyleFor } from '../dims/style';

const isDimension = (r: DxfRecord) => r.type === 'DIMENSION';
/** Objects the text editor box edits (double-click, TEXTEDIT). */
export const isEditableText = (r: DxfRecord) => ['TEXT', 'MTEXT', 'ATTDEF', 'DIMENSION'].includes(r.type);

/** MTEXT contents for editing: the 3 + 1 groups joined, paragraph breaks as new lines. */
export const mtextForEdit = (r: DxfRecord) => [...r.all(3), r.str(1)].join('').replace(/\\P/g, '\n');
export const mtextFromEdit = (s: string) => s.replace(/\r?\n/g, '\\P');

let open: { close: (ok: boolean) => void } | null = null;

/**
 * The text editor box, shown over the object like ZWCAD's in-place editor: text style, height and
 * the text (several lines for MTEXT), with °, ± and ⌀ buttons. For a dimension "<>" stands for the
 * measured value: keep it, add text around it, or replace it. Resolves true when something changed.
 */
export function openTextEditor(app: App, rec: DxfRecord): Promise<boolean> {
  open?.close(false);
  return new Promise((resolve) => {
    const dim = isDimension(rec);
    const mtext = rec.type === 'MTEXT';
    const styles = listTextStyles(app.doc);
    const style = dim ? dimStyleFor(app.doc, rec).textStyle : rec.str(7, 'Standard');
    const initText = dim ? rec.str(1) || '<>' : mtext ? mtextForEdit(rec) : rec.str(1);
    const area = (mtext
      ? h('textarea.inp.te-text', { rows: 4, 'aria-label': 'Text' })
      : h('input.inp.te-text', { 'aria-label': dim ? 'Dimension text' : 'Text' })) as HTMLInputElement | HTMLTextAreaElement;
    area.value = initText;
    const styleSel = h('select.inp', { 'aria-label': 'Text style', disabled: dim, title: dim ? 'Set by the dimension style' : 'Text style' },
      ...(styles.some((s) => s.toUpperCase() === style.toUpperCase()) ? styles : [style, ...styles]).map((s) => h('option', { value: s }, s))) as HTMLSelectElement;
    styleSel.value = styles.find((s) => s.toUpperCase() === style.toUpperCase()) ?? style;
    const height = h('input.inp.op-num', { value: dim ? '' : String(+rec.num(40, 0).toPrecision(8)), 'aria-label': 'Text height', disabled: dim }) as HTMLInputElement;
    const insert = (code: string) => {
      const a = area.selectionStart ?? area.value.length, b = area.selectionEnd ?? a;
      area.value = area.value.slice(0, a) + code + area.value.slice(b);
      area.focus();
      area.setSelectionRange(a + code.length, a + code.length);
    };
    // MTEXT takes the Unicode escapes AutoCAD writes; TEXT and dimensions take %% codes
    const sym = (label: string, title: string, pct: string, uni: string) => h('button.btn.small', { type: 'button', title, onclick: () => insert(mtext ? uni : pct) }, label);
    const measured = dim ? `Measured value: ${+rec.num(42, 0).toFixed(6)}` : '';
    const box = h('div.te-box', { role: 'dialog', 'aria-label': 'Text editor' },
      h('div.te-bar', styleSel, h('label.te-h', 'Height', height),
        sym('°', 'Degrees (%%d)', '%%d', '\\U+00B0'), sym('±', 'Plus / minus (%%p)', '%%p', '\\U+00B1'), sym('⌀', 'Diameter (%%c)', '%%c', '\\U+2205'),
        dim ? h('button.btn.small', { type: 'button', title: 'Measured value', onclick: () => insert('<>') }, '<>') : null),
      area,
      dim ? h('div.ds-hint', `${measured}  ·  <> is the measured value`) : null,
      h('div.te-buttons', h('button.btn', { type: 'button', 'data-ok': true, onclick: () => close(true) }, 'OK'), h('button.btn', { type: 'button', onclick: () => close(false) }, 'Cancel')));
    // over the object, kept on screen
    const cv = app.canvas.getBoundingClientRect();
    const bb = app.scene.geomOf(rec)?.bbox;
    const [sx, sy] = bb ? worldToScreen(app.view, bb[0], bb[1]) : [cv.width / 2, cv.height / 2];
    document.body.append(box);
    const w = box.offsetWidth, hh = box.offsetHeight;
    box.style.left = `${Math.max(8, Math.min(window.innerWidth - w - 8, cv.left + sx))}px`;
    box.style.top = `${Math.max(8, Math.min(window.innerHeight - hh - 8, cv.top + sy + 8))}px`;
    box.addEventListener('keydown', (e) => {
      e.stopPropagation(); // not for the command line
      if (e.key === 'Escape') { e.preventDefault(); close(false); }
      if (e.key === 'Enter' && (e.ctrlKey || !mtext)) { e.preventDefault(); close(true); }
    });
    box.addEventListener('mousedown', (e) => e.stopPropagation());
    setTimeout(() => { area.focus(); area.select(); });

    function close(ok: boolean) {
      if (!box.isConnected) return;
      box.remove();
      open = null;
      if (!ok) return resolve(false);
      const t = area.value;
      const hv = Number(height.value);
      if (dim) {
        if (t === initText) return resolve(false);
        app.editor.setDimensionText(rec, t.trim() === '<>' ? '' : t);
        return resolve(true);
      }
      const newStyle = styleSel.value;
      const changed = t !== initText || newStyle.toUpperCase() !== style.toUpperCase() || (hv > 0 && hv !== rec.num(40, 0));
      if (!changed) return resolve(false);
      app.editor.change('Edit text', (k) => {
        k.touch(rec);
        if (mtext) { rec.groups = rec.groups.filter((g) => g.code !== 3); rec.set(1, mtextFromEdit(t)); } else rec.set(1, t);
        rec.set(7, newStyle);
        if (hv > 0) rec.set(40, hv);
      });
      resolve(true);
    }
    open = { close };
  });
}
