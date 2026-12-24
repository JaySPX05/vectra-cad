import type { LibreDwg, LibreDwgEx } from '@mlightcad/libredwg-web';

type MainModule = Parameters<typeof LibreDwg.createByWasmInstance>[0];
import type { DxfRecord } from '../dxf/record';
import type { DxfDocument } from '../model/database';

/** DWG version strings (file header) and their releases. */
export const DWG_VERSIONS: Record<string, string> = {
  AC1012: 'R13', AC1014: 'R14', AC1015: 'AutoCAD 2000', AC1018: 'AutoCAD 2004', AC1021: 'AutoCAD 2007',
  AC1024: 'AutoCAD 2010', AC1027: 'AutoCAD 2013', AC1032: 'AutoCAD 2018',
};

/** The 6-byte version tag every DWG starts with (e.g. "AC1032"), or null if this isn't a DWG. */
export function dwgVersion(bytes: Uint8Array): string | null {
  if (bytes.length < 6) return null;
  const tag = String.fromCharCode(...bytes.subarray(0, 6));
  return /^AC1\d{3}$/.test(tag) ? tag : null;
}

export class DwgError extends Error {}

/**
 * Convert DWG bytes to DXF bytes with LibreDWG (GPL-3, compiled to WebAssembly). The DXF keeps
 * the DWG's version, so the rest of the app reads it like any DXF file.
 */
export function convertWithLibreDwg(lib: LibreDwgEx, bytes: Uint8Array): Uint8Array {
  const ver = dwgVersion(bytes);
  if (!ver) throw new DwgError('This is not a DWG file (no AC10xx version header).');
  if (ver < 'AC1012') throw new DwgError(`${ver} (pre-R13) DWG files are not supported; save them in a newer version first.`);
  const ab = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  let out: Uint8Array | null;
  try {
    out = writeDxf(lib, ab);
  } catch (e) {
    const msg = (e as Error).message;
    const hint = /out of bounds|memory|allocation/i.test(msg) ? ' LibreDWG ran out of memory or hit something in this file it cannot decode.' : '';
    throw new DwgError(`LibreDWG could not read this ${DWG_VERSIONS[ver] ?? ver} drawing (${msg}).${hint}`);
  }
  if (!out || out.length < 20) throw new DwgError(`LibreDWG could not convert this ${DWG_VERSIONS[ver] ?? ver} drawing.`);
  return out;
}

/** LibreDWG's error codes below this are warnings (bad CRC, unknown classes...); the DXF is still written. */
const DWG_ERR_CRITICAL = 128;

/**
 * lib.dwg_write_dxf, except that non-critical errors, common in large real-world drawings, still
 * return the DXF (the library's wrapper discards it for any non-zero code).
 */
function writeDxf(lib: LibreDwgEx, ab: ArrayBuffer): Uint8Array | null {
  const mod = (lib as unknown as { wasmInstance: MainModule }).wasmInstance;
  try {
    mod.FS.writeFile('in.dwg', new Uint8Array(ab));
    const err = mod.dwg_write_dxf('in.dwg', 'out.dxf');
    if (err >= DWG_ERR_CRITICAL || !mod.FS.analyzePath('out.dxf', false).exists) return null;
    return mod.FS.readFile('out.dxf');
  } finally {
    for (const f of ['in.dwg', 'out.dxf']) if (mod.FS.analyzePath(f, false).exists) mod.FS.unlink(f);
  }
}

/**
 * Tidy known LibreDWG output gaps. For AutoCAD 2010+ files it writes tables as empty
 * "ACAD_TABLE" records (no groups, no owner); those carry no data, so they're dropped and
 * counted so the user can be told. Everything else is kept as converted.
 */
export function repairLibreDwgDxf(doc: DxfDocument): { emptyTables: number } {
  let emptyTables = 0;
  const prune = (list: DxfRecord[]) => {
    for (let i = list.length - 1; i >= 0; i--) {
      if (list[i].type === 'ACAD_TABLE' && list[i].groups.length === 0) {
        list.splice(i, 1);
        emptyTables++;
      }
    }
  };
  prune(doc.entities);
  for (const b of doc.blocks) prune(b.entities);
  return { emptyTables };
}
