import { memoText, orchardReceiver, verifyDisclosure } from '../disclosure/index.ts';
import type { DisclosureFailure } from '../disclosure/index.ts';
import { commit } from './commitment.ts';
import { fingerprint } from './keys.ts';
import type { DocumentEntry } from './manifest.ts';
import { checkReceipt } from './receipt.ts';
import type { DeliveryProof, Receipt, ReceiptProblem } from './receipt.ts';
import { byChainOrder, confirmations, readInbox, SETTLED_CONFIRMATIONS, termsOf } from './records.ts';
import type { BidStanding, ChainMemo, Evidence, Inbox, Located, RankedBid } from './records.ts';
import type { Record } from './memo.ts';

/**
 * The verification engine. It is a pure function of three inputs: the receipt, the files and
 * what a viewing key reads from Zcash. The browser, the command line and the tests run the
 * same code, so a verdict can be reproduced without the Qalyp server or its database.
 */

/** Where a fact on the report comes from, so nobody has to guess whom they trust for it. */
export type Provenance = 'device' | 'receipt' | 'zcash' | 'server';

export type Fact = {
  label: string;
  value: string;
  from: Provenance;
  kind?: 'hash' | 'txid' | 'time';
  state?: 'match' | 'differ';
  /** The value was compared with the sealed one, so the reader can be told "same" or "different". */
  compared?: true;
};

export type CheckStatus = 'pass' | 'fail' | 'pending' | 'unknown' | 'note';
export type CheckId = 'integrity' | 'inclusion' | 'deadline' | 'identity';
export type Check = {
  id: CheckId;
  title: string;
  status: CheckStatus;
  /** Where the answer comes from. */
  from: Provenance;
  summary: string;
  facts: Fact[];
};

export type DocumentResult =
  | { sealed: DocumentEntry; provided: DocumentEntry; status: 'match' | 'changed' }
  | { sealed: DocumentEntry; provided: null; status: 'missing' }
  /** A file at hand that is not part of the seal at all. */
  | { sealed: null; provided: DocumentEntry; status: 'unsealed' };

export type VerdictCode =
  | 'verified'
  | 'changed'
  | 'late'
  | 'superseded'
  | 'conflict'
  | 'confirming'
  | 'missing'
  | 'wrong-key'
  | 'unsealed-terms'
  | 'incomplete'
  | 'receipt-altered';

export type Report = {
  format: 'qalyp-proof-report/1';
  generatedAt: string;
  verdict: { code: VerdictCode; title: string; summary: string };
  subject: {
    kind: Receipt['kind'];
    round: string;
    buyer: string;
    supplier: string | null;
    deadline: number;
    commitment: string;
    roundCommitment: string;
    /** Records that were found for this party, oldest first. */
    history: { txid: string; height: number | null; blockTime: number | null; standing: BidStanding | 'sealed'; current: boolean }[];
  };
  checks: Check[];
  documents: DocumentResult[];
  /**
   * The seal in the record, and the seal that the files at hand produce with the salt from the
   * receipt. They are equal only when every file is unchanged. `null` while files are missing.
   */
  seals: { recorded: string; recomputed: string | null };
  evidence: {
    network: 'testnet';
    source: Evidence['source'];
    scope: Evidence['scope'];
    observedAt: string;
    tipHeight: number;
    txid: string | null;
    height: number | null;
    blockTime: number | null;
    confirmations: number;
    memo: string;
  };
  limits: string[];
};

export type VerifyInput = {
  receipt: Receipt;
  /** Name, size and SHA-256 of the files at hand, computed on this device. */
  files: readonly DocumentEntry[];
  evidence: Evidence;
  /** Raw bytes of the transaction named by the delivery proof, from any source. */
  transaction?: Uint8Array;
  /** Whether the signing key accepted an invitation, when the server reported it. */
  signer?: 'invited' | 'not-invited';
  now?: Date;
};

/** Block times can deviate from real time by minutes, so close results are pointed out. */
export const CLOSE_CALL_SECONDS = 15 * 60;

export const LIMITS_OF_PROOF = [
  'A seal shows that this exact content existed when its block was mined. It does not show that the content is true, who wrote it, or that the signer had authority to make the offer.',
  'Neither party sets the clock. Miners write block times and consensus keeps them within a window, so a block time can differ from real time by minutes.',
  'This release uses Zcash testnet. Testnet coins have no value, few miners run it and it can be reset, so treat this report as a demonstration.',
] as const;

