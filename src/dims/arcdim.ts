import { group, type Group } from '../dxf/groups';
import { DxfRecord, type Vec3 } from '../dxf/record';
import type { DxfDocument } from '../model/database';
import type { Tx } from '../edit/history';
import { ensureLayer, make, type NewProps } from '../edit/create';
import { Out, type Part } from './build';
import { arrowParts } from './arrows';
import { createAnonymousBlock } from './create';
import { dimLabel } from './format';
import type { DimStyle } from './style';

type P = [number, number];
const TAU = Math.PI * 2;
const dirOf = (a: number): P => [Math.cos(a), Math.sin(a)];
const at = (c: P, r: number, a: number): P => [c[0] + Math.cos(a) * r, c[1] + Math.sin(a) * r];
const readable = (a: number) => {
  a = ((a % TAU) + TAU) % TAU;
  return a > Math.PI / 2 + 1e-9 && a <= (3 * Math.PI) / 2 + 1e-9 ? a - Math.PI : a;
};

export interface ArcDimSpec {
  /** Arc centre and radius (WCS, in the XY plane). */
  c: P;
  r: number;
  /** Counter-clockwise start and end angles (radians) of the part measured. */
  a0: number;
  a1: number;
  /** A point the dimension arc passes through. */
  loc: P;
  /** True when only part of the arc is measured (DIMARC Partial). */
  partial?: boolean;
  text?: string;
  /** Text rotation in degrees (group 53). */
  textAngle?: number;
}

/**
 * DIMARC: an ARC_DIMENSION (AutoCAD 2006+ DXF, like AutoCAD writes it) with its graphics in an
 * anonymous block: extension lines along the radii, a dimension arc with arrows, and the length
 * with the arc symbol (DIMARCSYM: 0 before the text, 1 above it, 2 none).
 */
export function newArcDimension(doc: DxfDocument, spec: ArcDimSpec, st: DimStyle, props: NewProps, tx: Tx): DxfRecord {
  const g = arcDimGraphics(doc, spec, st);
  ensureLayer(doc, 'Defpoints', tx, 7);
  const rec = make(doc, 'ARC_DIMENSION', 'AcDbDimension', g.body, props);
  rec.set(2, createAnonymousBlock(doc, '*D', g.ents, tx));
  return rec;
}

/** The graphics and the entity groups of an arc length dimension (nothing is added to the drawing). */
export function arcDimGraphics(doc: DxfDocument, spec: ArcDimSpec, st: DimStyle): { ents: DxfRecord[]; body: Group[]; length: number } {
  const { c, r } = spec;
  const a0 = ((spec.a0 % TAU) + TAU) % TAU;
  let sweep = (((spec.a1 - spec.a0) % TAU) + TAU) % TAU;
  if (sweep < 1e-12) sweep = TAU;
  const a1 = a0 + sweep;
  const length = r * sweep;
  const V = st.v;
  const num = (k: string) => Number(V[k]) || 0;
  const out = new Out(doc, [0, 0, 1], 0, st);
  if (spec.textAngle !== undefined) out.textAngle = (spec.textAngle * Math.PI) / 180;
  const dimPart: Part = { color: num('DIMCLRD'), ltype: String(V.DIMLTYPE || ''), lw: Number(V.DIMLWD ?? -2) };
  const extPart: Part = { color: num('DIMCLRE'), ltype: '', lw: Number(V.DIMLWE ?? -2) };
  const txtPart: Part = { color: num('DIMCLRT'), ltype: '', lw: -2 };
  const Rd = Math.hypot(spec.loc[0] - c[0], spec.loc[1] - c[1]) || r;
  const outward = Rd >= r ? 1 : -1;
  for (const a of [a0, a1]) {
    const s = r + outward * st.exo, e = Rd + outward * st.exe;
    if ((e - s) * outward > 0) out.line(at(c, s, a), at(c, e, a), extPart);
  }
  out.arc(c, Rd, a0, a1, dimPart);
  const arrowName = String((num('DIMSAH') ? V.DIMBLK1 : V.DIMBLK) ?? '');
  const tip0 = at(c, Rd, a0), tip1 = at(c, Rd, a1);
  if (arrowParts(arrowName).length) {
    out.arrow(tip0, dirOf(a0 + Math.PI / 2), arrowName, st.asz, dimPart);
    out.arrow(tip1, dirOf(a1 - Math.PI / 2), arrowName, st.asz, dimPart);
  }
  const sym = num('DIMARCSYM');
  const value = dimLabel(length, 'linear', st, spec.text);
  const label = sym === 0 ? `\\U+2312${value}` : value;
  const mid = a0 + sweep / 2;
  const textPos = at(c, Rd + outward * (st.gap + st.txt / 2), mid);
  out.text(textPos, readable(mid - Math.PI / 2), label, txtPart);
  if (sym === 1) out.text(at(c, Rd + outward * (st.gap + st.txt * 1.6), mid), readable(mid - Math.PI / 2), '\\U+2312', txtPart);
  out.defpoint([tip0[0], tip0[1], 0]);
  out.defpoint([tip1[0], tip1[1], 0]);

  const p13 = at(c, r, a0), p14 = at(c, r, a1), def10 = at(c, Rd, mid);
  const pt = (code: number, p: P): Group[] => [group(code, p[0]), group(code + 10, p[1]), group(code + 20, 0)];
  const body: Group[] = [
    group(280, 0), group(2, '*D0'), ...pt(10, def10), ...pt(11, textPos), group(70, 5 | 32), group(71, 5), group(42, length),
    group(73, 0), group(74, 0), group(75, 0), group(1, spec.text ?? ''),
  ];
  if (spec.textAngle !== undefined) body.push(group(53, spec.textAngle));
  body.push(group(3, st.name), group(100, 'AcDbArcDimension'), ...pt(13, p13), ...pt(14, p14), ...pt(15, c),
    group(70, spec.partial ? 1 : 0), group(40, a0), group(41, a1 % TAU), group(71, 0), ...pt(16, p13), ...pt(17, p14));
  return { ents: out.ents, body, length };
}

export type { Vec3 };
