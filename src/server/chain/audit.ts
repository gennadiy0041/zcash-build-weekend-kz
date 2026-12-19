import type { LightClient } from '@zcashlabs/zcash.js';
import type { AuditKey } from '../../protocol/receipt.ts';
import type { Evidence } from '../../protocol/records.ts';
import { ZcashReader } from './reader.ts';

const ROUND = 'round';

/**
 * Reads every record of one round straight from Zcash with its audit key. This needs a light
 * wallet server, but neither the Qalyp server nor its database.
 */
export async function readRound(light: LightClient, auditKey: AuditKey, lastBlock?: number): Promise<Evidence> {
  const reader = await ZcashReader.open(light);
  try {
    await reader.watch({ key: ROUND, ...auditKey });
    const tipHeight = lastBlock ?? (await light.getTip()).height;
    await reader.scan(tipHeight);
    const payments = await reader.received(ROUND);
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
