import type { App } from './app';
import { h } from './dom';
import { btn, modal } from './dimstyle-dialog';
import { Renderer, type View } from '../render/canvas';
import { project } from '../geom/view';
import { desktop } from '../desktop';

/** Paper sizes in mm (portrait). */
export const PAPERS: Record<string, [number, number]> = {
  A4: [210, 297], A3: [297, 420], A2: [420, 594], A1: [594, 841], A0: [841, 1189],
  Letter: [215.9, 279.4], Legal: [215.9, 355.6], Tabloid: [279.4, 431.8],
};

export interface PageSetup {
  paper: string;
  landscape: boolean;
  /** What to print: the drawing's extents, what is on screen, or a picked window (camera space). */
  area: 'extents' | 'display' | 'window';
  window: [number, number, number, number] | null;
  /** 'fit', or drawing units per mm of paper (1:N). */
  scale: 'fit' | number;
  mono: boolean;
  lineweights: boolean;
  margin: number;
  dpi: number;
}

const KEY = 'vectra.pageSetup';
const DEFAULT: PageSetup = { paper: 'A3', landscape: true, area: 'extents', window: null, scale: 'fit', mono: true, lineweights: true, margin: 10, dpi: 300 };
let setup: PageSetup = (() => {
  try {
    return { ...DEFAULT, ...JSON.parse(localStorage.getItem(KEY) ?? '{}'), window: null };
  } catch {
    return { ...DEFAULT };
  }
})();
const save = () => {
  try { localStorage.setItem(KEY, JSON.stringify({ ...setup, window: null })); } catch { /* not remembered */ }
};

/** Page size in mm, oriented. */
export function pageMm(s: PageSetup = setup): [number, number] {
  const [w, hgt] = PAPERS[s.paper] ?? PAPERS.A4;
  return s.landscape ? [hgt, w] : [w, hgt];
}

/** Camera-space box of what is printed. */
function areaBox(app: App, s: PageSetup): [number, number, number, number] | null {
  if (s.area === 'window' && s.window) return s.window;
  if (s.area === 'display') {
    const v = app.view;
    return [v.cx - v.w / 2 / v.s, v.cy - v.h / 2 / v.s, v.cx + v.w / 2 / v.s, v.cy + v.h / 2 / v.s];
  }
  return app.scene.computeExtents();
}

/**
 * Render the page: white paper, the area fitted (or at 1:N) inside the margins and centred.
 * Large papers at high resolution are capped at about 60 megapixels.
 */
export function renderPage(app: App, s: PageSetup, dpi = s.dpi): HTMLCanvasElement {
  const [pw, ph] = pageMm(s);
  let pxPerMm = dpi / 25.4;
  const maxPx = 60e6;
  if (pw * ph * pxPerMm * pxPerMm > maxPx) pxPerMm = Math.sqrt(maxPx / (pw * ph));
  const W = Math.round(pw * pxPerMm), H = Math.round(ph * pxPerMm);
  const c = document.createElement('canvas');
  c.width = W;
  c.height = H;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, W, H);
  const box = areaBox(app, s);
  if (!box) return c;
  const m = s.margin * pxPerMm;
  const aw = W - 2 * m, ah = H - 2 * m;
  const bw = box[2] - box[0] || 1, bh = box[3] - box[1] || 1;
  const k = s.scale === 'fit' ? Math.min(aw / bw, ah / bh) : pxPerMm / s.scale;
  // draw into the printable area only
  const inner = document.createElement('canvas');
  inner.width = Math.max(1, Math.round(aw));
  inner.height = Math.max(1, Math.round(ah));
  const view: View = { cx: (box[0] + box[2]) / 2, cy: (box[1] + box[3]) / 2, s: k, w: inner.width, h: inner.height };
  new Renderer(inner).draw(app.scene, view, {
    dark: false, lineweights: s.lineweights, selection: new Set(), hover: null, visualStyle: app.visualStyle,
    pixelRatio: 1, mmToPx: pxPerMm, minLine: Math.max(1, 0.13 * pxPerMm), mono: s.mono,
  });
  ctx.drawImage(inner, Math.round(m), Math.round(m));
  return c;
}

