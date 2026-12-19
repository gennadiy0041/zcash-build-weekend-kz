import type { DocumentEntry } from '../protocol/manifest.ts';
import type { Receipt } from '../protocol/receipt.ts';
import type { Evidence } from '../protocol/records.ts';
import { evidenceFromProofs, proofsOf, verify } from '../protocol/verify.ts';
import type { Report } from '../protocol/verify.ts';
import { ApiError } from './api.ts';
import type { Api } from './api.ts';

/**
 * Verifies a receipt with fresh evidence. The server supplies what its viewing key reads. The
 * comparison of files, the signatures, the commitment and the delivery proof run here.
 *
 * A server that does not follow the round can still help when the receipt has delivery proofs:
 * it then only supplies public transactions, and this device opens the disclosed outputs.
 */
export async function verifyOnline(
  api: Api,
  receipt: Receipt,
  files: readonly DocumentEntry[],
  buyerFingerprint: string | null = null,
): Promise<Report> {
  const compare = { reader: 'server', ...(buyerFingerprint === null ? {} : { buyerFingerprint }) } as const;
  try {
    const { manifest } = receipt.kind === 'round' ? receipt.opening : receipt.round;
    const response = await api.evidence(receipt.memo, manifest.recordAddress);
    const complete: Receipt = { ...receipt, delivery: receipt.delivery ?? response.delivery };
    const transaction = complete.delivery
      ? await api.transaction(complete.delivery.txid).catch(() => undefined)
      : undefined;
    return verify({
      receipt: complete,
      files,
      evidence: response.evidence,
      signer: response.signer,
      ...compare,
      ...(transaction ? { transaction } : {}),
    });
  } catch (error) {
    const noEvidence = error instanceof ApiError && ['unknown-round', 'chain-behind'].includes(error.code);
    if (!noEvidence || !receipt.delivery) throw error;
    return verify({ receipt, files, ...compare, ...(await openProofs(api, receipt)) });
  }
}

async function openProofs(api: Api, receipt: Receipt): Promise<{ evidence: Evidence; transaction: Uint8Array }> {
  const found = await Promise.all(
    proofsOf(receipt).map(async ({ txid }) => {
      const [raw, place] = await Promise.all([api.transaction(txid), api.placeOf(txid)]);
      return { txid, raw, ...place };
    }),
  );
  const transactions = new Map(found.map((transaction) => [transaction.txid, transaction]));
  const tipHeight = Math.max(...found.map((transaction) => transaction.tipHeight));
  const own = transactions.get(receipt.delivery!.txid)!;
  return { evidence: evidenceFromProofs(receipt, transactions, tipHeight), transaction: own.raw };
}
