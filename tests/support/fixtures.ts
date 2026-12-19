import { utf8, sha256Hex, toBase64url } from '../../src/protocol/bytes.ts';
import { commit } from '../../src/protocol/commitment.ts';
import { sealingPublicKey } from '../../src/protocol/envelope.ts';
import { supplierKeys, workspaceKeys } from '../../src/protocol/keys.ts';
import { PROTOCOL } from '../../src/protocol/manifest.ts';
import type { BidManifest, DocumentEntry, Opening, RoundManifest } from '../../src/protocol/manifest.ts';
import { signRecord } from '../../src/protocol/memo.ts';
import { makeBidReceipt, makeRoundReceipt } from '../../src/protocol/receipt.ts';
import type { ChainMemo, Evidence } from '../../src/protocol/records.ts';

/** A repeatable 32-byte secret for tests. Never use this pattern for real secrets. */
export const testSecret = (seed: number): string => toBase64url(new Uint8Array(32).fill(seed));

export const DEADLINE = 1_797_700_000;

export async function entry(name: string, text: string): Promise<DocumentEntry> {
  const bytes = new Uint8Array(utf8(text));
  return { name, size: bytes.length, sha256: await sha256Hex(bytes) };
}

export const REQUIREMENTS = 'The supplier provides 30 days of support after delivery.';
export const REQUIREMENTS_CHANGED = 'The supplier provides 90 days of support after delivery.';
export const PROPOSAL = 'Total price for the work described above: $15,000.';
export const PROPOSAL_CHANGED = 'Total price for the work described above: $19,000.';

const RECORD_ADDRESS = 'utest1exampleaddress';

type RoundOptions = { secret?: number; salt?: number; requirements?: string; deadline?: number; fromHeight?: number };

export async function makeRound(options: RoundOptions = {}) {
  const keys = workspaceKeys(testSecret(options.secret ?? 1));
  const signing = keys.signingFor(RECORD_ADDRESS);
  const manifest: RoundManifest = {
    protocol: PROTOCOL,
    kind: 'round',
    network: 'testnet',
    title: 'Security review of a payments library',
    buyer: {
      name: 'Openwissel Foundation',
      signingKey: signing.publicKey,
      sealingKey: await sealingPublicKey(keys.sealingSeed),
    },
    deadline: options.deadline ?? DEADLINE,
    recordAddress: RECORD_ADDRESS,
    fromHeight: options.fromHeight ?? 1,
    documents: [await entry('requirements.pdf', options.requirements ?? REQUIREMENTS)],
  };
  const opening: Opening<RoundManifest> = { manifest, salt: testSecret(options.salt ?? 2) };
  const commitment = commit(opening);
  const memo = signRecord(
    { kind: 'round', deadline: manifest.deadline, commitment, key: signing.publicKey },
    signing.secretKey,
  );
  return { keys, signing, opening, commitment, memo, receipt: makeRoundReceipt(opening, memo) };
}

export type TestRound = Awaited<ReturnType<typeof makeRound>>;

export async function makeBid(
  round: TestRound,
  options: { secret?: number; salt?: number; proposal?: string; version?: number } = {},
) {
  const { signing } = supplierKeys(testSecret(options.secret ?? 10));
  const manifest: BidManifest = {
    protocol: PROTOCOL,
    kind: 'bid',
    round: round.commitment,
    supplier: { name: 'Pewter Latch Security', signingKey: signing.publicKey },
    documents: [await entry('proposal.pdf', options.proposal ?? PROPOSAL)],
  };
  const opening: Opening<BidManifest> = { manifest, salt: testSecret(options.salt ?? 11) };
  const commitment = commit(opening);
  const memo = signRecord(
    { kind: 'bid', version: options.version ?? 1, round: round.commitment, commitment, key: signing.publicKey },
    signing.secretKey,
  );
  return { signing, opening, commitment, memo, receipt: makeBidReceipt(opening, round.opening, memo) };
}

let transactions = 0;

/** A memo as the chain would return it. Used by tests only: the product never invents records. */
export function onChain(memo: string, place: Partial<ChainMemo> = {}): ChainMemo {
  transactions += 1;
  return {
    txid: transactions.toString(16).padStart(64, '0'),
    outputIndex: 0,
    height: 4_762_000,
    transactionIndex: 1,
    blockTime: DEADLINE - 3_600,
    memo,
    ...place,
  };
}

export function evidence(memos: ChainMemo[], tipHeight = 4_762_100): Evidence {
  return {
    network: 'testnet',
    source: 'live',
    scope: 'inbox',
    observedAt: '2026-12-19T12:00:00.000Z',
    tipHeight,
    memos,
  };
}
