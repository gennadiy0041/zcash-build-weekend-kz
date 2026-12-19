import { ed25519 } from '@noble/curves/ed25519.js';
import { hkdf } from '@noble/hashes/hkdf.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { fromBase64url, randomBytes, toBase64url, toHex, utf8 } from './bytes.ts';
import { PROTOCOL } from './manifest.ts';

/** Every key comes from one 32-byte secret with HKDF-SHA-256 and a purpose label. */
function derive(secret: string, purpose: string): Uint8Array {
  const bytes = fromBase64url(secret);
  if (bytes.length !== 32) throw new Error('A secret must be 32 bytes');
  return hkdf(sha256, bytes, undefined, utf8(`${PROTOCOL}/${purpose}`), 32);
}

export const newSecret = (): string => toBase64url(randomBytes(32));

export type SigningKey = { publicKey: string; secretKey: Uint8Array };

function signingKey(secret: string, purpose = 'signing'): SigningKey {
  const secretKey = derive(secret, purpose);
  return { secretKey, publicKey: toBase64url(ed25519.getPublicKey(secretKey)) };
}

/** A buyer's browser keeps one workspace secret. The server only ever sees `accessToken`. */
export function workspaceKeys(secret: string) {
  return {
    accessToken: toBase64url(derive(secret, 'workspace-access')),
    /** Encrypts the buyer's private notes: titles, supplier names, invitation secrets. */
    storageKey: derive(secret, 'workspace-storage'),
    /** Input key material for the HPKE key pair that receives opened bids. */
    sealingSeed: derive(secret, 'sealing'),
    /**
     * Every round has its own signing key. A signed record of one round is therefore worthless in
     * another one, and nobody can link two rounds of a buyer by their key.
     */
    signingFor: (recordAddress: string): SigningKey => signingKey(secret, `signing/${recordAddress}`),
  };
}

/** An invitation link carries this secret after `#`, which browsers never send to a server. */
export function invitationKeys(secret: string) {
  return {
    accessToken: toBase64url(derive(secret, 'invitation-access')),
    /** Unwraps the key of the round package. */
    packageKey: derive(secret, 'invitation-package'),
  };
}

/**
 * A supplier's own key is made in the supplier's browser and never derived from the invitation,
 * so the buyer who wrote the invitation cannot sign a bid in the supplier's name.
 */
export const supplierKeys = (secret: string) => ({
  signing: signingKey(secret),
  /** Opens the page of an accepted invitation. The buyer knows the link, but not this token. */
  ownerToken: toBase64url(derive(secret, 'supplier-access')),
});

/**
 * Lets whoever holds the receipt deliver the files of this bid after closing, from any browser. It
 * is derived from the salt, which the buyer does not know before the proposal is open.
 */
export const openingToken = (salt: string): string => toBase64url(derive(salt, 'open-bid'));

/** Short form of a public key for comparison over a phone call or a video meeting. */
export function fingerprint(publicKey: string): string {
  const digest = toHex(sha256(utf8(`${PROTOCOL}/fingerprint\n${publicKey}`))).toUpperCase();
  return digest.slice(0, 16).match(/.{4}/g)!.join(' ');
}

/** A fingerprint that a person typed or pasted, in the usual form. `null` when it is not one. */
export function parseFingerprint(text: string): string | null {
  const digits = text.replace(/[\s-]/g, '').toUpperCase();
  return /^[0-9A-F]{16}$/.test(digits) ? digits.match(/.{4}/g)!.join(' ') : null;
}

/** The server stores this instead of the token itself. */
export const tokenHash = (token: string): string => toHex(sha256(utf8(token)));
