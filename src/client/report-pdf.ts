import fontkit from '@pdf-lib/fontkit';
import { PDFDocument, rgb, StandardFonts } from 'pdf-lib';
import type { Color, PDFFont, PDFPage } from 'pdf-lib';
import { countDifferences, DOTS_PER_ROW, dotsOf } from '../protocol/dots.ts';
import type { Dot } from '../protocol/dots.ts';
import { utcTime } from '../protocol/verify.ts';
import type { CheckStatus, Provenance, Report } from '../protocol/verify.ts';

/**
 * Verification reports as a PDF file. The document is created where the check ran: in the browser,
 * with blocks that a Qalyp server has read, or on the command line without one. It says which.
 */

const PAGE = { width: 595.28, height: 841.89 };
const LEFT = 56;
const WIDTH = PAGE.width - 2 * LEFT;
const TOP = PAGE.height - 92;
const BOTTOM = 76;

const INK = rgb(0.05, 0.075, 0.067);
const INK_2 = rgb(0.243, 0.282, 0.267);
const INK_3 = rgb(0.353, 0.396, 0.38);
const RULE = rgb(0.827, 0.859, 0.847);
const PILOT = rgb(0.737, 0.776, 0.761);
const PASS = rgb(0, 0.408, 0.29);
const FAIL = rgb(0.769, 0.153, 0.059);
const WAIT = rgb(0.478, 0.322, 0);

const TONES: { [C in Report['verdict']['code']]: Color } = {
  verified: PASS,
  'on-time': PASS,
  changed: FAIL,
  late: FAIL,
  superseded: INK_3,
  conflict: WAIT,
  confirming: WAIT,
  missing: FAIL,
  'wrong-key': FAIL,
  'unsealed-terms': FAIL,
  unproven: WAIT,
  incomplete: INK_3,
  'receipt-altered': FAIL,
};

const SOURCE_NAMES: { [P in Provenance]: string } = {
  device: 'Computed on this device',
  receipt: 'From the receipt',
  zcash: 'Read from Zcash',
  server: 'Reported by Qalyp server',
};
type Reader = Report['evidence']['reader'];
const sourceName = (from: Provenance, reader: Reader): string =>
  from === 'zcash' && reader === 'server' ? 'Zcash, read by Qalyp server' : SOURCE_NAMES[from];
const STANDING: { [S in Report['subject']['history'][number]['standing']]: string } = {
  effective: 'Counts',
  superseded: 'Replaced',
  late: 'Late',
  unconfirmed: 'Not in a block yet',
  sealed: 'Sealed',
};

export type ReportFonts = { regular: Uint8Array | ArrayBuffer; bold: Uint8Array | ArrayBuffer };

/** The cover of a report about a whole round, with the suppliers that have nothing to verify. */
export type RoundCover = { title: string; others: { name: string; status: string; note: string }[] };

/** A result with the name under which the buyer invited this supplier, when the bid names another one. */
export type RoundReport = { report: Report; invitedAs?: string | undefined };

export async function buildReportPdf(
  results: readonly RoundReport[],
  fonts: ReportFonts,
  cover?: RoundCover,
): Promise<Uint8Array> {
  const reports = results.map(({ report }) => report);
  const pdf = await PDFDocument.create();
  pdf.registerFontkit(fontkit);
  const sheet = new Sheet(pdf, {
    regular: await pdf.embedFont(fonts.regular, { subset: true }),
    bold: await pdf.embedFont(fonts.bold, { subset: true }),
    mono: await pdf.embedFont(StandardFonts.Courier),
  });
  if (cover) drawCover(sheet, results, cover);
  for (const result of results) drawReport(sheet, result);
  drawLimits(sheet, [...new Set(reports.flatMap((report) => report.limits))]);

  const created = new Date(reports[0]?.generatedAt ?? Date.now());
  sheet.finish(utcTime(Math.floor(created.getTime() / 1000)));
  pdf.setTitle(cover ? `Round report: ${cover.title}` : `Verification report: ${reports[0]?.subject.round ?? ''}`);
  pdf.setCreator('Qalyp Proof');
  pdf.setProducer('Qalyp Proof');
  pdf.setCreationDate(created);
  pdf.setModificationDate(created);
  return pdf.save();
}

