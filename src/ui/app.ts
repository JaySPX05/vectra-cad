import type { VarValue } from '../dims/style';
import type { DxfRecord, Vec3 } from '../dxf/record';
import { parseDxf } from '../dxf/parser';
import { expandGroups } from '../model/groups';
import { writeDxf } from '../dxf/writer';
import { DxfDocument, ACAD_VERSIONS } from '../model/database';
import { Scene } from '../render/scene';
import { Renderer, fitView, screenToWorld, worldToScreen, type View, type RenderOptions, type VisualStyle } from '../render/canvas';
import { type Prim, type Prim3, projectPrim } from '../render/prims';
import { TOP, isTopView, orbitDir, project, rayToPlane, unproject, viewFromVport, viewRotation } from '../geom/view';
import { Ucs, readUcs, writeUcs } from '../model/ucs';
import { convertToRomans } from '../model/fonts';
import { Tx } from '../edit/history';
import type { DynText } from '../dims/dynamic';
import { romansForced } from '../render/text';
import { Editor } from '../edit/editor';
import { gripsFor, applyGrip, type Grip } from '../edit/grips';
import { similarity, transformEntity } from '../edit/transform';
import { desktop } from '../desktop';
import { endDirection, findSnap, type SnapKind, type SnapPoint, type Track } from './snap';
import { gridRound, polarTrack, type PolarHit } from '../geom/tracking';
import { convertVersion } from '../model/version';
import { ACAD_VERSIONS as VERSION_NAMES } from '../model/database';
import { EMPTY_DXF } from '../model/template';
export { EMPTY_DXF };
import { getViewRes, setViewRes } from '../geom/tessellate';

// VIEWRES is a preference of this computer, like AutoCAD's
setViewRes(prefNum('vectra.viewres', 1000, 1, 20000));
import { h } from './dom';

export type P2 = [number, number];

export class CancelError extends Error {}

interface PromptBase {
  message: string;
  keywords?: string[];
}
export interface PointPrompt extends PromptBase {
  kind: 'point';
  base?: P2;
  /** World-space preview geometry for a candidate point. */
  preview?: (p: P2) => Prim3[];
  allowEmpty?: boolean;
  /** Typed plain numbers resolve as strings (angles, factors) instead of direct distances. */
  rawNumber?: boolean;
  /** Second corner of a selection window: draw the window from this (UCS) corner; `crossing` forces the crossing style. */
  boxFrom?: P2;
  crossing?: boolean;
  /** Selection corners: no object snap. */
  noSnap?: boolean;
  resolve: (v: P2 | string | null) => void;
  reject: (e: Error) => void;
}
export interface TextPrompt extends PromptBase {
  kind: 'text';
  def?: string;
  resolve: (v: string | null) => void;
  reject: (e: Error) => void;
}
export interface SelectPrompt extends PromptBase {
  kind: 'select';
  resolve: (v: DxfRecord[]) => void;
  reject: (e: Error) => void;
}
/** Pick one entity (e.g. "Select arc or circle"); resolves with the entity and the UCS pick point. */
export interface EntityPrompt extends PromptBase {
  kind: 'entity';
  filter: (r: DxfRecord) => boolean;
  allowEmpty?: boolean;
  resolve: (v: { rec: DxfRecord; p: P2 } | string | null) => void;
  reject: (e: Error) => void;
}
export type Prompt = PointPrompt | TextPrompt | SelectPrompt | EntityPrompt;

const UNITS: Record<number, string> = { 0: 'unitless', 1: 'in', 2: 'ft', 3: 'mi', 4: 'mm', 5: 'cm', 6: 'm', 7: 'km', 14: 'dm' };

/** App fields that belong to one open drawing; each drawing tab keeps its own copy. */
const TAB_FIELDS = [
  'doc', 'scene', 'editor', 'view', 'fileName', 'filePath', 'dirtyFile', 'selection', 'inspected', 'currentLayer',
  'currentColor', 'currentLinetype', 'currentLineweight', 'ucs', 'ucsHistory', 'viewDirection', 'visualStyle', 'autoFit', 'lastPoint',
] as const;
type TabState = Record<(typeof TAB_FIELDS)[number], unknown>;

/** Settings from the Options dialog (remembered on this computer). */
export interface AppOptions {
  /** Object snap modes in use. */
  snapModes: SnapKind[];
  /** Snap aperture and pickbox, in screen pixels (half size). */
  aperture: number;
  pickbox: number;
  /** Grip half size in pixels; grips are shown for up to `gripLimit` selected objects. */
  gripSize: number;
  gripLimit: number;
  /** Highlight objects under the cursor. */
  hover: boolean;
  /** Right-click acts as Enter (ends or repeats a command). */
  rightClickEnter: boolean;
  /** Version to save drawings as ('' = keep each drawing's own). */
  saveVersion: string;
  /** Units of new drawings. */
  newUnits: 'mm' | 'in';
  /** Drafting Settings: snap and grid spacing, grid major line every N, polar increment / extra angles (deg). */
  snapX: number;
  snapY: number;
  gridX: number;
  gridY: number;
  gridMajor: number;
  polarInc: number;
  polarExtra: number[];
  /** Polar angles measured from the last segment instead of the X axis. */
  polarRelative: boolean;
}
export const DEFAULT_OPTIONS: AppOptions = {
  snapModes: ['endpoint', 'midpoint', 'center', 'quadrant', 'intersection', 'insertion', 'node'],
  aperture: 10, pickbox: 5, gripSize: 4, gripLimit: 60, hover: true, rightClickEnter: true, saveVersion: '', newUnits: 'mm',
  snapX: 10, snapY: 10, gridX: 10, gridY: 10, gridMajor: 5, polarInc: 90, polarExtra: [], polarRelative: false,
};
function loadOptions(): AppOptions {
  try {
    return { ...DEFAULT_OPTIONS, ...JSON.parse(localStorage.getItem('vectra.options') ?? '{}') };
  } catch {
    return { ...DEFAULT_OPTIONS };
  }
}

/** Answer to "save changes?" when a modified drawing is closed. */
export type CloseChoice = 'save' | 'discard' | 'cancel';

/** Read a number preference; falls back when storage is blocked or the value is bad. */
interface DimSettings {
  scale: number | 'auto';
  textHeight: number | 'auto' | { dynamic: DynText };
  overrides: Record<string, VarValue>;
}
const DIM_KEY = 'vectra.dimSettings';
function loadDimSettings(): DimSettings {
  const d: DimSettings = { scale: 'auto', textHeight: 'auto', overrides: {} };
  try {
    const s = JSON.parse(localStorage.getItem(DIM_KEY) ?? '{}');
    if (s.scale === 'auto' || s.scale > 0) d.scale = s.scale;
    if (s.textHeight === 'auto' || s.textHeight > 0 || (s.textHeight && typeof s.textHeight.dynamic === 'object')) d.textHeight = s.textHeight;
    if (s.overrides && typeof s.overrides === 'object') d.overrides = s.overrides;
  } catch { /* defaults */ }
  return d;
}
function saveDimSettings(d: DimSettings): void {
  try { localStorage.setItem(DIM_KEY, JSON.stringify(d)); } catch { /* not remembered */ }
}

function prefNum(key: string, def: number, min: number, max: number): number {
  try {
    const v = Number(localStorage.getItem(key));
    return localStorage.getItem(key) !== null && v >= min && v <= max ? v : def;
  } catch {
    return def;
  }
}

/**
 * Application controller: owns the document, scene, editor and view, and implements
 * the interactive viewport (pan/zoom, picking, selection, grips, snaps, prompts).
 */
