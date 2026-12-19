/**
 * Transaction ids of v5, v6 and v7 transactions: a tree of personalised BLAKE2b-256 hashes.
 *
 * This is what ties a disclosure to the block chain. If the id of the bytes equals the id that was
 * mined, then every ciphertext, commitment and nullifier in those bytes is the mined one.
 *
 * Spec: ZIP 244 (v5) https://zips.z.cash/zip-0244, with the v6 changes of ZIP 229
 * https://zips.z.cash/zip-0229: anchors leave the id, and an Ironwood digest is added. ZIP 248 (v7)
 * https://zips.z.cash/zip-0248 keeps the hashes of notes, and tags each bundle with its type.
 */
import { blake2bPersonal, bytesToHex, concatBytes, u32le, utf8ToBytes } from './bytes.ts';
import { BUNDLE } from './transaction.ts';
import type { ActionBundle, Envelope, SaplingBundle, Transaction, TransparentBundle } from './transaction.ts';

const digest = (personalization: string | Uint8Array, ...parts: Uint8Array[]) =>
  blake2bPersonal(personalization, 32, ...parts);

function transparentDigest(
  { prevouts, sequences, outputs, postQuantum, lockTime }: TransparentBundle,
  version: 5 | 6 | 7,
) {
  const parts = [
    digest('ZTxIdPrevoutHash', ...prevouts),
    digest('ZTxIdSequencHash', ...sequences),
    digest('ZTxIdOutputsHash', ...outputs),
  ];
  if (version === 7) return digest('ZTxIdTranspaH_v7', ...parts, digest('ZTxIdPqTrnspHash', postQuantum), lockTime);
  return prevouts.length + outputs.length === 0 ? digest('ZTxIdTranspaHash') : digest('ZTxIdTranspaHash', ...parts);
}

function saplingDigest(bundle: SaplingBundle | null, version: 5 | 6 | 7): Uint8Array {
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
    version === 7 ? 'ZTxIdSaplingH_v7' : 'ZTxIdSaplingHash',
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
const ORCHARD_V7: BundleDomains = { bundle: 'ZTxIdOrchardH_v7', ...ORCHARD_ACTIONS };
const IRONWOOD_V6: BundleDomains = {
  bundle: 'ZTxIdIronwd_H_v6',
  compact: 'ZTxIdIrnActCH_v6',
  memos: 'ZTxIdIrnActMH_v6',
  noncompact: 'ZTxIdIrnActNH_v6',
};
const IRONWOOD_V7: BundleDomains = { ...IRONWOOD_V6, bundle: 'ZTxIdIronwd_Hash' };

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

/** Versions 5 and 6 hash every kind of bundle in a fixed order, also the ones that are missing. */
function listDigests(tx: Transaction): Uint8Array[] {
  const digests = [
    digest('ZTxIdHeadersHash', tx.header),
    transparentDigest(tx.transparent, tx.version),
    saplingDigest(tx.sapling, tx.version),
    actionsDigest(tx.orchard, tx.version === 5 ? ORCHARD_V5 : ORCHARD_V6),
  ];
  return tx.version === 5 ? digests : [...digests, actionsDigest(tx.ironwood, IRONWOOD_V6)];
}

/** Version 7 hashes the balances, then the bundles that are present, each with its type. */
function envelopeDigests(tx: Transaction, { balances, bundles, coinbase }: Envelope): Uint8Array[] {
  const digests = new Map<number, () => Uint8Array>([
    [BUNDLE.transparent, () => transparentDigest(tx.transparent, 7)],
    [BUNDLE.coinbase, () => digest('ZTxIdCoinbasHash', coinbase!)],
    [BUNDLE.sapling, () => saplingDigest(tx.sapling, 7)],
    [BUNDLE.orchard, () => actionsDigest(tx.orchard, ORCHARD_V7)],
    [BUNDLE.ironwood, () => actionsDigest(tx.ironwood, IRONWOOD_V7)],
  ]);
  return [
    digest('ZTxIdHeadersH_v7', tx.header),
    digest('ZTxIdVPDeltaHash', ...balances),
    digest('ZTxIdEffBnd_Hash', ...bundles.flatMap(({ type, id }) => [id, digests.get(type)!()])),
  ];
}

/** The transaction id in display order, i.e. the hex string that explorers show. */
export function transactionId(tx: Transaction): string {
  const children = tx.envelope ? envelopeDigests(tx, tx.envelope) : listDigests(tx);
  const root = digest(concatBytes(utf8ToBytes('ZcashTxHash_'), u32le(tx.consensusBranchId)), ...children);
  return bytesToHex(root.reverse());
}
