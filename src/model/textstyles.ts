import { type Group, group } from '../dxf/groups';
import { DxfRecord } from '../dxf/record';
import type { DxfDocument } from './database';
import type { Tx } from '../edit/history';
import { setHeaderGroups } from './ucs';
import { ensureAppId } from '../dims/create';

/** Text styles (STYLE table): the settings the STYLE dialog edits. */
export interface TextStyleDef {
  name: string;
  font: string; // font file, e.g. romans.shx or arial.ttf
  bigFont: string;
  height: number; // 0 = asked when placing text
  widthFactor: number;
  oblique: number; // degrees
  backwards: boolean;
  upsideDown: boolean;
  bold: boolean;
  italic: boolean;
}

const BAD_NAME = /[<>/\\":;?*|=`]/;
/** Shape files (flag 1) are STYLE records too, but not text styles. */
const isTextStyle = (r: DxfRecord) => !!r.str(2) && (r.num(70, 0) & 1) === 0;

export function listTextStyles(doc: DxfDocument): string[] {
  return (doc.table('STYLE')?.entries ?? []).filter(isTextStyle).map((r) => r.str(2));
}

export function currentTextStyle(doc: DxfDocument): string {
  const v = doc.headerValue('$TEXTSTYLE')?.trim();
  const names = listTextStyles(doc);
  return names.find((n) => n.toUpperCase() === (v ?? '').toUpperCase()) ?? names.find((n) => /^standard$/i.test(n)) ?? names[0] ?? 'Standard';
}

export function readTextStyle(doc: DxfDocument, name: string): TextStyleDef | null {
  const r = doc.tableEntry('STYLE', name);
  if (!r) return null;
  const xi = r.indexOf(1001);
  const flags = xi >= 0 ? Number(r.groups[r.indexOf(1071, xi)]?.value ?? 0) : 0;
  const gen = r.num(71, 0);
  return {
    name: r.str(2), font: r.str(3) || 'txt', bigFont: r.str(4), height: r.num(40, 0), widthFactor: r.num(41, 1) || 1,
    oblique: r.num(50, 0), backwards: (gen & 2) !== 0, upsideDown: (gen & 4) !== 0,
    bold: (flags & 0x2000000) !== 0, italic: (flags & 0x1000000) !== 0,
  };
}

/** Write a style's settings (the record is created if missing). TrueType bold / italic go in ACAD XDATA, like AutoCAD. */
export function writeTextStyle(doc: DxfDocument, def: TextStyleDef, tx: Tx): DxfRecord {
  const table = doc.table('STYLE');
  if (!table) throw new Error('This drawing has no STYLE table.');
  let rec = doc.tableEntry('STYLE', def.name);
  if (!rec) {
    if (!def.name.trim() || BAD_NAME.test(def.name)) throw new Error(`"${def.name}" is not a valid style name.`);
    const gs: Group[] = [];
    if (doc.usesHandles) gs.push(group(5, doc.newHandle()));
    if (doc.isModern) {
      if (table.head.handle) gs.push(group(330, table.head.handle));
      gs.push(group(100, 'AcDbSymbolTableRecord'), group(100, 'AcDbTextStyleTableRecord'));
    }
    gs.push(group(2, def.name), group(70, 0));
    rec = new DxfRecord('STYLE', gs);
    tx.touchArray(table.entries).push(rec);
    doc.invalidateHandles();
  }
  tx.touch(rec);
  tx.global = true;
  const flagsAt = rec.groups.findIndex((g) => g.code === 70);
  const head = rec.groups.slice(0, flagsAt + 1);
  const ttf = /\.(ttf|ttc|otf)$/i.test(def.font);
  const body: Group[] = [
    group(40, def.height), group(41, def.widthFactor || 1), group(50, def.oblique), group(71, (def.backwards ? 2 : 0) | (def.upsideDown ? 4 : 0)),
    group(42, Math.max(def.height, 2.5)), group(3, def.font), group(4, def.bigFont),
  ];
  const xd: Group[] = [];
  if (ttf && doc.isModern) {
    ensureAppId(doc, 'ACAD', tx);
    const family = def.font.replace(/\.(ttf|ttc|otf)$/i, '');
    xd.push(group(1001, 'ACAD'), group(1000, family), group(1071, (def.bold ? 0x2000000 : 0) | (def.italic ? 0x1000000 : 0) | 0x22));
  }
  rec.groups = [...head, ...body, ...xd];
  return rec;
}

/** Objects (in all spaces and blocks) and dimension styles that use a text style. */
function users(doc: DxfDocument, name: string): DxfRecord[] {
  const up = name.toUpperCase();
  const handle = doc.tableEntry('STYLE', name)?.handle;
  const out: DxfRecord[] = [];
  const scan = (list: DxfRecord[]) => {
    for (const e of list) {
      if (['TEXT', 'MTEXT', 'ATTDEF', 'ATTRIB'].includes(e.type) && e.str(7, 'Standard').toUpperCase() === up) out.push(e);
      for (const c of e.children ?? []) if (c.type === 'ATTRIB' && c.str(7, 'Standard').toUpperCase() === up) out.push(c);
    }
  };
  scan(doc.entities);
  for (const b of doc.blocks) scan(b.entities);
  for (const d of doc.table('DIMSTYLE')?.entries ?? []) {
    if ((handle && d.str(340) === handle) || d.str(7).toUpperCase() === up) out.push(d);
  }
  return out;
}

export function textStyleInUse(doc: DxfDocument, name: string): boolean {
  return currentTextStyle(doc).toUpperCase() === name.toUpperCase() || users(doc, name).length > 0;
}

export function renameTextStyle(doc: DxfDocument, from: string, to: string, tx: Tx): void {
  const rec = doc.tableEntry('STYLE', from);
  if (!rec) throw new Error(`No text style "${from}".`);
  if (/^standard$/i.test(from)) throw new Error('The Standard style cannot be renamed.');
  if (!to.trim() || BAD_NAME.test(to)) throw new Error(`"${to}" is not a valid style name.`);
  if (doc.tableEntry('STYLE', to)) throw new Error(`A text style named "${to}" already exists.`);
  const wasCurrent = currentTextStyle(doc).toUpperCase() === from.toUpperCase();
  for (const u of users(doc, from)) {
    if (u.type === 'DIMSTYLE') { if (u.has(7)) { tx.touch(u); u.set(7, to); } continue; }
    tx.touch(u);
    u.set(7, to);
  }
  tx.touch(rec);
  rec.set(2, to);
  if (wasCurrent) setCurrentTextStyle(doc, to, tx);
  tx.global = true;
}

/** Delete an unused text style (never Standard, the current one or one in use). */
export function deleteTextStyle(doc: DxfDocument, name: string, tx: Tx): void {
  const table = doc.table('STYLE');
  const rec = doc.tableEntry('STYLE', name);
  if (!table || !rec) throw new Error(`No text style "${name}".`);
  if (/^standard$/i.test(name)) throw new Error('The Standard style cannot be deleted.');
  if (textStyleInUse(doc, name)) throw new Error(`"${name}" is current or in use and cannot be deleted.`);
  const arr = tx.touchArray(table.entries);
  arr.splice(arr.indexOf(rec), 1);
  tx.global = true;
  doc.invalidateHandles();
}

export function setCurrentTextStyle(doc: DxfDocument, name: string, tx: Tx): void {
  setHeaderGroups(doc, '$TEXTSTYLE', [group(7, name)], tx);
}

/** Fonts offered in the STYLE dialog (any other file name can be typed). */
export const COMMON_FONTS = ['txt.shx', 'romans.shx', 'simplex.shx', 'isocp.shx', 'gdt.shx', 'arial.ttf', 'arialn.ttf', 'times.ttf', 'cour.ttf',
  'calibri.ttf', 'verdana.ttf', 'tahoma.ttf', 'segoeui.ttf', 'consola.ttf', 'isocpeur.ttf'];