// Contents ---------------------------------------------------------------------------------------

const invited = (name: string | undefined): string => (name === undefined ? '' : `, invited as ${name}`);

function drawCover(sheet: Sheet, results: readonly RoundReport[], { title, others }: RoundCover): void {
  const first = results[0]?.report;
  sheet.newPage();
  sheet.text('Round report', { color: INK_3 });
  sheet.gap(6);
  sheet.text(title, { size: 26, leading: 31, font: 'bold' });
  sheet.gap(18);
  if (first) {
    sheet.pairs([
      ['Buyer', first.subject.buyer],
      ['Deadline', utcTime(first.subject.deadline)],
      ['Chain read up to block', first.evidence.tipHeight.toLocaleString('en-US')],
      ['Seal of the round', first.subject.roundCommitment],
    ]);
  }
  sheet.gap(26);
  const rows = [
    ...results.map(({ report: { subject, verdict, evidence }, invitedAs }) => ({
      name: subject.supplier ? `${subject.supplier}${invited(invitedAs)}` : `${subject.buyer} (requirements)`,
      key: subject.supplierKey ?? subject.buyerKey,
      status: verdict.title,
      color: TONES[verdict.code],
      note: evidence.blockTime === null ? 'No block time' : utcTime(evidence.blockTime),
    })),
    ...others.map((other) => ({ ...other, key: null, color: INK_3 })),
  ];
  sheet.columns([
    { text: 'Participant', x: 0, width: 190, color: INK_3, size: 9 },
    { text: 'Result', x: 200, width: 130, color: INK_3, size: 9 },
    { text: 'Block time or note', x: 340, width: WIDTH - 340, color: INK_3, size: 9 },
  ]);
  for (const row of rows) {
    sheet.rule();
    sheet.columns([
      { text: row.name, x: 0, width: 190, font: 'bold' },
      { text: row.status, x: 200, width: 130, color: row.color, font: 'bold' },
      { text: row.note, x: 340, width: WIDTH - 340, color: INK_2 },
    ]);
    if (row.key) sheet.columns([{ text: `Key ${row.key}`, x: 0, width: 190, color: INK_3, size: 9 }]);
  }
  sheet.rule();
}

