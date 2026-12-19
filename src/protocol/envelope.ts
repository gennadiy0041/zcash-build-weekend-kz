import { Aes256Gcm, CipherSuite, HkdfSha256 } from '@hpke/core';
import { DhkemX25519HkdfSha256 } from '@hpke/dhkem-x25519';
import { z } from 'zod';
import { concat, fromBase64url, fromUtf8, randomBytes, toBase64url, utf8 } from './bytes.ts';
import { fileName, LIMITS, PROTOCOL } from './manifest.ts';

/**
 * Everything the server stores for the parties is encrypted in their browsers first:
 *
 * - the round package (requirements and manifest) with a random key that travels in the
 *   invitation link, after the `#` that browsers do not send to servers;
 * - an opened bid with HPKE (RFC 9180) to the buyer's key from the sealed round manifest.
 */
const IV_LENGTH = 12;

const aad = (context: string): Uint8Array<ArrayBuffer> => concat(utf8(`${PROTOCOL}/${context}`));

async function aesKey(key: Uint8Array, usage: 'encrypt' | 'decrypt'): Promise<CryptoKey> {
  if (key.length !== 32) throw new Error('An encryption key must be 32 bytes');
  return crypto.subtle.importKey('raw', concat(key), 'AES-GCM', false, [usage]);
}

/** AES-256-GCM. The result is the random nonce followed by the ciphertext. */
export async function encrypt(
  key: Uint8Array,
  plaintext: Uint8Array,
  context: string,
): Promise<Uint8Array<ArrayBuffer>> {
  const iv = randomBytes(IV_LENGTH);
  const sealed = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: aad(context) },
    await aesKey(key, 'encrypt'),
    concat(plaintext),
  );
  return concat(iv, new Uint8Array(sealed));
}

/** Throws when the key, the context or any byte is wrong. */
export async function decrypt(key: Uint8Array, sealed: Uint8Array, context: string): Promise<Uint8Array<ArrayBuffer>> {
  const plaintext = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: concat(sealed.subarray(0, IV_LENGTH)), additionalData: aad(context) },
    await aesKey(key, 'decrypt'),
    concat(sealed.subarray(IV_LENGTH)),
  );
  return new Uint8Array(plaintext);
}

export async function encryptJson(key: Uint8Array, value: unknown, context: string): Promise<string> {
  return toBase64url(await encrypt(key, utf8(JSON.stringify(value)), context));
}

export async function decryptJson<T>(
  key: Uint8Array,
  sealed: string,
  context: string,
  schema: z.ZodType<T>,
): Promise<T> {
  return schema.parse(JSON.parse(fromUtf8(await decrypt(key, fromBase64url(sealed), context))));
}

const suite = new CipherSuite({
  kem: new DhkemX25519HkdfSha256(),
  kdf: new HkdfSha256(),
  aead: new Aes256Gcm(),
});
const ENCAPSULATED_KEY_LENGTH = 32;

const buyerKeyPair = (seed: Uint8Array): Promise<CryptoKeyPair> => suite.kem.deriveKeyPair(concat(seed).buffer);

/** Public half of the buyer's HPKE key, as it appears in the round manifest. */
export async function sealingPublicKey(seed: Uint8Array): Promise<string> {
  const { publicKey } = await buyerKeyPair(seed);
  return toBase64url(new Uint8Array(await suite.kem.serializePublicKey(publicKey)));
}

export async function sealToBuyer(
  publicKey: string,
  plaintext: Uint8Array,
  context: string,
): Promise<Uint8Array<ArrayBuffer>> {
  const recipientPublicKey = await suite.kem.deserializePublicKey(concat(fromBase64url(publicKey)).buffer);
  const sender = await suite.createSenderContext({ recipientPublicKey, info: aad(context).buffer });
  const ciphertext = await sender.seal(concat(plaintext).buffer);
  return concat(new Uint8Array(sender.enc), new Uint8Array(ciphertext));
}

export async function openAsBuyer(
  seed: Uint8Array,
  sealed: Uint8Array,
  context: string,
): Promise<Uint8Array<ArrayBuffer>> {
  const { privateKey } = await buyerKeyPair(seed);
  const recipient = await suite.createRecipientContext({
    recipientKey: privateKey,
    enc: concat(sealed.subarray(0, ENCAPSULATED_KEY_LENGTH)).buffer,
    info: aad(context).buffer,
  });
  return new Uint8Array(await recipient.open(concat(sealed.subarray(ENCAPSULATED_KEY_LENGTH)).buffer));
}

/** A JSON header and the raw files in one block, so one encryption covers everything. */
export type Package<H> = { header: H; files: { name: string; bytes: Uint8Array<ArrayBuffer> }[] };

const MAGIC = utf8('QPK1');
const PREFIX_LENGTH = MAGIC.length + 4;
const indexSchema = z.strictObject({
  header: z.unknown(),
  files: z.array(z.strictObject({ name: fileName, size: z.number().int().nonnegative() })).max(LIMITS.documents),
});

export function pack(content: Package<unknown>): Uint8Array<ArrayBuffer> {
  const index = utf8(
    JSON.stringify({
      header: content.header,
      files: content.files.map((file) => ({ name: file.name, size: file.bytes.length })),
    }),
  );
  const length = new Uint8Array(4);
  new DataView(length.buffer).setUint32(0, index.length);
  return concat(MAGIC, length, index, ...content.files.map((file) => file.bytes));
}

export function unpack<H>(bytes: Uint8Array, header: z.ZodType<H>): Package<H> {
  const broken = () => new Error('The package is damaged');
  if (bytes.length < PREFIX_LENGTH || MAGIC.some((byte, position) => bytes[position] !== byte)) throw broken();
  const indexLength = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(MAGIC.length);
  let offset = PREFIX_LENGTH + indexLength;
  if (offset > bytes.length) throw broken();
  const index = indexSchema.parse(JSON.parse(fromUtf8(bytes.subarray(PREFIX_LENGTH, offset))));
  const files = index.files.map(({ name, size }) => {
    const end = offset + size;
    if (end > bytes.length) throw broken();
    const file = { name, bytes: concat(bytes.subarray(offset, end)) };
    offset = end;
    return file;
  });
  if (offset !== bytes.length) throw broken();
  return { header: header.parse(index.header), files };
}
