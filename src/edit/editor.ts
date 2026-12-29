import type { DxfRecord, Vec3 } from '../dxf/record';
import { stretchEntity } from './stretch';
import { ensureLinetype } from '../model/linetypes';
import { setHeaderGroups } from '../model/ucs';
import { group } from '../dxf/groups';
import type { DxfDocument } from '../model/database';
import type { Scene } from '../render/scene';
import { cloneEntity, ensureLayer } from './create';
import { applyGrip, type Grip } from './grips';
import { History, replaceContents, type Tx } from './history';
import { affectedRecords, canTransform, type Similarity, similarityInUcs, transformEntity, TransformError } from './transform';
import { Ucs } from '../model/ucs';
import type { NewProps } from './create';
import { applyDimSettings, type DimSettingsSpec, type DimSpec, newDimension, regenDimension, setDimDynamic, setDimOverride } from '../dims/create';
import { type DynText, readDynamic, writeDynamic } from '../dims/dynamic';
import { DIMVAR, dimStyleFor } from '../dims/style';

const isDimension = (r: DxfRecord) => r.type === 'DIMENSION';

/**
 * All drawing modifications go through here: each runs as an undoable transaction
 * on the DxfDocument, then the affected entities are regenerated in the Scene.
 */
/** Helpers handed to Editor.change: every change goes through them so undo captures it. */
export interface ChangeKit {
  tx: Tx;
  doc: DxfDocument;
  /** Record the entity's state before changing it (and regenerate it afterwards). */
  touch(r: DxfRecord): DxfRecord;
  /** Add a new entity to model space. */
  add(r: DxfRecord): DxfRecord;
  remove(r: DxfRecord): void;
  /** Deep copy with fresh handles (not yet added). */
  clone(r: DxfRecord): DxfRecord;
  /** Rebuild a dimension's graphics from its definition points. */
  regen(r: DxfRecord): void;
}

export class Editor {
  history = new History();
  /** Top-level entities whose geometry must be regenerated after a tx. */
  private dirty = new WeakMap<Tx, Set<DxfRecord>>();
  onChanged: () => void = () => {};

  constructor(public doc: DxfDocument, public scene: Scene) {
    this.history.onChange = (tx) => this.refresh(tx);
  }

  private refresh(tx: Tx) {
    this.doc.invalidateHandles();
    if (tx.global) this.scene.rebuildAll();
    else {
      this.scene.sync();
      for (const r of this.dirty.get(tx) ?? []) if (this.scene.geomOf(r)) this.scene.rebuild(r);
    }
    this.onChanged();
  }

  private run<T>(label: string, fn: (tx: Tx, dirty: Set<DxfRecord>) => T): T {
    return this.history.run(label, (tx) => {
      const d = new Set<DxfRecord>();
      this.dirty.set(tx, d);
      return fn(tx, d);
    });
  }

  private touchEntity(tx: Tx, r: DxfRecord) {
    for (const a of affectedRecords(r, this.doc)) tx.touch(a);
  }

  /** Table-level change (dimension styles…): everything is regenerated afterwards. */
  styleTx<T>(label: string, fn: (tx: Tx) => T): T {
    return this.run(label, (tx) => {
      tx.global = true;
      return fn(tx);
    });
  }

  /** Apply a transform; entities that can't be transformed are skipped and reported. */
  transform(label: string, recs: DxfRecord[], t: Similarity): { skipped: string[] } {
    const skipped: string[] = [];
    this.run(label, (tx, dirty) => {
      for (const r of recs) {
        if (!canTransform(r)) {
          skipped.push(r.type);
          continue;
        }
        this.touchEntity(tx, r);
        try {
          transformEntity(r, t, this.doc);
          // dynamic labels re-measure after SCALE etc.
          if (isDimension(r) && readDynamic(r)) regenDimension(this.doc, r, tx);
          dirty.add(r);
        } catch (e) {
          if (e instanceof TransformError) {
            skipped.push(r.type);
            continue;
          }
          throw e;
        }
      }
    });
    return { skipped };
  }

  // Displacements, base points and angles are given in `ucs` coordinates (default: world).
  move(recs: DxfRecord[], dx: number, dy: number, ucs: Ucs = Ucs.WORLD) {
    return this.transform('Move', recs, similarityInUcs(ucs, { dx, dy }));
  }
  rotate(recs: DxfRecord[], base: [number, number], angleRad: number, ucs: Ucs = Ucs.WORLD) {
    return this.transform('Rotate', recs, similarityInUcs(ucs, { base, angle: angleRad }));
  }
  scale(recs: DxfRecord[], base: [number, number], factor: number, ucs: Ucs = Ucs.WORLD) {
    return this.transform('Scale', recs, similarityInUcs(ucs, { base, scale: factor }));
  }