export class App {
  doc!: DxfDocument;
  scene!: Scene;
  editor!: Editor;
  renderer: Renderer;
  view: View = { cx: 0, cy: 0, s: 1, w: 1, h: 1 };
  fileName = 'drawing.dxf';
  /** Full path of the opened file (desktop app only). */
  filePath: string | null = null;
  selection = new Set<DxfRecord>();
  hover: DxfRecord | null = null;
  dark = true;
  lineweights = true;
  snapOn = true;
  orthoOn = false;
  /** Polar tracking (F10), grid display (F7) and grid snap (F9). */
  polarOn = false;
  gridOn = false;
  gridSnapOn = false;
  /** Where polar tracking put the cursor (for the tracking line and tooltip). */
  polarHit: PolarHit | null = null;
  /** Acquired Extension / Parallel tracks (hover over an endpoint or a line). */
  tracks: Track[] = [];
  private trackTimer: ReturnType<typeof setTimeout> | null = null;
  private trackKey = '';
  /** The point answered before `lastPoint` (polar angles relative to the last segment). */
  private prevPoint: P2 | null = null;
  /** Double-click on an object with no command running (set by the page). */
  onDoubleClick: ((rec: DxfRecord) => void) | null = null;
  currentLayer = '0';
  /** Colour (ACI, 256 = ByLayer) and linetype ('BYLAYER' or a name) for new objects, like CECOLOR / CELTYPE. */
  currentColor = 256;
  currentLinetype = 'BYLAYER';
  /** Lineweight for new objects (1/100 mm; -1 ByLayer, -2 ByBlock, -3 Default), like CELWEIGHT. */
  currentLineweight = -1;
  /** New dimensions: label aligned with the dimension line and centred on it (DIMTIH/DIMTOH 0, DIMTIX 1). Remembered. */
  dimLabelCentred = prefNum('vectra.dimLabelCentred', 1, 0, 1) === 1;
  /** Options dialog settings. */
  opts: AppOptions = loadOptions();
  private snapModeSet = new Set<SnapKind>(this.opts.snapModes);
  /** CURSORSIZE: crosshair length in % of the drawing area (100 = full screen). Remembered. */
  cursorSize = prefNum('vectra.cursorSize', 5, 1, 100);
  /** Open drawings (document tabs). The active tab's state lives in this object's own fields. */
  private tabs: TabState[] = [];
  activeTab = 0;
  private drawingCount = 0;
  /** Ask whether to save a modified drawing that is being closed (set by the page). */
  confirmClose: (name: string) => Promise<CloseChoice> = async () => 'discard';
  prompt: Prompt | null = null;
  /** Cursor in world XY (on the plane Z = 0, or the hot grip's plane). */
  cursor: P2 = [0, 0];
  /** Cursor in camera space (= world XY in the top view). */
  cam: P2 = [0, 0];
  /** False when the view is edge-on to the drawing plane and a point can't be picked there. */
  cursorOk = true;
  /** Current view direction (target -> eye) and visual style. */
  viewDirection: Vec3 = TOP;
  visualStyle: VisualStyle = 'wireframe';
  /** Left-drag orbits instead of selecting. */
  orbitMode = false;
  /** PAN command: left-drag pans the view. */
  panMode = false;
  /** ZOOM real time: left-drag up / down zooms in / out. */
  zoomMode = false;
  private zoomDrag: { y: number; s: number } | null = null;
  /** Current user coordinate system (mirrors the drawing's $UCSORG/$UCSXDIR/$UCSYDIR). */
  ucs: Ucs = Ucs.WORLD;
  private ucsHistory: Ucs[] = [];
  /**
   * Dimension settings for new dimensions (and DIMUPDATE). They are kept for every drawing and
   * remembered on this computer, so values once set stay set.
   */
  private dims: DimSettings = loadDimSettings();
  /** DIMSCALE for new dimensions: a number, or 'auto' (sized from the drawing's extent). */
  get dimScale(): number | 'auto' { return this.dims.scale; }
  set dimScale(v: number | 'auto') { this.dims.scale = v; saveDimSettings(this.dims); }
  /** DIMTXT: label height for new dimensions in drawing units, or 'auto' (follow DIMSCALE sizing). */
  get dimTextHeight(): number | 'auto' | { dynamic: DynText } { return this.dims.textHeight; }
  set dimTextHeight(v: number | 'auto' | { dynamic: DynText }) { this.dims.textHeight = v; saveDimSettings(this.dims); }
  /** Dimension Style Manager "Override": variable values new dimensions get as DSTYLE overrides. */
  get dimOverrides(): Record<string, VarValue> { return this.dims.overrides; }
  set dimOverrides(v: Record<string, VarValue>) { this.dims.overrides = v; saveDimSettings(this.dims); }
  /** UCSICON: shown, and placed at the origin when it is on screen. */
  ucsIconOn = true;
  ucsIconAtOrigin = true;
  onView: Array<() => void> = [];
  /** AutoCAD's LASTPOINT: origin for @-relative input when a prompt has no base point. */
  lastPoint: P2 | null = null;
  snap: SnapPoint | null = null;
  dirtyFile = false;

  // listeners
  onDocument: Array<() => void> = [];
  onSelection: Array<() => void> = [];
  onPrompt: Array<() => void> = [];
  onInspect: Array<() => void> = [];
  /** A non-selected record shown in the inspector (table entry, object, block...). */
  inspected: DxfRecord | null = null;
  log: (msg: string, cls?: string) => void = () => {};
  /** Open a side panel (set by the page layout; PROPERTIES / LAYER commands). */
  showPanel: (which: 'properties' | 'layers') => void = () => {};

  private needsDraw = false;
  private box: { x0: number; y0: number; x1: number; y1: number; dragged: boolean } | null = null;
  private pan: { x: number; y: number; cx: number; cy: number } | null = null;
  private hotGrip: { rec: DxfRecord; grip: Grip; startX: number; startY: number; moved: boolean } | null = null;
  private screen: P2 = [0, 0];
  private spaceDown = false;
  /** Keep the drawing fitted to the window until the user zooms or pans (e.g. window still sizing). */
  autoFit = true;
  private orbit: { x: number; y: number; dir: Vec3 } | null = null;

  constructor(public canvas: HTMLCanvasElement) {
    this.renderer = new Renderer(canvas, true);
    this.renderer.onSettle = () => this.redraw();
    this.bindEvents();
    new ResizeObserver(() => this.resize()).observe(canvas.parentElement!);
    this.resize();
  }

  // ---- document lifecycle ------------------------------------------------------------
  /** Parse and show a drawing; `prepare` may adjust the parsed document first (e.g. DWG import fixes). */
  load(bytes: Uint8Array | string, name: string, prepare?: (doc: DxfDocument) => void): void {
    const t0 = performance.now();
    const doc = parseDxf(bytes);
    prepare?.(doc);
    const t1 = performance.now();
    // a new tab, unless the current one is an untouched new drawing (it is replaced, like AutoCAD)
    if (!this.isPristine) this.openTab();
    this.setDocument(doc, name);
    const t2 = performance.now();
    this.applyRomans();
    const ver = ACAD_VERSIONS[doc.version] ?? doc.version;
    this.log(`Opened ${name} — ${ver} (${doc.version}), ${this.scene.items.length} model-space entities. Parse ${(t1 - t0).toFixed(0)} ms, regen ${(t2 - t1).toFixed(0)} ms.`);
    const unsup = [...this.scene.env.unsupported];
    if (unsup.length) this.log(`Not drawn: ${unsup.map(([k, v]) => `${k} ×${v}`).join(', ')}`, 'warn');
  }

  /**
   * As load(), for big files: the display is built in slices so the window stays responsive,
   * with progress on the status line.
   */
  async loadAsync(bytes: Uint8Array, name: string, prepare?: (doc: DxfDocument) => void, progress?: (msg: string) => void): Promise<void> {
    const t0 = performance.now();
    const doc = parseDxf(bytes);
    prepare?.(doc);
    // Roman S mode: convert before the display is built (applyRomans afterwards would build it twice)
    const romans = romansForced() ? new Tx('Roman S fonts') : null;
    const rs = romans ? convertToRomans(doc, romans) : { styles: 0, mtext: 0 };
    romans?.commit();
    const t1 = performance.now();
    let shown = -1;
    const scene = await Scene.create(doc, (f) => {
      const pc = Math.floor(f * 10) * 10;
      if (pc !== shown) progress?.(`Opening ${name}: ${(shown = pc)}%`);
    });
    if (!this.isPristine) this.openTab();
    this.setDocument(doc, name, scene);
    const t2 = performance.now();
    if (romans && !romans.empty) {
      this.editor.history.adopt(romans);
      this.emit(this.onDocument);
      this.log(`Fonts: ${rs.styles} text style(s) set to romans.shx${rs.mtext ? `, font switches removed from ${rs.mtext} MTEXT` : ''} (Undo to revert).`);
    }
    const ver = ACAD_VERSIONS[doc.version] ?? doc.version;
    this.log(`Opened ${name} — ${ver} (${doc.version}), ${this.scene.items.length} model-space entities. Parse ${(t1 - t0).toFixed(0)} ms, regen ${(t2 - t1).toFixed(0)} ms.`);
    const unsup = [...this.scene.env.unsupported];
    if (unsup.length) this.log(`Not drawn: ${unsup.map(([k, v]) => `${k} ×${v}`).join(', ')}`, 'warn');
  }

