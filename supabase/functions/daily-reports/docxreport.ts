// KNF Field Data: the daily field report as a Word document (.docx).
// index.ts works out the contents; this file only lays them out.
import { AlignmentType, ExternalHyperlink, BorderStyle, Document, Footer, HeadingLevel, ImageRun, PageNumber, Packer, Paragraph, ShadingType, Table, TableCell, TableRow, TextRun, WidthType } from 'npm:docx@9.16.2';

export type Img = { bytes: Uint8Array; w: number; h: number; caption: string; type: 'png' | 'jpg' };
export type SiteSection = {
  name: string; sub: string; summary: string[]; posneg: string[]; soils: string[];
  stpRows: string[][]; unitRows: string[][]; sfRows: string[][]; featRows: string[][]; open: string[];
  map: Img | null; userMaps: Img[];
};
export type DailyInput = {
  day: string; dayLong: string; test: boolean; made: string;
  header: [string, string][]; glance: [string, string][]; dayNotes: string[];
  sites: SiteSection[]; bag: string[]; bagMissing: string[][]; open: string[]; photos: Img[]; photosLeft?: number; dups?: string[];
};

const RED = 'CE181E', DARK = '610B0E', GREY = '5D5555', LIGHT = 'F7F4F2', LINE = 'D8CCC8';
const FONT = 'Calibri';
const t = (text: string, o: { bold?: boolean; size?: number; color?: string; italics?: boolean } = {}) => new TextRun({ text, bold: o.bold, size: o.size ?? 21, color: o.color, italics: o.italics, font: FONT });
const p = (runs: TextRun[] | string, o: { after?: number; before?: number; align?: any } = {}) => new Paragraph({ children: typeof runs === 'string' ? [t(runs)] : runs, spacing: { after: o.after ?? 80, before: o.before ?? 0 }, alignment: o.align });
const h = (text: string, level: 1 | 2 | 3) => new Paragraph({
  children: [t(text, { bold: true, size: level === 1 ? 32 : level === 2 ? 26 : 22, color: level === 1 ? DARK : level === 2 ? RED : DARK })],
  heading: level === 1 ? HeadingLevel.HEADING_1 : level === 2 ? HeadingLevel.HEADING_2 : HeadingLevel.HEADING_3,
  spacing: { before: level === 1 ? 0 : level === 2 ? 280 : 180, after: 80 },
  border: level === 2 ? { bottom: { style: BorderStyle.SINGLE, size: 8, color: RED, space: 2 } } : undefined,
});
const bullet = (text: string) => new Paragraph({ children: [t(text)], bullet: { level: 0 }, spacing: { after: 40 } });
const cell = (text: string, o: { head?: boolean; w?: number; fill?: string } = {}) => new TableCell({
  children: String(text ?? '').split('\n').map(line => new Paragraph({ children: [t(line, { bold: o.head, size: 18, color: o.head ? 'FFFFFF' : undefined })], spacing: { after: 0 } })),
  shading: o.head ? { type: ShadingType.CLEAR, color: 'auto', fill: DARK } : o.fill ? { type: ShadingType.CLEAR, color: 'auto', fill: o.fill } : undefined,
  width: o.w ? { size: o.w, type: WidthType.PERCENTAGE } : undefined, margins: { top: 40, bottom: 40, left: 80, right: 80 },
});
function table(head: string[], rows: string[][], widths?: number[]) {
  const tot = widths ? widths.reduce((a, b) => a + b, 0) : head.length, pct = (i: number) => Math.round((widths ? widths[i] : 1) / tot * 100);
  return new Table({
    width: { size: 100, type: WidthType.PERCENTAGE },
    rows: [new TableRow({ tableHeader: true, children: head.map((x, i) => cell(x, { head: true, w: pct(i) })) }),
      ...rows.map((r, k) => new TableRow({ children: r.map((x, i) => cell(x, { w: pct(i), fill: k % 2 ? LIGHT : undefined })) }))],
    borders: { top: { style: BorderStyle.SINGLE, size: 4, color: LINE }, bottom: { style: BorderStyle.SINGLE, size: 4, color: LINE }, left: { style: BorderStyle.SINGLE, size: 4, color: LINE }, right: { style: BorderStyle.SINGLE, size: 4, color: LINE }, insideHorizontal: { style: BorderStyle.SINGLE, size: 4, color: LINE }, insideVertical: { style: BorderStyle.SINGLE, size: 4, color: LINE } },
  });
}
function kv(pairs: [string, string][]) {   // two label/value pairs per row
  const rows: TableRow[] = [];
  for (let i = 0; i < pairs.length; i += 2) rows.push(new TableRow({ children: [pairs[i], pairs[i + 1] || ['', '']].flatMap(([k, v]) => [cell(k, { w: 18, fill: LIGHT }), cell(v, { w: 32 })]) }));
  return new Table({ width: { size: 100, type: WidthType.PERCENTAGE }, rows, borders: { top: { style: BorderStyle.SINGLE, size: 4, color: LINE }, bottom: { style: BorderStyle.SINGLE, size: 4, color: LINE }, left: { style: BorderStyle.SINGLE, size: 4, color: LINE }, right: { style: BorderStyle.SINGLE, size: 4, color: LINE }, insideHorizontal: { style: BorderStyle.SINGLE, size: 4, color: LINE }, insideVertical: { style: BorderStyle.SINGLE, size: 4, color: LINE } } });
}
// an empty ruled box to write in (on screen or after printing)
function writeBox(label: string, lines = 6) {
  return new Table({ width: { size: 100, type: WidthType.PERCENTAGE }, rows: [new TableRow({ children: [new TableCell({
    children: [new Paragraph({ children: [t(label, { bold: true, size: 19, color: GREY })], spacing: { after: 60 } }), ...Array.from({ length: lines }, () => new Paragraph({ children: [t(' ')], spacing: { after: 140 } }))],
    margins: { top: 80, bottom: 80, left: 120, right: 120 } })] })],
    borders: { top: { style: BorderStyle.SINGLE, size: 6, color: GREY }, bottom: { style: BorderStyle.SINGLE, size: 6, color: GREY }, left: { style: BorderStyle.SINGLE, size: 6, color: GREY }, right: { style: BorderStyle.SINGLE, size: 6, color: GREY }, insideHorizontal: { style: BorderStyle.NONE, size: 0, color: 'FFFFFF' }, insideVertical: { style: BorderStyle.NONE, size: 0, color: 'FFFFFF' } } });
}
function image(img: Img, maxW = 640, maxH = 470) {
  const s = Math.min(maxW / img.w, maxH / img.h, 1);
  return [new Paragraph({ children: [new ImageRun({ type: img.type, data: img.bytes, transformation: { width: Math.round(img.w * s), height: Math.round(img.h * s) } })], alignment: AlignmentType.CENTER, spacing: { after: 40 } }),
    new Paragraph({ children: [t(img.caption, { size: 17, color: GREY, italics: true })], alignment: AlignmentType.CENTER, spacing: { after: 160 } })];
}
const gap = () => new Paragraph({ children: [], spacing: { after: 60 } });