function drawReport(sheet: Sheet, { report, invitedAs }: RoundReport): void {
  const { subject, verdict, evidence, seals } = report;
  sheet.newPage();
  sheet.text(
    subject.kind === 'bid'
      ? `Proposal of ${subject.supplier}${invited(invitedAs)}`
      : `Requirements of ${subject.buyer}`,
    {
      font: 'bold',
    },
  );
  sheet.text(subject.round, { color: INK_3 });
  sheet.gap(14);
  sheet.text(verdict.title, { size: 30, leading: 35, font: 'bold', color: TONES[verdict.code] });
  sheet.gap(4);
  sheet.text(verdict.summary, { size: 11, leading: 16, color: INK_2 });
  sheet.gap(16);
  sheet.pairs([
    ['Buyer', `${subject.buyer}, key ${subject.buyerKey}`],
    ...(subject.supplier
      ? ([['Supplier', `${subject.supplier}, key ${subject.supplierKey}`]] as [string, string][])
      : []),
    ['Deadline', utcTime(subject.deadline)],
    ['Block time', evidence.blockTime === null ? 'Not known' : utcTime(evidence.blockTime)],
    ['Evidence', evidenceText(report)],
  ]);

  if (seals.recorded) {
    sheet.gap(22);
    drawSeals(
      sheet,
      seals.recorded,
      seals.recomputed,
      sourceName(evidence.height === null ? 'receipt' : 'zcash', evidence.reader),
    );
  }

  sheet.gap(20);
  for (const check of report.checks) {
    sheet.rule();
    sheet.columns(
      [
        { text: check.title, x: 18, width: 130, font: 'bold' },
        { text: check.summary, x: 156, width: WIDTH - 156 - 136, color: INK_2 },
        { text: sourceName(check.from, evidence.reader), x: WIDTH - 122, width: 122, size: 9, color: INK_3 },
      ],
      (y) => sheet.mark(check.status, 5, y + 3.4),
    );
  }
  sheet.rule();

  sheet.heading('Evidence in detail');
  for (const check of report.checks) {
    for (const fact of check.facts) {
      const differs = fact.state === 'differ';
      sheet.rule();
      sheet.columns(
        [
          { text: fact.label, x: 0, width: 130, color: INK_3 },
          {
            text: differs ? `${fact.value} (different)` : fact.value,
            x: 138,
            width: WIDTH - 138 - 136,
            font: fact.kind === 'hash' || fact.kind === 'txid' ? 'mono' : 'regular',
            color: differs ? FAIL : INK,
          },
          { text: sourceName(fact.from, evidence.reader), x: WIDTH - 122, width: 122, size: 9, color: INK_3 },
        ],
        undefined,
        5,
      );
    }
  }
  sheet.rule();

  if (subject.history.length > 1) {
    sheet.heading('All records of this supplier in the round');
    for (const entry of subject.history) {
      sheet.rule();
      sheet.columns([
        { text: entry.blockTime === null ? 'Waiting' : utcTime(entry.blockTime), x: 0, width: 130 },
        { text: entry.txid, x: 138, width: WIDTH - 138 - 136, font: 'mono' },
        {
          text: `Version ${entry.version ?? 1}. ${STANDING[entry.standing]}${entry.current ? ', this one' : ''}`,
          x: WIDTH - 122,
          width: 122,
        },
      ]);
    }
    sheet.rule();
  }
}

function drawLimits(sheet: Sheet, limits: readonly string[]): void {
  sheet.heading('What a result does not prove');
  for (const limit of limits) sheet.columns([{ text: limit, x: 0, width: WIDTH, color: INK_2 }], undefined, 4);
}

function evidenceText({ evidence }: Report): string {
  const when = utcTime(Math.floor(new Date(evidence.observedAt).getTime() / 1000));
  const tip = `Zcash testnet up to block ${evidence.tipHeight.toLocaleString('en-US')}`;
  return evidence.source === 'live'
    ? `${tip}, read ${evidence.reader === 'server' ? 'by a Qalyp server ' : ''}at ${when}`
    : `${tip}, saved at ${when} because the network was not available`;
}

function drawSeals(sheet: Sheet, recorded: string, recomputed: string | null, source: string): void {
  const side = 128;
  const second = side + 64;
  const different = recomputed ? countDifferences(recorded, recomputed) : null;
  sheet.room(side + 44);
  sheet.seal(recorded, null, 0, side, INK);
  if (recomputed) {
    sheet.seal(recomputed, recorded, second, side, different === 0 ? PASS : INK);
    sheet.sign(different === 0, side + 32, side / 2);
  }
  sheet.gap(side + 8);
  sheet.columns(
    [
      {
        text: source === SOURCE_NAMES.receipt ? 'Seal in the receipt' : 'Recorded seal',
        x: 0,
        width: side + 40,
        font: 'bold',
      },
      { text: 'Seal of these files', x: second, width: WIDTH - second, font: 'bold' },
    ],
    undefined,
    0,
  );
  sheet.columns(
    [
      { text: source, x: 0, width: side + 40, color: INK_3, size: 9 },
      {
        text:
          different === null
            ? 'Not computed, because files are missing'
            : different === 0
              ? 'All 256 dots match'
              : `${different} of 256 dots differ`,
        x: second,
        width: WIDTH - second,
        color: different ? FAIL : INK_3,
        size: 9,
      },
    ],
    undefined,
    0,
  );
}

// Layout -----------------------------------------------------------------------------------------

type Style = { size?: number; leading?: number; font?: 'regular' | 'bold' | 'mono'; color?: Color };
type Cell = Style & { text: string; x: number; width: number };