  setDocument(doc: DxfDocument, name: string, scene?: Scene): void {
    this.doc = doc;
    this.fileName = name;
    this.filePath = null;
    this.scene = scene ?? new Scene(doc);
    this.editor = new Editor(doc, this.scene);
    this.editor.onChanged = () => {
      this.dirtyFile = true;
      this.ucs = readUcs(this.doc);
      for (const r of [...this.selection]) if (!this.scene.geomOf(r)) this.selection.delete(r);
      this.emit(this.onDocument);
      this.emit(this.onSelection);
      this.redraw();
    };
    this.selection.clear();
    this.inspected = null;
    this.hover = null;
    const clayer = doc.headerValue('$CLAYER');
    this.currentLayer = clayer && doc.layer(clayer) ? clayer : '0';
    this.dirtyFile = false;
    this.ucs = readUcs(doc);
    this.ucsHistory = [];
    // 3D drawings open in the view they were saved with (*Active VPORT)
    const saved = viewFromVport(doc);
    this.viewDirection = saved ? saved.dir : TOP;
    this.scene.setView(viewRotation(this.viewDirection, saved?.twist ?? 0));
    this.emit(this.onView);
    this.zoomExtents();
    this.emit(this.onDocument);
    this.emit(this.onSelection);
  }

  /**
   * Roman S mode: switch the drawing's text styles to romans.shx (one undoable step, saved with
   * the file). Display already draws every text in Roman Simplex while the mode is on.
   */
  applyRomans(): void {
    if (!romansForced() || !this.doc) return;
    const wasDirty = this.dirtyFile;
    const r = this.editor.history.run('Roman S fonts', (tx) => convertToRomans(this.doc, tx));
    // a display-equivalent change: saved with the next real edit, but opening a file alone
    // shouldn't mark it modified (no "Save changes?" for just viewing)
    this.dirtyFile = wasDirty;
    this.emit(this.onDocument);
    if (r.styles || r.mtext) {
      this.log(`Fonts: ${r.styles} text style(s) set to romans.shx${r.mtext ? `, font switches removed from ${r.mtext} MTEXT` : ''} (Undo to revert).`);
    }
  }

  /** A new drawing in its own tab (Drawing1.dxf, Drawing2.dxf, ...). */
  newDocument(): void {
    if (this.doc) this.openTab();
    // A minimal R2018 template, parsed like any other file.
    // inch drawings: $INSUNITS 1 and imperial defaults ($MEASUREMENT 0)
    const tpl = this.opts.newUnits === 'in' ? EMPTY_DXF.replace(['$INSUNITS', '70', '4'].join('\n'), ['$INSUNITS', '70', '1', '9', '$MEASUREMENT', '70', '0'].join('\n')) : EMPTY_DXF;
    this.load(tpl, `Drawing${++this.drawingCount}.dxf`);
  }

  // ---- document tabs ------------------------------------------------------------------------
  /** True for a new drawing nobody has drawn in yet (opening a file replaces it). */
  private get isPristine(): boolean {
    return !this.doc || (!this.filePath && !this.dirtyFile && this.doc.entities.length === 0 && /^Drawing\d+\.dxf$/.test(this.fileName));
  }

  private stash(): TabState {
    const s = {} as TabState;
    for (const k of TAB_FIELDS) s[k] = (this as unknown as TabState)[k];
    return s;
  }

  private restore(s: TabState): void {
    const { w, h } = this.view;
    for (const k of TAB_FIELDS) (this as unknown as TabState)[k] = s[k];
    this.view = { ...this.view, w, h }; // the window may have been resized meanwhile
  }

  /** Leave the active drawing as it is and make room for a new one at the end of the tab bar. */
  private openTab(): void {
    if (!this.doc) return;
    this.cancelPrompt();
    this.hotGrip = null;
    this.tabs[this.activeTab] = this.stash();
    this.activeTab = this.tabs.length;
    this.tabs.push({} as TabState);
    // fresh containers: the stashed tab keeps its own
    this.selection = new Set();
    this.ucsHistory = [];
    this.visualStyle = 'wireframe';
    this.currentColor = 256;
    this.currentLinetype = 'BYLAYER';
    this.currentLineweight = -1;
    this.lastPoint = null;
    this.unsetDoc(); // the next setDocument fills the new tab
  }

  private unsetDoc(): void {
    (this as unknown as { doc: DxfDocument | undefined }).doc = undefined;
  }

  /** Name and modified flag of every open drawing, in tab order. */
  get tabList(): { name: string; path: string | null; dirty: boolean }[] {
    if (!this.doc) return [];
    const n = Math.max(1, this.tabs.length);
    return Array.from({ length: n }, (_, i) => {
      const s = i === this.activeTab ? (this as unknown as TabState) : this.tabs[i];
      return { name: s.fileName as string, path: s.filePath as string | null, dirty: !!s.dirtyFile };
    });
  }

  get anyDirty(): boolean {
    return this.tabList.some((t) => t.dirty);
  }

  /** Make another open drawing the active one. */
  switchTab(i: number): void {
    if (i === this.activeTab || i < 0 || i >= this.tabs.length) return;
    this.cancelPrompt();
    this.hotGrip = null;
    this.box = null;
    this.tabs[this.activeTab] = this.stash();
    this.activeTab = i;
    this.restore(this.tabs[i]);
    this.hover = null;
    this.snap = null;
    this.emit(this.onView);
    this.emit(this.onDocument);
    this.emit(this.onSelection);
    this.redraw();
  }

  /** Close a drawing, asking to save it first if it was modified. Resolves false if cancelled. */
  async closeTab(i = this.activeTab): Promise<boolean> {
    if (i < 0 || i >= Math.max(1, this.tabs.length)) return false;
    const back = this.activeTab; // closing a background tab returns to the drawing you were on
    this.switchTab(i);
    if (this.dirtyFile) {
      const choice = await this.confirmClose(this.fileName);
      if (choice === 'cancel' || (choice === 'save' && !(await this.save()))) return false;
    }
    if (this.tabs.length <= 1) {
      // closing the last drawing leaves a new empty one, so there is always a drawing
      this.tabs = [];
      this.activeTab = 0;
      this.unsetDoc();
      this.newDocument();
      return true;
    }
    this.tabs.splice(i, 1);
    this.activeTab = back === i ? Math.min(i, this.tabs.length - 1) : back > i ? back - 1 : back;
    this.restore(this.tabs[this.activeTab]);
    this.hover = null;
    this.emit(this.onView);
    this.emit(this.onDocument);
    this.emit(this.onSelection);
    this.redraw();
    return true;
  }

  /** Save every modified drawing (closing the app). Resolves false if one was cancelled. */
  async saveAll(): Promise<boolean> {
    for (let i = 0; i < Math.max(1, this.tabs.length); i++) {
      const dirty = i === this.activeTab ? this.dirtyFile : !!this.tabs[i]?.dirtyFile;
      if (!dirty) continue;
      this.switchTab(i);
      if (!(await this.save())) return false;
    }
    return true;
  }

  /**
   * Save. Desktop: write back to the opened .dxf (Save As for new drawings and DWG sources);
   * browser: download a .dxf. Resolves false if the user cancelled.
   */
  async save(saveAs = false): Promise<boolean> {
    this.applySaveVersion();
    const dxfName = this.fileName.replace(/\.(dxf|dwg)$/i, '') + '.dxf';
    if (desktop) {
      const data = new TextEncoder().encode(writeDxf(this.doc));
      const canOverwrite = !saveAs && this.filePath && /\.dxf$/i.test(this.filePath);
      try {
        const res = canOverwrite
          ? await desktop.saveFile(this.filePath!, data)
          : await desktop.saveFileAs(this.filePath ? this.filePath.replace(/\.(dxf|dwg)$/i, '') + '.dxf' : dxfName, data);
        if (!res) return false;
        this.filePath = res.path;
        this.fileName = res.name;
        this.dirtyFile = false;
        this.log(`Saved ${res.path} (${(data.length / 1024).toFixed(0)} KB, ${this.doc.version}).`);
        this.emit(this.onDocument);
        return true;
      } catch (e) {
        this.log(`Could not save: ${(e as Error).message}`, 'warn');
        return false;
      }
    }
    this.download();
    return true;
  }

