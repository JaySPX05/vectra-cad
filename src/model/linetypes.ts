import { type Group, group } from '../dxf/groups';
import { DxfRecord } from '../dxf/record';
import type { DxfDocument } from './database';
import type { Tx } from '../edit/history';
import { isMetric } from '../dims/style';

/** AutoCAD's standard linetypes (acad.lin, inches); metric drawings get acadiso.lin's sizes (x 25.4). */
export const STANDARD_LINETYPES: { name: string; desc: string; pattern: number[] }[] = [
  { name: 'DASHED', desc: '__ __ __ __ __ __ __ __ __ __ __ __ __ _', pattern: [0.5, -0.25] },
  { name: 'HIDDEN', desc: '__ __ __ __ __ __ __ __ __ __ __ __ __ __', pattern: [0.25, -0.125] },
  { name: 'CENTER', desc: '____ _ ____ _ ____ _ ____ _ ____ _ ____', pattern: [1.25, -0.25, 0.25, -0.25] },
  { name: 'PHANTOM', desc: '______  __  __  ______  __  __  ______', pattern: [1.25, -0.25, 0.25, -0.25, 0.25, -0.25] },
  { name: 'DOT', desc: '. . . . . . . . . . . . . . . . . . . .', pattern: [0, -0.25] },
  { name: 'DASHDOT', desc: '__ . __ . __ . __ . __ . __ . __ . __', pattern: [0.5, -0.25, 0, -0.25] },
  { name: 'DIVIDE', desc: '____ . . ____ . . ____ . . ____ . . ____', pattern: [0.5, -0.25, 0, -0.25, 0, -0.25] },
  { name: 'BORDER', desc: '__ __ . __ __ . __ __ . __ __ . __ __ .', pattern: [0.5, -0.25, 0.5, -0.25, 0, -0.25] },
];

/** Linetype names in the drawing's LTYPE table, without ByLayer / ByBlock. */
export function loadedLinetypes(doc: DxfDocument): string[] {
  return (doc.table('LTYPE')?.entries ?? []).map((e) => e.str(2)).filter((n) => n && !/^by(layer|block)$/i.test(n));
}

/**
 * Make sure a linetype exists (loading a standard one if needed). Returns its name as stored, or
 * null when it is unknown or the drawing has no LTYPE table.
 */
export function ensureLinetype(doc: DxfDocument, name: string, tx: Tx): string | null {
  if (/^(bylayer|byblock|continuous)$/i.test(name)) return doc.tableEntry('LTYPE', name)?.str(2) ?? name;
  const existing = doc.tableEntry('LTYPE', name);
  if (existing) return existing.str(2);
  const def = STANDARD_LINETYPES.find((d) => d.name === name.toUpperCase());
  const table = doc.table('LTYPE');
  if (!def || !table) return null;
  const k = isMetric(doc) ? 25.4 : 1;
  const pattern = def.pattern.map((v) => +(v * k).toFixed(4));
  const modern = doc.isModern;
  const gs: Group[] = [];
  if (doc.usesHandles) gs.push(group(5, doc.newHandle()));
  if (modern) {
    if (table.head.handle) gs.push(group(330, table.head.handle));
    gs.push(group(100, 'AcDbSymbolTableRecord'), group(100, 'AcDbLinetypeTableRecord'));
  }
  gs.push(group(2, def.name), group(70, 0), group(3, def.desc), group(72, 65), group(73, pattern.length),
    group(40, pattern.reduce((s, v) => s + Math.abs(v), 0)));
  for (const v of pattern) gs.push(group(49, v), ...(modern ? [group(74, 0)] : []));
  tx.touchArray(table.entries).push(new DxfRecord('LTYPE', gs));
  tx.global = true;
  doc.invalidateHandles();
  return def.name;
}