const SINGLE_RECORD_LIMIT =
  'Only the records named in this receipt were opened. Whether the same party sealed other versions can be seen with the audit key of the round.';

export const RECEIPT_PROBLEMS: { [K in ReceiptProblem]: string } = {
  unreadable: 'This file is not valid JSON.',
  'not-a-receipt': 'This file is not a Qalyp Proof receipt.',
  'memo-invalid': 'The record in this receipt is not valid or its signature is broken.',
  'contents-do-not-match': 'The contents of this receipt were edited: they do not produce the seal in its record.',
  'round-does-not-match': 'This bid was sealed for a different version of the round.',
  'key-does-not-match': 'The key in this receipt is not the key that signed the record.',
};

const ROUND_VERDICTS: { [K in VerdictCode]: [title: string, summary: string] } = {
  verified: ['Verified', 'These are the exact requirements that were sealed for this round.'],
  changed: ['Changed after sealing', 'At least one file is not the file that the buyer sealed.'],
  late: ['Sealed after the deadline', 'The files are unchanged, but the requirements were sealed after the deadline.'],
  superseded: ['Replaced', 'A later record replaced this one.'],
  conflict: ['Conflicting versions', 'The buyer sealed more than one version of this round. Each bid names the version it answers.'],
  confirming: ['Waiting for confirmations', 'The record is on its way into the chain. Check again in a few minutes.'],
  missing: ['No record on Zcash', 'The round has no record with this seal.'],
  'wrong-key': ['Signed by an unexpected key', 'The record was not signed by the key of this buyer.'],
  'unsealed-terms': [
    'Round terms not confirmed',
    'No record shows that the buyer sealed the deadline and the requirements that this bid names.',
  ],
  incomplete: ['Add the files', 'The seal was found. Add the original files to check their contents.'],
  'receipt-altered': ['Receipt does not match', 'The receipt was edited or damaged.'],
};
const BID_VERDICTS: { [K in VerdictCode]: [title: string, summary: string] } = {
  ...ROUND_VERDICTS,
  verified: ['Verified', 'This is the exact proposal that was sealed before the deadline.'],
  changed: ['Changed after sealing', 'At least one file is not the file that the supplier sealed.'],
  late: ['Sealed after the deadline', 'The files are unchanged, but the record reached Zcash too late.'],
  superseded: ['Replaced by a later bid', 'The supplier sealed a newer version before the deadline. The newer one counts.'],
  missing: ['No record on Zcash', 'The round has no record with this seal, so it does not count as a bid.'],
  'wrong-key': ['Signed by an unexpected key', 'The record was not signed by the key that accepted the invitation.'],
};

export function verify(input: VerifyInput): Report {
  const { receipt, files, evidence } = input;
  const checked = checkReceipt(receipt);
  if (!checked.ok) return alteredReceipt(input, checked.problem);

  const { record, round } = checked;
  const terms = termsOf(round);
  const inbox = readInbox(evidence, terms);
  const documents = compareDocuments(receipt.opening.manifest.documents, files);

  const history = record.kind === 'bid' ? (inbox.bids.get(record.key) ?? []) : [];
  const own: Located<Record> | null =
    record.kind === 'round' ? inbox.roundRecord : (history.find((bid) => bid.memo === receipt.memo) ?? null);

  const integrity = integrityCheck(documents, files.length > 0, own !== null);
  const inclusion = inclusionCheck(own, input, round.manifest.recordAddress);
  const deadline =
    record.kind === 'round'
      ? roundDeadlineCheck(own, inbox, terms.deadline)
      : bidDeadlineCheck(own as RankedBid | null, history, inbox, terms.deadline);
  const identity = identityCheck(record, own !== null, terms.buyerKey, input.signer);

  const code = decide({
    integrity,
    inclusion,
    deadline,
    identity,
    termsSealed: inbox.roundRecord !== null,
    superseded: own !== null && 'standing' in own && own.standing === 'superseded',
    conflict: record.kind === 'round' && inbox.conflictingRounds.length > 0,
  });
  const [title, summary] = (record.kind === 'round' ? ROUND_VERDICTS : BID_VERDICTS)[code];

  return {
    format: 'qalyp-proof-report/1',
    generatedAt: (input.now ?? new Date()).toISOString(),
    verdict: { code, title, summary },
    subject: {
      kind: receipt.kind,
      round: round.manifest.title,
      buyer: round.manifest.buyer.name,
      supplier: receipt.kind === 'bid' ? receipt.opening.manifest.supplier.name : null,
      deadline: terms.deadline,
      commitment: record.commitment,
      roundCommitment: terms.commitment,
      history:
        record.kind === 'bid'
          ? history.map((bid) => historyEntry(bid, bid.standing, bid.memo === receipt.memo))
          : own
            ? [historyEntry(own, 'sealed', true)]
            : [],
    },
    checks: [integrity, inclusion, deadline, identity],
    documents,
    seals: { recorded: record.commitment, recomputed: sealOf(receipt, documents) },
    evidence: {
      network: evidence.network,
      source: evidence.source,
      scope: evidence.scope,
      observedAt: evidence.observedAt,
      tipHeight: evidence.tipHeight,
      txid: own?.txid ?? null,
      height: own?.height ?? null,
      blockTime: own?.blockTime ?? null,
      confirmations: confirmations(own?.height ?? null, evidence.tipHeight),
      memo: receipt.memo,
    },
    limits: evidence.scope === 'record' ? [SINGLE_RECORD_LIMIT, ...LIMITS_OF_PROOF] : [...LIMITS_OF_PROOF],
  };
}