  /** Browser save: download the drawing as DXF. */
  private download(): void {
    const text = writeDxf(this.doc);
    const blob = new Blob([text], { type: 'application/dxf' });
    const a = h('a', { href: URL.createObjectURL(blob), download: this.fileName.replace(/\.(dxf|dwg)$/i, '') + '.dxf' }) as HTMLAnchorElement;
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    this.dirtyFile = false;
    this.log(`Saved ${a.download} (${(text.length / 1024).toFixed(0)} KB, ${this.doc.version}).`);
  }

  get unitsLabel(): string {
    return UNITS[this.doc?.headerNum('$INSUNITS', 0) ?? 0] ?? 'units';
  }

  // ---- view ---------------------------------------------------------------------------
  private resize() {
    const el = this.canvas.parentElement!;
    const dpr = window.devicePixelRatio || 1;
    const w = el.clientWidth, hgt = el.clientHeight;
    this.canvas.width = Math.max(1, Math.round(w * dpr));
    this.canvas.height = Math.max(1, Math.round(hgt * dpr));
    this.canvas.style.width = w + 'px';
    this.canvas.style.height = hgt + 'px';
    this.view = { ...this.view, w, h: hgt };
    if (this.autoFit && this.scene) this.view = fitView(this.view, this.scene.computeExtents());
    this.redraw();
  }

  /**
   * Change the view direction. With `fit`, zoom to extents (preset views); otherwise keep
   * the world point at the screen centre fixed (orbiting).
   */
  setViewDir(dir: Vec3, fit = false): void {
    const oldRot = this.scene.rot;
    const wb = this.scene.worldBounds();
    const c3: Vec3 = wb ? [(wb[0][0] + wb[1][0]) / 2, (wb[0][1] + wb[1][1]) / 2, (wb[0][2] + wb[1][2]) / 2] : [0, 0, 0];
    const depth = project(oldRot, c3)[2];
    const pivot = unproject(oldRot, [this.view.cx, this.view.cy, depth]);
    this.viewDirection = dir;
    this.scene.setView(viewRotation(dir));
    const q = project(this.scene.rot, pivot);
    this.view = { ...this.view, cx: q[0], cy: q[1] };
    if (fit) this.zoomExtents();
    else this.autoFit = false;
    this.emit(this.onView);
    this.redraw();
  }

  /** Change an Options setting (remembered). */
  setOption<K extends keyof AppOptions>(k: K, v: AppOptions[K]): void {
    this.opts = { ...this.opts, [k]: v };
    this.snapModeSet = new Set(this.opts.snapModes);
    try { localStorage.setItem('vectra.options', JSON.stringify(this.opts)); } catch { /* not remembered */ }
    this.redraw();
  }

  /** Options > Save as: bring the drawing to the chosen version before it is written (one undo step). */
  private applySaveVersion(): void {
    const v = this.opts.saveVersion;
    if (!v || !this.doc || this.doc.version === v || this.doc.version < 'AC1015') return;
    const from = this.doc.version;
    const r = this.editor.history.run('Save as version', (tx) => convertVersion(this.doc, v, tx));
    if (r.ok) this.log(`Drawing converted from ${VERSION_NAMES[from] ?? from} to ${VERSION_NAMES[v] ?? v} for saving.`);
    for (const w of r.warnings) this.log(w, 'warn');
  }

  /** VIEWRES (remembered): regenerates every drawing's curves. */
  setViewRes(v: number): void {
    setViewRes(v);
    try { localStorage.setItem('vectra.viewres', String(getViewRes())); } catch { /* not remembered */ }
    this.scene.rebuildAll();
    for (const t of this.tabs) if (t.scene && t.scene !== this.scene) (t.scene as Scene).rebuildAll();
    this.redraw();
  }

  /** CURSORSIZE (remembered). */
  setCursorSize(v: number): void {
    this.cursorSize = Math.min(100, Math.max(1, Math.round(v)));
    try { localStorage.setItem('vectra.cursorSize', String(this.cursorSize)); } catch { /* not remembered */ }
    this.emit(this.onView);
    this.redraw();
  }

  /** Colour (ACI; 256 ByLayer, 0 ByBlock) for new objects. */
  setCurrentColor(aci: number): void {
    this.currentColor = aci;
    this.emit(this.onDocument);
  }

  /** Lineweight for new objects (1/100 mm; -1 ByLayer, -2 ByBlock, -3 Default). */
  setCurrentLineweight(lw: number): void {
    this.currentLineweight = lw;
    this.emit(this.onDocument);
  }

  /** Turn polar tracking on or off; ortho goes off with it on, as in ZWCAD. */
  setPolar(on: boolean): void {
    this.polarOn = on;
    if (on) this.orthoOn = false;
    this.emit(this.onView);
    this.redraw();
  }
  setOrtho(on: boolean): void {
    this.orthoOn = on;
    if (on) this.polarOn = false;
    this.emit(this.onView);
    this.redraw();
  }

  /** Linetype for new objects ('BYLAYER', 'BYBLOCK' or a loaded name). */
  setCurrentLinetype(name: string): void {
    this.currentLinetype = name;
    this.emit(this.onDocument);
  }

  setDimLabelCentred(v: boolean): void {
    this.dimLabelCentred = v;
    try { localStorage.setItem('vectra.dimLabelCentred', v ? '1' : '0'); } catch { /* not remembered */ }
  }

  /** Make `u` the current UCS (undoable, saved in the drawing). */
  setUcs(u: Ucs, remember = true): void {
    if (remember && !u.equals(this.ucs)) this.ucsHistory.push(this.ucs);
    if (this.ucsHistory.length > 10) this.ucsHistory.shift();
    this.editor.history.run('UCS', (tx) => writeUcs(this.doc, u, tx));
    this.ucs = u;
    this.emit(this.onView);
    this.redraw();
  }

  /** UCS Previous. */
  previousUcs(): boolean {
    const u = this.ucsHistory.pop();
    if (!u) return false;
    this.setUcs(u, false);
    return true;
  }

  get isTop(): boolean {
    return isTopView(this.scene.rot);
  }

  /** Screen position of a world point. */
  toScreen(p: Vec3): P2 {
    const q = project(this.scene.rot, p);
    return worldToScreen(this.view, q[0], q[1]);
  }

  zoomExtents(): void {
    if (!this.scene) return;
    this.autoFit = true;
    this.view = fitView(this.view, this.scene.computeExtents());
    this.redraw();
  }

  /** Fit the view to the selected entities. */
  zoomSelection(): void {
    this.autoFit = false;
    const b: [number, number, number, number] = [Infinity, Infinity, -Infinity, -Infinity];
    for (const r of this.selection) {
      const g = this.scene.geomOf(r)?.bbox;
      if (!g) continue;
      b[0] = Math.min(b[0], g[0]); b[1] = Math.min(b[1], g[1]); b[2] = Math.max(b[2], g[2]); b[3] = Math.max(b[3], g[3]);
    }
    if (b[0] > b[2]) return;
    const pad = Math.max(b[2] - b[0], b[3] - b[1]) * 0.15 || 1;
    this.view = fitView(this.view, [b[0] - pad, b[1] - pad, b[2] + pad, b[3] + pad]);
    this.redraw();
  }

  zoomAt(px: number, py: number, factor: number): void {
    this.autoFit = false;
    const [wx, wy] = screenToWorld(this.view, px, py);
    const s = Math.min(1e12, Math.max(1e-12, this.view.s * factor));
    this.view = { ...this.view, s };
    const [nx, ny] = screenToWorld(this.view, px, py);
    this.view.cx += wx - nx;
    this.view.cy += wy - ny;
    this.redraw();
  }

  redraw(): void {
    if (this.needsDraw) return;
    this.needsDraw = true;
    requestAnimationFrame(() => {
      this.needsDraw = false;
      this.draw();
    });
  }

  get renderOptions(): RenderOptions {
    return { dark: this.dark, lineweights: this.lineweights, selection: this.selection, hover: this.hover, visualStyle: this.visualStyle };
  }

