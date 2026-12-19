import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { inflateSync } from 'node:zlib';
import type { Font } from '@pdf-lib/fontkit';

/**
 * Builds the sample documents of the demonstration:
 *
 *   npx tsx demo/build-documents.ts
 *
 * One request for proposals and four proposals. The foundation, its library and the suppliers
 * are invented. The request and the first proposal also exist in a modified version that
 * differs in one character: 90 days of support instead of 30, $19,000 instead of $15,000.
 *
 * The script writes the PDF files object by object and without compression. The result depends
 * only on this file and the fonts, not on the clock, the machine or a zlib version, and one
 * changed character on a page is one changed byte in the file.
 *
 * Fonts: Source Serif 4, Hanken Grotesk, Spectral and IBM Plex Sans under the SIL Open Font
 * License 1.1, from the Fontsource packages.
 */

// Fonts --------------------------------------------------------------------------------------

const require = createRequire(import.meta.url);
const fontkit = require('@pdf-lib/fontkit') as typeof import('@pdf-lib/fontkit');

const FIRST_CODE = 32;
/** The characters of the codes 32 to 255 in WinAnsiEncoding, as far as these texts need them. */
const CHARACTERS = Array.from({ length: 224 }, (_, index) => String.fromCharCode(FIRST_CODE + index));
CHARACTERS.splice(145 - FIRST_CODE, 5, '‘', '’', '“', '”', '•');
CHARACTERS[160 - FIRST_CODE] = ' '; // fontkit cannot measure the no-break space of some fonts

class Face {
  readonly name: string;
  readonly font: Font;
  readonly program: Buffer;
  /** Advance width of each character in thousandths of the font size. */
  readonly widths: number[];

  constructor(family: string, weight: 400 | 600, slope: 'normal' | 'italic' = 'normal') {
    const woff = readFileSync(require.resolve(`@fontsource/${family}/files/${family}-latin-${weight}-${slope}.woff`));
    this.font = fontkit.create(woff);
    this.name = this.font.postscriptName!;
    this.program = trueType(woff);
    this.widths = CHARACTERS.map((character) => {
      const glyph = this.font.glyphForCodePoint(character.charCodeAt(0));
      return this.#scale(glyph.advanceWidth);
    });
  }

  /**
   * Codes, widths and kerning of a line. Digits are never kerned, so one digit can replace
   * another. A no-break space keeps two words on one line and is an ordinary space in the file.
   */
  shape(text: string): { code: number; width: number; kern: number }[] {
    const plain = text.replaceAll('\u00a0', ' ');
    const { glyphs, positions } = this.font.layout(plain, { liga: false, clig: false, calt: false });
    if (glyphs.length !== plain.length) throw new Error(`Not one glyph for each character: ${plain}`);
    return [...plain].map((character, index) => {
      const position = CHARACTERS.indexOf(character);
      if (position === -1 || glyphs[index]!.id === 0) throw new Error(`${this.name} cannot show ${character}`);
      const digit = /\d/.test(plain.slice(index, index + 2));
      const kern = digit ? 0 : this.#scale(positions[index]!.xAdvance - glyphs[index]!.advanceWidth);
      return { code: FIRST_CODE + position, width: this.widths[position]!, kern };
    });
  }

  width(text: string, size: number): number {
    return (this.shape(text).reduce((sum, { width, kern }) => sum + width + kern, 0) * size) / 1000;
  }

  /** The operand of the PDF operator TJ: strings with kerning between them. */
  encode(text: string): string {
    const codes = this.shape(text).map(({ code, kern }) => {
      const character = code > 126 ? `\\${code.toString(8)}` : String.fromCharCode(code).replace(/[()\\]/, '\\$&');
      return kern === 0 ? character : `${character})${-kern}(`;
    });
    return `[(${codes.join('')})]`;
  }

  #scale(units: number): number {
    return Math.round((units * 1000) / this.font.unitsPerEm);
  }
}

/** Unpacks a WOFF file into a TrueType font with the tables that a PDF viewer needs. */
function trueType(woff: Buffer): Buffer {
  const needed = ['cmap', 'glyf', 'head', 'hhea', 'hmtx', 'loca', 'maxp'];
  const tables = Array.from({ length: woff.readUInt16BE(12) }, (_, index) => {
    const entry = woff.subarray(44 + index * 20, 64 + index * 20);
    const start = entry.readUInt32BE(4);
    const packed = woff.subarray(start, start + entry.readUInt32BE(8));
    return {
      tag: entry.toString('latin1', 0, 4),
      bytes: packed.length < entry.readUInt32BE(12) ? inflateSync(packed) : packed,
      checksum: entry.readUInt32BE(16),
    };
  }).filter(({ tag }) => needed.includes(tag));

  const directory = Buffer.alloc(12 + tables.length * 16);
  const power = Math.floor(Math.log2(tables.length));
  directory.writeUInt32BE(0x00010000, 0);
  directory.writeUInt16BE(tables.length, 4);
  directory.writeUInt16BE(16 << power, 6);
  directory.writeUInt16BE(power, 8);
  directory.writeUInt16BE((tables.length - (1 << power)) * 16, 10);
  let offset = directory.length;
  for (const [index, { tag, bytes, checksum }] of tables.entries()) {
    const entry = directory.subarray(12 + index * 16);
    entry.write(tag, 'latin1');
    entry.writeUInt32BE(checksum, 4);
    entry.writeUInt32BE(offset, 8);
    entry.writeUInt32BE(bytes.length, 12);
    offset += Math.ceil(bytes.length / 4) * 4;
  }
  return Buffer.concat([directory, ...tables.flatMap(({ bytes }) => [bytes, Buffer.alloc(-bytes.length & 3)])]);
}