  copy(recs: DxfRecord[], dx: number, dy: number, ucs: Ucs = Ucs.WORLD): DxfRecord[] {
    const t = similarityInUcs(ucs, { dx, dy });
    return this.run('Copy', (tx, dirty) => {
      const ents = tx.touchArray(this.doc.entities);
      const out: DxfRecord[] = [];
      for (const r of recs) {
        if (!canTransform(r)) continue;
        const c = cloneEntity(this.doc, r, tx);
        transformEntity(c, t, this.doc);
        ents.push(c);
        dirty.add(c);
        out.push(c);
      }
      return out;
    });
  }

  /**
   * A general edit as one undo step: `fn` gets helpers to change (touch), add, remove and copy entities.
   */
  change<T>(label: string, fn: (k: ChangeKit) => T): T {
    return this.run(label, (tx, dirty) => {
      const kit: ChangeKit = {
        tx,
        doc: this.doc,
        touch: (r) => {
          this.touchEntity(tx, r);
          dirty.add(r);
          return r;
        },
        add: (r) => {
          tx.touchArray(this.doc.entities).push(r);
          dirty.add(r);
          return r;
        },
        remove: (r) => {
          const a = tx.touchArray(this.doc.entities);
          const i = a.indexOf(r);
          if (i >= 0) a.splice(i, 1);
        },
        clone: (r) => cloneEntity(this.doc, r, tx),
        regen: (r) => {
          if (isDimension(r)) regenDimension(this.doc, r, tx);
        },
      };
      return fn(kit);
    });
  }

  erase(recs: DxfRecord[]) {
    const kill = new Set(recs);
    this.run('Erase', (tx) => {
      const ents = tx.touchArray(this.doc.entities);
      const keep = ents.filter((e) => !kill.has(e));
      replaceContents(ents, keep);
    });
  }

  add(recs: DxfRecord[], label = 'Draw') {
    this.run(label, (tx, dirty) => {
      const ents = tx.touchArray(this.doc.entities);
      for (const r of recs) {
        ents.push(r);
        dirty.add(r);
      }
    });
  }

  /** Set (or with value null, remove) a group on each entity, e.g. 8 layer, 62 colour. */
  setGroup(recs: DxfRecord[], code: number, value: string | number | null, label = 'Properties') {
    this.run(label, (tx, dirty) => {
      if (code === 8 && typeof value === 'string') ensureLayer(this.doc, value, tx);
      for (const r of recs) {
        tx.touch(r);
        if (value === null) r.remove(code);
        else r.set(code, value);
        if (code === 62 && r.has(420)) r.remove(420); // ACI choice replaces true colour
        dirty.add(r);
      }
    });
  }

  /** Give entities a linetype ('BYLAYER' removes group 6), loading a standard linetype first if needed. */
  setLinetype(recs: DxfRecord[], name: string): boolean {
    return this.run('Change linetype', (tx, dirty) => {
      const stored = ensureLinetype(this.doc, name, tx);
      if (!stored) return false;
      for (const r of recs) {
        tx.touch(r);
        if (/^bylayer$/i.test(stored)) r.remove(6);
        else r.set(6, stored);
        dirty.add(r);
      }
      return true;
    });
  }

  /** Load a standard linetype into the drawing (no-op if it is there). Returns its name, or null. */
  loadLinetype(name: string): string | null {
    if (this.doc.tableEntry('LTYPE', name)) return this.doc.tableEntry('LTYPE', name)!.str(2);
    return this.styleTx('Load linetype', (tx) => ensureLinetype(this.doc, name, tx));
  }

  /** LTSCALE: the drawing's global linetype scale ($LTSCALE). */
  setLtScale(v: number) {
    this.styleTx('LTSCALE', (tx) => setHeaderGroups(this.doc, '$LTSCALE', [group(40, v)], tx));
  }

  /** Raw edit of one group (inspector). `owner` is the top-level entity to regenerate. */
  setRawGroup(rec: DxfRecord, index: number, value: string, owner: DxfRecord | null) {
    this.run('Edit group', (tx, dirty) => {
      tx.touch(rec);
      if (owner && owner !== rec) tx.touch(owner);
      rec.groups[index].value = value;
      if (owner) dirty.add(owner);
      else tx.global = true;
    });
  }

