import { fingerprint } from './keys.ts';
import type { DocumentEntry } from './manifest.ts';
import { checkReceipt } from './receipt.ts';
import type { Receipt, ReceiptProblem } from './receipt.ts';
import { confirmations, readInbox, SETTLED_CONFIRMATIONS } from './records.ts';
import type { BidStanding, Evidence, Inbox, Located, RankedBid } from './records.ts';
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
};

export type CheckStatus = 'pass' | 'fail' | 'pending' | 'unknown' | 'note';
export type CheckId = 'integrity' | 'inclusion' | 'deadline' | 'identity';
export type Check = {
  id: CheckId;
  title: string;
  status: CheckStatus;
  summary: string;
  facts: Fact[];
};

export type DocumentResult = {
  sealed: DocumentEntry;
  provided: DocumentEntry | null;
  status: 'match' | 'changed' | 'missing';
};

export type VerdictCode =
  | 'verified'
  | 'changed'
  | 'late'
  | 'superseded'
  | 'conflict'
  | 'confirming'
  | 'missing'
  | 'wrong-key'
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
  evidence: {
    network: 'testnet';
    source: Evidence['source'];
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
  /** Key that accepted the invitation, when the server reported one. */
  invitedKey?: string;
  now?: Date;
};

/** Block times can deviate from real time by a few minutes, so close results are pointed out. */
export const CLOSE_CALL_SECONDS = 300;

export const LIMITS_OF_PROOF = [
  'A seal shows that this exact content existed when its block was mined. It does not show that the content is true, who wrote it, or that the signer had authority to make the offer.',
  'Miners set block times within the limits of the Zcash protocol. A block time can differ from real time by minutes.',
  'This release uses Zcash testnet. Testnet coins have no value and the test network can be reset.',
] as const;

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
  const roundCommitment = record.kind === 'round' ? record.commitment : record.round;
  const { deadline } = round.manifest;
  const inbox = readInbox(evidence, { commitment: roundCommitment, deadline });
  const documents = compareDocuments(receipt.opening.manifest.documents, files);

  const own: Located<Record> | null =
    record.kind === 'round'
      ? inbox.roundRecord
      : (inbox.bids.get(record.key)?.find((bid) => bid.memo === receipt.memo) ?? null);
  const history = record.kind === 'bid' ? (inbox.bids.get(record.key) ?? []) : [];

  const integrity = integrityCheck(documents, files.length > 0);
  const inclusion = inclusionCheck(own, evidence);
  const deadlineResult =
    record.kind === 'round'
      ? roundDeadlineCheck(own, inbox, deadline)
      : bidDeadlineCheck(own as RankedBid | null, history, deadline);
  const identity = identityCheck(record, input.invitedKey);

  const code = decide({
    integrity,
    inclusion,
    deadline: deadlineResult,
    identity,
    superseded: own !== null && 'standing' in own && own.standing === 'superseded',
    conflict: record.kind === 'round' && inbox.conflictingRounds.some((other) => other.record.key === record.key),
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
      deadline,
      commitment: record.commitment,
      roundCommitment,
      history:
        record.kind === 'bid'
          ? history.map((bid) => historyEntry(bid, bid.standing, bid.memo === receipt.memo))
          : own
            ? [historyEntry(own, 'sealed', true)]
            : [],
    },
    checks: [integrity, inclusion, deadlineResult, identity],
    documents,
    evidence: {
      network: evidence.network,
      source: evidence.source,
      observedAt: evidence.observedAt,
      tipHeight: evidence.tipHeight,
      txid: own?.txid ?? null,
      height: own?.height ?? null,
      blockTime: own?.blockTime ?? null,
      confirmations: confirmations(own?.height ?? null, evidence.tipHeight),
      memo: receipt.memo,
    },
    limits: [...LIMITS_OF_PROOF],
  };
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
  superseded: boolean;
  conflict: boolean;
}): VerdictCode {
  if (results.integrity.status === 'fail') return 'changed';
  if (results.inclusion.status === 'fail') return 'missing';
  if (results.identity.status === 'fail') return 'wrong-key';
  if (results.deadline.status === 'fail') return 'late';
  if (results.superseded) return 'superseded';
  if (results.conflict) return 'conflict';
  if (results.inclusion.status === 'pending') return 'confirming';
  if (results.integrity.status !== 'pass') return 'incomplete';
  return 'verified';
}

