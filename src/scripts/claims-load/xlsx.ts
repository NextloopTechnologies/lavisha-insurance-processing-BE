import { inflateRawSync } from 'zlib';

/**
 * Just enough of the .xlsx format to read the client's claims workbook: cell
 * values per sheet, and whether a cell is formatted as a date. No dependency —
 * the repo has no spreadsheet library and the loader runs once.
 *
 * Values are kept as the strings Excel stored. A claim number typed into a
 * number cell comes back as "1.23456789E8" and is turned into digits later,
 * where the loader can tell whether Excel already rounded it.
 */
export type Cell = { value: string; isDate: boolean; isFormula: boolean };
export type Row = { rowNumber: number; cells: Map<number, Cell> };
export type Sheet = { name: string; rows: Row[] };

function unzip(buf: Buffer): Map<string, Buffer> {
  // end of central directory: the last record starting with PK\x05\x06
  let eocd = -1;
  for (let i = buf.length - 22; i >= 0; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('Not an .xlsx file (no zip directory found)');
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const files = new Map<string, Buffer>();
  for (let n = 0; n < count; n++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error('Corrupt zip directory');
    const method = buf.readUInt16LE(p + 10);
    const size = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const local = buf.readUInt32LE(p + 42);
    const name = buf.toString('utf8', p + 46, p + 46 + nameLen);
    const dataStart = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    const raw = buf.subarray(dataStart, dataStart + size);
    files.set(name, method === 8 ? inflateRawSync(raw) : Buffer.from(raw));
    p += 46 + nameLen + extraLen + commentLen;
  }
  return files;
}

const decode = (s: string) =>
  s.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (_, e: string) => {
    if (e[0] === '#') return String.fromCodePoint(e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10));
    return ({ amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" } as Record<string, string>)[e.toLowerCase()];
  });

const attr = (tag: string, name: string) => tag.match(new RegExp(`\\s${name}="([^"]*)"`))?.[1];
const texts = (xml: string) => [...xml.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)].map((m) => decode(m[1])).join('');

const colIndex = (ref: string) => {
  let n = 0;
  for (const ch of ref.match(/^[A-Z]+/)![0]) n = n * 26 + ch.charCodeAt(0) - 64;
  return n - 1;
};

// built-in number formats that are dates
const DATE_FORMAT_IDS = new Set([14, 15, 16, 17, 22, 45, 46, 47]);

export function readWorkbook(buf: Buffer): Sheet[] {
  const files = unzip(buf);
  const read = (path: string) => files.get(path)?.toString('utf8') ?? '';

  const shared = [...read('xl/sharedStrings.xml').matchAll(/<si>([\s\S]*?)<\/si>/g)].map((m) => texts(m[1]));

  const styles = read('xl/styles.xml');
  const customDate = new Set(
    [...styles.matchAll(/<numFmt\s[^>]*>/g)]
      .filter((m) => /[dmy]/i.test(decode(attr(m[0], 'formatCode') ?? '').replace(/"[^"]*"|\[[^\]]*\]/g, '')))
      .map((m) => Number(attr(m[0], 'numFmtId'))),
  );
  const cellXfs = styles.match(/<cellXfs[^>]*>([\s\S]*?)<\/cellXfs>/)?.[1] ?? '';
  const xfIsDate = [...cellXfs.matchAll(/<xf\s[^>]*?\/?>/g)].map((m) => {
    const id = Number(attr(m[0], 'numFmtId') ?? 0);
    return DATE_FORMAT_IDS.has(id) || customDate.has(id);
  });

  const rels = new Map(
    [...read('xl/_rels/workbook.xml.rels').matchAll(/<Relationship\s[^>]*>/g)].map((m) => [attr(m[0], 'Id')!, attr(m[0], 'Target')!]),
  );

  return [...read('xl/workbook.xml').matchAll(/<sheet\s[^>]*>/g)].map((m) => {
    const name = decode(attr(m[0], 'name')!);
    const target = rels.get(attr(m[0], 'r:id')!)!.replace(/^\/?(xl\/)?/, 'xl/');
    const xml = read(target);
    const rows: Row[] = [...xml.matchAll(/<row\s([^>]*?)(?:\/>|>([\s\S]*?)<\/row>)/g)].map((r) => {
      const cells = new Map<number, Cell>();
      for (const c of (r[2] ?? '').matchAll(/<c\s([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
        const tag = ' ' + c[1];
        const inner = c[2] ?? '';
        const type = attr(tag, 't');
        const v = inner.match(/<v>([\s\S]*?)<\/v>/)?.[1];
        let value: string;
        if (type === 's') value = v === undefined ? '' : shared[Number(v)] ?? '';
        else if (type === 'inlineStr') value = texts(inner);
        else value = v === undefined ? '' : decode(v);
        if (value === '') continue;
        cells.set(colIndex(attr(tag, 'r')!), {
          value,
          isDate: type !== 's' && type !== 'str' && !!xfIsDate[Number(attr(tag, 's') ?? 0)],
          isFormula: /<f[\s>]/.test(inner),
        });
      }
      return { rowNumber: Number(attr(' ' + r[1], 'r')), cells };
    });
    return { name, rows };
  });
}