/** Seals the same manifest again, with the files at hand. */
function sealOf({ opening }: Receipt, results: DocumentResult[]): string | null {
  const documents: DocumentEntry[] = [];
  for (const { sealed, provided } of results) {
    if (!provided) return null;
    documents.push({ ...provided, name: sealed?.name ?? provided.name });
  }
  return commit({ manifest: { ...opening.manifest, documents }, salt: opening.salt });
}

function historyEntry(
  memo: Located<Record>,
  standing: BidStanding | 'sealed',
  current: boolean,
): Report['subject']['history'][number] {
  return { txid: memo.txid, height: memo.height, blockTime: memo.blockTime, standing, current };
}

function decide(results: {
  integrity: Check;
  inclusion: Check;
  deadline: Check;
  identity: Check;
  termsSealed: boolean;
  superseded: boolean;
  conflict: boolean;
}): VerdictCode {
  if (results.integrity.status === 'fail') return 'changed';
  if (results.inclusion.status === 'fail') return 'missing';
  if (results.identity.status === 'fail') return 'wrong-key';
  if (!results.termsSealed) return 'unsealed-terms';
  if (results.deadline.status === 'fail') return 'late';
  if (results.superseded) return 'superseded';
  if (results.conflict) return 'conflict';
  if (results.inclusion.status === 'pending' || results.deadline.status === 'pending') return 'confirming';
  if (results.integrity.status !== 'pass') return 'incomplete';
  return 'verified';
}

/**
 * Pairs each sealed document with a file at hand, by contents first and by name second. Files that
 * are left over were never sealed. They are reported, because a person may read them as part of the bid.
 */
export function compareDocuments(sealed: readonly DocumentEntry[], provided: readonly DocumentEntry[]): DocumentResult[] {
  const free = [...provided];
  const take = (matches: (file: DocumentEntry) => boolean): DocumentEntry | null => {
    const index = free.findIndex(matches);
    return index === -1 ? null : free.splice(index, 1)[0]!;
  };
  const exact = sealed.map(
    (entry) =>
      take((file) => file.sha256 === entry.sha256 && file.name === entry.name) ?? take((file) => file.sha256 === entry.sha256),
  );
  const changed = sealed.map((entry, index) => (exact[index] ? null : take((file) => file.name === entry.name)));
  const open = sealed.filter((_, index) => !exact[index] && !changed[index]).length;
  return [
    ...sealed.map((entry, index): DocumentResult => {
      const match = exact[index];
      if (match) return { sealed: entry, provided: match, status: 'match' };
      // A single file with another name can only be meant as the single document that is still open.
      const other = changed[index] ?? (open === 1 && free.length === 1 ? free.splice(0, 1)[0]! : null);
      return other ? { sealed: entry, provided: other, status: 'changed' } : { sealed: entry, provided: null, status: 'missing' };
    }),
    ...free.map((file): DocumentResult => ({ sealed: null, provided: file, status: 'unsealed' })),
  ];
}