const serif = new Face('source-serif-4', 400);
const serifStrong = new Face('source-serif-4', 600);
const hanken = new Face('hanken-grotesk', 400);
const hankenStrong = new Face('hanken-grotesk', 600);
const spectral = new Face('spectral', 400);
const spectralStrong = new Face('spectral', 600);
const spectralItalic = new Face('spectral', 400, 'italic');
const plex = new Face('ibm-plex-sans', 400);
const plexStrong = new Face('ibm-plex-sans', 600);

// Text ---------------------------------------------------------------------------------------

type Style = { face: Face; strong: Face; size: number; leading: number; ink: string };
type Piece = { text: string; face: Face };

const style = (face: Face, size: number, leading: number, ink: string, strong = face): Style => ({
  face,
  strong,
  size,
  leading,
  ink,
});

const measure = (pieces: readonly Piece[], size: number): number =>
  pieces.reduce((sum, { text, face }) => sum + face.width(text, size), 0);

/** Splits text at its spaces. `**Strong**` text can start or end inside a word. */
function splitWords(text: string, { face, strong }: Style): Piece[][] {
  const words: Piece[][] = [[]];
  for (const [index, part] of text.split('**').entries()) {
    for (const [position, word] of part.split(' ').entries()) {
      if (position > 0) words.push([]);
      if (word) words.at(-1)!.push({ text: word, face: index % 2 === 1 ? strong : face });
    }
  }
  return words;
}

function joinWords(words: readonly Piece[][]): Piece[] {
  const line: Piece[] = [];
  for (const [index, word] of words.entries()) {
    for (const [position, { text, face }] of word.entries()) {
      const spaced = index > 0 && position === 0 ? ` ${text}` : text;
      const last = line.at(-1);
      if (last?.face === face) last.text += spaced;
      else line.push({ text: spaced, face });
    }
  }
  return line;
}

/** Breaks a paragraph where the squared gaps at the line ends add up to the least. */
function breakLines(text: string, style: Style, width: number): Piece[][] {
  const words = splitWords(text, style);
  const widths = words.map((word) => measure(word, style.size));
  const space = style.face.width(' ', style.size);
  const best: { cost: number; end: number }[] = [];
  best[words.length] = { cost: 0, end: words.length };
  for (let start = words.length - 1; start >= 0; start -= 1) {
    best[start] = { cost: Infinity, end: start + 1 };
    let line = -space;
    for (let end = start + 1; end <= words.length; end += 1) {
      line += space + widths[end - 1]!;
      if (line > width && end > start + 1) break;
      // The last line may be short, but a single short word looks lost.
      const gap = end < words.length ? width - line : Math.max(0, width / 3 - line);
      const cost = gap ** 2 + best[end]!.cost;
      if (cost < best[start]!.cost) best[start] = { cost, end };
    }
  }
  const lines: Piece[][] = [];
  for (let start = 0; start < words.length; start = best[start]!.end) {
    lines.push(joinWords(words.slice(start, best[start]!.end)));
  }
  return lines;
}

// Pages --------------------------------------------------------------------------------------

/** A4 in points. Positions on a page are measured from its top left corner. */
const PAGE = { width: 595.28, height: 841.89 } as const;
const LAST_BASELINE = 780;

const number = (value: number): string => String(Math.round(value * 100) / 100);
const colour = (ink: string): string =>
  [1, 3, 5].map((at) => String(Math.round((parseInt(ink.slice(at, at + 2), 16) / 255) * 1000) / 1000)).join(' ');

class Page {
  readonly faces = new Set<Face>();
  readonly operators: string[] = [];

  /** One line of text that starts at, is centred on or ends at `x`. */
  line(text: string, style: Style, x: number, baseline: number, align: 'left' | 'centre' | 'right' = 'left'): void {
    const pieces = joinWords(splitWords(text, style));
    const width = measure(pieces, style.size);
    this.print(pieces, style, x - { left: 0, centre: width / 2, right: width }[align], baseline);
  }

  print(pieces: readonly Piece[], { size, ink }: Style, x: number, baseline: number): void {
    const shown = pieces.map(({ text, face }) => {
      this.faces.add(face);
      return `/${face.name} ${number(size)} Tf ${face.encode(text)} TJ`;
    });
    this.operators.push(`${colour(ink)} rg BT ${number(x)} ${number(PAGE.height - baseline)} Td ${shown.join(' ')} ET`);
  }

  box(x: number, y: number, width: number, height: number, ink: string): void {
    const corner = [x, PAGE.height - y - height, width, height].map(number).join(' ');
    this.operators.push(`${colour(ink)} rg ${corner} re f`);
  }
}

/** A column of text. `y` is the baseline of its next line. */
class Column {
  readonly page: Page;
  readonly x: number;
  readonly width: number;
  y: number;

  constructor(page: Page, x: number, width: number, y: number) {
    this.page = page;
    this.x = x;
    this.width = width;
    this.y = y;
  }

  write(text: string, style: Style): this {
    for (const line of breakLines(text, style, this.width)) {
      if (this.y > LAST_BASELINE) throw new Error(`No room on the page for: ${text}`);
      this.page.print(line, style, this.x, this.y);
      this.y += style.leading;
    }
    return this;
  }

  gap(points: number): this {
    this.y += points;
    return this;
  }

  /** Texts next to each other on one baseline. The column continues below the longest. */
  cells(widths: readonly number[], texts: readonly string[], style: Style): this {
    let x = this.x;
    const ends = texts.map((text, index) => {
      const cell = new Column(this.page, x, widths[index]!, this.y);
      x += widths[index]!;
      return cell.write(text, style).y;
    });
    this.y = Math.max(...ends);
    return this;
  }

  /** A paragraph with a bullet or a number in front. */
  item(marker: string, text: string, style: Style, indent: number): this {
    return this.cells([indent, this.width - indent], [marker, text], style);
  }

  /** Rows of cells between thin lines. */
  table(
    widths: readonly number[],
    rows: readonly (readonly string[])[],
    style: Style,
    padding: number,
    ink: string,
  ): this {
    const rise = (style.leading + padding + style.size * 0.58) / 2; // puts the text in the middle
    for (const row of rows) {
      this.page.box(this.x, this.y - rise, this.width, 0.4, ink);
      this.cells(widths, row, style).gap(padding);
    }
    this.page.box(this.x, this.y - rise, this.width, 0.4, ink);
    return this;
  }
}

