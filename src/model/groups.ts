import { group, type Group } from '../dxf/groups';
import { DxfRecord } from '../dxf/record';
import type { Tx } from '../edit/history';
import type { DxfDocument } from './database';

/**
 * Named groups (GROUP), stored like AutoCAD: GROUP objects in the ACAD_GROUP dictionary of the
 * named object dictionary, each listing its members (340) and whether picking one member selects
 * the group (71). Members carry a reactor (102 {ACAD_REACTORS / 330 group) back to it.
 */
export interface GroupInfo { rec: DxfRecord; name: string; members: DxfRecord[]; selectable: boolean }

const pairs = (d: DxfRecord): { name: string; handle: string }[] => {
  const out: { name: string; handle: string }[] = [];
  const gs = d.groups;
  for (let i = 0; i < gs.length; i++) if (gs[i].code === 3 && (gs[i + 1]?.code === 350 || gs[i + 1]?.code === 360)) out.push({ name: gs[i].value, handle: gs[i + 1].value.trim() });
  return out;
};
const rootDict = (doc: DxfDocument) => doc.objects.find((r) => r.type === 'DICTIONARY') ?? null;
function groupDict(doc: DxfDocument): DxfRecord | null {
  const root = rootDict(doc);
  const e = root && pairs(root).find((p) => p.name.trim().toUpperCase() === 'ACAD_GROUP');
  return e ? doc.byHandle(e.handle) ?? null : null;
}

export function listGroups(doc: DxfDocument): GroupInfo[] {
  const d = groupDict(doc);
  if (!d) return [];
  return pairs(d).map(({ name, handle }) => {
    const rec = doc.byHandle(handle);
    if (!rec || rec.type !== 'GROUP') return null;
    const members = rec.all(340).map((h) => doc.byHandle(h.trim())).filter((x): x is DxfRecord => !!x && doc.entities.includes(x));
    return { rec, name: name.trim(), members, selectable: rec.num(71, 1) !== 0 };
  }).filter((g): g is GroupInfo => !!g);
}

/** Groups an entity belongs to. */
export const groupsOf = (doc: DxfDocument, r: DxfRecord) => listGroups(doc).filter((g) => g.members.includes(r));

/** Picking one member of a selectable group picks them all (AutoCAD PICKSTYLE 1). */
export function expandGroups(doc: DxfDocument, recs: DxfRecord[]): DxfRecord[] {
  if (!doc.objects.some((r) => r.type === 'GROUP')) return recs;
  const out = new Set(recs);
  const gs = listGroups(doc).filter((g) => g.selectable);
  for (const r of recs) for (const g of gs) if (g.members.includes(r)) for (const m of g.members) out.add(m);
  return [...out];
}

function addReactor(r: DxfRecord, h: string, tx: Tx) {
  tx.touch(r);
  const gs = r.groups;
  const start = gs.findIndex((g) => g.code === 102 && g.value.trim() === '{ACAD_REACTORS');
  if (start >= 0) {
    const end = gs.findIndex((g, i) => i > start && g.code === 102 && g.value.trim() === '}');
    gs.splice(end, 0, group(330, h));
    return;
  }
  const at = gs.findIndex((g) => g.code === 5) + 1;
  gs.splice(at, 0, group(102, '{ACAD_REACTORS'), group(330, h), group(102, '}'));
}
function dropReactor(r: DxfRecord, h: string, tx: Tx) {
  tx.touch(r);
  const gs = r.groups;
  const start = gs.findIndex((g) => g.code === 102 && g.value.trim() === '{ACAD_REACTORS');
  if (start < 0) return;
  const end = gs.findIndex((g, i) => i > start && g.code === 102 && g.value.trim() === '}');
  const i = gs.findIndex((g, k) => k > start && k < end && g.code === 330 && g.value.trim() === h);
  if (i >= 0) gs.splice(i, 1);
  if (end - start === 2 && i >= 0) gs.splice(start, 2); // the reactor block is now empty
}

/** Make a named group of entities. Returns null where groups can't be stored (R12 drawings). */
export function createGroup(doc: DxfDocument, name: string, ents: DxfRecord[], tx: Tx, description = ''): DxfRecord | null {
  const root = rootDict(doc);
  if (!doc.isModern || !root || !root.handle) return null;
  const objs = tx.touchArray(doc.objects);
  let gd = groupDict(doc);
  if (!gd) {
    const h = doc.newHandle();
    gd = new DxfRecord('DICTIONARY', [group(5, h), group(330, root.handle), group(100, 'AcDbDictionary'), group(281, 1)]);
    objs.push(gd);
    tx.touch(root);
    root.groups.push(group(3, 'ACAD_GROUP'), group(350, h));
  }
  const h = doc.newHandle();
  const unnamed = name === '*';
  const nm = unnamed ? `*A${listGroups(doc).length + 1}` : name;
  const body: Group[] = [group(5, h), group(102, '{ACAD_REACTORS'), group(330, gd.handle!), group(102, '}'), group(330, gd.handle!), group(100, 'AcDbGroup'),
    group(300, description), group(70, unnamed ? 1 : 0), group(71, 1), ...ents.filter((e) => e.handle).map((e) => group(340, e.handle!))];
  const rec = new DxfRecord('GROUP', body);
  objs.push(rec);
  tx.touch(gd);
  gd.groups.push(group(3, nm), group(350, h));
  for (const e of ents) if (e.handle) addReactor(e, h, tx);
  doc.invalidateHandles();
  return rec;
}

export function addToGroup(g: GroupInfo, ents: DxfRecord[], tx: Tx): number {
  tx.touch(g.rec);
  let n = 0;
  for (const e of ents) {
    if (!e.handle || g.members.includes(e)) continue;
    g.rec.groups.push(group(340, e.handle));
    addReactor(e, g.rec.handle!, tx);
    n++;
  }
  return n;
}
export function removeFromGroup(g: GroupInfo, ents: DxfRecord[], tx: Tx): number {
  tx.touch(g.rec);
  const hs = new Set(ents.filter((e) => g.members.includes(e)).map((e) => e.handle!));
  g.rec.groups = g.rec.groups.filter((x) => !(x.code === 340 && hs.has(x.value.trim())));
  for (const e of ents) if (hs.has(e.handle!)) dropReactor(e, g.rec.handle!, tx);
  return hs.size;
}
/** Remove the group (its members stay in the drawing). */
export function explodeGroup(doc: DxfDocument, g: GroupInfo, tx: Tx): void {
  for (const e of g.members) dropReactor(e, g.rec.handle!, tx);
  const gd = groupDict(doc);
  if (gd) {
    tx.touch(gd);
    const gs = gd.groups;
    const i = gs.findIndex((x, k) => x.code === 350 && x.value.trim() === g.rec.handle && gs[k - 1]?.code === 3);
    if (i > 0) gs.splice(i - 1, 2);
  }
  const objs = tx.touchArray(doc.objects);
  objs.splice(objs.indexOf(g.rec), 1);
  doc.invalidateHandles();
}
export function renameGroup(doc: DxfDocument, g: GroupInfo, name: string, tx: Tx): void {
  const gd = groupDict(doc);
  if (!gd) return;
  tx.touch(gd);
  const gs = gd.groups;
  const i = gs.findIndex((x, k) => x.code === 350 && x.value.trim() === g.rec.handle && gs[k - 1]?.code === 3);
  if (i > 0) gs[i - 1].value = name;
  tx.touch(g.rec);
  g.rec.set(70, 0);
}
export function setSelectable(g: GroupInfo, on: boolean, tx: Tx): void {
  tx.touch(g.rec);
  g.rec.set(71, on ? 1 : 0);
}