function integrityCheck(documents: DocumentResult[], anyFiles: boolean, recorded: boolean): Check {
  const namesOf = (status: DocumentResult['status']) =>
    documents.filter((entry) => entry.status === status).map((entry) => (entry.provided ?? entry.sealed)!.name);
  const changed = namesOf('changed');
  const unsealed = namesOf('unsealed');
  const missing = namesOf('missing');
  const base = { id: 'integrity' as const, title: 'Document integrity', from: 'device' as const };
  const facts = documents.flatMap(({ sealed, provided }): Fact[] => {
    if (!provided) return [{ label: 'Sealed file', value: sealed.name, from: 'receipt' }];
    if (!sealed) {
      return [
        { label: 'Not part of the seal', value: provided.name, from: 'device', state: 'differ' },
        { label: 'Fingerprint of this file', value: provided.sha256, from: 'device', kind: 'hash', state: 'differ' },
      ];
    }
    const compare = (same: boolean): 'match' | 'differ' => (same ? 'match' : 'differ');
    return [
      { label: 'File name', value: provided.name, from: 'device', compared: true, state: compare(provided.name === sealed.name) },
      {
        label: 'File size',
        value: `${provided.size.toLocaleString('en-US')} bytes`,
        from: 'device',
        compared: true,
        state: compare(provided.size === sealed.size),
      },
      { label: 'Sealed fingerprint', value: sealed.sha256, from: 'receipt', kind: 'hash' },
      {
        label: 'Fingerprint of this file',
        value: provided.sha256,
        from: 'device',
        compared: true,
        kind: 'hash',
        state: compare(provided.sha256 === sealed.sha256),
      },
    ];
  });
  if (changed.length + unsealed.length > 0) {
    const problems = [
      ...(changed.length > 0 ? [`Not the sealed contents: ${changed.join(', ')}.`] : []),
      ...(unsealed.length > 0 ? [`Not part of the seal: ${unsealed.join(', ')}.`] : []),
    ];
    return { ...base, status: 'fail', summary: problems.join(' '), facts };
  }
  if (!anyFiles || missing.length > 0) {
    return { ...base, status: 'unknown', summary: `Not checked yet. Add ${missing.join(', ')}.`, facts };
  }
  const one = documents.length === 1;
  const files = one ? 'The file is' : `${documents.length === 2 ? 'Both' : `All ${documents.length}`} files are`;
  // Without a record on the chain only the receipt says what was sealed.
  const origin = recorded ? (one ? 'that was sealed' : 'that were sealed') : 'named in the receipt';
  return { ...base, status: 'pass', summary: `${files} byte for byte the ${one ? 'one' : 'ones'} ${origin}.`, facts };
}

function inclusionCheck(own: Located<Record> | null, input: VerifyInput, recordAddress: string): Check {
  const { evidence } = input;
  const base = { id: 'inclusion' as const, title: 'Blockchain inclusion', from: 'zcash' as const };
  const checkedUpTo: Fact = {
    label: 'Chain read up to block',
    value: evidence.tipHeight.toLocaleString('en-US'),
    from: 'zcash',
  };
  if (!own) {
    return {
      ...base,
      status: 'fail',
      summary: 'No record with this seal arrived at the round address.',
      facts: [checkedUpTo],
    };
  }
  const count = confirmations(own.height, evidence.tipHeight);
  const facts: Fact[] = [
    { label: 'Transaction', value: own.txid, from: 'zcash', kind: 'txid' },
    { label: 'Block', value: own.height?.toLocaleString('en-US') ?? 'Not mined yet', from: 'zcash' },
    { label: 'Confirmations', value: count.toLocaleString('en-US'), from: 'zcash' },
    checkedUpTo,
  ];
  const delivery = deliveryFact(input, recordAddress);
  if (delivery) facts.push(delivery);
  if (delivery?.state === 'differ') {
    return { ...base, status: 'fail', summary: 'The delivery proof does not open this record.', facts };
  }
  if (own.height === null) {
    return { ...base, status: 'pending', summary: 'Sent, but not in a block yet.', facts };
  }
  const block = own.height.toLocaleString('en-US');
  if (count < SETTLED_CONFIRMATIONS) {
    const summary = `In block ${block} with ${count} of ${SETTLED_CONFIRMATIONS} confirmations.`;
    return { ...base, status: 'pending', summary, facts };
  }
  return { ...base, status: 'pass', summary: `The seal is in block ${block} of Zcash testnet.`, facts };
}

