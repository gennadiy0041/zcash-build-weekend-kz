import type { DocumentEntry } from '../protocol/manifest.ts';
import type { DeliveryProof, Receipt } from '../protocol/receipt.ts';
import { evidenceFromProof, verify } from '../protocol/verify.ts';
import type { Report } from '../protocol/verify.ts';
import { ApiError } from './api.ts';
import type { Api } from './api.ts';

/**
 * Verifies a receipt with fresh evidence. The server supplies what its viewing key reads. The
 * comparison of files, the signatures, the commitment and the delivery proof run here.
 *
 * A server that does not follow the round can still help when the receipt has a delivery proof:
 * it then only supplies a public transaction, and this device opens the one disclosed output.
 */
export async function verifyOnline(api: Api, receipt: Receipt, files: readonly DocumentEntry[]): Promise<Report> {
  try {
    const response = await api.evidence(receipt.memo);
    const complete: Receipt = { ...receipt, delivery: receipt.delivery ?? response.delivery };
    const transaction = complete.delivery
      ? await api.transaction(complete.delivery.txid).catch(() => undefined)
      : undefined;
    return verify({
      receipt: complete,
      files,
      evidence: response.evidence,
      signer: response.signer,
      ...(transaction ? { transaction } : {}),
    });
  } catch (error) {
    const unknown = error instanceof ApiError && error.code === 'unknown-round';
    if (!unknown || !receipt.delivery) throw error;
    return verifyByProof(api, receipt, receipt.delivery, files);
  }
}

async function verifyByProof(
  api: Api,
  receipt: Receipt,
  delivery: DeliveryProof,
  files: readonly DocumentEntry[],
): Promise<Report> {
  const [transaction, place] = await Promise.all([api.transaction(delivery.txid), api.placeOf(delivery.txid)]);
  return verify({ receipt, files, evidence: evidenceFromProof(receipt, transaction, place), transaction });
}