/** Page Setup dialog (PAGESETUP) with a live preview. `then` runs after OK (Print / PDF buttons). */
export function openPageSetup(app: App, then?: 'print' | 'pdf') {
  const s: PageSetup = { ...setup };
  const sel = (label: string, opts: [string, string][], get: () => string, set: (v: string) => void) => {
    const e = h('select.inp', { 'aria-label': label }, ...opts.map(([v, l]) => h('option', { value: v }, l))) as HTMLSelectElement;
    e.value = get();
    e.addEventListener('change', () => { set(e.value); refresh(); });
    return h('label.op-row', h('span.op-label', label), e);
  };
  const chk = (label: string, get: () => boolean, set: (v: boolean) => void) => {
    const cb = h('input', { type: 'checkbox', checked: get() }) as HTMLInputElement;
    cb.addEventListener('change', () => { set(cb.checked); refresh(); });
    return h('label.op-check', cb, ' ', label);
  };
  const scaleIn = h('input.inp.op-num', { value: s.scale === 'fit' ? '1' : String(s.scale), 'aria-label': 'Drawing units per mm' }) as HTMLInputElement;
  scaleIn.addEventListener('keydown', (e) => e.stopPropagation());
  scaleIn.addEventListener('change', () => {
    const n = Number(scaleIn.value);
    if (n > 0 && s.scale !== 'fit') s.scale = n;
    refresh();
  });
  const fit = h('input', { type: 'checkbox', checked: s.scale === 'fit' }) as HTMLInputElement;
  fit.addEventListener('change', () => {
    s.scale = fit.checked ? 'fit' : Number(scaleIn.value) || 1;
    refresh();
  });
  const marginIn = h('input.inp.op-num', { value: String(s.margin), 'aria-label': 'Margin' }) as HTMLInputElement;
  marginIn.addEventListener('keydown', (e) => e.stopPropagation());
  marginIn.addEventListener('change', () => { s.margin = Math.max(0, Number(marginIn.value) || 0); refresh(); });
  const pickBtn = h('button.btn.small', {
    title: 'Pick the two corners of the area to print', onclick: async () => {
      m.close();
      try {
        // object snaps work here (endpoints etc.), as in ZWCAD's plot window pick
        const a = await app.getPoint('Specify first corner of print area');
        if (!Array.isArray(a)) return;
        const b = await app.getPoint('Specify opposite corner', { boxFrom: a });
        if (!Array.isArray(b)) return;
        const pa = project(app.scene.rot, app.ucs.toWcs(a)), pb = project(app.scene.rot, app.ucs.toWcs(b));
        setup = { ...s, area: 'window', window: [Math.min(pa[0], pb[0]), Math.min(pa[1], pb[1]), Math.max(pa[0], pb[0]), Math.max(pa[1], pb[1])] };
      } catch { /* cancelled */ }
      openPageSetup(app, then);
    },
  }, 'Window <');
  const preview = h('canvas.ps-preview') as HTMLCanvasElement;
  const info = h('div.ds-hint');
  function refresh() {
    scaleIn.disabled = s.scale === 'fit';
    const page = renderPage(app, s, 30);
    const max = 260;
    const r = Math.min(max / page.width, max / page.height);
    preview.width = Math.round(page.width * r);
    preview.height = Math.round(page.height * r);
    preview.getContext('2d')!.drawImage(page, 0, 0, preview.width, preview.height);
    const [pw, ph] = pageMm(s);
    const box = areaBox(app, s);
    const k = box && s.scale === 'fit' ? Math.max((box[2] - box[0]) / (pw - 2 * s.margin), (box[3] - box[1]) / (ph - 2 * s.margin)) : null;
    info.textContent = `${s.paper} ${s.landscape ? 'landscape' : 'portrait'}, ${pw} × ${ph} mm. ` + (k ? `Fitted: 1 mm = ${+k.toPrecision(4)} drawing units.` : `1 mm = ${s.scale} drawing units.`);
  }
  const body = h('div.modal-body.ps',
    h('div.ps-form',
      sel('Paper size', Object.keys(PAPERS).map((p) => [p, `${p} (${PAPERS[p][0]} × ${PAPERS[p][1]} mm)`] as [string, string]), () => s.paper, (v) => (s.paper = v)),
      sel('Orientation', [['landscape', 'Landscape'], ['portrait', 'Portrait']], () => (s.landscape ? 'landscape' : 'portrait'), (v) => (s.landscape = v === 'landscape')),
      h('div.op-row', sel('What to print', [['extents', 'Extents'], ['display', 'Display'], ...(s.window ? [['window', 'Window'] as [string, string]] : [])], () => s.area, (v) => (s.area = v as PageSetup['area'])), pickBtn),
      h('label.op-check', fit, ' Fit to paper'),
      h('label.op-row', h('span.op-label', 'Scale: 1 mm ='), scaleIn, h('span.op-hint', 'drawing units')),
      h('label.op-row', h('span.op-label', 'Margin (mm)'), marginIn),
      sel('Quality', [['150', '150 dpi'], ['300', '300 dpi'], ['600', '600 dpi']], () => String(s.dpi), (v) => (s.dpi = Number(v))),
      chk('Monochrome (all lines black)', () => s.mono, (v) => (s.mono = v)),
      chk('Print lineweights', () => s.lineweights, (v) => (s.lineweights = v)),
      info),
    h('div.ps-side', preview));
  const ok = (next?: 'print' | 'pdf') => {
    setup = s;
    save();
    m.close();
    if (next === 'print') void printDrawing(app, false);
    if (next === 'pdf') void exportPdf(app, false);
  };
  const m = modal('Page Setup', body, [
    btn('Print…', () => ok('print'), then === 'print' ? { 'data-ok': true } : {}),
    btn('Save as PDF…', () => ok('pdf'), then === 'pdf' ? { 'data-ok': true } : {}),
    btn('OK', () => ok(), then ? {} : { 'data-ok': true }),
    btn('Cancel', () => m.close(), { 'data-cancel': true }),
  ], '.ps-modal');
  refresh();
}