export async function dailyDocx(D: DailyInput): Promise<Uint8Array> {
  const body: (Paragraph | Table)[] = [];
  body.push(h('KNF Phase II · Daily Field Report', 1));
  if (D.test) body.push(p([t('TEST MODE DATA: practice records, not project data', { bold: true, color: RED })]));
  body.push(p([t(D.dayLong, { size: 24, bold: true })], { after: 120 }));
  body.push(kv(D.header), gap());
  body.push(h('Day at a glance', 3), table(D.glance.map(g => g[0]), [D.glance.map(g => g[1])]), gap());
  if (D.dups?.length) { body.push(h('Duplicate check', 3)); D.dups.forEach((x, i) => body.push(i && !/older/.test(x) ? bullet(x) : p([t(x, { color: /✓/.test(x) ? GREY : i ? GREY : RED, bold: !/✓/.test(x) && !i })]))); }
  if (D.dayNotes.length) { body.push(h('Notes from the field day', 3)); D.dayNotes.forEach(n => body.push(p(n))); }
  for (const S of D.sites) {
    body.push(h(S.name, 2));
    if (S.sub) body.push(p([t(S.sub, { color: GREY, size: 19 })]));
    S.summary.forEach(x => body.push(p(x)));
    if (S.map) body.push(...image(S.map));
    S.userMaps.forEach(m => body.push(...image(m)));
    body.push(h('Positive and negative', 3)); S.posneg.forEach(x => body.push(p(x)));
    body.push(h('Soils and variation', 3)); S.soils.forEach(x => body.push(p(x)));
    if (S.stpRows.length) { body.push(h('STPs', 3), table(['STP', 'Depth (cmbs)', 'Result', 'Artifacts', 'Soils (top to bottom)', 'Bags', 'Excavator'], S.stpRows, [0.8, 0.7, 0.9, 0.7, 2.8, 1.1, 1])); }
    if (S.unitRows.length) { body.push(h('Units and levels', 3), table(['Unit / EU', 'Level', 'Depth (cmbs)', 'Soil', 'Artifacts', 'Bag', 'Recorded by'], S.unitRows, [1, 0.5, 0.8, 1.6, 0.7, 1, 1])); }
    if (S.sfRows.length) { body.push(h('Special finds', 3), table(['Provenience', 'Description', 'Bag', 'Photo'], S.sfRows, [1.8, 3, 1, 0.5])); }
    if (S.featRows.length) { body.push(h('Features', 3), table(['Feature', 'Unit / level', 'Type', 'Munsell', 'Description', 'Photos'], S.featRows, [0.6, 1.3, 0.9, 0.8, 2, 0.8])); }
    if (S.open.length) { body.push(h('Still open at this site', 3)); S.open.forEach(x => body.push(bullet(x))); }
    body.push(gap(), writeBox(`Field director's notes: ${S.name} (interpretation, soils, conditions, plans)`, 7), gap());
  }
  if (!D.sites.length) body.push(p('No fieldwork records for this day.'));
  body.push(h('End-of-day bag check', 2)); D.bag.forEach(x => body.push(p(x)));
  if (D.bagMissing.length) body.push(table(['Bagged by', 'Bag', 'Provenience', 'Contents'], D.bagMissing, [1, 0.9, 2.4, 1]));
  if (D.open.length) { body.push(h('Still open / to follow up', 2)); D.open.forEach(x => body.push(bullet(x))); }
  if (D.photos.length) { body.push(h('Photos: special finds and features', 2)); D.photos.forEach(ph => body.push(...image(ph, 420, 320))); }
  if (D.photosLeft) body.push(p([t(`${D.photosLeft} photo${D.photosLeft > 1 ? 's' : ''} of special finds and features ${D.photosLeft > 1 ? 'are' : 'is'} not in this report (it would be too large to send). See ${D.photosLeft > 1 ? 'them' : 'it'} in the app.`, { color: GREY, size: 19 })]));
  body.push(gap(), writeBox('Notes for the day / plans for tomorrow', 8));
  body.push(p([t('Made by the KNF Field Data app from the records on the server. Records still saved as unfinished drafts on a phone are not included. The soils and positive/negative summaries are written from the level records; check and edit them.', { size: 16, color: GREY, italics: true })], { before: 160 }));
  const doc = new Document({
    creator: 'KNF Field Data app', title: `KNF daily field report ${D.day}`,
    styles: { default: { document: { run: { font: FONT, size: 21 } } } },
    sections: [{
      properties: { page: { margin: { top: 1000, bottom: 1000, left: 1000, right: 1000 } } },
      footers: { default: new Footer({ children: [new Paragraph({ alignment: AlignmentType.RIGHT, children: [t(`KNF Phase II daily report ${D.day}${D.test ? ' (TEST)' : ''} · made ${D.made} · page `, { size: 15, color: GREY }), new TextRun({ children: [PageNumber.CURRENT], size: 15, color: GREY, font: FONT })] })] }) },
      children: body,
    }],
  });
  return new Uint8Array(await Packer.toBuffer(doc));
}