  private draw() {
    if (!this.scene) return;
    const o = this.renderOptions;
    this.renderer.draw(this.scene, this.view, o);
    const ctx = this.renderer.ctx;
    if (this.gridOn) this.drawGrid(ctx);
    // command / grip preview
    const pv = this.previewPrims();
    if (pv.length) this.renderer.drawPrims(pv, this.view, o, null);
    const hg = this.hotGrip?.grip;
    const base: Vec3 | undefined = hg ? [hg.x, hg.y, hg.z] : this.prompt?.kind === 'point' && this.prompt.base ? this.ucs.toWcs(this.prompt.base) : undefined;
    if (base && this.cursorOk) {
      const [ax, ay] = this.toScreen(base);
      const [bx, by] = this.toScreen(this.cursor3());
      ctx.save();
      ctx.strokeStyle = this.dark ? '#9aa4b0' : '#555';
      ctx.setLineDash([4, 4]);
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(ax, ay);
      ctx.lineTo(bx, by);
      ctx.stroke();
      ctx.restore();
    }
    this.drawGrips(ctx);
    const pb = this.prompt?.kind === 'point' && this.prompt.boxFrom ? this.prompt : null;
    const box = this.box ?? (pb && this.cursorOk ? (() => {
      const [x0, y0] = this.toScreen(this.ucs.toWcs(pb.boxFrom!));
      return { x0, y0, x1: this.screen[0], y1: this.screen[1], forced: pb.crossing };
    })() : null);
    if (box) {
      const { x0, y0, x1, y1 } = box;
      const crossing = x1 < x0 || !!(box as { forced?: boolean }).forced;
      ctx.save();
      ctx.fillStyle = crossing ? 'rgba(80,200,120,0.12)' : 'rgba(80,140,255,0.12)';
      ctx.strokeStyle = crossing ? '#5c8' : '#58f';
      ctx.setLineDash(crossing ? [5, 4] : []);
      ctx.fillRect(Math.min(x0, x1), Math.min(y0, y1), Math.abs(x1 - x0), Math.abs(y1 - y0));
      ctx.strokeRect(Math.min(x0, x1) + 0.5, Math.min(y0, y1) + 0.5, Math.abs(x1 - x0), Math.abs(y1 - y0));
      ctx.restore();
    }
    this.drawTracking(ctx, base);
    if (this.snap) this.drawSnapMarker(ctx, this.snap);
    this.drawCrosshair(ctx);
    this.renderer.drawTriad(this.scene.rot, this.view);
    if (this.ucsIconOn) this.drawUcsIcon(ctx);
  }

  /**
   * The UCS icon: X/Y arrows of the current UCS, drawn at its origin when visible (UCSICON ORigin),
   * otherwise in the lower-left corner. "W" marks the World UCS; a cross marks the origin.
   */
  private drawUcsIcon(ctx: CanvasRenderingContext2D) {
    const u = this.ucs;
    let [ox, oy] = this.toScreen(u.origin);
    const margin = 30;
    const atOrigin = this.ucsIconAtOrigin && ox > margin && ox < this.view.w - 70 && oy > 70 && oy < this.view.h - margin;
    if (!atOrigin) [ox, oy] = [100, this.view.h - 44];
    const len = 34;
    const dirScreen = (d: Vec3): P2 => {
      const q = project(this.scene.rot, d);
      return [q[0], -q[1]];
    };
    const color = this.dark ? '#e8edf3' : '#1d2530';
    ctx.save();
    ctx.setLineDash([]);
    ctx.strokeStyle = color;
    ctx.fillStyle = color;
    ctx.lineWidth = 1.5;
    ctx.font = 'bold 11px system-ui, sans-serif';
    for (const [d, label] of [[u.x, 'X'], [u.y, 'Y']] as [Vec3, string][]) {
      const [dx, dy] = dirScreen(d);
      const l = Math.hypot(dx, dy);
      if (l < 0.05) continue; // axis points at the viewer
      const ex = ox + dx * len, ey = oy + dy * len;
      ctx.beginPath();
      ctx.moveTo(ox, oy);
      ctx.lineTo(ex, ey);
      // arrow head
      const ux = dx / l, uy = dy / l;
      ctx.moveTo(ex, ey);
      ctx.lineTo(ex - ux * 7 - uy * 3.5, ey - uy * 7 + ux * 3.5);
      ctx.moveTo(ex, ey);
      ctx.lineTo(ex - ux * 7 + uy * 3.5, ey - uy * 7 - ux * 3.5);
      ctx.stroke();
      ctx.fillText(label, ex + ux * 6 - 4, ey + uy * 6 + 4);
    }
    if (u.isWorld) ctx.fillText('W', ox + 6, oy - 6);
    else if (u.name) ctx.fillText(u.name, ox + 6, oy + 16);
    if (atOrigin) {
      // origin marker
      ctx.beginPath();
      ctx.moveTo(ox - 4, oy - 4); ctx.lineTo(ox + 4, oy + 4);
      ctx.moveTo(ox + 4, oy - 4); ctx.lineTo(ox - 4, oy + 4);
      ctx.stroke();
    } else {
      ctx.strokeRect(ox - 3, oy - 3, 6, 6);
    }
    ctx.restore();
  }

  /**
   * GRID (F7): lines on the UCS XY plane, every gridMajor-th one stronger.
   * shortcut: drawn only in the plan view of the world UCS, upgrade for rotated UCS / 3D views.
   */
  private drawGrid(ctx: CanvasRenderingContext2D) {
    if (!this.ucs.isWorld || !isTopView(this.scene.rot)) return;
    const { gridX: gx, gridY: gy, gridMajor: m } = this.opts;
    if (!(gx > 0 && gy > 0)) return;
    const [x0, y1] = screenToWorld(this.view, 0, 0), [x1, y0] = screenToWorld(this.view, this.view.w, this.view.h);
    const minor = gx * this.view.s >= 6 && gy * this.view.s >= 6;
    const major = m > 1 && gx * m * this.view.s >= 6;
    if (!minor && !major) return;
    ctx.save();
    ctx.setLineDash([]);
    ctx.lineWidth = 1;
    const line = (step: number, alpha: number) => {
      ctx.strokeStyle = this.dark ? `rgba(160,180,200,${alpha})` : `rgba(60,70,90,${alpha})`;
      ctx.beginPath();
      for (let x = Math.ceil(x0 / step) * step; x <= x1; x += step) {
        const [sx] = this.toScreen([x, 0, 0]);
        ctx.moveTo(Math.round(sx) + 0.5, 0); ctx.lineTo(Math.round(sx) + 0.5, this.view.h);
      }
      const stepY = step * (gy / gx);
      for (let y = Math.ceil(y0 / stepY) * stepY; y <= y1; y += stepY) {
        const [, sy] = this.toScreen([0, y, 0]);
        ctx.moveTo(0, Math.round(sy) + 0.5); ctx.lineTo(this.view.w, Math.round(sy) + 0.5);
      }
      ctx.stroke();
    };
    if (minor) line(gx, 0.12);
    if (major) line(gx * m, 0.25);
    ctx.restore();
  }

  /** Polar tracking ray with its tooltip, and acquired Extension / Parallel tracks. */
  private drawTracking(ctx: CanvasRenderingContext2D, base: Vec3 | undefined) {
    const col = '#3fb950';
    ctx.save();
    ctx.strokeStyle = col;
    ctx.fillStyle = col;
    ctx.lineWidth = 1;
    ctx.font = '11px system-ui, sans-serif';
    const far = (a: P2, b: P2): P2 => {
      const dx = b[0] - a[0], dy = b[1] - a[1], l = Math.hypot(dx, dy) || 1, k = (this.view.w + this.view.h) * 2;
      return [a[0] + (dx / l) * k, a[1] + (dy / l) * k];
    };
    for (const t of this.tracks) {
      const [x, y] = this.toScreen(t.p);
      ctx.setLineDash([]);
      ctx.beginPath();
      ctx.moveTo(x - 4, y); ctx.lineTo(x + 4, y); ctx.moveTo(x, y - 4); ctx.lineTo(x, y + 4);
      ctx.stroke();
    }
    const s = this.snap;
    if (s && (s.kind === 'extension' || s.kind === 'parallel')) {
      const t = this.tracks.find((k) => k.kind === s.kind);
      const from = s.kind === 'parallel' ? base : this.tracks.filter((k) => k.kind === 'extension')
        .sort((a, b) => Math.hypot(a.p[0] - s.x, a.p[1] - s.y) - Math.hypot(b.p[0] - s.x, b.p[1] - s.y))[0]?.p;
      if (t && from) {
        const a = this.toScreen(from), b = this.toScreen([s.x, s.y, s.z]);
        ctx.setLineDash([3, 4]);
        ctx.beginPath();
        ctx.moveTo(a[0], a[1]);
        const e = far(a, b);
        ctx.lineTo(e[0], e[1]);
        ctx.stroke();
      }
    }
    const ph = this.polarHit;
    if (ph && base && !this.snap) {
      const a = this.toScreen(base), b = this.toScreen(this.ucs.toWcs(ph.p));
      ctx.setLineDash([3, 4]);
      ctx.beginPath();
      ctx.moveTo(a[0], a[1]);
      const e = far(a, b);
      ctx.lineTo(e[0], e[1]);
      ctx.stroke();
      const label = `Polar: ${+ph.dist.toFixed(4)} < ${+ph.angle.toFixed(2)}°`;
      const w = ctx.measureText(label).width + 10;
      ctx.setLineDash([]);
      ctx.fillStyle = this.dark ? 'rgba(20,24,30,0.9)' : 'rgba(255,255,255,0.95)';
      ctx.fillRect(b[0] + 14, b[1] + 14, w, 18);
      ctx.strokeRect(b[0] + 14.5, b[1] + 14.5, w, 18);
      ctx.fillStyle = col;
      ctx.fillText(label, b[0] + 19, b[1] + 27);
    }
    ctx.restore();
  }

