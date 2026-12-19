import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { basename } from 'node:path';
import { parseArgs } from 'node:util';
import type { LightClient } from '@zcashlabs/zcash.js';
import { readFile } from '../client/files.ts';
import { buildReportPdf } from '../client/report-pdf.ts';
import { countDifferences } from '../protocol/dots.ts';
import { fingerprint } from '../protocol/keys.ts';
import { parseReceipt } from '../protocol/receipt.ts';
import type { Receipt } from '../protocol/receipt.ts';
import { readInbox, termsOf } from '../protocol/records.ts';
import type { BidStanding, Evidence } from '../protocol/records.ts';
import { duration, evidenceFromProofs, proofsOf, RECEIPT_PROBLEMS, utcTime, verify } from '../protocol/verify.ts';
import type { CheckStatus, PublicTransaction, Report } from '../protocol/verify.ts';
import { opensAddress, readRound } from '../server/chain/audit.ts';
import { readTransaction } from '../server/chain/reader.ts';
import { assertExpectedChain, connect } from '../server/chain/wallets.ts';
import { loadConfig } from '../server/config.ts';

const USAGE = `Checks a Qalyp Proof receipt against Zcash testnet, without a Qalyp server.

  npm run verify -- <receipt.json> <files...>     check files against a receipt
  npm run verify -- <receipt.json> --records      list every record of the round

  --json          print the result as JSON
  --pdf <file>    also write the report about the files as a PDF

The light wallet server is taken from LIGHTWALLETD_URL.
Exit code 0 means verified, or sealed on time if only a delivery proof was available. 1 means any
other result, 2 means that the check could not run.`;

const SIGNS: { [S in CheckStatus]: string } = {
  pass: 'pass',
  note: 'note',
  fail: 'FAIL',
  pending: 'wait',
  unknown: '  - ',
};
const STANDING: { [S in BidStanding]: string } = {
  effective: 'on time',
  superseded: 'replaced by a later bid',
  late: 'late',
  unconfirmed: 'not in a block yet',
};

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    records: { type: 'boolean', default: false },
    json: { type: 'boolean', default: false },
    pdf: { type: 'string' },
    help: { type: 'boolean', short: 'h', default: false },
  },
});
const [receiptPath, ...filePaths] = positionals;
if (values.help || !receiptPath || (values.records && values.pdf)) {
  console.log(USAGE);
  process.exit(values.help ? 0 : 2);
}

try {
  const receipt = parseReceipt(readFileSync(receiptPath, 'utf8'));
  if ('problem' in receipt) throw new Error(`${receiptPath}: ${RECEIPT_PROBLEMS[receipt.problem]}`);
  const { lightwalletdUrl, network } = loadConfig();
  const light = await connect(lightwalletdUrl, network);
  await assertExpectedChain(light);
  console.error(`Reading Zcash testnet from ${lightwalletdUrl} ...\n`);
  process.exitCode = values.records ? await listRecords(light, receipt) : await checkFiles(light, receipt, filePaths);
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 2;
}
process.exit();

async function checkFiles(light: LightClient, receipt: Receipt, paths: string[]): Promise<number> {
  const files = await Promise.all(
    paths.map((path) =>
      readFile({ name: basename(path), arrayBuffer: async () => new Uint8Array(readFileSync(path)).buffer }),
    ),
  );
  const { evidence, transaction } = await gather(light, receipt);
  const report = verify({
    receipt,
    files: files.map((file) => file.entry),
    evidence,
    ...(transaction ? { transaction } : {}),
  });
  if (values.json) console.log(JSON.stringify(report, null, 2));
  else print(report);
  if (values.pdf) {
    writeFileSync(values.pdf, await buildReportPdf([{ report }], loadFonts()));
    console.error(`\nReport written to ${values.pdf}`);
  }
  return ['verified', 'on-time'].includes(report.verdict.code) ? 0 : 1;
}

/** With the audit key everything in the round is read. Otherwise the delivery proofs open single records. */
async function gather(light: LightClient, receipt: Receipt): Promise<{ evidence: Evidence; transaction?: Uint8Array }> {
  const { delivery } = receipt;
  const { manifest } = roundOf(receipt);
  const fits = receipt.auditKey !== null && (await opensAddress(light, receipt.auditKey, manifest.recordAddress));
  const auditKey = fits ? receipt.auditKey : null;
  if (receipt.auditKey && !auditKey)
    console.error('The audit key in this receipt belongs to another address. It is ignored.\n');
  if (!delivery && !auditKey) {
    throw new Error(
      'This receipt was saved too early. Save it again when the record is in a block, or after the round has closed.',
    );
  }
  const transactions = new Map<string, PublicTransaction>();
  for (const { txid } of proofsOf(receipt)) {
    const found = await readTransaction(light, txid);
    if (!found) throw new Error(`The light wallet server does not know transaction ${txid}.`);
    transactions.set(txid, found);
  }
  const own = delivery && transactions.get(delivery.txid);
  const evidence = auditKey
    ? await readRound(light, auditKey, manifest)
    : evidenceFromProofs(receipt, transactions, (await light.getTip()).height);
  return { evidence, ...(own ? { transaction: own.raw } : {}) };
}