/** Pairs each sealed document with a provided file, by contents first and by name second. */
export function compareDocuments(
  sealed: readonly DocumentEntry[],
  provided: readonly DocumentEntry[],
): DocumentResult[] {
  const free = [...provided];
  const take = (matches: (file: DocumentEntry) => boolean): DocumentEntry | null => {
    const index = free.findIndex(matches);
    return index === -1 ? null : free.splice(index, 1)[0]!;
  };
  const results = sealed.map((entry): DocumentResult => {
    const exact =
      take((file) => file.sha256 === entry.sha256 && file.name === entry.name) ??
      take((file) => file.sha256 === entry.sha256);
    return { sealed: entry, provided: exact, status: exact ? 'match' : 'missing' };
  });
  for (const result of results) {
    if (result.provided) continue;
    const sameName = take((file) => file.name === result.sealed.name);
    if (sameName) Object.assign(result, { provided: sameName, status: 'changed' });
  }
  const unmatched = results.filter((result) => result.provided === null);
  if (unmatched.length === 1 && free.length === 1) {
    Object.assign(unmatched[0]!, { provided: free[0]!, status: 'changed' });
  }
  return results;
}

function integrityCheck(documents: DocumentResult[], anyFiles: boolean): Check {
  const changed = documents.filter((entry) => entry.status === 'changed');
  const missing = documents.filter((entry) => entry.status === 'missing');
  const base = { id: 'integrity' as const, title: 'Document integrity' };
  const facts = documents.flatMap((entry): Fact[] => {
    const { sealed, provided } = entry;
    if (!provided) return [{ label: 'Sealed file', value: sealed.name, from: 'receipt' }];
    const compare = (same: boolean): 'match' | 'differ' => (same ? 'match' : 'differ');
    return [
      { label: 'File name', value: provided.name, from: 'device', state: compare(provided.name === sealed.name) },
      {
        label: 'File size',
        value: `${provided.size.toLocaleString('en-US')} bytes`,
        from: 'device',
        state: compare(provided.size === sealed.size),
      },
      { label: 'Sealed fingerprint', value: sealed.sha256, from: 'receipt', kind: 'hash' },
      {
        label: 'Fingerprint of this file',
        value: provided.sha256,
        from: 'device',
        kind: 'hash',
        state: compare(provided.sha256 === sealed.sha256),
      },
    ];
  });
  if (changed.length > 0) {
    const names = changed.map((entry) => entry.provided!.name).join(', ');
    return { ...base, status: 'fail', summary: `Not the sealed contents: ${names}.`, facts };
  }
  if (!anyFiles || missing.length > 0) {
    const names = missing.map((entry) => entry.sealed.name).join(', ');
    return { ...base, status: 'unknown', summary: `Not checked yet. Add ${names}.`, facts };
  }
  const one = documents.length === 1;
  return {
    ...base,
    status: 'pass',
    summary: one
      ? 'The file is byte for byte the one that was sealed.'
      : `All ${documents.length} files are byte for byte the ones that were sealed.`,
    facts,
  };
}

function inclusionCheck(own: Located<Record> | null, evidence: Evidence): Check {
  const base = { id: 'inclusion' as const, title: 'Blockchain inclusion' };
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
  if (own.height === null) {
    return { ...base, status: 'pending', summary: 'The transaction is waiting for a block.', facts };
  }
  if (count < SETTLED_CONFIRMATIONS) {
    return {
      ...base,
      status: 'pending',
      summary: `In block ${own.height.toLocaleString('en-US')} with ${count} of ${SETTLED_CONFIRMATIONS} confirmations.`,
      facts,
    };
  }
  return {
    ...base,
    status: 'pass',
    summary: `The seal is in block ${own.height.toLocaleString('en-US')} of Zcash testnet.`,
    facts,
  };
}

function bidDeadlineCheck(own: RankedBid | null, history: RankedBid[], deadline: number): Check {
  const base = { id: 'deadline' as const, title: 'Deadline compliance' };
  const deadlineFact: Fact = { label: 'Deadline', value: utcTime(deadline), from: 'receipt', kind: 'time' };
  if (!own || own.blockTime === null) {
    return { ...base, status: own ? 'pending' : 'unknown', summary: 'The block time is not known yet.', facts: [deadlineFact] };
  }
  const margin = deadline - own.blockTime;
  const facts: Fact[] = [
    { label: 'Block time', value: utcTime(own.blockTime), from: 'zcash', kind: 'time' },
    deadlineFact,
    { label: margin >= 0 ? 'Before the deadline' : 'After the deadline', value: duration(Math.abs(margin)), from: 'zcash' },
  ];
  if (history.length > 1) {
    facts.push({ label: 'Records from this supplier', value: String(history.length), from: 'zcash' });
  }
  const close = Math.abs(margin) <= CLOSE_CALL_SECONDS ? ' This is close: block times can be off by minutes.' : '';
  if (margin < 0) {
    return { ...base, status: 'fail', summary: `Sealed ${duration(-margin)} after the deadline.${close}`, facts };
  }
  if (own.standing === 'superseded') {
    return { ...base, status: 'note', summary: 'On time, but the supplier sealed a newer bid before the deadline.', facts };
  }
  return { ...base, status: 'pass', summary: `Sealed ${duration(margin)} before the deadline.${close}`, facts };
}