const DISCLAIMER = 'Sample document for a demonstration. The organisations are invented.';

/** Every page ends with the same notice and its number. */
function footers(pages: readonly Page[], style: Style, left: number, right: number): void {
  for (const [index, page] of pages.entries()) {
    page.line(DISCLAIMER, style, left, 804);
    page.line(`Page ${index + 1} of ${pages.length}`, style, right, 804, 'right');
  }
}

// PDF ----------------------------------------------------------------------------------------

type Properties = { title: string; author: string; date: string };

/** A list of numbered objects, the position of each in the file, and a trailer. */
function writePdf(pages: readonly Page[], { title, author, date }: Properties): Buffer {
  const objects: Buffer[] = [];
  const add = (dictionary: string, stream?: Buffer): string => {
    const body = stream
      ? [Buffer.from(`<< /Length ${stream.length}${dictionary} >>\nstream\n`), stream, Buffer.from('\nendstream')]
      : [Buffer.from(dictionary)];
    objects.push(Buffer.concat(body));
    return `${objects.length} 0 R`;
  };

  const tree = add('');
  const preferences = '/Lang (en-GB) /ViewerPreferences << /DisplayDocTitle true >>';
  const catalog = add(`<< /Type /Catalog /Pages ${tree} ${preferences} >>`);
  const info = add(
    `<< /Title (${title}) /Author (${author}) /Subject (${DISCLAIMER}) /Creator (demo/build-documents.ts) ` +
      `/Producer (Qalyp Proof) /CreationDate (D:${date}) /ModDate (D:${date}) >>`,
  );
  const fonts = [...new Set(pages.flatMap((page) => [...page.faces]))].map(({ name, font, program, widths }) => {
    const { minX, minY, maxX, maxY } = font.bbox;
    const scale = (...units: number[]): string =>
      units.map((unit) => number((unit * 1000) / font.unitsPerEm)).join(' ');
    const file = add(` /Length1 ${program.length}`, program);
    const descriptor = add(
      `<< /Type /FontDescriptor /FontName /${name} /Flags ${font.italicAngle === 0 ? 32 : 96} ` +
        `/FontBBox [${scale(minX, minY, maxX, maxY)}] /ItalicAngle ${number(font.italicAngle)} ` +
        `/Ascent ${scale(font.ascent)} /Descent ${scale(font.descent)} /CapHeight ${scale(font.capHeight)} ` +
        `/StemV 80 /FontFile2 ${file} >>`,
    );
    const reference = add(
      `<< /Type /Font /Subtype /TrueType /BaseFont /${name} /Encoding /WinAnsiEncoding ` +
        `/FirstChar ${FIRST_CODE} /LastChar 255 /Widths [${widths.join(' ')}] /FontDescriptor ${descriptor} >>`,
    );
    return `/${name} ${reference}`;
  });
  const kids = pages.map((page) => {
    const contents = add('', Buffer.from(page.operators.join('\n')));
    return add(`<< /Type /Page /Parent ${tree} /Contents ${contents} >>`);
  });
  objects[0] = Buffer.from(
    `<< /Type /Pages /Kids [${kids.join(' ')}] /Count ${kids.length} /MediaBox [0 0 ${PAGE.width} ${PAGE.height}] ` +
      `/Resources << /Font << ${fonts.join(' ')} >> >> >>`,
  );

  // The four high bytes tell other programs that this is a binary file.
  const parts = [Buffer.from('%PDF-1.7\n%\xe2\xe3\xcf\xd3\n', 'latin1')];
  let offset = parts[0]!.length;
  const entries = objects.map((body, index) => {
    const part = Buffer.concat([Buffer.from(`${index + 1} 0 obj\n`), body, Buffer.from('\nendobj\n')]);
    const entry = `${String(offset).padStart(10, '0')} 00000 n \n`;
    parts.push(part);
    offset += part.length;
    return entry;
  });
  parts.push(
    Buffer.from(
      `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${entries.join('')}` +
        `trailer\n<< /Size ${objects.length + 1} /Root ${catalog} /Info ${info} >>\nstartxref\n${offset}\n%%EOF\n`,
    ),
  );
  return Buffer.concat(parts);
}

// Openwissel Foundation: request for proposals -----------------------------------------------

const REFERENCE = 'RFP-2026-07';
const PROPOSAL_DATE = '20261219090000Z';

