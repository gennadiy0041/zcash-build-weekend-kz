import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { basename } from 'node:path';
import { parseArgs } from 'node:util';
import type { LightClient } from '@zcashlabs/zcash.js';
import { readFile } from '../client/files.ts';
import { buildReportPdf } from '../client/report-pdf.ts';
import { countDifferences } from '../protocol/dots.ts';
import { fingerprint, parseFingerprint } from '../protocol/keys.ts';
import type { RoundManifest } from '../protocol/manifest.ts';
import { checkReceipt, parseReceipt } from '../protocol/receipt.ts';
import type { Receipt } from '../protocol/receipt.ts';
import { FIRST_BLOCK, readInbox, SETTLED_CONFIRMATIONS, termsOf } from '../protocol/records.ts';
import type { BidStanding, Evidence } from '../protocol/records.ts';
import { duration, evidenceFromProofs, proofsOf, RECEIPT_PROBLEMS, utcTime, verify } from '../protocol/verify.ts';
import type { CheckStatus, PublicTransaction, Report } from '../protocol/verify.ts';
import { opensAddress, readRound } from '../server/chain/audit.ts';
import { closingHeight } from '../server/chain/clock.ts';
import { readTransaction } from '../server/chain/reader.ts';
import { assertExpectedChain, connect } from '../server/chain/wallets.ts';
import { loadConfig } from '../server/config.ts';
import { explainErrors } from './explain-errors.ts';

const USAGE = `Checks a Qalyp Proof receipt against Zcash testnet, without a Qalyp server.

  npm run verify -- <receipt.json> <files...>     check files against a receipt
  npm run verify -- <receipt.json> --records      list every record of the round

  --buyer-key <key>  compare the key of the buyer with the one that the buyer has published
  --proofs-only      leave the audit key unused and open only the records in the receipt
  --quick            start at the block that the receipt names. This is faster for a later round,
                     but an earlier round at the same address would stay unseen
  --all              with --records: look for late records until today, which can take long
  --pdf <file>       also write the report about the files as a PDF
  --json             print the result as JSON

The light wallet server is taken from LIGHTWALLETD_URL. It sees which transactions are requested.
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

explainErrors();
const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    records: { type: 'boolean', default: false },
    json: { type: 'boolean', default: false },
    pdf: { type: 'string' },
    all: { type: 'boolean', default: false },
    quick: { type: 'boolean', default: false },
    'proofs-only': { type: 'boolean', default: false },
    'buyer-key': { type: 'string' },
    help: { type: 'boolean', short: 'h', default: false },
  },
});
const [receiptPath, ...filePaths] = positionals;
if (values.help || !receiptPath || (values.records && values.pdf)) {
  console.log(USAGE);
  process.exit(values.help ? 0 : 2);
}

const buyerFingerprint = values['buyer-key'] === undefined ? undefined : parseFingerprint(values['buyer-key']);

if (buyerFingerprint === null) throw new Error('--buyer-key needs 16 characters, such as "07B4 A30C DBD5 91E4".');
for (const path of positionals) if (!existsSync(path)) throw new Error(`There is no file ${path}`);
const receipt = parseReceipt(readFileSync(receiptPath, 'utf8'));
if ('problem' in receipt) throw new Error(`${receiptPath}: ${RECEIPT_PROBLEMS[receipt.problem]}`);
const { lightwalletdUrl, network } = loadConfig();
const light = await connect(lightwalletdUrl, network);
await assertExpectedChain(light);
console.error(`Reading Zcash testnet from ${lightwalletdUrl} ...\n`);
process.exit(values.records ? await listRecords(light, receipt) : await checkFiles(light, receipt, filePaths));

async function checkFiles(light: LightClient, receipt: Receipt, paths: string[]): Promise<number> {
  const files = await Promise.all(
    paths.map((path) =>
      readFile({ name: basename(path), arrayBuffer: async () => new Uint8Array(readFileSync(path)).buffer }),
    ),
  );
  const gathered = await gather(light, receipt);
  const report = verify({
    receipt,
    files: files.map((file) => file.entry),
    ...gathered,
    ...(buyerFingerprint ? { buyerFingerprint } : {}),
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
  if (!checkReceipt(receipt).ok) {
    // Its address and its blocks may be invented, so there is nothing to look for on the chain.
    return { evidence: evidenceFromProofs(receipt, new Map(), (await light.getTip()).height) };
  }
  const { delivery } = receipt;
  const given = values['proofs-only'] ? null : receipt.auditKey;
  const fits = given !== null && (await opensAddress(light, given, roundOf(receipt).manifest.recordAddress));
  const auditKey = fits ? given : null;
  if (given && !auditKey) console.error('The audit key in this receipt belongs to another address. It is ignored.\n');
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
  if (closed === null) return readInboxOf(light, auditKey, manifest);
  const evidence = await readInboxOf(light, auditKey, manifest, Math.max(closed, own));
  const found = evidence.memos.some(({ memo }) => memo === receipt.memo);
  return found ? evidence : readInboxOf(light, auditKey, manifest);
}

/**
 * Reads the address of a round up to a block and its confirmations, or up to the newest block. The
 * receipt was written by the party that is being checked. So its start height is only a hint, and
 * the reading begins where the first record of this protocol could be.
 */
async function readInboxOf(
  light: LightClient,
  auditKey: string,
  { recordAddress, fromHeight }: RoundManifest,
  upTo = Infinity,
): Promise<Evidence> {
  const { height: tip } = await light.getTip();
  const first = values.quick ? fromHeight : Math.min(fromHeight, FIRST_BLOCK);
  const last = Math.min(upTo + SETTLED_CONFIRMATIONS, tip);
  const blocks = last - first + 1;
  console.error(`Reading ${blocks.toLocaleString('en-US')} blocks, ${first} to ${last}, with the audit key ...\n`);
  if (values.quick) console.error('Earlier blocks are not read. A round that was there before would stay unseen.\n');
  return readRound(light, auditKey, { recordAddress, fromHeight: first }, last);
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
  const evidence = await readInboxOf(light, receipt.auditKey, round.manifest, closed ?? Infinity);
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
  console.log(`\nRead up to block ${evidence.tipHeight}. Other memos at this address: ${inbox.ignored}.`);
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