  /** Drag a grip: reshape, or translate for move-grips. Dimensions regenerate their graphics. */
  grip(rec: DxfRecord, g: Grip, x: number, y: number) {
    if (g.move) return this.move([rec], x - g.x, y - g.y);
    this.run('Grip edit', (tx, dirty) => {
      tx.touch(rec);
      applyGrip(rec, g, x, y);
      if (isDimension(rec)) regenDimension(this.doc, rec, tx);
      dirty.add(rec);
    });
    return { skipped: [] };
  }

  /** STRETCH: move the points of `recs` that are `inside` the crossing window by (dx, dy) WCS. */
  stretch(recs: DxfRecord[], inside: (p: Vec3, r: DxfRecord) => boolean, dx: number, dy: number): { moved: number; stretched: number } {
    const n = { moved: 0, stretched: 0 };
    this.run('Stretch', (tx, dirty) => {
      for (const r of recs) {
        this.touchEntity(tx, r);
        const res = stretchEntity(r, (p) => inside(p, r), dx, dy, this.doc);
        if (res === 'none') continue;
        n[res]++;
        if (res === 'stretched' && isDimension(r)) regenDimension(this.doc, r, tx);
        dirty.add(r);
      }
    });
    return n;
  }

  /** Create a DIMENSION (entity + anonymous block) from definition points. */
  addDimension(spec: DimSpec, ucs: Ucs, props: NewProps): DxfRecord {
    return this.run('Dimension', (tx, dirty) => {
      const rec = newDimension(this.doc, spec, ucs, props, tx);
      tx.touchArray(this.doc.entities).push(rec);
      dirty.add(rec);
      return rec;
    });
  }

  /** Set (null = clear) a DIMSTYLE override (e.g. DIMSCALE 40) on dimensions and regenerate them. */
  setDimOverride(recs: DxfRecord[], code: number, value: number | null) {
    this.setDimOverrides(recs, [[code, value]]);
  }

  /** Several DIMSTYLE overrides in one undo step. */
  setDimOverrides(recs: DxfRecord[], values: [number, number | null][], label = 'Dimension override') {
    this.run(label, (tx, dirty) => {
      for (const r of recs) {
        if (!isDimension(r)) continue;
        for (const [code, value] of values) setDimOverride(this.doc, r, code, value, tx);
        dirty.add(r);
      }
    });
  }

  /** DIMUPDATE: dimensions take the current style and settings (one undo step). Returns how many. */
  updateDimensions(recs: DxfRecord[], styleName: string, spec: DimSettingsSpec): number {
    return this.run('Dimension update', (tx, dirty) => {
      let n = 0;
      for (const r of recs) {
        if (!isDimension(r)) continue;
        applyDimSettings(this.doc, r, styleName, spec, tx);
        dirty.add(r);
        n++;
      }
      return n;
    });
  }

  /** DIMTEDIT Center: labels go back to the middle of the dimension line and stay there (DIMTIX). */
  centreDimText(recs: DxfRecord[]) {
    this.run('Centre dimension text', (tx, dirty) => {
      for (const r of recs) {
        if (!isDimension(r)) continue;
        tx.touch(r);
        r.set(70, r.num(70, 0) & ~128); // no longer placed by the user
        setDimOverride(this.doc, r, DIMVAR.DIMTIX, 1, tx);
        dirty.add(r);
      }
    });
  }

  /** Set the label height (drawing units) of dimensions; null returns them to their style's height. */
  setDimTextHeight(recs: DxfRecord[], height: number | null) {
    this.run('Dimension text height', (tx, dirty) => {
      for (const r of recs) {
        if (!isDimension(r)) continue;
        // DIMTXT is multiplied by the dimension's DIMSCALE
        const value = height === null ? null : height / dimStyleFor(this.doc, r).scale;
        tx.touch(r);
        writeDynamic(r, null); // an explicit height ends dynamic sizing
        setDimOverride(this.doc, r, DIMVAR.DIMTXT, value, tx);
        dirty.add(r);
      }
    });
  }

  /** Make dimension labels follow their measured value (settings), or stop (null: keep the current height). */
  setDimDynamic(recs: DxfRecord[], d: DynText | null) {
    this.run('Dynamic text height', (tx, dirty) => {
      for (const r of recs) {
        if (!isDimension(r)) continue;
        setDimDynamic(this.doc, r, d, tx);
        dirty.add(r);
      }
    });
  }

