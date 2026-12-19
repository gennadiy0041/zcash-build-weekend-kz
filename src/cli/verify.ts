import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { basename } from 'node:path';
import { parseArgs } from 'node:util';
import type { LightClient } from '@zcashlabs/zcash.js';
import { readFile } from '../client/files.ts';
import { buildReportPdf } from '../client/report-pdf.ts';
import { countDifferences } from '../protocol/dots.ts';
import { fingerprint } from '../protocol/keys.ts';
import { checkReceipt, parseReceipt } from '../protocol/receipt.ts';
import type { Receipt } from '../protocol/receipt.ts';
import { readInbox, SETTLED_CONFIRMATIONS, termsOf } from '../protocol/records.ts';
import type { BidStanding, Evidence } from '../protocol/records.ts';
import { duration, evidenceFromProofs, proofsOf, RECEIPT_PROBLEMS, utcTime, verify } from '../protocol/verify.ts';
import type { CheckStatus, PublicTransaction, Report } from '../protocol/verify.ts';
import { opensAddress, readRound } from '../server/chain/audit.ts';
import { closingHeight } from '../server/chain/clock.ts';
import { readTransaction } from '../server/chain/reader.ts';
import { assertExpectedChain, connect } from '../server/chain/wallets.ts';
import { loadConfig } from '../server/config.ts';

const USAGE = `Checks a Qalyp Proof receipt against Zcash testnet, without a Qalyp server.

  npm run verify -- <receipt.json> <files...>     check files against a receipt
  npm run verify -- <receipt.json> --records      list every record of the round

  --json          print the result as JSON
  --pdf <file>    also write the report about the files as a PDF
  --all           with --records: look for late records until today, which can take long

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
    all: { type: 'boolean', default: false },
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
  const gathered = await gather(light, receipt);
  const report = verify({ receipt, files: files.map((file) => file.entry), ...gathered });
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
  if (!checkReceipt(receipt).ok) {
    // Its address and its blocks may be invented, so there is nothing to look for on the chain.
    return { evidence: evidenceFromProofs(receipt, new Map(), (await light.getTip()).height) };
  }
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
    ? await readUntilClosed(light, auditKey, receipt, own?.height ?? 0)
    : evidenceFromProofs(receipt, transactions, (await light.getTip()).height);
  return { evidence, ...(own ? { transaction: own.raw } : {}) };
}

/**
 * Every record until the chain had closed the round and its last records were settled. Nothing after
 * that can change which bids count, so a check takes as long next year as it takes today. Only a
 * late record can be anywhere, so the rest is read when the own record is still missing.
 */
async function readUntilClosed(light: LightClient, auditKey: string, receipt: Receipt, own: number): Promise<Evidence> {
  const { manifest } = roundOf(receipt);
  const closed = await closingHeight(light, manifest.deadline, manifest.fromHeight);
  if (closed === null) return readRound(light, auditKey, manifest);
  const evidence = await readRound(light, auditKey, manifest, await settledAfter(light, Math.max(closed, own)));
  const found = evidence.memos.some(({ memo }) => memo === receipt.memo);
  return found ? evidence : readRound(light, auditKey, manifest);
}

/** The block that gives a record in this one enough confirmations, or the newest one. */
async function settledAfter(light: LightClient, height: number): Promise<number> {
  return Math.min(height + SETTLED_CONFIRMATIONS, (await light.getTip()).height);
}

function roundOf(receipt: Receipt) {
  return receipt.kind === 'round' ? receipt.opening : receipt.round;
}

async function listRecords(light: LightClient, receipt: Receipt): Promise<number> {
  const checked = checkReceipt(receipt);
  if (!checked.ok) throw new Error(RECEIPT_PROBLEMS[checked.problem]);
  if (!receipt.auditKey) {
    throw new Error('This receipt has no audit key. It is added when the round has closed, so save the receipt again.');
  }
  const round = roundOf(receipt);
  const { deadline, title, buyer } = round.manifest;
  if (!(await opensAddress(light, receipt.auditKey, round.manifest.recordAddress))) {
    throw new Error('The audit key in this receipt belongs to another address than the round.');
  }
  const closed = values.all ? null : await closingHeight(light, deadline, round.manifest.fromHeight);
  const lastBlock = closed === null ? undefined : await settledAfter(light, closed);
  const evidence = await readRound(light, receipt.auditKey, round.manifest, lastBlock);
  const inbox = readInbox(evidence, termsOf(round));
  const { roundRecord, conflictingRounds, foreignRound } = inbox;
  const exitCode = roundRecord && !foreignRound ? 0 : 1;
  if (values.json) {
    console.log(
      JSON.stringify({ ...evidence, memos: undefined, ...inbox, bids: Object.fromEntries(inbox.bids) }, null, 2),
    );
    return exitCode;
  }
  console.log(`${title}\n${buyer.name}, key ${fingerprint(buyer.signingKey)}, deadline ${utcTime(deadline)}\n`);
  const bids = [...inbox.bids.entries()].flatMap(([key, records]) =>
    records.map((bid) => ({ ...bid, party: `Supplier ${fingerprint(key)}`, note: STANDING[bid.standing] })),
  );
  if (foreignRound) console.log('NOT THE ROUND OF THIS ADDRESS. Another key sealed a round here first.\n');
  else if (!roundRecord) console.log('NOT SEALED. No record shows that the buyer sealed these terms.\n');
  const requirements = [
    ...(foreignRound
      ? [
          {
            ...foreignRound,
            party: `Buyer ${fingerprint(foreignRound.record.key)}`,
            note: 'another round, sealed first',
          },
        ]
      : []),
    ...(roundRecord ? [{ ...roundRecord, party: 'Buyer', note: 'requirements' }] : []),
    ...conflictingRounds.map((record) => ({ ...record, party: 'Buyer', note: 'another version of the requirements' })),
  ];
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
  if (closed !== null) {
    console.log(
      `The chain closed the round at block ${closed}. Records after that are late. --all looks for them too.`,
    );
  }
  console.log('The chain shows keys, not names. Which of them were invited is known to the buyer.');
  return exitCode;
}

function print({ verdict, subject, checks, seals, evidence, limits }: Report): void {
  console.log(`${verdict.title.toUpperCase()}\n${verdict.summary}\n`);
  console.log(`Round     ${subject.round}`);
  console.log(`Buyer     ${subject.buyer}, key ${subject.buyerKey}`);
  if (subject.supplier) console.log(`Supplier  ${subject.supplier}, key ${subject.supplierKey}`);
  console.log(`Deadline  ${utcTime(subject.deadline)}\n`);
  for (const check of checks) console.log(`  ${SIGNS[check.status]}  ${check.title.padEnd(21)} ${check.summary}`);
  if (seals.recorded) {
    console.log(
      `\n${(evidence.height === null ? 'Seal in the receipt' : 'Recorded seal').padEnd(21)}${seals.recorded}`,
    );
  }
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