  private drawCrosshair(ctx: CanvasRenderingContext2D) {
    const [x, y] = this.screen;
    ctx.save();
    ctx.strokeStyle = this.dark ? 'rgba(255,255,255,0.75)' : 'rgba(0,0,0,0.7)';
    ctx.lineWidth = 1;
    ctx.setLineDash([]);
    ctx.beginPath();
    // CURSORSIZE: total length as % of the drawing area, like AutoCAD (100 = across the whole view)
    const r = Math.max(6, (this.cursorSize / 100) * Math.max(this.view.w, this.view.h) / 2);
    ctx.moveTo(x - r, y + 0.5); ctx.lineTo(x + r, y + 0.5);
    ctx.moveTo(x + 0.5, y - r); ctx.lineTo(x + 0.5, y + r);
    const pb = this.opts.pickbox;
    if (!(this.prompt?.kind === 'point')) ctx.strokeRect(x - pb - 0.5, y - pb - 0.5, 2 * pb + 1, 2 * pb + 1);
    ctx.stroke();
    ctx.restore();
  }

  private drawSnapMarker(ctx: CanvasRenderingContext2D, s: SnapPoint) {
    const [x, y] = this.toScreen([s.x, s.y, s.z]);
    const r = 6;
    ctx.save();
    ctx.strokeStyle = '#ffb000';
    ctx.lineWidth = 2;
    ctx.setLineDash([]);
    ctx.beginPath();
    switch (s.kind) {
      case 'endpoint': ctx.rect(x - r, y - r, 2 * r, 2 * r); break;
      case 'midpoint': ctx.moveTo(x, y - r); ctx.lineTo(x + r, y + r); ctx.lineTo(x - r, y + r); ctx.closePath(); break;
      case 'center': ctx.arc(x, y, r, 0, Math.PI * 2); break;
      case 'quadrant': ctx.moveTo(x, y - r); ctx.lineTo(x + r, y); ctx.lineTo(x, y + r); ctx.lineTo(x - r, y); ctx.closePath(); break;
      case 'intersection': ctx.moveTo(x - r, y - r); ctx.lineTo(x + r, y + r); ctx.moveTo(x + r, y - r); ctx.lineTo(x - r, y + r); break;
      case 'insertion': ctx.rect(x - r, y - r, r, r); ctx.rect(x, y, r, r); break;
      case 'node': ctx.arc(x, y, r, 0, Math.PI * 2); ctx.moveTo(x - r, y - r); ctx.lineTo(x + r, y + r); break;
      default: ctx.rect(x - r, y - r, 2 * r, 2 * r);
    }
    ctx.stroke();
    ctx.font = '11px system-ui, sans-serif';
    ctx.fillStyle = '#ffb000';
    ctx.fillText(s.kind, x + 10, y + 18);
    ctx.restore();
  }

  private gripList(): { rec: DxfRecord; grip: Grip }[] {
    if (this.prompt || this.selection.size === 0 || this.selection.size > this.opts.gripLimit) return [];
    const out: { rec: DxfRecord; grip: Grip }[] = [];
    for (const r of this.selection) for (const g of gripsFor(r)) out.push({ rec: r, grip: g });
    return out;
  }

  private drawGrips(ctx: CanvasRenderingContext2D) {
    ctx.save();
    ctx.setLineDash([]);
    for (const { rec, grip } of this.gripList()) {
      const [x, y] = this.toScreen([grip.x, grip.y, grip.z]);
      const hot = this.hotGrip && this.hotGrip.rec === rec && this.hotGrip.grip === grip;
      ctx.fillStyle = hot ? '#ff3b30' : '#2f7dff';
      ctx.strokeStyle = '#0b2a66';
      const gs = this.opts.gripSize;
      ctx.fillRect(x - gs, y - gs, 2 * gs, 2 * gs);
      ctx.strokeRect(x - gs - 0.5, y - gs - 0.5, 2 * gs + 1, 2 * gs + 1);
    }
    ctx.restore();
  }

  private previewPrims(): Prim[] {
    if (this.hotGrip) {
      const { rec, grip } = this.hotGrip;
      const c = rec.clone();
      const [x, y] = this.effectiveCursor();
      try {
        if (grip.move) transformEntity(c, similarity({ dx: x - grip.x, dy: y - grip.y }), this.doc);
        else applyGrip(c, grip, x, y);
      } catch {
        return [];
      }
      return this.scene.previewPrims([c]);
    }
    if (this.prompt?.kind === 'point' && this.prompt.preview && this.cursorOk) {
      try {
        return this.prompt.preview(this.effectiveCursor()).map((p) => projectPrim(p, this.scene.rot));
      } catch {
        return [];
      }
    }
    return [];
  }

  // ---- cursor & snapping ------------------------------------------------------------------
  /**
   * The point a click would enter, after object snap and ortho. While dragging a grip this is
   * WCS XY (grips live in WCS); otherwise it is in **UCS** coordinates, like AutoCAD's input.
   */
  effectiveCursor(): P2 {
    const hg = this.hotGrip?.grip;
    if (this.snap) {
      if (hg) return [this.snap.x, this.snap.y];
      const u = this.ucs.fromWcs([this.snap.x, this.snap.y, this.snap.z]);
      return [u[0], u[1]];
    }
    let [x, y] = this.cursor;
    const base = hg ? ([hg.x, hg.y] as P2) : this.prompt?.kind === 'point' ? this.prompt.base : undefined;
    this.polarHit = null;
    if (this.polarOn && base) {
      const o = this.opts;
      const lp = this.lastPoint, pp = this.prevPoint;
      const ref = o.polarRelative && lp && pp && lp[0] === base[0] && lp[1] === base[1] && (lp[0] !== pp[0] || lp[1] !== pp[1])
        ? (Math.atan2(lp[1] - pp[1], lp[0] - pp[0]) * 180) / Math.PI : 0;
      const hit = polarTrack(base, [x, y], o.polarInc, o.polarExtra, ref, Math.max(o.aperture, 10) / this.view.s);
      if (hit) {
        this.polarHit = hit;
        return hit.p;
      }
    }
    if (this.gridSnapOn) [x, y] = gridRound([x, y], this.opts.snapX, this.opts.snapY);
    if (this.orthoOn && base) {
      if (Math.abs(x - base[0]) > Math.abs(y - base[1])) y = base[1];
      else x = base[0];
    }
    return [x, y];
  }

  /** World position of the effective cursor (snap point, or on the working plane). */
  cursor3(): Vec3 {
    if (this.snap) return [this.snap.x, this.snap.y, this.snap.z];
    const [x, y] = this.effectiveCursor();
    return this.hotGrip ? [x, y, this.hotGrip.grip.z] : this.ucs.toWcs([x, y]);
  }

  /** Effective cursor in UCS coordinates (for the status bar). */
  cursorUcs(): Vec3 {
    return this.ucs.fromWcs(this.cursor3());
  }