  /** Change a dimension's text override (group 1; "<>" = measured value) and regenerate it. */
  setDimensionText(rec: DxfRecord, text: string) {
    this.run('Dimension text', (tx, dirty) => {
      tx.touch(rec);
      rec.set(1, text);
      regenDimension(this.doc, rec, tx);
      dirty.add(rec);
    });
  }

  /** Layer state changes are table edits and affect many entities. */
  setLayerState(name: string, change: { on?: boolean; frozen?: boolean; locked?: boolean; color?: number; linetype?: string; lineweight?: number; plot?: boolean }) {
    const layer = this.doc.layer(name);
    if (!layer) return;
    this.run('Layer', (tx) => {
      tx.touch(layer);
      tx.global = true;
      const c = layer.num(62, 7);
      if (change.color !== undefined) layer.set(62, c < 0 ? -Math.abs(change.color) : Math.abs(change.color));
      if (change.on !== undefined) layer.set(62, change.on ? Math.abs(layer.num(62, 7)) : -Math.abs(layer.num(62, 7)));
      const flag = (bit: number, on: boolean) => { const f = layer.num(70, 0); layer.set(70, on ? f | bit : f & ~bit); };
      if (change.frozen !== undefined) flag(1, change.frozen);
      if (change.locked !== undefined) flag(4, change.locked);
      if (change.linetype !== undefined) {
        const lt = /^continuous$/i.test(change.linetype) ? change.linetype : ensureLinetype(this.doc, change.linetype, tx);
        if (lt) layer.set(6, lt);
      }
      // R2000+ only (older drawings have no layer lineweight / plot flag)
      if (change.lineweight !== undefined && this.doc.version >= 'AC1015') layer.set(370, change.lineweight);
      if (change.plot !== undefined && this.doc.version >= 'AC1015') layer.set(290, change.plot ? 1 : 0);
    });
  }

  /** Objects anywhere in the drawing (model, paper, blocks) on a layer. */
  layerUseCount(name: string): number {
    const up = name.toUpperCase();
    let n = 0;
    const scan = (list: DxfRecord[]) => { for (const e of list) if (e.layer.toUpperCase() === up) n++; };
    scan(this.doc.entities);
    for (const b of this.doc.blocks) scan(b.entities);
    return n;
  }

  /** Rename a layer and move every object on it, in one undo step. */
  renameLayer(from: string, to: string): void {
    const layer = this.doc.layer(from);
    if (!layer) throw new Error(`No layer "${from}".`);
    if (/^(0|defpoints)$/i.test(from)) throw new Error(`Layer ${from} cannot be renamed.`);
    if (!to.trim() || /[<>/\\":;?*|=`]/.test(to)) throw new Error(`"${to}" is not a valid layer name.`);
    if (this.doc.layer(to) && to.toUpperCase() !== from.toUpperCase()) throw new Error(`A layer named "${to}" already exists.`);
    const up = from.toUpperCase();
    this.run('Rename layer', (tx) => {
      tx.touch(layer);
      layer.set(2, to);
      const scan = (list: DxfRecord[]) => {
        for (const e of list) {
          if (e.layer.toUpperCase() === up) { tx.touch(e); e.set(8, to); }
          for (const c of e.children ?? []) if (c.layer.toUpperCase() === up) { tx.touch(c); c.set(8, to); }
        }
      };
      scan(this.doc.entities);
      for (const b of this.doc.blocks) { scan(b.entities); if (b.begin.layer.toUpperCase() === up) { tx.touch(b.begin); b.begin.set(8, to); } }
      if ((this.doc.headerValue('$CLAYER') ?? '').trim().toUpperCase() === up) setHeaderGroups(this.doc, '$CLAYER', [group(8, to)], tx);
      tx.global = true;
    });
  }

  /** Delete an empty layer (never 0, Defpoints or one with objects). */
  deleteLayer(name: string): void {
    const table = this.doc.table('LAYER');
    const layer = this.doc.layer(name);
    if (!table || !layer) throw new Error(`No layer "${name}".`);
    if (/^(0|defpoints)$/i.test(name)) throw new Error(`Layer ${name} cannot be deleted.`);
    if (this.layerUseCount(name)) throw new Error(`Layer "${name}" has objects on it and cannot be deleted.`);
    this.run('Delete layer', (tx) => {
      const arr = tx.touchArray(table.entries);
      arr.splice(arr.indexOf(layer), 1);
      tx.global = true;
      this.doc.invalidateHandles();
    });
  }

  undo() {
    return this.history.undo();
  }
  redo() {
    return this.history.redo();
  }
}
