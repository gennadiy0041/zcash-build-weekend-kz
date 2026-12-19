import { z } from 'zod';
import { commit } from './commitment.ts';
import { MEMO_CAPACITY, parseMemo } from './memo.ts';
import type { Record } from './memo.ts';
import { bidOpeningSchema, roundOpeningSchema } from './manifest.ts';
import type { BidManifest, Opening, RoundManifest } from './manifest.ts';

/**
 * The private receipt of a seal. With the sealed files it proves what was sealed; with a
 * viewing key it lets anyone find the record on Zcash without the Qalyp server.
 *
 * It contains the salt, so whoever holds it can confirm the contents. Keep it private until
 * you want to show the bid.
 */
export const RECEIPT_FORMAT = 'qalyp-proof-receipt/1';

/** Read-only access to the records of one round, and of that round only. */
export const auditKeySchema = z.strictObject({
  viewingKey: z.string().regex(/^uviewtest1[a-z0-9]+$/, 'Expected a testnet viewing key'),
  /** First block that can contain a record of the round. */
  fromHeight: z.number().int().nonnegative(),
});
export type AuditKey = z.infer<typeof auditKeySchema>;

/**
 * Opens the one shielded output that carries this record. With it anyone can fetch the public
 * transaction, decrypt that single memo and see which address received it. Nobody needs a
 * viewing key, and neither the buyer nor Qalyp can deny that the record arrived.
 */
export const deliveryProofSchema = z.strictObject({
  txid: z.string().regex(/^[0-9a-f]{64}$/),
  pool: z.enum(['ironwood', 'orchard']),
  actionIndex: z.number().int().nonnegative(),
  esk: z.string().regex(/^[0-9a-f]{64}$/),
});
export type DeliveryProof = z.infer<typeof deliveryProofSchema>;

/**
 * The buyer's record of the round, with its own delivery proof. Without it a bid receipt could
 * claim any deadline: this shows that the buyer sealed the terms which the bid answers.
 */
export const roundSealSchema = z.strictObject({
  memo: z.string().max(MEMO_CAPACITY),
  delivery: deliveryProofSchema.nullable(),
});
export type RoundSeal = z.infer<typeof roundSealSchema>;

const common = {
  format: z.literal(RECEIPT_FORMAT),
  network: z.literal('testnet'),
  /** The exact record that was sent to the round's address. */
  memo: z.string().max(MEMO_CAPACITY),
  /** Added when the record is in a block. */
  delivery: deliveryProofSchema.nullable(),
  /** Added when the round closes. Shows every record of the round. */
  auditKey: auditKeySchema.nullable(),
};

const roundReceiptSchema = z.strictObject({
  ...common,
  kind: z.literal('round'),
  opening: roundOpeningSchema,
});
const bidReceiptSchema = z.strictObject({
  ...common,
  kind: z.literal('bid'),
  opening: bidOpeningSchema,
  /** The round as the supplier saw it when sealing. */
  round: roundOpeningSchema,
  roundSeal: roundSealSchema.nullable().default(null),
});

export const receiptSchema = z.discriminatedUnion('kind', [roundReceiptSchema, bidReceiptSchema]);
export type Receipt = z.infer<typeof receiptSchema>;
export type RoundReceipt = Extract<Receipt, { kind: 'round' }>;
export type BidReceipt = Extract<Receipt, { kind: 'bid' }>;

export type ReceiptProblem =
  | 'unreadable'
  | 'not-a-receipt'
  | 'memo-invalid'
  | 'contents-do-not-match'
  | 'round-does-not-match'
  | 'key-does-not-match';

export type ReceiptCheck =
  | { ok: true; receipt: Receipt; record: Record; round: Opening<RoundManifest> }
  | { ok: false; problem: ReceiptProblem };

/** Parses receipt text. Says nothing about the chain. */
export function parseReceipt(text: string): Receipt | { problem: ReceiptProblem } {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return { problem: 'unreadable' };
  }
  const parsed = receiptSchema.safeParse(value);
  return parsed.success ? parsed.data : { problem: 'not-a-receipt' };
}

/**
 * Checks that a receipt is consistent with itself: the manifest and salt produce the exact
 * commitment in the signed record, and a bid names the round it was made for.
 */
export function checkReceipt(receipt: Receipt): ReceiptCheck {
  const parsed = parseMemo(receipt.memo);
  if (!parsed.ok || parsed.record.kind !== receipt.kind) return { ok: false, problem: 'memo-invalid' };
  const { record } = parsed;
  if (commit(receipt.opening) !== record.commitment) {
    return { ok: false, problem: 'contents-do-not-match' };
  }
  if (receipt.kind === 'round') {
    const { manifest } = receipt.opening;
    if (record.kind !== 'round' || record.deadline !== manifest.deadline) {
      return { ok: false, problem: 'contents-do-not-match' };
    }
    if (record.key !== manifest.buyer.signingKey) return { ok: false, problem: 'key-does-not-match' };
    return { ok: true, receipt, record, round: receipt.opening };
  }
  const manifest: BidManifest = receipt.opening.manifest;
  if (record.kind !== 'bid') return { ok: false, problem: 'memo-invalid' };
  if (record.key !== manifest.supplier.signingKey) return { ok: false, problem: 'key-does-not-match' };
  const roundCommitment = commit(receipt.round);
  if (record.round !== roundCommitment || manifest.round !== roundCommitment) {
    return { ok: false, problem: 'round-does-not-match' };
  }
  if (receipt.roundSeal && !sealsRound(receipt.roundSeal.memo, receipt.round, roundCommitment)) {
    return { ok: false, problem: 'round-does-not-match' };
  }
  return { ok: true, receipt, record, round: receipt.round };
}

function sealsRound(memo: string, { manifest }: Opening<RoundManifest>, commitment: string): boolean {
  const parsed = parseMemo(memo);
  return (
    parsed.ok &&
    parsed.record.kind === 'round' &&
    parsed.record.commitment === commitment &&
    parsed.record.deadline === manifest.deadline &&
    parsed.record.key === manifest.buyer.signingKey
  );
}

export function makeRoundReceipt(opening: Opening<RoundManifest>, memo: string): RoundReceipt {
  return { format: RECEIPT_FORMAT, kind: 'round', network: 'testnet', opening, memo, delivery: null, auditKey: null };
}

export function makeBidReceipt(
  opening: Opening<BidManifest>,
  round: Opening<RoundManifest>,
  memo: string,
): BidReceipt {
  const common = { format: RECEIPT_FORMAT, network: 'testnet', memo, delivery: null, auditKey: null } as const;
  return { ...common, kind: 'bid', opening, round, roundSeal: null };
}
