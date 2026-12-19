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
import { readRound } from '../server/chain/audit.ts';
import { readTransaction } from '../server/chain/reader.ts';
import { assertExpectedChain, connect } from '../server/chain/wallets.ts';
import { loadConfig } from '../server/config.ts';

const USAGE = `Checks a Qalyp Proof receipt against Zcash testnet, without a Qalyp server.

  npm run verify -- <receipt.json> <files...>     check files against a receipt
  npm run verify -- <receipt.json> --records      list every record of the round

  --pdf <file>    also write the report as a PDF
  --json          print the report as JSON

The light wallet server is taken from LIGHTWALLETD_URL.
Exit code 0 means verified, 1 means any other result, 2 means that the check could not run.`;

const SIGNS: { [S in CheckStatus]: string } = { pass: 'pass', note: 'note', fail: 'FAIL', pending: 'wait', unknown: '  - ' };
const STANDING: { [S in BidStanding]: string } = {
  effective: 'counts',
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
if (values.help || !receiptPath) {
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
    writeFileSync(values.pdf, await buildReportPdf([report], loadFonts()));
    console.error(`\nReport written to ${values.pdf}`);
  }
  return report.verdict.code === 'verified' ? 0 : 1;
}

/** With the audit key everything in the round is read. Otherwise the delivery proofs open single records. */
async function gather(light: LightClient, receipt: Receipt): Promise<{ evidence: Evidence; transaction?: Uint8Array }> {
  const { delivery, auditKey } = receipt;
  if (!delivery && !auditKey) {
    throw new Error('This receipt was saved too early. Save it again when the record is in a block, or after the round has closed.');
  }
  const transactions = new Map<string, PublicTransaction>();
  for (const { txid } of proofsOf(receipt)) {
    const found = await readTransaction(light, txid);
    if (!found) throw new Error(`The light wallet server does not know transaction ${txid}.`);
    transactions.set(txid, found);
  }
  const own = delivery && transactions.get(delivery.txid);
  const evidence = auditKey
    ? await readRound(light, auditKey)
    : evidenceFromProofs(receipt, transactions, (await light.getTip()).height);
  return { evidence, ...(own ? { transaction: own.raw } : {}) };
}

async function listRecords(light: LightClient, receipt: Receipt): Promise<number> {
  if (!receipt.auditKey) {
    throw new Error('This receipt has no audit key. It is added when the round has closed, so save the receipt again.');
  }
  const round = receipt.kind === 'round' ? receipt.opening : receipt.round;
  const { deadline, title, buyer } = round.manifest;
  const evidence = await readRound(light, receipt.auditKey);
  const inbox = readInbox(evidence, termsOf(round));
  console.log(`${title}\n${buyer.name}, deadline ${utcTime(deadline)}\n`);
  const bids = [...inbox.bids.entries()].flatMap(([key, records]) =>
    records.map((bid) => ({ ...bid, party: `Supplier ${fingerprint(key)}`, note: STANDING[bid.standing] })),
  );
  const requirements = [inbox.roundRecord, ...inbox.conflictingRounds].flatMap((record, index) =>
    record ? [{ ...record, party: 'Buyer', note: index === 0 ? 'requirements' : 'another version of the requirements' }] : [],
  );
  for (const record of [...requirements, ...bids]) {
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
  console.log(`\nRead up to block ${evidence.tipHeight} with the audit key. ${inbox.ignored} other memos at this address.`);
  return inbox.roundRecord ? 0 : 1;
}

function print({ verdict, subject, checks, seals, evidence, limits }: Report): void {
  console.log(`${verdict.title.toUpperCase()}\n${verdict.summary}\n`);
  console.log(`Round     ${subject.round}`);
  console.log(`Buyer     ${subject.buyer}`);
  if (subject.supplier) console.log(`Supplier  ${subject.supplier}`);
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
