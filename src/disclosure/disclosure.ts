/**
 * Single-output payment disclosure for Orchard and Ironwood.
 *
 * A receipt carries one 32-byte key that opens exactly one output of one transaction. Anyone can then
 * fetch the public transaction and see which address that output paid, how much, and its memo. No
 * viewing key is involved, and no other output or address is revealed.
 *
 * Either side can issue the receipt:
 *  - the sender gives `ock`, the outgoing cipher key of the Action. This is what the pull request that
 *    adds Orchard and Ironwood to ZIP 311 uses (https://github.com/zcash/zips/pull/1406);
 *  - the recipient gives `esk`, the ephemeral secret key, which follows from the decrypted note. It
 *    opens the output only for someone who already knows the address.
 *
 * This is NOT a complete ZIP 311 payment disclosure: it does not prove who sent the transaction.
 * ZIP 311 also requires a proof of spend authority, which it does not define for these two pools yet.
 *
 * Spec: protocol specification §4.20.2 and §4.20.3, version 2026.8.0 [NU6.3].
 */
import { chacha20poly1305 } from '@noble/ciphers/chacha.js';

import { blake2bPersonal, bytesToHex, concatBytes, equalBytes, hexToBytes, numberToBytesLE } from './bytes.ts';
import { incomingKey, outgoingKeys, receiverFor } from './keys.ts';
import { deriveEsk, LEAD_BYTE, noteCommitment, parseNotePlaintext } from './note.ts';
import { decodePoint, decodeScalar, diversifyHash, encodePoint, type PallasPoint } from './pallas.ts';
import { parseTransaction, type Action, type Pool, type Transaction } from './transaction.ts';
import { transactionId } from './txid.ts';

/** The part of a receipt that this package needs. Strings are lowercase hex, 32 bytes each. */
export type OutputDisclosure = {
  /** Transaction id as explorers show it. */
  txid: string;
  pool: Pool;
  actionIndex: number;
} & ({ ock: string } | { esk: string });

/** The contents of one output. */
export interface DisclosedOutput {
  /** Raw Orchard receiver: 11-byte diversifier, then 32-byte pk_d. */
  recipient: Uint8Array;
  /** Amount in zatoshi. */
  value: bigint;
  /** The 512-byte memo field. */
  memo: Uint8Array;
}

export type DisclosureFailure =
  /** The receipt itself has a missing or badly formatted field. */
  | 'malformed-disclosure'
  /** Not a complete transaction of version 5, 6 or 7. */
  | 'unsupported-transaction'
  /** The bytes are not the transaction that the receipt names. */
  | 'txid-mismatch'
  /** The transaction has no such Action in that pool. */
  | 'no-such-action'
  /** The ock does not belong to this Action. */
  | 'outgoing-ciphertext-not-opened'
  /** The output pays another address. Only an ock can tell; with an esk see the next reason. */
  | 'wrong-recipient'
  /** The note was not encrypted with this esk to this address. */
  | 'note-ciphertext-not-opened'
  /** The note plaintext is not of the version this pool requires. */
  | 'wrong-note-version'
  /** esk does not follow from the note, or does not match the published ephemeral key. */
  | 'inconsistent-ephemeral-key'
  /** The decrypted note is not the one the transaction commits to. */
  | 'commitment-mismatch';

export type DisclosureResult = { ok: true; output: DisclosedOutput } | { ok: false; reason: DisclosureFailure };

/** ChaCha20-Poly1305 with an all-zero nonce, since every key is used once. Null if the tag is wrong. */
function decrypt(key: Uint8Array, ciphertext: Uint8Array): Uint8Array | null {
  try {
    return chacha20poly1305(key, new Uint8Array(12)).decrypt(ciphertext);
  } catch {
    return null;
  }
}

/** KDF^Orchard, used unchanged by Ironwood. */
function noteKey(sharedSecret: PallasPoint, ephemeralKey: Uint8Array): Uint8Array {
  return blake2bPersonal('Zcash_OrchardKDF', 32, encodePoint(sharedSecret), ephemeralKey);
}

/**
 * Opens a note with (pk_d, esk) and runs every check that the recipient's own wallet runs.
 *
 * Opening the ciphertext is not enough, because a dishonest sender chooses all of these bytes:
 *  - ChaCha20-Poly1305 does not commit to its key, so a ciphertext can be built that opens to two
 *    different memos under two keys. For a given address only one esk matches the ephemeral key, so
 *    the check against it leaves one possible memo.
 *  - The transaction may commit to another note than the encrypted one. The recipient's wallet discards
 *    such an output, so accepting it here would "prove" a payment that the recipient never sees.
 */
function openNote(
  action: Action,
  pool: Pool,
  pkDBytes: Uint8Array,
  eskBytes: Uint8Array,
): DisclosedOutput | DisclosureFailure {
  const pkD = decodePoint(pkDBytes);
  const esk = decodeScalar(eskBytes);
  if (!pkD || !esk) return 'note-ciphertext-not-opened';
  const plaintext = decrypt(noteKey(pkD.multiply(esk), action.ephemeralKey), action.encCiphertext);
  if (!plaintext) return 'note-ciphertext-not-opened';

  const note = parseNotePlaintext(plaintext);
  if (note.leadByte !== LEAD_BYTE[pool]) return 'wrong-note-version';

  const rho = action.nullifier;
  const gD = diversifyHash(note.diversifier);
  if (deriveEsk(note.rseed, rho) !== esk || !equalBytes(encodePoint(gD.multiply(esk)), action.ephemeralKey)) {
    return 'inconsistent-ephemeral-key';
  }
  const cmx = noteCommitment(pool, encodePoint(gD), pkDBytes, note.value, rho, note.rseed);
  if (!cmx || !equalBytes(cmx, action.cmx)) return 'commitment-mismatch';

  return { recipient: concatBytes(note.diversifier, pkDBytes), value: note.value, memo: note.memo };
}