/**
 * Opens the disclosed output on this device: transaction ID, address and memo must all fit. The
 * proof may name a later copy of the record, because anybody can send a known memo once more.
 */
function deliveryFact({ receipt, transaction, evidence }: VerifyInput, recordAddress: string): Fact | null {
  if (!receipt.delivery || !transaction) return null;
  const label = 'Delivery proof';
  const differ = (value: string): Fact => ({ label, value, from: 'device', state: 'differ' });
  const { txid } = receipt.delivery;
  if (!evidence.memos.some((copy) => copy.txid === txid && copy.memo === receipt.memo)) {
    return differ('Names a transaction without this record');
  }
  const opened = disclose(receipt.delivery, transaction, recordAddress);
  if (!opened.ok) return differ(opened.problem);
  if (opened.memo !== receipt.memo) return differ('The transaction carries another record');
  return { label, value: 'Opened here: this record was paid to the round address', from: 'device', state: 'match' };
}

function disclose(
  delivery: DeliveryProof,
  transaction: Uint8Array,
  recordAddress: string,
): { ok: true; memo: string | null } | { ok: false; problem: string } {
  let receiver: Uint8Array;
  try {
    receiver = orchardReceiver(recordAddress);
  } catch {
    return { ok: false, problem: 'The round address cannot be read' };
  }
  const result = verifyDisclosure(delivery, transaction, receiver);
  return result.ok
    ? { ok: true, memo: memoText(result.output.memo) }
    : { ok: false, problem: DISCLOSURE_PROBLEMS[result.reason] };
}

/** A transaction as everybody can download it, with its place on the chain. */
export type PublicTransaction = { raw: Uint8Array; height: number | null; blockTime: number | null };

/** The delivery proofs in a receipt: of its own record, and for a bid also of the round record. */
export function proofsOf(receipt: Receipt): DeliveryProof[] {
  const round = receipt.kind === 'bid' ? receipt.roundSeal?.delivery : null;
  return [receipt.delivery, round].filter((proof) => proof !== null && proof !== undefined);
}

/**
 * Evidence without any viewing key: each delivery proof opens one output of a public transaction.
 * `transactions` maps transaction IDs to what any source reports about them.
 */
export function evidenceFromProofs(
  receipt: Receipt,
  transactions: ReadonlyMap<string, PublicTransaction>,
  tipHeight: number,
  now = new Date(),
): Evidence {
  const round = receipt.kind === 'round' ? receipt.opening.manifest : receipt.round.manifest;
  const memos = proofsOf(receipt).flatMap((proof): ChainMemo[] => {
    const transaction = transactions.get(proof.txid);
    const opened = transaction && disclose(proof, transaction.raw, round.recordAddress);
    if (!opened?.ok || opened.memo === null) return [];
    const { height, blockTime } = transaction!;
    return [{ txid: proof.txid, outputIndex: proof.actionIndex, height, transactionIndex: null, blockTime, memo: opened.memo }];
  });
  return { network: 'testnet', source: 'live', scope: 'record', observedAt: now.toISOString(), tipHeight, memos };
}

const DISCLOSURE_PROBLEMS: { [K in DisclosureFailure]: string } = {
  'malformed-disclosure': 'The proof is damaged',
  'unsupported-transaction': 'The transaction format is not supported',
  'txid-mismatch': 'The transaction bytes do not match the transaction ID',
  'no-such-action': 'The transaction has no such output',
  'outgoing-ciphertext-not-opened': 'The proof does not open this output',
  'wrong-recipient': 'The output pays another address',
  'note-ciphertext-not-opened': 'The proof does not open this output',
  'wrong-note-version': 'The output has an unexpected format',
  'inconsistent-ephemeral-key': 'The output is inconsistent with the proof',
  'commitment-mismatch': 'The output does not match its commitment',
};

const withoutBlockTime = (own: Located<Record> | null): Pick<Check, 'status' | 'summary'> =>
  own
    ? { status: 'pending', summary: 'The record is not in a block yet, so it has no time.' }
    : { status: 'unknown', summary: 'There is no record, so there is no block time to compare.' };