function requirements(supportPeriod: string): Buffer {
  const [ink, muted, accent, line] = ['#1f2328', '#5c656e', '#1f4d46', '#c8ced2'];
  const [left, right, main] = [62, 533.28, 192];
  const body = style(serif, 9.9, 14.2, ink, serifStrong);
  const heading = style(serifStrong, 9.9, 14.2, accent);
  const note = style(serif, 8, 12, muted);

  const pages = [new Page(), new Page()] as const;
  for (const page of pages) {
    page.line('Openwissel Foundation', { ...heading, size: 11 }, left, 58);
    page.line(`Request for proposals ${REFERENCE}`, { ...note, size: 8.6 }, right, 58, 'right');
    page.box(left, 68, right - left, 0.9, accent);
  }
  pages[0].line('Request for proposals', style(serif, 28, 28, ink), left, 120);
  pages[0].line(
    'Security review and maintenance of the libfarthing payments library',
    style(serif, 13.5, 14, muted),
    left,
    145,
  );
  pages[0].box(left, 161, right - left, 0.4, line);
  for (const [x, label, value] of [
    [left, 'Issued', '18 December 2026'],
    [main, 'Contract', 'Fixed price'],
    [main + 120, 'Work starts', '18 January 2027'],
    [main + 240, 'Final report', '19 March 2027'],
  ] as const) {
    pages[0].line(label, note, x, 178);
    pages[0].line(`**${value}**`, body, x, 192);
  }
  pages[0].box(left, 202, right - left, 0.4, line);

  let cursor = new Column(pages[0], left, right - left, 228);
  let sections = 0;
  /** The number and the title stand in the margin, the text in the main column. */
  const section = (title: string, write: (text: Column) => void): void => {
    sections += 1;
    cursor.page.line(String(sections), heading, left, cursor.y);
    cursor.page.line(title, heading, left + 17, cursor.y);
    const text = new Column(cursor.page, main, right - main, cursor.y);
    write(text);
    cursor.y = text.y + 11.5;
  };

  section('Background', (text) => {
    text.write(
      'Openwissel Foundation maintains open-source software for everyday payments. Shops, clubs and wallet developers use its library, libfarthing, to create payment requests, to build and sign transactions and to check incoming payments.',
      body,
    );
    text
      .gap(4)
      .write(
        'Version 3.0 replaces the transaction builder and the key handling code. Before the release the foundation wants an independent security review, corrections for the problems that the review finds, and a maintainer for the period after acceptance.',
        body,
      );
  });
  section('Scope', (text) => {
    text
      .write('The review covers release candidate 3.0.0-rc.2 at the commit that is named in the contract:', body)
      .gap(2);
    text.item('•', 'generation, derivation and storage of keys', body, 11);
    text.item('•', 'construction and signing of transactions', body, 11);
    text.item('•', 'parsing of payment requests and other untrusted input', body, 11);
    text.item('•', 'calculation of amounts, fees and rounding', body, 11);
    text.item('•', 'build scripts and third-party dependencies', body, 11);
    text
      .gap(2)
      .write('The example applications, the website and services run by users of the library are out of scope.', body);
  });
  section('Deliverables', (text) => {
    text.write('**Review plan.** Threat model, methods and order of work.', body);
    text
      .gap(3)
      .write(
        '**Draft report.** Every finding with its severity, the affected code, steps to reproduce it and a recommended correction.',
        body,
      );
    text
      .gap(3)
      .write('**Corrections.** Patches with regression tests for all findings that are rated critical or high.', body);
    text
      .gap(3)
      .write(
        '**Final report.** Result of the retest and status of every finding. The foundation will publish it.',
        body,
      );
  });
  section('Acceptance', (text) => {
    text.write(
      'The foundation accepts the work in writing when all critical and high findings are corrected and retested, the test suite passes on every supported platform and the final report is complete. It answers each delivery within five working days and gives reasons when it asks for changes.',
      body,
    );
  });
  section('Support period', (text) => {
    text.write(
      `The supplier maintains the reviewed code for **${supportPeriod}** after acceptance. During this time it answers security reports within two working days, corrects defects in its own patches and updates dependencies that publish a security fix. The fixed price includes this work.`,
      body,
    );
  });

  cursor = new Column(pages[1], left, right - left, 104);
  section('Schedule', (text) => {
    const dates = [
      ['8 January 2027', 'Contract award'],
      ['18 January 2027', 'Work starts'],
      ['22 January 2027', 'Review plan'],
      ['19 February 2027', 'Draft report'],
      ['12 March 2027', 'Corrections and retest'],
      ['19 March 2027', 'Final report'],
    ];
    text.table([106, 235], dates, body, 3.8, line);
  });
  section('Your proposal', (text) => {
    text.write(
      'Describe your approach, your team and your schedule. State the price, your conditions and how long the offer is valid. Name any interest that could affect your independence. Use roles instead of personal names.',
      body,
    );
  });
  section('Price and terms', (text) => {
    text.write(
      'Offer one fixed price in US dollars, excluding taxes, for the complete scope and the support period. The foundation pays 40% when it approves the review plan and 60% on acceptance, each within two weeks of the invoice.',
      body,
    );
    text
      .gap(4)
      .write(
        'Patches are contributed under the licence of the library, Apache License\u00a02.0. Findings stay confidential until the foundation publishes the final report.',
        body,
      );
  });
  section('Evaluation', (text) => {
    text
      .write('Three members of the technical committee score every proposal on their own before they discuss it.', body)
      .gap(6);
    const criteria = [
      ['35%', '**Approach**', 'Coverage of the scope, methods and evidence'],
      ['25%', '**Team**', 'Roles and experience with similar code'],
      ['25%', '**Price**', 'Total for the complete scope'],
      ['15%', '**Support**', 'Response, continuity and handover'],
    ];
    text.table([40, 66, 235], criteria, body, 3.8, line);
  });
  section('How to submit', (text) => {
    text.item('1', 'Open your invitation in Qalyp Proof and add one PDF file of at most two pages.', body, 14);
    text
      .gap(2)
      .item(
        '2',
        'Seal the proposal before the deadline. The deadline is sealed together with this document. The time of the Zcash block that contains your record decides whether you were on time.',
        body,
        14,
      );
    text
      .gap(2)
      .item('3', 'You can seal a new version until the deadline. The last version that is on time counts.', body, 14);
    text
      .gap(4)
      .write('Your browser encrypts the proposal. The foundation receives it after the round has closed.', body);
  });
  section('Contact', (text) => {
    text.write(
      'Procurement coordinator, procurement@openwissel.example. Questions and answers go to all invited suppliers.',
      body,
    );
  });

  for (const page of pages) page.box(left, 789, right - left, 0.4, line);
  footers(pages, note, left, right);
  return writePdf(pages, {
    title: `Request for proposals ${REFERENCE}`,
    author: 'Openwissel Foundation',
    date: '20261218090000Z',
  });
}

// Pewter Latch Security: proposal ------------------------------------------------------------