  private updateCursor(px: number, py: number) {
    this.screen = [px, py];
    this.cam = screenToWorld(this.view, px, py);
    // the working plane: the UCS XY plane, or the dragged grip's own WCS Z plane
    const hg = this.hotGrip?.grip;
    const origin: Vec3 = hg ? [0, 0, hg.z] : this.ucs.origin;
    const normal: Vec3 = hg ? [0, 0, 1] : this.ucs.z;
    const w = rayToPlane(this.scene.rot, this.cam[0], this.cam[1], origin, normal);
    this.cursorOk = !!w;
    if (w) {
      if (hg) this.cursor = [w[0], w[1]];
      else {
        const u = this.ucs.fromWcs(w);
        this.cursor = [u[0], u[1]];
      }
    }
    const wantsPoint = this.prompt?.kind === 'point' || !!this.hotGrip;
    this.snap = null;
    const noSnap = this.prompt?.kind === 'point' && this.prompt.noSnap;
    if (wantsPoint && this.snapOn && !noSnap) {
      const b = hg ? ([hg.x, hg.y, hg.z] as Vec3) : this.prompt?.kind === 'point' && this.prompt.base ? this.ucs.toWcs(this.prompt.base) : undefined;
      this.snap = findSnap(this.scene, this.cam[0], this.cam[1], this.opts.aperture / this.view.s, undefined, this.snapModeSet, { base: b, tracks: this.tracks });
      this.acquireTrack();
    }
    if (!wantsPoint && !this.box && !this.pan && !this.orbit) {
      const g = this.opts.hover ? this.scene.pick(this.cam[0], this.cam[1], this.opts.pickbox / this.view.s) : null;
      const nh = g ? g.rec : null;
      if (nh !== this.hover) this.hover = nh;
    } else this.hover = null;
    this.emit(this.onPrompt);
    this.redraw();
  }

  /**
   * Extension / Parallel: resting the cursor on an endpoint (Extension) or a line (Parallel) for a
   * moment acquires it (marked +); resting on it again lets it go, as in ZWCAD.
   */
  private acquireTrack() {
    const ext = this.snapModeSet.has('extension'), par = this.snapModeSet.has('parallel');
    let cand: Track | null = null;
    const s = this.snap;
    if (ext && s?.kind === 'endpoint' && s.rec) {
      const d = endDirection(s.rec, [s.x, s.y]);
      if (d) cand = { kind: 'extension', p: [s.x, s.y, s.z], dir: d };
    } else if (par && !s) {
      const g = this.scene.pick(this.cam[0], this.cam[1], this.opts.aperture / this.view.s, (r) => r.type === 'LINE');
      if (g) {
        const a = g.rec.point(10), b = g.rec.point(11);
        cand = { kind: 'parallel', p: a, dir: [b[0] - a[0], b[1] - a[1]] };
      }
    }
    const key = cand ? `${cand.kind}:${cand.p.map((v) => v.toFixed(6)).join(',')}:${cand.dir.map((v) => v.toFixed(6)).join(',')}` : '';
    if (key === this.trackKey) return;
    this.trackKey = key;
    if (this.trackTimer) clearTimeout(this.trackTimer);
    this.trackTimer = null;
    if (!cand) return;
    const c = cand;
    this.trackTimer = setTimeout(() => {
      if (this.trackKey !== key) return;
      const same = (t: Track) => t.kind === c.kind && t.p.every((v, i) => Math.abs(v - c.p[i]) < 1e-9) && Math.abs(t.dir[0] * c.dir[1] - t.dir[1] * c.dir[0]) < 1e-9;
      const i = this.tracks.findIndex(same);
      if (i >= 0) this.tracks.splice(i, 1);
      else this.tracks = [...this.tracks.filter((t) => t.kind !== 'parallel' || c.kind !== 'parallel'), c].slice(-6);
      this.redraw();
    }, 350);
  }

  // ---- prompts ----------------------------------------------------------------------------
  getPoint(message: string, opts: Partial<Omit<PointPrompt, 'kind' | 'resolve' | 'reject' | 'message'>> = {}): Promise<P2 | string | null> {
    return new Promise((resolve, reject) => this.setPrompt({ kind: 'point', message, ...opts, resolve, reject }));
  }
  getText(message: string, def?: string): Promise<string | null> {
    return new Promise((resolve, reject) => this.setPrompt({ kind: 'text', message, def, resolve, reject }));
  }
  getEntity(message: string, filter: (r: DxfRecord) => boolean, allowEmpty = false): Promise<{ rec: DxfRecord; p: P2 } | null> {
    return new Promise((resolve, reject) => this.setPrompt({ kind: 'entity', message, filter, allowEmpty, resolve: (v) => resolve(typeof v === 'string' ? null : v), reject }));
  }
  /** Pick an object, or type one of `keywords` (resolves with the keyword). */
  getEntityOr(message: string, filter: (r: DxfRecord) => boolean, keywords: string[], allowEmpty = true): Promise<{ rec: DxfRecord; p: P2 } | string | null> {
    return new Promise((resolve, reject) => this.setPrompt({ kind: 'entity', message, filter, keywords, allowEmpty, resolve, reject }));
  }
  getSelection(message = 'Select objects'): Promise<DxfRecord[]> {
    if (this.selection.size) return Promise.resolve([...this.selection]);
    return new Promise((resolve, reject) => this.setPrompt({ kind: 'select', message, resolve, reject }));
  }
  private setPrompt(p: Prompt) {
    this.prompt = p;
    this.hotGrip = null;
    this.emit(this.onPrompt);
    this.redraw();
  }
  /** Settle the active prompt (called by the command line and the viewport). */
  answer(value: P2 | string | null | DxfRecord[] | { rec: DxfRecord; p: P2 }): void {
    const p = this.prompt;
    if (!p) return;
    this.prompt = null;
    this.snap = null;
    this.tracks = [];
    if (Array.isArray(value) && typeof value[0] === 'number') {
      this.prevPoint = this.lastPoint;
      this.lastPoint = value as P2;
    }
    (p.resolve as (v: unknown) => void)(value);
    this.emit(this.onPrompt);
    this.redraw();
  }
  cancelPrompt(): void {
    const p = this.prompt;
    if (!p) return;
    this.prompt = null;
    this.tracks = [];
    p.reject(new CancelError('*Cancel*'));
    this.emit(this.onPrompt);
    this.redraw();
  }

  // ---- selection ---------------------------------------------------------------------------
  select(recs: DxfRecord[], mode: 'add' | 'remove' | 'replace' = 'add') {
    this.inspected = null;
    if (mode === 'replace') this.selection.clear();
    // a member of a selectable group brings the whole group
    if (this.doc) recs = expandGroups(this.doc, recs);
    // objects on locked layers can't be selected for editing (as in ZWCAD)
    if (mode !== 'remove' && this.doc) {
      const before = recs.length;
      recs = recs.filter((r) => !this.isLocked(r));
      if (recs.length < before) this.log(`${before - recs.length} ${before - recs.length === 1 ? 'was' : 'were'} on a locked layer.`, 'warn');
    }
    for (const r of recs) mode === 'remove' ? this.selection.delete(r) : this.selection.add(r);
    this.emit(this.onSelection);
    this.redraw();
  }
  /** On a locked layer (flag 4)? */
  isLocked(r: DxfRecord): boolean {
    const l = this.doc.layer(r.layer);
    return !!l && (l.num(70, 0) & 4) !== 0;
  }
  clearSelection() {
    if (!this.selection.size) return;
    this.selection.clear();
    this.emit(this.onSelection);
    this.redraw();
  }

  inspect(rec: DxfRecord | null) {
    this.inspected = rec;
    this.emit(this.onInspect);
  }

  emit(list: Array<() => void>) {
    for (const f of list) f();
  }

  // ---- events ------------------------------------------------------------------------------
  private bindEvents() {
    const c = this.canvas;
    c.addEventListener('contextmenu', (e) => e.preventDefault());
    c.addEventListener('wheel', (e) => {
      e.preventDefault();
      const r = c.getBoundingClientRect();
      this.zoomAt(e.clientX - r.left, e.clientY - r.top, Math.pow(1.0015, -e.deltaY));
      this.updateCursor(e.clientX - r.left, e.clientY - r.top);
    }, { passive: false });
    c.addEventListener('mousedown', (e) => this.mouseDown(e));
    window.addEventListener('mousemove', (e) => this.mouseMove(e));
    window.addEventListener('mouseup', (e) => this.mouseUp(e));
    c.addEventListener('auxclick', (e) => {
      if (e.button === 1 && e.detail === 2) this.zoomExtents();
    });
    c.addEventListener('mouseleave', () => {
      this.hover = null;
      this.snap = null;
      this.redraw();
    });
    window.addEventListener('keydown', (e) => {
      if (e.key === ' ' && document.activeElement === document.body) this.spaceDown = true;
    });
    window.addEventListener('keyup', (e) => {
      if (e.key === ' ') this.spaceDown = false;
    });
  }

