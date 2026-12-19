import { hmac } from '@noble/hashes/hmac.js';
import { sha256 } from '@noble/hashes/sha2.js';
import canonicalize from 'canonicalize';
import { fromBase64url, randomBytes, toBase64url, utf8 } from './bytes.ts';
import { PROTOCOL } from './manifest.ts';
import type { Manifest, Opening } from './manifest.ts';

const DOMAIN = `${PROTOCOL}/commitment\n`;

/** 256 random bits. Without them nobody can test guesses such as "the price is $15,000". */
export const newSalt = (): string => toBase64url(randomBytes(32));

/**
 * commitment = HMAC-SHA-256(key: salt, message: domain || RFC 8785 JSON of the manifest)
 *
 * Binding: finding a second manifest for the same commitment needs a SHA-256 collision.
 * Hiding: the commitment says nothing about the manifest to anyone without the salt.
 */
export function commit({ manifest, salt }: Opening<Manifest>): string {
  const key = fromBase64url(salt);
  if (key.length !== 32) throw new Error('The salt must be 32 bytes');
  const canonical = canonicalize(manifest);
  if (canonical === undefined) throw new Error('The manifest cannot be serialised');
  return toBase64url(hmac(sha256, key, utf8(DOMAIN + canonical)));
}