function pewterLatch(price: string): Buffer {
  const [ink, muted, accent, pale, tint, line] = ['#222a33', '#667180', '#35516e', '#a9b9c9', '#edf1f5', '#cfd7df'];
  const [left, right] = [54, 541.28];
  const body = style(hanken, 9.9, 14.8, ink, hankenStrong);
  const heading = style(hankenStrong, 13, 21, accent);
  const title = style(hankenStrong, 23, 27, ink);
  const note = style(hanken, 8.2, 12, muted);

  const pages = [new Page(), new Page()] as const;
  const [first, second] = pages;
  first.box(0, 0, PAGE.width, 164, tint);
  first.line('Pewter Latch Security', style(hankenStrong, 12, 14, accent), left, 54);
  first.line('Proposal, December 2026', { ...note, size: 9 }, right, 54, 'right');
  first.line('Security review and maintenance', title, left, 103);
  first.line('of libfarthing', title, left, 130);
  first.line(`For Openwissel Foundation, in reply to ${REFERENCE}`, { ...note, size: 10 }, left, 150);
  const fact = style(hankenStrong, 11, 14, ink);
  for (const [x, label, value, look] of [
    [left, 'Fixed price, US dollars', price, style(hankenStrong, 22, 22, accent)],
    [left + 156, 'Work starts', '18 January 2027', fact],
    [left + 270, 'Final report', '19 March 2027', fact],
    [left + 384, 'Offer valid until', '29 January 2027', fact],
  ] as const) {
    first.line(label, note, x, 188);
    first.line(value, look, x, 213);
  }
  first.box(left, 228, right - left, 0.6, line);

  let cursor = new Column(first, left, right - left, 258);
  const prose = (title: string, ...paragraphs: string[]): void => {
    cursor.write(title, heading);
    const text = new Column(cursor.page, left, 424, cursor.y);
    for (const paragraph of paragraphs) text.write(paragraph, body).gap(5);
    cursor.y = text.y + 9;
  };
  const pairs = (title: string, rows: readonly (readonly [string, string, string, string])[]): void => {
    cursor.write(title, heading);
    for (const [name, text, otherName, otherText] of rows) {
      const start = new Column(cursor.page, left, 236, cursor.y);
      const end = new Column(cursor.page, left + 251.28, 236, cursor.y);
      start.write(`**${name}**`, body).write(text, body);
      end.write(`**${otherName}**`, body).write(otherText, body);
      cursor.y = Math.max(start.y, end.y) + 6;
    }
    cursor.gap(8);
  };

  prose(
    'Understanding of the task',
    'Version 3.0 of libfarthing replaces the code that builds transactions and the code that handles keys. These are the parts where a small mistake can cost users money, so they need a review by people who did not write them.',
    'You ask for a review plan, a draft report, corrections and a final report, followed by maintenance after acceptance. We have checked the scope, the acceptance terms and the schedule in your request and accept them without changes.',
  );
  const stages = [
    [
      '**Plan**',
      'We agree the threat model and the exact commit with your maintainers. Key handling and transaction building come first in the review.',
    ],
    [
      '**Review**',
      'Two engineers read all code in scope line by line. Fuzz tests cover every parser of untrusted input. Property tests cover amounts, fees and rounding.',
    ],
    [
      '**Report**',
      'Each finding has a severity, the affected lines, steps to reproduce it and a recommended correction. You hear about a critical finding on the day we confirm it.',
    ],
    [
      '**Correct**',
      'We open one pull request for each critical or high finding, with a regression test. An engineer who did not write the patch retests it.',
    ],
    [
      '**Maintain**',
      'During the support period one engineer answers security reports, updates dependencies and corrects defects in our patches.',
    ],
  ];
  cursor.write('Approach', heading).gap(2).table([88, 392], stages, body, 6, line).gap(17);
  pairs('Team', [
    [
      'Lead reviewer',
      'Owns the plan and both reports. Your contact for the whole contract.',
      'Cryptography engineer',
      'Reviews key handling, signing and the use of random numbers.',
    ],
    [
      'Software engineer',
      'Writes the tests and the corrections. Maintains the code in the support period.',
      'Quality reviewer',
      'Checks severity ratings and retests corrections. Takes no part in the first review.',
    ],
  ]);

  second.line('Pewter Latch Security', style(hankenStrong, 10, 14, accent), left, 54);
  second.line(`Proposal to Openwissel Foundation, ${REFERENCE}`, { ...note, size: 9 }, right, 54, 'right');
  second.box(left, 64, right - left, 0.6, line);
  cursor = new Column(second, left, right - left, 98);
  cursor.write('Schedule', heading);
  // Ten weeks from Monday 18 January 2027. A bar is its first day and its number of days.
  const chart = left + 222;
  const day = (right - chart) / 70;
  for (const [index, label] of ['18 Jan', '1 Feb', '15 Feb', '1 Mar', '15 Mar'].entries()) {
    second.line(label, note, chart + index * 14 * day, cursor.y);
    second.box(chart + index * 14 * day, cursor.y + 6, 0.4, 109, line);
  }
  cursor.gap(18);
  for (const [stage, period, start, length, shade] of [
    ['Plan', '18 to 22 January', 0, 5, accent],
    ['Review', '25 January to 12 February', 7, 19, accent],
    ['Draft report', '15 to 19 February', 28, 5, accent],
    ['Correct and retest', '22 February to 12 March', 35, 19, accent],
    ['Final report', '15 to 19 March', 56, 5, accent],
    ['Maintain', 'from acceptance', 63, 7, pale],
  ] as const) {
    second.box(chart + start * day, cursor.y - 7.4, length * day, 8, shade);
    cursor.cells([92, 126], [stage, period], { ...body, size: 9.2 }).gap(3.2);
  }
  cursor.gap(16);
  prose(
    'Price and payment',
    'The fixed price on page 1 is the total in US dollars, excluding taxes. It covers all deliverables, our expenses and the support period in section 5 of your request. We do not charge by the hour. You pay 40% when you approve the review plan and 60% on acceptance.',
  );
  prose(
    'Communication',
    'The lead reviewer sends a written status every Friday: work done, open questions and the plan for the next week. Findings travel through your private issue tracker and never by email.',
  );
  pairs('Conditions', [
    [
      'Access',
      'We need access to the private issue tracker and one maintainer who can answer questions.',
      'Changes',
      'Work outside the scope starts after you approve a written quote.',
    ],
    [
      'Confidentiality',
      'We share findings only with the people you name until you publish the final report.',
      'Licence',
      'We contribute patches and tests under Apache License\u00a02.0.',
    ],
    [
      'Independence',
      'We have no financial interest in libfarthing or in products that use it.',
      'Liability',
      'Our liability is limited to the total price, except for intent and gross negligence.',
    ],
  ]);
  prose(
    'Validity',
    'This proposal is valid until 29 January 2027. We can start on 18 January 2027 if the contract is signed by 13 January. Questions go to the lead reviewer, proposals@pewterlatch.example.',
  );
  for (const [x, party, signer] of [
    [left, 'For Pewter Latch Security', 'Managing engineer'],
    [left + 251.28, 'For Openwissel Foundation', 'Name, role and date'],
  ] as const) {
    second.box(x, cursor.y + 18, 200, 0.6, muted);
    new Column(second, x, 200, cursor.y + 31).write(party, note).write(signer, note);
  }

  footers(pages, note, left, right);
  return writePdf(pages, { title: `Proposal for ${REFERENCE}`, author: 'Pewter Latch Security', date: PROPOSAL_DATE });
}