function bidDeadlineCheck(own: RankedBid | null, history: RankedBid[], inbox: Inbox, deadline: number): Check {
  const base = { id: 'deadline' as const, title: 'Deadline compliance', from: 'zcash' as const };
  const { roundRecord, conflictingRounds } = inbox;
  const deadlineFact: Fact = { label: 'Deadline', value: utcTime(deadline), from: 'receipt', kind: 'time' };
  if (!own || own.blockTime === null) return { ...base, ...withoutBlockTime(own), facts: [deadlineFact] };
  const blockTime: Fact = { label: 'Block time', value: utcTime(own.blockTime), from: 'zcash', kind: 'time' };
  if (!roundRecord) {
    return {
      ...base,
      status: 'fail',
      summary: 'Nothing shows that the buyer sealed the deadline in this receipt.',
      facts: [blockTime, { ...deadlineFact, state: 'differ' }],
    };
  }
  const margin = deadline - own.blockTime;
  const facts: Fact[] = [
    blockTime,
    deadlineFact,
    { label: margin >= 0 ? 'Before the deadline' : 'After the deadline', value: duration(Math.abs(margin)), from: 'zcash' },
  ];
  if (roundRecord.blockTime !== null) {
    facts.push({ label: 'Deadline sealed by the buyer', value: utcTime(roundRecord.blockTime), from: 'zcash', kind: 'time' });
  }
  if (history.length > 1) {
    facts.push({ label: 'Records from this supplier', value: String(history.length), from: 'zcash' });
  }
  if (conflictingRounds.length > 0) {
    facts.push({ label: 'Other versions of the round', value: String(conflictingRounds.length), from: 'zcash', state: 'differ' });
  }
  const close = Math.abs(margin) <= CLOSE_CALL_SECONDS ? ' This is close: block times can be off by minutes.' : '';
  if (margin < 0) {
    return { ...base, status: 'fail', summary: `Sealed ${duration(-margin)} after the deadline.${close}`, facts };
  }
  if (own.standing === 'superseded') {
    return { ...base, status: 'note', summary: 'On time, but the supplier sealed a newer bid before the deadline.', facts };
  }
  const summary = `Sealed ${duration(margin)} before the deadline.${close}`;
  return conflictingRounds.length > 0
    ? { ...base, status: 'note', summary: `${summary} The buyer also sealed another version of the round.`, facts }
    : { ...base, status: 'pass', summary, facts };
}

function roundDeadlineCheck(own: Located<Record> | null, inbox: Inbox, deadline: number): Check {
  const base = { id: 'deadline' as const, title: 'Deadline compliance', from: 'zcash' as const };
  const deadlineFact: Fact = { label: 'Deadline', value: utcTime(deadline), from: 'receipt', kind: 'time' };
  if (!own || own.blockTime === null) return { ...base, ...withoutBlockTime(own), facts: [deadlineFact] };
  const margin = deadline - own.blockTime;
  // The order of the chain decides. Times of neighbouring blocks may go backwards.
  const [firstBid] = [...inbox.bids.values()].flat().sort(byChainOrder);
  const facts: Fact[] = [
    { label: 'Requirements sealed', value: utcTime(own.blockTime), from: 'zcash', kind: 'time' },
    deadlineFact,
  ];
  if (firstBid?.blockTime) {
    facts.push({ label: 'First bid sealed', value: utcTime(firstBid.blockTime), from: 'zcash', kind: 'time' });
  }
  if (inbox.conflictingRounds.length > 0) {
    facts.push({ label: 'Other versions sealed', value: String(inbox.conflictingRounds.length), from: 'zcash' });
  }
  if (margin < 0) {
    return { ...base, status: 'fail', summary: `The requirements were sealed ${duration(-margin)} after the deadline.`, facts };
  }
  const beforeBids = !firstBid || byChainOrder(own, firstBid) < 0;
  return {
    ...base,
    status: beforeBids ? 'pass' : 'note',
    summary: beforeBids
      ? `The requirements were sealed ${duration(margin)} before the deadline.`
      : 'The requirements were sealed before the deadline, but after the first bid.',
    facts,
  };
}

