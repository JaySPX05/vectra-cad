import { group } from '../dxf/groups';
import type { DxfDocument } from './database';
import type { Tx } from '../edit/history';
import { setHeaderGroups } from './ucs';

/** Versions a drawing can be saved as ("Save as" in Options). All share the R2000+ DXF structure. */
export const SAVE_VERSIONS = ['AC1032', 'AC1027', 'AC1024', 'AC1021', 'AC1018', 'AC1015'] as const;

/** Entities that only exist from a given version. */
const ENTITY_SINCE: Record<string, string> = { MULTILEADER: 'AC1021', MLEADER: 'AC1021', SECTION: 'AC1021', SURFACE: 'AC1021', SUN: 'AC1021', MESH: 'AC1024', HELIX: 'AC1018' };

/** Groups that only exist from a given version: true colour, colour book name, transparency (2004+). */
const GROUPS_SINCE: [number, string][] = [[420, 'AC1018'], [430, 'AC1018'], [440, 'AC1021']];

/**
 * Change a drawing's DXF version up or down (R2000 to 2018), as one undoable step. Groups the
 * target version doesn't know are removed; entities it doesn't know are kept but reported.
 * R12 drawings use a different structure and are not converted.
 */
export function convertVersion(doc: DxfDocument, target: string, tx: Tx): { ok: boolean; warnings: string[] } {
  const from = doc.version;
  const warnings: string[] = [];
  if (from === target) return { ok: true, warnings };
  if (from < 'AC1015' || target < 'AC1015') {
    return { ok: false, warnings: ['R12–R14 drawings have a different structure; only AutoCAD 2000–2018 versions can be converted.'] };
  }
  tx.global = true;
  setHeaderGroups(doc, '$ACADVER', [group(1, target)], tx);
  if (target < from) {
    const drop = GROUPS_SINCE.filter(([, since]) => target < since).map(([c]) => c);
    const newer = new Map<string, number>();
    for (const r of doc.allRecords()) {
      if (drop.length && r.groups.some((g) => drop.includes(g.code))) {
        tx.touch(r);
        r.groups = r.groups.filter((g) => !drop.includes(g.code));
      }
      const since = ENTITY_SINCE[r.type];
      if (since && target < since) newer.set(r.type, (newer.get(r.type) ?? 0) + 1);
    }
    if (drop.includes(420)) warnings.push('True colours were replaced by their nearest index colour where one was stored.');
    for (const [t, n] of newer) warnings.push(`${n} ${t} object(s) are newer than this version and may not open in older programs.`);
  }
  return { ok: true, warnings };
}