// Ninth Meadow Cooperative: proposal as a letter ---------------------------------------------

function ninthMeadow(price: string): Buffer {
  const [ink, muted, accent, line] = ['#24211d', '#6d665d', '#6a2e2a', '#d3ccc1'];
  const [left, right] = [92, 503.28];
  const centre = PAGE.width / 2;
  const body = style(spectral, 10.6, 16, ink, spectralStrong);
  const heading = style(spectralStrong, 11.6, 20, accent);
  const note = style(spectral, 8.4, 12, muted);

  const pages = [new Page(), new Page()] as const;
  const [first, second] = pages;
  first.line('Ninth Meadow Cooperative', style(spectral, 22, 22, accent), centre, 76, 'centre');
  first.line('Independent code reviewers', style(spectralItalic, 10.8, 14, muted), centre, 94, 'centre');
  first.box(centre - 24, 107, 48, 0.6, accent);
  const letter = new Column(first, left, right - left, 150);
  letter.write('Openwissel Foundation', body);
  first.line('December 2026', body, right, 150, 'right');
  letter.write('Evaluation panel', body).write(`Reference ${REFERENCE}`, body).gap(16);
  for (const paragraph of [
    '**Proposal for the security review and maintenance of libfarthing**',
    'Dear members of the panel,',
    'We offer to review libfarthing 3.0, to correct what the review finds and to maintain the code during the support period. We accept the scope, the acceptance terms and the schedule of your request.',
    '**Two separate reviews.** Two of our members read all code in scope, each alone and without sight of the other’s notes. They compare their lists only when both have finished. A problem that both found is easy to find, for an attacker as well. A problem that only one of them found shows where the code is hard to read. The report marks the difference, so you can see which parts need simpler code as well as a correction.',
    '**Corrections.** A third member writes the patches and the regression tests. The two reviewers retest them. Nobody approves their own work.',
    '**Support.** The member who wrote the patches looks after the code in the support period and answers your security reports. If that person is away, one of the two reviewers takes over.',
    '**People.** The team is two senior reviewers, one maintenance engineer and a coordinator, who keeps the plan and is your contact. All four are members of the cooperative. We use no subcontractors.',
    'The plan, the price and our terms are on the next page. We will answer questions from the panel in writing.',
    'Yours faithfully,',
  ]) {
    letter.write(paragraph, body).gap(7);
  }
  letter.gap(16).write('Review coordinator', body).write('Ninth Meadow Cooperative, office@ninthmeadow.example', body);

  second.line('Ninth Meadow Cooperative', style(spectral, 13, 13, accent), centre, 76, 'centre');
  second.box(centre - 24, 89, 48, 0.6, accent);
  const annex = new Column(second, left, right - left, 138);
  const plan = [
    ['18 to 22 January 2027', 'Review plan with the threat model'],
    ['25 January to 12 February', 'Two separate reviews of all code in scope'],
    ['15 to 19 February', 'Comparison of both reviews and draft report'],
    ['22 February to 12 March', 'Patches, regression tests and retest'],
    ['15 to 19 March', 'Final report and handover to your maintainers'],
    ['From acceptance', 'Support for the period in section 5 of your request'],
  ];
  annex.write('Plan', heading).gap(2).table([152, 259], plan, body, 6, line).gap(24);
  annex.write('Price', heading).gap(6);
  second.line('Complete scope and support period, fixed price in US dollars', body, left, annex.y);
  second.line(price, style(spectralStrong, 17, 17, accent), right, annex.y, 'right');
  second.box(left, annex.y + 8, right - left, 0.6, accent);
  annex.gap(27);
  annex.write(
    'The price excludes taxes and includes all expenses. We accept payment as you propose: 40% when you approve the review plan and 60% on acceptance.',
    body,
  );
  annex.gap(22).write('Terms', heading).gap(1);
  for (const [index, term] of [
    'We contribute patches and tests under Apache License\u00a02.0 and keep findings confidential until you publish the final report.',
    'During the two reviews we need one maintainer who can answer questions about the design of the new code.',
    'Work outside the scope needs a written order with its own price.',
    'None of our members has worked on libfarthing or holds a financial interest in it.',
    'This offer is valid until 31 January 2027.',
  ].entries()) {
    annex.item(`${index + 1}.`, term, body, 18).gap(5);
  }

  footers(pages, note, left, right);
  return writePdf(pages, {
    title: `Proposal for ${REFERENCE}`,
    author: 'Ninth Meadow Cooperative',
    date: PROPOSAL_DATE,
  });
}

// Stilling Well Labs: proposal in two columns ------------------------------------------------

