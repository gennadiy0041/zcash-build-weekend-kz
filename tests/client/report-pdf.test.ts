import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { PDFDocument } from 'pdf-lib';
import { describe, expect, it } from 'vitest';
import { buildReportPdf, wrap } from '../../src/client/report-pdf.ts';
import { verify } from '../../src/protocol/verify.ts';
import { evidence, makeBid, makeRound, onChain } from '../support/fixtures.ts';

const { resolve } = createRequire(import.meta.url);
const font = (file: string) => readFileSync(resolve(`@expo-google-fonts/golos-text/${file}.ttf`));
const fonts = { regular: font('400Regular/GolosText_400Regular'), bold: font('600SemiBold/GolosText_600SemiBold') };

const round = await makeRound();
const bid = await makeBid(round);
const report = verify({
  receipt: bid.receipt,
  files: bid.opening.manifest.documents,
  evidence: evidence([onChain(round.memo), onChain(bid.memo)]),
  now: new Date('2026-12-20T10:00:00Z'),
});

describe('report as a PDF', () => {
  it('is a complete document that names the round and the time of the check', async () => {
    const pdf = await PDFDocument.load(await buildReportPdf([{ report }], fonts));
    expect(pdf.getTitle()).toBe(`Verification report: ${report.subject.round}`);
    expect(pdf.getCreationDate()).toEqual(new Date('2026-12-20T10:00:00Z'));
    expect(pdf.getPageCount()).toBeGreaterThanOrEqual(2);
  });

  it('puts a cover in front of several results and accepts names in other scripts', async () => {
    const cover = {
      title: 'Қауіпсіздік тексеруі',
      others: [{ name: 'Жеткізуші', status: 'No record', note: 'Nothing to verify' }],
    };
    const pdf = await PDFDocument.load(
      await buildReportPdf([{ report }, { report, invitedAs: 'Mallory Ltd' }], fonts, cover),
    );
    expect(pdf.getTitle()).toBe('Round report: Қауіпсіздік тексеруі');
    expect(pdf.getPageCount()).toBeGreaterThan(3);
  });
});

describe('line breaks', () => {
  const monospaced = { widthOfTextAtSize: (text: string) => text.length };

  it('breaks between words and never loses a character', () => {
    expect(wrap('one two three', monospaced, 1, 7)).toEqual(['one two', 'three']);
    expect(wrap('  spaces   and\nlines ', monospaced, 1, 20)).toEqual(['spaces and lines']);
  });

  it('breaks a hash that is longer than the line', () => {
    const lines = wrap(`tx ${'ab'.repeat(10)}`, monospaced, 1, 8);
    expect(lines.every((line) => line.length <= 8)).toBe(true);
    expect(lines.join('').replace('tx', '')).toBe('ab'.repeat(10));
  });
});