function roundOf(receipt: Receipt) {
  return receipt.kind === 'round' ? receipt.opening : receipt.round;
}

async function listRecords(light: LightClient, receipt: Receipt): Promise<number> {
  if (!receipt.auditKey) {
    throw new Error('This receipt has no audit key. It is added when the round has closed, so save the receipt again.');
  }
  const round = roundOf(receipt);
  const { deadline, title, buyer } = round.manifest;
  if (!(await opensAddress(light, receipt.auditKey, round.manifest.recordAddress))) {
    throw new Error('The audit key in this receipt belongs to another address than the round.');
  }
  const evidence = await readRound(light, receipt.auditKey, round.manifest);
  const inbox = readInbox(evidence, termsOf(round));
  if (values.json) {
    console.log(
      JSON.stringify({ ...evidence, memos: undefined, ...inbox, bids: Object.fromEntries(inbox.bids) }, null, 2),
    );
    return inbox.roundRecord ? 0 : 1;
  }
  console.log(`${title}\n${buyer.name}, key ${fingerprint(buyer.signingKey)}, deadline ${utcTime(deadline)}\n`);
  const bids = [...inbox.bids.entries()].flatMap(([key, records]) =>
    records.map((bid) => ({ ...bid, party: `Supplier ${fingerprint(key)}`, note: STANDING[bid.standing] })),
  );
  const requirements = [inbox.roundRecord, ...inbox.conflictingRounds].flatMap((record, index) =>
    record
      ? [{ ...record, party: 'Buyer', note: index === 0 ? 'requirements' : 'another version of the requirements' }]
      : [],
  );
  for (const record of [...requirements, ...bids].sort((a, b) => (a.height ?? Infinity) - (b.height ?? Infinity))) {
    const margin = record.blockTime === null ? 0 : deadline - record.blockTime;
    console.log(
      [
        String(record.height).padEnd(9),
        record.blockTime === null ? '' : utcTime(record.blockTime),
        `${duration(Math.abs(margin))} ${margin >= 0 ? 'before' : 'after'}`.padEnd(20),
        record.party.padEnd(28),
        record.note,
      ].join('  '),
    );
  }
  console.log(
    `\nRead with the audit key from block ${round.manifest.fromHeight} to ${evidence.tipHeight}. Other memos at this address: ${inbox.ignored}.`,
  );
  console.log('The chain shows keys, not names. Which of them were invited is known to the buyer.');
  return inbox.roundRecord ? 0 : 1;
}

function print({ verdict, subject, checks, seals, evidence, limits }: Report): void {
  console.log(`${verdict.title.toUpperCase()}\n${verdict.summary}\n`);
  console.log(`Round     ${subject.round}`);
  console.log(`Buyer     ${subject.buyer}, key ${subject.buyerKey}`);
  if (subject.supplier) console.log(`Supplier  ${subject.supplier}, key ${subject.supplierKey}`);
  console.log(`Deadline  ${utcTime(subject.deadline)}\n`);
  for (const check of checks) console.log(`  ${SIGNS[check.status]}  ${check.title.padEnd(21)} ${check.summary}`);
  console.log(`\n${(evidence.height === null ? 'Seal in the receipt' : 'Recorded seal').padEnd(21)}${seals.recorded}`);
  if (seals.recomputed) {
    const different = countDifferences(seals.recorded, seals.recomputed);
    console.log(`Seal of these files  ${seals.recomputed}${different ? `  (${different} of 256 bits differ)` : ''}`);
  }
  if (evidence.txid) console.log(`Transaction          ${evidence.txid}`);
  console.log(`\nNot proven by this:\n${limits.map((limit) => `  ${limit}`).join('\n')}`);
}

function loadFonts() {
  const { resolve } = createRequire(import.meta.url);
  const font = (file: string) => readFileSync(resolve(`@expo-google-fonts/golos-text/${file}.ttf`));
  return { regular: font('400Regular/GolosText_400Regular'), bold: font('600SemiBold/GolosText_600SemiBold') };
}