function stillingWell(price: string): Buffer {
  const [ink, muted, accent, dark, pale, line] = ['#1d252d', '#5f6b76', '#1b6a83', '#15293c', '#b9c8d4', '#ccd5dc'];
  const [left, right, middle, half] = [50, 545.28, 309.28, 236];
  const body = style(plex, 9.2, 13.8, ink, plexStrong);
  const heading = style(plexStrong, 11, 18, accent);
  const note = style(plex, 7.8, 11, muted);

  let sections = 0;
  const section = (column: Column, title: string, ...paragraphs: string[]): void => {
    sections += 1;
    column.write(`${sections}. ${title}`, heading);
    for (const paragraph of paragraphs) column.write(paragraph, body).gap(4.5);
    if (paragraphs.length > 0) column.gap(11);
  };

  const pages = [new Page(), new Page()] as const;
  const [first, second] = pages;
  first.box(0, 0, PAGE.width, 142, dark);
  first.line('Stilling Well Labs', style(plexStrong, 11, 14, '#ffffff'), left, 48);
  first.line('December 2026', style(plex, 9, 13, pale), right, 48, 'right');
  first.line('Review, tests and maintenance for libfarthing 3.0', style(plexStrong, 19, 24, '#ffffff'), left, 96);
  first.line(`Proposal to Openwissel Foundation, ${REFERENCE}`, style(plex, 10, 14, pale), left, 117);
  const top = new Column(first, left, right - left, 178);
  top
    .write(
      'We combine a manual review with tests that keep running after the contract ends. You receive a corrected library and the test suite that checks it on every later change.',
      style(plex, 12, 18, ink),
    )
    .gap(15);

  const one = new Column(first, left, half, top.y);
  section(
    one,
    'Understanding',
    'Version 3.0 replaces the transaction builder and the key handling code. A review describes the code on one day, but you will keep changing it.',
    'We therefore treat every test that we write as a deliverable. It becomes part of the library and runs in your build.',
  );
  section(
    one,
    'Method',
    '**Model.** We write a short formal model of amounts, fees and rounding. Property tests compare it with the code.',
    '**Comparison.** We run the same inputs through version 2 and version 3 and explain every difference in the result.',
    '**Fuzzing.** The parsers of payment requests, keys and transactions run under fuzz tests from the second week until acceptance.',
    '**Manual review.** Two engineers read the code for keys, transactions and builds in full. In the other areas they read the parts that the tests do not reach.',
  );
  const two = new Column(first, middle, half, top.y);
  section(
    two,
    'Findings and corrections',
    'Each finding comes with a failing test, its severity and a recommended correction. We report critical findings at once and do not wait for the draft report.',
    'We correct all critical and high findings. A finding is closed when its test passes and a second engineer has read the patch.',
  );
  section(
    two,
    'Team',
    '**Verification lead.** Writes the model, directs the review and is your contact.',
    '**Two security engineers.** Carry out the manual review and write the corrections.',
    '**Test engineer.** Builds the fuzz and comparison tests and adds them to your build.',
    '**Technical editor.** Edits both reports so that a reader who did not take part can follow them.',
  );
  const coverage = [
    ['Keys', 'No', 'Yes', 'Yes', 'In full'],
    ['Transactions and signing', 'No', 'Yes', 'Yes', 'In full'],
    ['Payment requests and other input', 'No', 'Yes', 'Yes', 'Selected parts'],
    ['Amounts, fees and rounding', 'Yes', 'Yes', 'No', 'Selected parts'],
    ['Build scripts and dependencies', 'No', 'No', 'No', 'In full'],
  ];
  const areas = [185, 75, 85, 70, 80];
  const base = new Column(first, left, right - left, Math.max(one.y, two.y));
  section(base, 'Coverage of the scope');
  base.gap(1).cells(areas, ['Area', 'Model', 'Comparison', 'Fuzzing', 'Manual review'], note);
  base.gap(6).table(areas, coverage, body, 5, line);

  second.line('Stilling Well Labs', style(plexStrong, 9.6, 14, accent), left, 50);
  second.line(`Proposal to Openwissel Foundation, ${REFERENCE}`, { ...note, size: 8.6 }, right, 50, 'right');
  second.box(left, 60, right - left, 1.2, dark);
  const packages = [
    ['**1**', 'Plan and threat model', '18 to 22 January 2027', 'Review plan'],
    ['**2**', 'Model, comparison and fuzz tests', '25 January to 12 February', 'Test suite in your repository'],
    ['**3**', 'Manual review', '1 to 19 February', 'Draft report'],
    ['**4**', 'Corrections', '22 February to 12 March', 'Patches, regression tests, retest'],
    ['**5**', 'Completion', '15 to 19 March', 'Final report'],
    ['**6**', 'Support', 'From acceptance', 'Section 5 of your request'],
  ];
  const fields = [28, 172, 142, 153];
  const wide = new Column(second, left, right - left, 98);
  section(wide, 'Work packages');
  wide.gap(1).cells(fields, ['No.', 'Work', 'Period', 'Result'], note);
  wide.gap(6).table(fields, packages, body, 5, line).gap(22);
  section(wide, 'Price');
  second.line(price, style(plexStrong, 25, 25, ink), left, wide.y + 17);
  const terms = new Column(second, left + 150, right - left - 150, wide.y + 5);
  terms
    .write(
      'Fixed total in US dollars for work packages 1 to 6, excluding taxes. Expenses are included. The test suite is the largest part of the work and stays with you. You pay 40% when you approve the review plan and 60% on acceptance.',
      body,
    )
    .gap(22);
  const three = new Column(second, left, half, terms.y);
  section(
    three,
    'Support',
    'One security engineer looks after the code in the support period and answers reports within two working days. The test suite shows whether an update of a dependency changes the behaviour of the library.',
    'At the end of the period we hand over the model and the tests in a working session with your maintainers.',
  );
  section(
    three,
    'Limits',
    'Tests and reviews reduce risk. They do not prove that the library has no defects. The final report lists the parts of the model that we could not compare with the code.',
  );
  const four = new Column(second, middle, half, terms.y);
  section(
    four,
    'Conditions',
    'We need a build environment that matches your release builds, and access to the private issue tracker.',
    'We contribute the patches, the tests and the model under Apache License\u00a02.0. Findings stay confidential until you publish the final report.',
    'A change of the scope needs a written order. We have no financial interest in the library.',
  );
  section(
    four,
    'Validity and contact',
    'This offer is valid until 12 February 2027.',
    'Verification lead, contact@stillingwell.example',
  );

  footers(pages, note, left, right);
  return writePdf(pages, { title: `Proposal for ${REFERENCE}`, author: 'Stilling Well Labs', date: PROPOSAL_DATE });
}