/** Opens the outgoing ciphertext, which holds pk_d and esk. */
function openOutgoing(ock: Uint8Array, action: Action): { pkD: Uint8Array; esk: Uint8Array } | null {
  const plaintext = decrypt(ock, action.outCiphertext);
  return plaintext && { pkD: plaintext.subarray(0, 32), esk: plaintext.subarray(32) };
}

/**
 * Checks that the disclosed output pays `recipient`, and returns what it contains.
 *
 * Neither the receipt nor the server that supplied the bytes is trusted: the bytes must hash to the
 * txid in the receipt. What this function cannot know is whether and when that transaction was mined.
 * Look the txid up in a source you trust; an unmined transaction proves nothing.
 *
 * @param rawTransaction the transaction named by `disclosure.txid`, from any source
 * @param recipient the raw 43-byte receiver that should have been paid, see `orchardReceiver`
 */
export function verifyDisclosure(
  disclosure: OutputDisclosure,
  rawTransaction: Uint8Array,
  recipient: Uint8Array,
): DisclosureResult {
  if (recipient.length !== 43) throw new RangeError('recipient must be a raw 43-byte Orchard receiver');
  const fail = (reason: DisclosureFailure): DisclosureResult => ({ ok: false, reason });
  const { txid, pool, actionIndex } = disclosure;
  const key = 'ock' in disclosure ? disclosure.ock : disclosure.esk;
  const knownPool = pool === 'orchard' || pool === 'ironwood';
  if (!knownPool || !Number.isInteger(actionIndex) || !/^[0-9a-f]{64}$/.test(key)) return fail('malformed-disclosure');

  let tx: Transaction;
  try {
    tx = parseTransaction(rawTransaction);
  } catch {
    return fail('unsupported-transaction');
  }
  if (transactionId(tx) !== txid) return fail('txid-mismatch');
  const action = tx[pool]?.actions[actionIndex];
  if (!action) return fail('no-such-action');

  const pkD = recipient.subarray(11);
  let esk: Uint8Array = hexToBytes(key);
  if ('ock' in disclosure) {
    const outgoing = openOutgoing(esk, action);
    if (!outgoing) return fail('outgoing-ciphertext-not-opened');
    if (!equalBytes(outgoing.pkD, pkD)) return fail('wrong-recipient');
    esk = outgoing.esk;
  }
  const output = openNote(action, pool, pkD, esk);
  if (typeof output === 'string') return fail(output);
  // Same pk_d but another diversifier is still another address.
  return equalBytes(output.recipient, recipient) ? { ok: true, output } : fail('wrong-recipient');
}

/** An output that can be disclosed, with the receipt data that discloses it. */
export interface DisclosableOutput extends DisclosedOutput {
  disclosure: OutputDisclosure;
}

type Opened = { output: DisclosedOutput | DisclosureFailure; key: { ock: string } | { esk: string } };

function collectOutputs(
  rawTransaction: Uint8Array,
  open: (action: Action, pool: Pool) => Opened | null,
): DisclosableOutput[] {
  const tx = parseTransaction(rawTransaction);
  const txid = transactionId(tx);
  return (['orchard', 'ironwood'] as const).flatMap((pool) =>
    (tx[pool]?.actions ?? []).flatMap((action, actionIndex) => {
      const opened = open(action, pool);
      if (!opened || typeof opened.output === 'string') return [];
      return [{ ...opened.output, disclosure: { txid, pool, actionIndex, ...opened.key } }];
    }),
  );
}

/**
 * The sender's side: the payments this wallet made in a transaction, each with an `ock` disclosure.
 *
 * Change does not show up, because librustzcash wallets do not encrypt it to an outgoing viewing key.
 * A wallet that discards its outgoing viewing key when sending cannot disclose anything this way.
 */
export function findSentOutputs(rawTransaction: Uint8Array, unifiedFullViewingKey: string): DisclosableOutput[] {
  const ovks = outgoingKeys(unifiedFullViewingKey);
  return collectOutputs(rawTransaction, (action, pool) => {
    for (const ovk of ovks) {
      const ock = blake2bPersonal('Zcash_Orchardock', 32, ovk, action.cvNet, action.cmx, action.ephemeralKey);
      const outgoing = openOutgoing(ock, action);
      if (!outgoing) continue;
      return { output: openNote(action, pool, outgoing.pkD, outgoing.esk), key: { ock: bytesToHex(ock) } };
    }
    return null;
  });
}

/**
 * The recipient's side: the outputs received by a unified full or incoming viewing key, each with an
 * `esk` disclosure. This lets whoever watches an address issue a receipt to a sender who uses any
 * wallet, without learning anything about that wallet and without giving the viewing key away.
 */
export function findReceivedOutputs(rawTransaction: Uint8Array, unifiedViewingKey: string): DisclosableOutput[] {
  const ivk = incomingKey(unifiedViewingKey);
  return collectOutputs(rawTransaction, (action, pool) => {
    const epk = decodePoint(action.ephemeralKey);
    const plaintext = epk && decrypt(noteKey(epk.multiply(ivk), action.ephemeralKey), action.encCiphertext);
    if (!plaintext) return null;
    const { diversifier, rseed } = parseNotePlaintext(plaintext);
    const esk = numberToBytesLE(deriveEsk(rseed, action.nullifier), 32);
    const pkD = receiverFor(ivk, diversifier).subarray(11);
    return { output: openNote(action, pool, pkD, esk), key: { esk: bytesToHex(esk) } };
  });
}