const pdfName = (app: App) => (app.filePath ?? app.fileName).replace(/\.(dxf|dwg)$/i, '') + '.pdf';

/** PLOT / PRINT: the page setup first, then the system print dialog. */
export async function printDrawing(app: App, ask = true): Promise<void> {
  if (ask) return openPageSetup(app, 'print');
  const [w, hgt] = pageMm();
  const url = renderPage(app, setup).toDataURL('image/png');
  if (desktop) {
    const ok = await desktop.printImage(url, w, hgt);
    app.log(ok ? 'Sent to the printer.' : 'Printing cancelled.');
    return;
  }
  browserPrint(url, w, hgt, `${app.fileName}`);
}

/** EXPORTPDF: the page setup first, then a PDF file (desktop) or the browser's "Save as PDF". */
export async function exportPdf(app: App, ask = true): Promise<void> {
  if (ask) return openPageSetup(app, 'pdf');
  const [w, hgt] = pageMm();
  const url = renderPage(app, setup).toDataURL('image/png');
  if (desktop) {
    const r = await desktop.savePdf(url, w, hgt, pdfName(app));
    app.log(r ? `Saved ${r}.` : 'PDF not saved.');
    return;
  }
  app.log('Choose "Save as PDF" as the printer to make a PDF file.');
  browserPrint(url, w, hgt, pdfName(app));
}

/** Browser: a print-only page holding the image at the paper size. */
function browserPrint(url: string, w: number, hgt: number, title: string) {
  const win = window.open('', '_blank');
  if (!win) return;
  win.document.write(`<!doctype html><title>${title.replace(/[<&]/g, '')}</title><style>@page{size:${w}mm ${hgt}mm;margin:0}html,body{margin:0}img{width:${w}mm;height:${hgt}mm;display:block}</style><img src="${url}">`);
  win.document.close();
  win.onload = () => { win.focus(); win.print(); };
}
