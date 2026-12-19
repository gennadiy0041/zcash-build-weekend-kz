import type { LightClient } from '@zcashlabs/zcash.js';
import type { RoundManifest } from '../../protocol/manifest.ts';
import type { Evidence } from '../../protocol/records.ts';
import { receiverHex, ZcashReader } from './reader.ts';
import { addressOfViewingKey } from './wallets.ts';

const ROUND = 'round';

/**
 * Whether the key really opens the address of the round. A receipt is written by whoever shows
 * it, so it could carry the key of another account with a more convenient set of records.
 */
export async function opensAddress(light: LightClient, auditKey: string, recordAddress: string): Promise<boolean> {
  const address = await addressOfViewingKey(light.network, auditKey).catch(() => null);
  return address !== null && receiverHex(address) === receiverHex(recordAddress);
}

/**
 * Reads every record of one round straight from Zcash with its audit key. This needs a light
 * wallet server, but neither the Qalyp server nor its database.
 */
export async function readRound(
  light: LightClient,
  auditKey: string,
  { recordAddress, fromHeight }: Pick<RoundManifest, 'recordAddress' | 'fromHeight'>,
  lastBlock?: number,
): Promise<Evidence> {
  const reader = await ZcashReader.open(light);
  try {
    await reader.watch({ key: ROUND, viewingKey: auditKey, fromHeight });
    const tipHeight = lastBlock ?? (await light.getTip()).height;
    await reader.scan(tipHeight);
    const receiver = receiverHex(recordAddress);
    const payments = (await reader.received(ROUND)).filter((payment) => payment.receiver === receiver);
    return {
      network: 'testnet',
      source: 'live',
      scope: 'inbox',
      observedAt: new Date().toISOString(),
      tipHeight,
      memos: payments.flatMap(({ txid, outputIndex, height, transactionIndex, blockTime, memo }) =>
        memo === null ? [] : [{ txid, outputIndex, height, transactionIndex, blockTime, memo }],
      ),
    };
  } finally {
    await reader.close();
  }
}