/** A matching key never gets a plain pass, because nobody has verified who holds it. */
function identityCheck(record: Record, recorded: boolean, buyerKey: string, signer: VerifyInput['signer']): Check {
  const base = { id: 'identity' as const, title: 'Identity', from: 'device' as const };
  const role = record.kind === 'round' ? 'buyer' : 'supplier';
  const facts: Fact[] = [
    { label: 'Signing key', value: fingerprint(record.key), from: recorded ? 'zcash' : 'receipt' },
    { label: 'Signature', value: 'Valid', from: 'device', state: 'match' },
  ];
  const legal: Fact = { label: 'Legal identity', value: 'Not verified by Qalyp', from: 'server' };
  if (record.kind === 'bid' && record.key === buyerKey) {
    facts.push({ label: 'Same key as the buyer', value: 'Yes', from: 'device', state: 'differ' }, legal);
    return { ...base, status: 'fail', summary: 'This bid is signed with the key of the buyer, not of a supplier.', facts };
  }
  if (signer === 'not-invited') {
    const [label, value, summary] =
      role === 'buyer'
        ? ['Round', 'Opened with another key', 'This round was opened with another key.']
        : ['Invitation', 'Never accepted with this key', 'No invitation of this round was accepted with this key.'];
    facts.push({ label, value, from: 'server', state: 'differ' }, legal);
    return { ...base, from: 'server', status: 'fail', summary, facts };
  }
  if (signer === 'invited' && role === 'supplier') {
    facts.push({ label: 'Invitation', value: 'Accepted with this key', from: 'server', state: 'match' }, legal);
    return {
      ...base,
      from: 'server',
      status: 'note',
      summary: 'Signed by the key that accepted the invitation. Qalyp does not verify who holds it.',
      facts,
    };
  }
  facts.push(legal);
  return {
    ...base,
    status: 'note',
    summary: `Signed by the ${role} key in the receipt. Qalyp does not verify who holds it.`,
    facts,
  };
}

function alteredReceipt(input: VerifyInput, problem: ReceiptProblem): Report {
  const { receipt, evidence } = input;
  const round = receipt.kind === 'round' ? receipt.opening.manifest : receipt.round.manifest;
  const unknown = (id: CheckId, title: string): Check => ({
    id,
    title,
    from: 'device',
    status: 'unknown',
    summary: 'Not evaluated, because the receipt cannot be trusted.',
    facts: [],
  });
  const [title] = ROUND_VERDICTS['receipt-altered'];
  return {
    format: 'qalyp-proof-report/1',
    generatedAt: (input.now ?? new Date()).toISOString(),
    verdict: { code: 'receipt-altered', title, summary: RECEIPT_PROBLEMS[problem] },
    subject: {
      kind: receipt.kind,
      round: round.title,
      buyer: round.buyer.name,
      supplier: receipt.kind === 'bid' ? receipt.opening.manifest.supplier.name : null,
      deadline: round.deadline,
      commitment: '',
      roundCommitment: '',
      history: [],
    },
    checks: [
      { id: 'integrity', title: 'Document integrity', from: 'device', status: 'fail', summary: RECEIPT_PROBLEMS[problem], facts: [] },
      unknown('inclusion', 'Blockchain inclusion'),
      unknown('deadline', 'Deadline compliance'),
      unknown('identity', 'Identity'),
    ],
    documents: [],
    seals: { recorded: '', recomputed: null },
    evidence: {
      network: evidence.network,
      source: evidence.source,
      scope: evidence.scope,
      observedAt: evidence.observedAt,
      tipHeight: evidence.tipHeight,
      txid: null,
      height: null,
      blockTime: null,
      confirmations: 0,
      memo: receipt.memo,
    },
    limits: [...LIMITS_OF_PROOF],
  };
}

/** `19 Dec 2026, 14:05:33 UTC` */
export function utcTime(seconds: number): string {
  const date = new Date(seconds * 1000);
  const day = date.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
  return `${day}, ${date.toISOString().slice(11, 19)} UTC`;
}

/** `2 days 3 h`, `14 min 5 s`: the two largest units. */
export function duration(seconds: number): string {
  const units: [number, string, string][] = [
    [86_400, 'day', 'days'],
    [3_600, 'h', 'h'],
    [60, 'min', 'min'],
    [1, 's', 's'],
  ];
  const parts: string[] = [];
  let rest = Math.round(seconds);
  for (const [size, one, many] of units) {
    const count = Math.floor(rest / size);
    rest -= count * size;
    if (count > 0) parts.push(`${count} ${count === 1 ? one : many}`);
    if (parts.length === 2) break;
  }
  return parts.length > 0 ? parts.join(' ') : '0 s';
}