// natural size of a JPEG or PNG (for placing photos)
export function imageSize(b: Uint8Array): { w: number; h: number; type: 'png' | 'jpg' } | null {
  if (b[0] === 0x89 && b[1] === 0x50) return { w: (b[16] << 24 | b[17] << 16 | b[18] << 8 | b[19]) >>> 0, h: (b[20] << 24 | b[21] << 16 | b[22] << 8 | b[23]) >>> 0, type: 'png' };
  if (b[0] !== 0xff || b[1] !== 0xd8) return null;
  let i = 2;
  while (i + 9 < b.length) {
    if (b[i] !== 0xff) { i++; continue; }
    const m = b[i + 1], len = b[i + 2] << 8 | b[i + 3];
    if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return { h: b[i + 5] << 8 | b[i + 6], w: b[i + 7] << 8 | b[i + 8], type: 'jpg' };
    i += 2 + len;
  }
  return null;
}

// ---------- the duplicate check report ----------
export type DupInput = { day: string; dayLong: string; test: boolean; made: string; appUrl: string;
  pairs: { kind: 'exc' | 'level'; isNew: boolean; site: string; title: string; why: string; rel: string; rows: string[][]; advice: string; ids: [string, string] }[] };
export async function dupDocx(D: DupInput): Promise<Uint8Array> {
  const body: (Paragraph | Table)[] = [];
  body.push(h('KNF Phase II · Duplicate Check', 1));
  if (D.test) body.push(p([t('TEST MODE DATA: practice records, not project data', { bold: true, color: RED })]));
  body.push(p([t(`Run with the daily report for ${D.dayLong}`, { size: 24, bold: true })], { after: 120 }));
  body.push(p('Looks through every STP, unit and level on the server for the same one entered twice: the same STP or unit number (or name) at a site, two STPs less than 2.5 m apart entered the same day, the same level number twice in an STP or subunit, or two levels with exactly the same depths. Each pair shows who entered each record, on which account and device, and when.'));
  const nw = D.pairs.filter(x => x.isNew), old = D.pairs.filter(x => !x.isNew);
  const cnt = (l: typeof D.pairs, r: string) => l.filter(x => x.rel === r).length;
  body.push(table(['', 'Involving today', 'Earlier, still open'], [
    ['STPs / units', String(nw.filter(x => x.kind === 'exc').length), String(old.filter(x => x.kind === 'exc').length)],
    ['Levels', String(nw.filter(x => x.kind === 'level').length), String(old.filter(x => x.kind === 'level').length)],
    ['Different people', String(cnt(nw, 'Different people')), String(cnt(old, 'Different people'))],
    ['Same person, different devices', String(cnt(nw, 'Same person, different devices')), String(cnt(old, 'Same person, different devices'))],
    ['Same person, entered twice', String(cnt(nw, 'Same person, entered twice')), String(cnt(old, 'Same person, entered twice'))]], [2, 1, 1]), gap());
  const pairOut = (x: typeof D.pairs[0]) => {
    body.push(h(x.title, 3));
    body.push(p([t(x.why.charAt(0).toUpperCase() + x.why.slice(1) + '. ', { bold: true }), t(x.rel + '.', { color: x.rel === 'Different people' ? RED : GREY, bold: x.rel === 'Different people' })]));
    body.push(table(['', 'Record 1', 'Record 2'], x.rows, [1.1, 2, 2]));
    body.push(p([t(x.advice, { size: 19 })], { before: 60 }));
    body.push(new Paragraph({ spacing: { after: 160 }, children: [t('Open in the app: ', { size: 18, color: GREY }),
      new ExternalHyperlink({ link: `${D.appUrl}#/rec/${x.ids[0]}`, children: [t('record 1', { size: 18, color: '0563C1' })] }), t('  ·  ', { size: 18, color: GREY }),
      new ExternalHyperlink({ link: `${D.appUrl}#/rec/${x.ids[1]}`, children: [t('record 2', { size: 18, color: '0563C1' })] })] }));
  };
  body.push(h('Involving records entered or edited today', 2));
  if (nw.length) nw.forEach(pairOut); else body.push(p('None found ✓'));
  body.push(h('Earlier, still not sorted out', 2));
  if (old.length) old.forEach(pairOut); else body.push(p('None ✓'));
  body.push(p([t('Nothing is changed or merged automatically. To sort out a pair, open both in the app, keep the right one, move anything only the other has (levels, bag labels, photos), and delete the extra record (staff can delete records entered by others). A pair drops off this list once one record is deleted, renumbered or redug. "Device" is recorded from app version 1.71; records entered before that show "not recorded".', { size: 16, color: GREY, italics: true })], { before: 200 }));
  const doc = new Document({ creator: 'KNF Field Data app', title: `KNF duplicate check ${D.day}`, styles: { default: { document: { run: { font: FONT, size: 21 } } } },
    sections: [{ properties: { page: { margin: { top: 1000, bottom: 1000, left: 1000, right: 1000 } } },
      footers: { default: new Footer({ children: [new Paragraph({ alignment: AlignmentType.RIGHT, children: [t(`KNF duplicate check ${D.day}${D.test ? ' (TEST)' : ''} · made ${D.made} · page `, { size: 15, color: GREY }), new TextRun({ children: [PageNumber.CURRENT], size: 15, color: GREY, font: FONT })] })] }) },
      children: body }] });
  return new Uint8Array(await Packer.toBuffer(doc));
}