const LOGO_DOTS = [
  [1, 0],
  [2, 0],
  [3, 0],
  [0, 1],
  [4, 1],
  [0, 2],
  [4, 2],
  [0, 3],
  [4, 3],
  [1, 4],
  [2, 4],
  [3, 4],
] as const;
const LOGO_SQUARES = [
  [3, 3],
  [4, 4],
] as const;

/** Writes from top to bottom and starts a new page when the space runs out. */
class Sheet {
  readonly #pdf: PDFDocument;
  readonly #fonts: { [F in NonNullable<Style['font']>]: PDFFont };
  #page!: PDFPage;
  #y = 0;

  constructor(pdf: PDFDocument, fonts: { [F in NonNullable<Style['font']>]: PDFFont }) {
    this.#pdf = pdf;
    this.#fonts = fonts;
  }

  newPage(): void {
    this.#page = this.#pdf.addPage([PAGE.width, PAGE.height]);
    this.#y = TOP;
  }

  gap(height: number): void {
    this.#y -= height;
  }

  room(height: number): void {
    if (this.#y - height < BOTTOM) this.newPage();
  }

  text(text: string, style: Style = {}): void {
    this.columns([{ ...style, text, x: 0, width: WIDTH }], undefined, 0);
  }

  heading(text: string): void {
    this.gap(26);
    this.room(90);
    this.text(text, { size: 14, leading: 18, font: 'bold' });
    this.gap(8);
  }

  pairs(rows: readonly (readonly [label: string, value: string])[]): void {
    for (const [label, value] of rows) {
      this.columns(
        [
          { text: label, x: 0, width: 130, color: INK_3 },
          { text: value, x: 138, width: WIDTH - 138 },
        ],
        undefined,
        2,
      );
    }
  }

  /** Cells side by side. The tallest one decides where the next line starts. */
  columns(cells: readonly Cell[], before?: (y: number) => void, padding = 7): void {
    const laid = cells.map((cell) => {
      const size = cell.size ?? (cell.font === 'mono' ? 9 : 10);
      const font = this.#fonts[cell.font ?? 'regular'];
      return { cell, size, font, leading: cell.leading ?? 14, lines: wrap(cell.text, font, size, cell.width) };
    });
    const height = Math.max(...laid.map(({ lines, leading }) => lines.length * leading));
    this.room(height + 2 * padding);
    this.#y -= padding;
    const baseline = this.#y - 10.5;
    before?.(baseline);
    for (const { cell, size, font, leading, lines } of laid) {
      lines.forEach((line, index) => {
        this.#page.drawText(line, {
          x: LEFT + cell.x,
          y: this.#y - leading * index - leading * 0.75,
          size,
          font,
          color: cell.color ?? INK,
        });
      });
    }
    this.#y -= height + padding;
  }

  rule(): void {
    this.#page.drawLine({
      start: { x: LEFT, y: this.#y },
      end: { x: LEFT + WIDTH, y: this.#y },
      thickness: 0.6,
      color: RULE,
    });
  }

  /** Round fits, square does not, a ring fits with a limit. */
  mark(status: CheckStatus, x: number, y: number): void {
    const at = { x: LEFT + x, y };
    if (status === 'fail') this.#page.drawRectangle({ x: at.x - 4, y: y - 4, width: 8, height: 8, color: FAIL });
    else if (status === 'pass') this.#page.drawCircle({ ...at, size: 4, color: PASS });
    else if (status === 'unknown') this.#page.drawCircle({ ...at, size: 2, color: INK_3 });
    else this.#page.drawCircle({ ...at, size: 3.2, borderWidth: 1.8, borderColor: status === 'note' ? PASS : WAIT });
  }

  seal(value: string, recorded: string | null, x: number, side: number, on: Color): void {
    const dots = dotsOf(value, recorded);
    const cell = side / DOTS_PER_ROW;
    const draw = (
      wanted: Dot,
      shape: (x: number, y: number) => string,
      paint: { color?: Color; borderColor?: Color; borderWidth?: number },
    ) => {
      const path = dots
        .map((dot, index) =>
          dot === wanted
            ? shape(((index % DOTS_PER_ROW) + 0.5) * cell, (Math.floor(index / DOTS_PER_ROW) + 0.5) * cell)
            : '',
        )
        .join('');
      if (path) this.#page.drawSvgPath(path, { x: LEFT + x, y: this.#y, borderWidth: 0, ...paint });
    };
    draw('off', circle(cell * 0.07), { color: PILOT });
    draw('on', circle(cell * 0.35), { color: on });
    draw('extra', square(cell * 0.64), { color: FAIL });
    draw('lost', square(cell * 0.52), { borderColor: FAIL, borderWidth: 0.9 });
  }

  /** Equals, or equals crossed out. */
  sign(equal: boolean, x: number, down: number): void {
    const centre = { x: LEFT + x, y: this.#y - down };
    const color = equal ? PASS : FAIL;
    for (const shift of [-4, 4]) {
      this.#page.drawLine({
        start: { x: centre.x - 10, y: centre.y + shift },
        end: { x: centre.x + 10, y: centre.y + shift },
        thickness: 2.4,
        color,
      });
    }
    if (equal) return;
    this.#page.drawLine({
      start: { x: centre.x - 5, y: centre.y - 12 },
      end: { x: centre.x + 5, y: centre.y + 12 },
      thickness: 2.4,
      color,
    });
  }

  /** Adds what every page shares, once their number is known. */
  finish(created: string): void {
    const pages = this.#pdf.getPages();
    pages.forEach((page, index) => {
      const top = PAGE.height - 52;
      for (const [column, row] of LOGO_DOTS) {
        page.drawCircle({ x: LEFT + 2 + column * 3.4, y: top + 8 - row * 3.4, size: 1.4, color: INK });
      }
      for (const [column, row] of LOGO_SQUARES) {
        page.drawRectangle({
          x: LEFT + 0.6 + column * 3.4,
          y: top + 6.6 - row * 3.4,
          width: 2.8,
          height: 2.8,
          color: INK,
        });
      }
      page.drawText('Qalyp Proof', { x: LEFT + 24, y: top - 2, size: 11, font: this.#fonts.bold, color: INK });
      page.drawLine({ start: { x: LEFT, y: 56 }, end: { x: LEFT + WIDTH, y: 56 }, thickness: 0.6, color: RULE });
      const small = { size: 8.5, font: this.#fonts.regular, color: INK_3 };
      page.drawText(`Created on this device with Qalyp Proof, ${created}. Zcash testnet, for demonstration.`, {
        x: LEFT,
        y: 42,
        ...small,
      });
      const place = `Page ${index + 1} of ${pages.length}`;
      page.drawText(place, { x: LEFT + WIDTH - small.font.widthOfTextAtSize(place, 8.5), y: 42, ...small });
    });
  }
}

const circle = (radius: number) => (x: number, y: number) =>
  `M${x - radius} ${y}a${radius} ${radius} 0 1 0 ${2 * radius} 0a${radius} ${radius} 0 1 0 ${-2 * radius} 0`;
const square = (side: number) => (x: number, y: number) => `M${x - side / 2} ${y - side / 2}h${side}v${side}h${-side}z`;

/** Breaks text into lines. Words that are longer than a line, such as hashes, break anywhere. */
export function wrap(text: string, font: Pick<PDFFont, 'widthOfTextAtSize'>, size: number, width: number): string[] {
  const fits = (line: string) => font.widthOfTextAtSize(line, size) <= width;
  const lines: string[] = [];
  let line = '';
  for (const word of text.replace(/\s+/g, ' ').trim().split(' ')) {
    const joined = line ? `${line} ${word}` : word;
    if (fits(joined)) {
      line = joined;
      continue;
    }
    if (line) lines.push(line);
    line = '';
    for (const character of word) {
      if (!fits(line + character)) {
        lines.push(line);
        line = '';
      }
      line += character;
    }
  }
  return [...lines, line];
}