  private local(e: MouseEvent): P2 {
    const r = this.canvas.getBoundingClientRect();
    return [e.clientX - r.left, e.clientY - r.top];
  }

  private mouseDown(e: MouseEvent) {
    const [px, py] = this.local(e);
    this.updateCursor(px, py);
    if ((e.button === 1 && e.shiftKey) || (e.button === 0 && this.orbitMode && !this.prompt && !this.hotGrip)) {
      // orbit: Shift + middle drag (AutoCAD), or left drag in orbit mode
      e.preventDefault();
      this.orbit = { x: px, y: py, dir: this.viewDirection };
      return;
    }
    if (e.button === 0 && this.zoomMode) {
      e.preventDefault();
      this.zoomDrag = { y: py, s: this.view.s };
      this.autoFit = false;
      return;
    }
    if (e.button === 1 || e.button === 2 || (e.button === 0 && (this.spaceDown || this.panMode))) {
      if (e.button === 2 && !this.pan) {
        // right click = Enter, like AutoCAD's default (can be turned off in Options)
        if (this.prompt && this.opts.rightClickEnter) {
          if (this.prompt.kind === 'select') this.answer([...this.selection]);
          else this.answer(null);
        }
        return;
      }
      e.preventDefault();
      this.pan = { x: px, y: py, cx: this.view.cx, cy: this.view.cy };
      this.autoFit = false;
      return;
    }
    if (e.button !== 0) return;
    const p = this.prompt;
    if (p?.kind === 'entity') {
      // the nearest object this prompt accepts, so e.g. a hatch around a circle doesn't get in the way
      const g = this.scene.pick(this.cam[0], this.cam[1], this.opts.pickbox / this.view.s, (r) => p.filter(r) && !this.isLocked(r));
      const any = g ?? this.scene.pick(this.cam[0], this.cam[1], this.opts.pickbox / this.view.s);
      if (g) this.answer({ rec: g.rec, p: this.effectiveCursor() });
      else this.log(any ? `${any.rec.type} can't be used here.` : 'Nothing found there.', 'warn');
      return;
    }
    if (p?.kind === 'point') {
      if (!this.cursorOk && !this.snap) {
        this.log('This view is edge-on to the XY plane: snap to an object or type coordinates.', 'warn');
        return;
      }
      this.answer(this.effectiveCursor());
      return;
    }
    if (this.hotGrip && e.detail === 2 && !this.hotGrip.moved && this.onDoubleClick && !p) {
      // the first click of a double-click picked up a grip (e.g. on dimension text): edit the object instead
      const rec = this.hotGrip.rec;
      this.hotGrip = null;
      this.onDoubleClick(rec);
      this.redraw();
      return;
    }
    if (this.hotGrip) {
      // click-click grip editing: second click places the grip
      this.finishGrip();
      return;
    }
    if (!p && e.detail === 2 && this.onDoubleClick) {
      // double-click: edit the text / dimension, or show the object's properties (ZWCAD)
      const hit = this.scene.pick(this.cam[0], this.cam[1], this.opts.pickbox / this.view.s);
      if (hit && !this.isLocked(hit.rec)) {
        this.box = null;
        this.select([hit.rec], 'replace');
        this.onDoubleClick(hit.rec);
        return;
      }
    }
    if (!p) {
      const tol = (this.opts.gripSize + 2) / this.view.s;
      for (const g of this.gripList()) {
        const q = project(this.scene.rot, [g.grip.x, g.grip.y, g.grip.z]);
        if (Math.abs(q[0] - this.cam[0]) <= tol && Math.abs(q[1] - this.cam[1]) <= tol) {
          this.hotGrip = { rec: g.rec, grip: g.grip, startX: px, startY: py, moved: false };
          this.updateCursor(px, py);
          return;
        }
      }
    }
    if (this.box) {
      this.finishBox(e.shiftKey);
      return;
    }
    const hit = this.scene.pick(this.cam[0], this.cam[1], this.opts.pickbox / this.view.s);
    if (hit) {
      if (e.shiftKey) this.select([hit.rec], 'remove');
      else this.select([hit.rec], 'add');
      return;
    }
    this.box = { x0: px, y0: py, x1: px, y1: py, dragged: false };
  }

  private mouseMove(e: MouseEvent) {
    const [px, py] = this.local(e);
    if (this.orbit) {
      const k = 0.008;
      this.setViewDir(orbitDir(this.orbit.dir, -(px - this.orbit.x) * k, (py - this.orbit.y) * k));
    }
    if (this.zoomDrag) {
      // up = in, down = out, about the centre of the view
      this.view = { ...this.view, s: Math.min(1e12, Math.max(1e-12, this.zoomDrag.s * Math.exp((this.zoomDrag.y - py) / 150))) };
      this.redraw();
    }
    if (this.pan) {
      this.view.cx = this.pan.cx - (px - this.pan.x) / this.view.s;
      this.view.cy = this.pan.cy + (py - this.pan.y) / this.view.s;
      this.redraw();
    }
    if (this.box) {
      this.box.x1 = px;
      this.box.y1 = py;
      if (Math.hypot(px - this.box.x0, py - this.box.y0) > 4) this.box.dragged = true;
    }
    if (this.hotGrip && Math.hypot(px - this.hotGrip.startX, py - this.hotGrip.startY) > 3) this.hotGrip.moved = true;
    if (e.target === this.canvas || this.pan || this.box || this.hotGrip) this.updateCursor(px, py);
  }

  private mouseUp(e: MouseEvent) {
    if (this.orbit) {
      this.orbit = null;
      return;
    }
    if (this.zoomDrag) {
      this.zoomDrag = null;
      return;
    }
    if (this.pan && (e.button === 1 || e.button === 2 || e.button === 0)) {
      this.pan = null;
      return;
    }
    if (this.box && this.box.dragged && e.button === 0) this.finishBox(e.shiftKey);
    if (this.hotGrip && this.hotGrip.moved && e.button === 0) this.finishGrip();
  }

  private finishGrip() {
    const hg = this.hotGrip!;
    this.hotGrip = null;
    if (!this.cursorOk && !this.snap) {
      this.log("This view is edge-on to the grip's plane: snap to an object instead.", 'warn');
      return this.redraw();
    }
    const [x, y] = this.effectiveCursor();
    this.snap = null;
    if (Math.hypot(x - hg.grip.x, y - hg.grip.y) < 1e-12) return this.redraw();
    const r = this.editor.grip(hg.rec, hg.grip, x, y);
    if (r.skipped.length) this.log(`${r.skipped.join(', ')} cannot be moved.`, 'warn');
  }

  private finishBox(shift: boolean) {
    const b = this.box!;
    this.box = null;
    const [ax, ay] = screenToWorld(this.view, b.x0, b.y0);
    const [bx, by] = screenToWorld(this.view, b.x1, b.y1);
    const crossing = b.x1 < b.x0;
    const found = this.scene.inRect([Math.min(ax, bx), Math.min(ay, by), Math.max(ax, bx), Math.max(ay, by)], crossing);
    this.select(found.map((g) => g.rec), shift ? 'remove' : 'add');
    if (this.prompt?.kind === 'select') this.log(`${found.length} found`);
  }

  /** Press Escape: cancel grip/box/prompt/orbit mode, else clear selection. */
  escape() {
    if (this.orbitMode && !this.prompt) {
      this.orbitMode = false;
      this.emit(this.onView);
      this.log('Orbit mode off.');
      return;
    }
    if (this.hotGrip) {
      this.hotGrip = null;
      this.redraw();
      return;
    }
    if (this.box) {
      this.box = null;
      this.redraw();
      return;
    }
    if (this.prompt) {
      this.cancelPrompt();
      return;
    }
    if (!this.selection.size && this.inspected) return this.inspect(null);
    this.clearSelection();
  }
}
