import type { Group } from './groups';

const BINARY_SENTINEL = 'AutoCAD Binary DXF';

export class DxfFormatError extends Error {}

/** Map $DWGCODEPAGE values to WHATWG encoding labels (pre-R2007 files are ANSI, not UTF-8). */
const CODEPAGES: Record<string, string> = {
  ANSI_874: 'windows-874', ANSI_932: 'shift_jis', ANSI_936: 'gbk', ANSI_949: 'euc-kr',
  ANSI_950: 'big5', ANSI_1250: 'windows-1250', ANSI_1251: 'windows-1251',
  ANSI_1252: 'windows-1252', ANSI_1253: 'windows-1253', ANSI_1254: 'windows-1254',
  ANSI_1255: 'windows-1255', ANSI_1256: 'windows-1256', ANSI_1257: 'windows-1257',
  ANSI_1258: 'windows-1258',
};

/** Decode file bytes to text. UTF-8 first (R2007+), else the header's ANSI code page. */
export function decodeDxfBytes(bytes: Uint8Array): string {
  const head = new TextDecoder('latin1').decode(bytes.subarray(0, 22));
  if (head.startsWith(BINARY_SENTINEL)) {
    throw new DxfFormatError('Binary DXF is not supported yet; save the drawing as ASCII DXF.');
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    const latin = new TextDecoder('latin1').decode(bytes.subarray(0, 64 * 1024));
    const m = /\$DWGCODEPAGE\s*\r?\n\s*3\s*\r?\n([^\r\n]+)/i.exec(latin);
    const label = (m && CODEPAGES[m[1].trim().toUpperCase()]) || 'windows-1252';
    return new TextDecoder(label).decode(bytes);
  }
}

/** Split DXF text into group pairs. Codes are trimmed; values keep everything but the line break. */
export function tokenize(text: string): Group[] {
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  // Line boundaries by scanning for \n (a \r before it is dropped): much faster than a regex
  // split on huge files. Old Mac files with bare \r line breaks are rewritten with \n first.
  if (text.indexOf('\n') < 0 && text.indexOf('\r') >= 0) text = text.replace(/\r/g, '\n');
  let cap = 1024, count = 0;
  let starts = new Int32Array(cap), ends = new Int32Array(cap);
  const n = text.length;
  for (let pos = 0; pos <= n; ) {
    let e = text.indexOf('\n', pos);
    if (e < 0) e = n;
    if (count === cap) {
      cap *= 2;
      const s2 = new Int32Array(cap), e2 = new Int32Array(cap);
      s2.set(starts);
      e2.set(ends);
      starts = s2;
      ends = e2;
    }
    starts[count] = pos;
    ends[count++] = e > pos && text.charCodeAt(e - 1) === 13 ? e - 1 : e;
    pos = e + 1;
  }
  // Trailing empty line after the final EOF is normal.
  while (count && ends[count - 1] === starts[count - 1]) count--;
  // Tolerate a dangling line only if the file already ended at EOF.
  if (count % 2 !== 0) count--;
  const out: Group[] = new Array(count / 2);
  for (let i = 0, j = 0; i < count; i += 2, j++) {
    const code = groupCode(text, starts[i], ends[i]);
    if (code === null) throw new DxfFormatError(`Invalid group code "${text.slice(starts[i], ends[i])}" at line ${i + 1}`);
    out[j] = { code, value: text.slice(starts[i + 1], ends[i + 1]) };
  }
  return out;
}

/** The integer group code in text[s, e), spaces allowed around it; null if it isn't one. */
function groupCode(text: string, s: number, e: number): number | null {
  while (s < e && text.charCodeAt(s) <= 32) s++;
  while (e > s && text.charCodeAt(e - 1) <= 32) e--;
  let v = 0;
  const neg = s < e && text.charCodeAt(s) === 45;
  const d0 = neg ? s + 1 : s;
  if (d0 === e) return null;
  for (let i = d0; i < e; i++) {
    const c = text.charCodeAt(i) - 48;
    if (c < 0 || c > 9) {
      // something unusual ("+5", "1e2"): the general rule
      const num = Number(text.slice(s, e));
      return Number.isInteger(num) ? num : null;
    }
    v = v * 10 + c;
  }
  return neg ? -v : v;
}