// Brass Plummet Engineering: quotation on one page -------------------------------------------

function brassPlummet(price: string): Buffer {
  const [ink, muted, accent, tint, line] = ['#26231e', '#6f685c', '#80601b', '#f6f1e6', '#ddd3bd'];
  const [left, right] = [226, 547.28];
  const body = style(hanken, 9.8, 14.8, ink, hankenStrong);
  const heading = style(serifStrong, 12.8, 19, accent);
  const note = style(hanken, 8.2, 12, muted);

  const page = new Page();
  page.box(0, 0, 196, PAGE.height, tint);
  const facts = new Column(page, 40, 136, 64);
  facts.write('Brass Plummet Engineering', style(serifStrong, 15, 19, accent)).gap(34);
  facts
    .write('Fixed price', note)
    .gap(16)
    .write(price, style(serifStrong, 25, 17, ink));
  facts.write('US dollars, excluding taxes', note).gap(16);
  for (const [label, value] of [
    ['For', 'Openwissel Foundation'],
    ['Reference', REFERENCE],
    ['Date', 'December 2026'],
    ['Start', '18 January 2027'],
    ['Final report', '12 March 2027'],
    ['Valid until', '22 January 2027'],
    ['Contact', 'Principal engineer quotes@brassplummet.example'],
  ] as const) {
    page.box(facts.x, facts.y - 11, facts.width, 0.5, line);
    facts
      .gap(3)
      .write(label, note)
      .gap(1)
      .write(value, { ...body, size: 9.2 })
      .gap(8);
  }

  const text = new Column(page, left, right - left, 64);
  text.write('Quotation', { ...note, size: 10, leading: 23 });
  text.write('Security review and maintenance of libfarthing', style(serifStrong, 19, 24, ink)).gap(16);
  for (const [title, paragraph] of [
    [
      'What we offer',
      'We are two engineers. We do the review, the corrections and the support ourselves, so the person who finds a problem also explains it to your maintainers. All deliverables in section 3 of your request are included.',
    ],
    [
      'Where we read everything',
      'We read the new transaction builder and the new key handling code line by line. They changed most in version 3.0, and a mistake there can cost users money.',
    ],
    [
      'Where we sample',
      'For the other areas in scope we combine static analysis and fuzz tests with manual checks of selected functions. The report lists every file with the depth of its review, so you can see what we did not read in full.',
    ],
    [
      'Team',
      '**Principal engineer:** plan, review of key handling and signing, both reports, your contact. **Second engineer:** review of the other areas, tests, support. Each of us retests the patches that the other wrote.',
    ],
  ] as const) {
    text.write(title, heading).write(paragraph, body).gap(12);
  }
  const schedule = [
    ['18 to 22 January', 'Review plan'],
    ['25 January to 12 February', 'Review and tests'],
    ['19 February', 'Draft report'],
    ['22 February to 5 March', 'Corrections and retest'],
    ['12 March', 'Final report, one week before your date'],
  ];
  text.write('Schedule', heading).gap(1).table([134, 187], schedule, body, 3.6, line).gap(14);
  text
    .write('Terms', heading)
    .write(
      'You pay 40% when you approve the review plan and 60% on acceptance. The price includes the support period in section 5 of your request. We contribute patches under Apache License\u00a02.0. Findings stay confidential until you publish the final report. Extra work starts after a written order. We have no financial interest in libfarthing or in products that use it.',
      body,
    );

  footers([page], note, left, right);
  return writePdf([page], {
    title: `Quotation for ${REFERENCE}`,
    author: 'Brass Plummet Engineering',
    date: PROPOSAL_DATE,
  });
}

// Build --------------------------------------------------------------------------------------

function save(path: string, bytes: Buffer): void {
  const file = join(import.meta.dirname, 'documents', path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, bytes);
  console.log(`${path}\n  ${bytes.length} bytes, SHA-256 ${createHash('sha256').update(bytes).digest('hex')}`);
}

/** Saves both versions of a document after checking that exactly one byte is different. */
function savePair(name: string, original: Buffer, modified: Buffer): void {
  const changed = [...original.keys()].filter((index) => original[index] !== modified[index]);
  if (original.length !== modified.length || changed.length !== 1) {
    throw new Error(`The versions of ${name} differ in ${changed.length} bytes`);
  }
  save(`original/${name}`, original);
  save(`modified/${name}`, modified);
  const [before, after] = [original, modified].map((bytes) => String.fromCharCode(bytes[changed[0]!]!));
  console.log(`  One byte is different: "${before}" became "${after}" at offset ${changed[0]}`);
}

savePair('requirements.pdf', requirements('30 days'), requirements('90 days'));
savePair('proposal.pdf', pewterLatch('$15,000'), pewterLatch('$19,000'));
// This supplier replaces its first bid during the round.
save('others/ninth-meadow-cooperative/first/proposal.pdf', ninthMeadow('$15,600'));
save('others/ninth-meadow-cooperative/final/proposal.pdf', ninthMeadow('$14,200'));
save('others/stilling-well-labs/proposal.pdf', stillingWell('$17,800'));
save('others/brass-plummet-engineering/proposal.pdf', brassPlummet('$12,900'));