function roundDeadlineCheck(own: Located<Record> | null, inbox: Inbox, deadline: number): Check {
  const base = { id: 'deadline' as const, title: 'Deadline compliance' };
  const deadlineFact: Fact = { label: 'Deadline', value: utcTime(deadline), from: 'receipt', kind: 'time' };
  if (!own || own.blockTime === null) {
    return { ...base, status: own ? 'pending' : 'unknown', summary: 'The block time is not known yet.', facts: [deadlineFact] };
  }
  const margin = deadline - own.blockTime;
  const firstBid = [...inbox.bids.values()].flat().reduce<number | null>(
    (first, bid) => (bid.blockTime !== null && (first === null || bid.blockTime < first) ? bid.blockTime : first),
    null,
  );
  const facts: Fact[] = [
    { label: 'Requirements sealed', value: utcTime(own.blockTime), from: 'zcash', kind: 'time' },
    deadlineFact,
  ];
  if (firstBid !== null) facts.push({ label: 'First bid sealed', value: utcTime(firstBid), from: 'zcash', kind: 'time' });
  if (inbox.conflictingRounds.length > 0) {
    facts.push({ label: 'Other versions sealed', value: String(inbox.conflictingRounds.length), from: 'zcash' });
  }
  if (margin < 0) {
    return { ...base, status: 'fail', summary: `The requirements were sealed ${duration(-margin)} after the deadline.`, facts };
  }
  const beforeBids = firstBid === null || own.blockTime <= firstBid;
  return {
    ...base,
    status: beforeBids ? 'pass' : 'note',
    summary: beforeBids
      ? `The requirements were sealed ${duration(margin)} before the deadline.`
      : 'The requirements were sealed before the deadline, but after the first bid.',
    facts,
  };
}

function identityCheck(record: Record, invitedKey: string | undefined): Check {
  const base = { id: 'identity' as const, title: 'Identity' };
  const role = record.kind === 'round' ? 'buyer' : 'supplier';
  const facts: Fact[] = [
    { label: 'Signing key', value: fingerprint(record.key), from: 'zcash' },
    { label: 'Signature', value: 'Valid', from: 'device', state: 'match' },
  ];
  if (invitedKey !== undefined && invitedKey !== record.key) {
    facts.push({ label: 'Key that accepted the invitation', value: fingerprint(invitedKey), from: 'server', state: 'differ' });
    return { ...base, status: 'fail', summary: 'Signed by a different key than the one that accepted the invitation.', facts };
  }
  if (invitedKey !== undefined) {
    facts.push({ label: 'Key that accepted the invitation', value: fingerprint(invitedKey), from: 'server', state: 'match' });
  }
  facts.push({ label: 'Legal identity', value: 'Not verified by Qalyp', from: 'server' });
  return {
    ...base,
    status: 'pass',
    summary:
      invitedKey === undefined
        ? `Signed by the ${role} key in the receipt. Qalyp does not verify who holds it.`
        : 'Signed by the key that accepted the invitation. Qalyp does not verify who holds it.',
    facts,
  };
}

function alteredReceipt(input: VerifyInput, problem: ReceiptProblem): Report {
  const { receipt, evidence } = input;
  const round = receipt.kind === 'round' ? receipt.opening.manifest : receipt.round.manifest;
  const unknown = (id: CheckId, title: string): Check => ({
    id,
    title,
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
      { id: 'integrity', title: 'Document integrity', status: 'fail', summary: RECEIPT_PROBLEMS[problem], facts: [] },
      unknown('inclusion', 'Blockchain inclusion'),
      unknown('deadline', 'Deadline compliance'),
      unknown('identity', 'Identity'),
    ],
    documents: [],
    evidence: {
      network: evidence.network,
      source: evidence.source,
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
