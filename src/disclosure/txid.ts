/**
 * Transaction ids of v5 and v6 transactions: a tree of personalised BLAKE2b-256 hashes.
 *
 * This is what ties a disclosure to the block chain. If the id of the bytes equals the id that was
 * mined, then every ciphertext, commitment and nullifier in those bytes is the mined one.
 *
 * Spec: ZIP 244 (v5) https://zips.z.cash/zip-0244, with the v6 changes of ZIP 229
 * https://zips.z.cash/zip-0229: anchors leave the id, and an Ironwood digest is added.
 */
import { blake2bPersonal, bytesToHex, concatBytes, u32le, utf8ToBytes } from './bytes.ts';
import type { ActionBundle, SaplingBundle, Transaction } from './transaction.ts';

const digest = (personalization: string | Uint8Array, ...parts: Uint8Array[]) =>
  blake2bPersonal(personalization, 32, ...parts);

function transparentDigest(tx: Transaction): Uint8Array {
  if (tx.prevouts.length + tx.transparentOutputs.length === 0) return digest('ZTxIdTranspaHash');
  return digest(
    'ZTxIdTranspaHash',
    digest('ZTxIdPrevoutHash', ...tx.prevouts),
    digest('ZTxIdSequencHash', ...tx.sequences),
    digest('ZTxIdOutputsHash', ...tx.transparentOutputs),
  );
}

function saplingDigest(bundle: SaplingBundle | null, version: 5 | 6): Uint8Array {
  if (!bundle) return digest('ZTxIdSaplingHash');
  const { spends, outputs } = bundle;
  const spendParts =
    spends.length === 0
      ? []
      : [
          digest('ZTxIdSSpendCHash', ...spends.map((spend) => spend.nullifier)),
          version === 5
            ? digest('ZTxIdSSpendNHash', ...spends.flatMap((spend) => [spend.cv, bundle.anchor!, spend.rk]))
            : digest('ZTxIdSSpendNH_v6', ...spends.flatMap((spend) => [spend.cv, spend.rk])),
        ];
  const outputParts =
    outputs.length === 0
      ? []
      : [
          digest(
            'ZTxIdSOutC__Hash',
            ...outputs.flatMap((output) => [output.cmu, output.ephemeralKey, output.encCiphertext.subarray(0, 52)]),
          ),
          digest('ZTxIdSOutM__Hash', ...outputs.map((output) => output.encCiphertext.subarray(52, 564))),
          digest(
            'ZTxIdSOutN__Hash',
            ...outputs.flatMap((output) => [output.cv, output.encCiphertext.subarray(564), output.outCiphertext]),
          ),
        ];
  return digest(
    'ZTxIdSaplingHash',
    digest('ZTxIdSSpendsHash', ...spendParts),
    digest('ZTxIdSOutputHash', ...outputParts),
    bundle.valueBalance,
  );
}

interface BundleDomains {
  bundle: string;
  compact: string;
  memos: string;
  noncompact: string;
}
const ORCHARD_ACTIONS = { compact: 'ZTxIdOrcActCHash', memos: 'ZTxIdOrcActMHash', noncompact: 'ZTxIdOrcActNHash' };
const ORCHARD_V5: BundleDomains = { bundle: 'ZTxIdOrchardHash', ...ORCHARD_ACTIONS };
const ORCHARD_V6: BundleDomains = { bundle: 'ZTxIdOrchardH_v6', ...ORCHARD_ACTIONS };
const IRONWOOD_V6: BundleDomains = {
  bundle: 'ZTxIdIronwd_H_v6',
  compact: 'ZTxIdIrnActCH_v6',
  memos: 'ZTxIdIrnActMH_v6',
  noncompact: 'ZTxIdIrnActNH_v6',
};

function actionsDigest(bundle: ActionBundle | null, domains: BundleDomains): Uint8Array {
  if (!bundle) return digest(domains.bundle);
  const { actions } = bundle;
  return digest(
    domains.bundle,
    digest(
      domains.compact,
      ...actions.flatMap((a) => [a.nullifier, a.cmx, a.ephemeralKey, a.encCiphertext.subarray(0, 52)]),
    ),
    digest(domains.memos, ...actions.map((a) => a.encCiphertext.subarray(52, 564))),
    digest(
      domains.noncompact,
      ...actions.flatMap((a) => [a.cvNet, a.rk, a.encCiphertext.subarray(564), a.outCiphertext]),
    ),
    bundle.flags,
    bundle.valueBalance,
    ...(domains === ORCHARD_V5 ? [bundle.anchor] : []), // from v6 on, anchors are authorizing data
  );
}

/** The transaction id in display order, i.e. the hex string that explorers show. */
export function transactionId(tx: Transaction): string {
  const children = [
    digest('ZTxIdHeadersHash', tx.header),
    transparentDigest(tx),
    saplingDigest(tx.sapling, tx.version),
    actionsDigest(tx.orchard, tx.version === 5 ? ORCHARD_V5 : ORCHARD_V6),
  ];
  if (tx.version === 6) children.push(actionsDigest(tx.ironwood, IRONWOOD_V6));
  const root = digest(concatBytes(utf8ToBytes('ZcashTxHash_'), u32le(tx.consensusBranchId)), ...children);
  return bytesToHex(root.reverse());
}
