import { chacha20poly1305 } from '@noble/ciphers/chacha.js';
import { blake2bPersonal, bytesToHex, concatBytes, numberToBytesLE, u32le } from '../../src/disclosure/bytes.ts';
import { findReceivedOutputs, orchardReceiver } from '../../src/disclosure/index.ts';
import { deriveEsk, noteCommitment } from '../../src/disclosure/note.ts';
import { decodePoint, diversifyHash, encodePoint, extractX, groupHash } from '../../src/disclosure/pallas.ts';
import { parseTransaction } from '../../src/disclosure/transaction.ts';
import type { Action } from '../../src/disclosure/transaction.ts';
import { transactionId } from '../../src/disclosure/txid.ts';
import { randomBytes, utf8 } from '../../src/protocol/bytes.ts';
import type { DeliveryProof } from '../../src/protocol/receipt.ts';
import type { ChainReader, Received } from '../../src/server/chain/reader.ts';
import type { Output } from '../../src/server/chain/spending-wallet.ts';
import { FakeChain } from './test-server.ts';

const encrypt = (key: Uint8Array, plaintext: Uint8Array): Uint8Array =>
  chacha20poly1305(key, new Uint8Array(12)).encrypt(plaintext);

/** Encrypts one Ironwood note exactly as a wallet does. `esk` is what only its sender knows. */
function createAction({ to, amount, memo = '' }: Output): { action: Action; esk: string } {
  const recipient = orchardReceiver(to);
  const diversifier = recipient.subarray(0, 11);
  const pkD = recipient.subarray(11);
  const nullifier = numberToBytesLE(extractX(groupHash('test', randomBytes(32))), 32);
  const rseed = randomBytes(32);
  const gD = diversifyHash(diversifier);
  const esk = deriveEsk(rseed, nullifier);
  const ephemeralKey = encodePoint(gD.multiply(esk));
  const shared = encodePoint(decodePoint(pkD)!.multiply(esk));
  const memoField = new Uint8Array(512);
  memoField.set(utf8(memo));
  const plaintext = concatBytes(Uint8Array.of(3), diversifier, numberToBytesLE(amount, 8), rseed, memoField);
  return {
    esk: bytesToHex(numberToBytesLE(esk, 32)),
    action: {
      cvNet: randomBytes(32),
      nullifier,
      rk: randomBytes(32),
      cmx: noteCommitment('ironwood', encodePoint(gD), pkD, amount, nullifier, rseed)!,
      ephemeralKey,
      encCiphertext: encrypt(blake2bPersonal('Zcash_OrchardKDF', 32, shared, ephemeralKey), plaintext),
      outCiphertext: randomBytes(80),
    },
  };
}

/** A version 6 transaction with an Ironwood bundle. Proofs and signatures are empty: only nodes check them. */
function serialize(actions: Action[]): Uint8Array {
  const count = actions.length;
  return concatBytes(
    ...[0x80000006, 0xd884b698, 0x42e13092, 0, 0].map(u32le),
    new Uint8Array(5),
    Uint8Array.of(count),
    ...actions.flatMap((a) => [a.cvNet, a.nullifier, a.rk, a.cmx, a.ephemeralKey, a.encCiphertext, a.outCiphertext]),
    new Uint8Array(1 + 8 + 32),
    Uint8Array.of(0xfd, ...numberToBytesLE(2720 + 2272 * count, 2)),
    new Uint8Array(2720 + 2272 * count + 64 * count + 64),
  );
}

/**
 * The test chain with real note encryption, so that delivery proofs are created and opened by the
 * same code as on testnet. It exists only in tests.
 */
export class ShieldedChain extends FakeChain {
  readonly #raw = new Map<string, Uint8Array>();
  readonly #esk = new Map<string, string>();

  override broadcast(outputs: Output[]): string {
    const made = outputs.map(createAction);
    const raw = serialize(made.map(({ action }) => action));
    const txid = transactionId(parseTransaction(raw));
    this.#raw.set(txid, raw);
    this.#esk.set(txid, made[0]!.esk);
    this.transactions.push({ txid, outputs, height: null, index: 0, time: null });
    return txid;
  }

  /** Whoever sends a payment can prove it without any viewing key. */
  proofOfSender(txid: string): DeliveryProof {
    return { txid, pool: 'ironwood', actionIndex: 0, esk: this.#esk.get(txid)! };
  }

  override reader(): ChainReader {
    const inner = super.reader();
    const keys = new Map<string, string>();
    const disclosed = new Map<string, Received['disclosure']>();
    const disclosureOf = (key: string, { txid, outputIndex }: Received): Received['disclosure'] => {
      const id = `${txid}/${outputIndex}`;
      if (!disclosed.has(id)) {
        const outputs = findReceivedOutputs(this.#raw.get(txid)!, keys.get(key)!);
        disclosed.set(id, outputs.find(({ disclosure }) => disclosure.actionIndex === outputIndex)?.disclosure ?? null);
      }
      return disclosed.get(id)!;
    };
    return {
      ...inner,
      watch: async (account) => {
        keys.set(account.key, account.viewingKey);
        await inner.watch(account);
      },
      received: async (key) =>
        (await inner.received(key)).map((payment) => ({ ...payment, disclosure: disclosureOf(key, payment) })),
      transaction: async (txid) => {
        const transaction = this.transactions.find((candidate) => candidate.txid === txid);
        return transaction
          ? { raw: this.#raw.get(txid)!, height: transaction.height, blockTime: transaction.time }
          : null;
      },
    };
  }
}
