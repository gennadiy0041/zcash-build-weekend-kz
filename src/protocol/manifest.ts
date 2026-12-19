import { z } from 'zod';
import { isBase64url } from './bytes.ts';

/**
 * A manifest is the exact statement a party seals: which documents, in which round, under
 * which key. The commitment on Zcash covers the whole manifest, not only a file hash.
 */
export const PROTOCOL = 'qalyp-proof/1';

export const LIMITS = {
  documents: 10,
  /** All documents of one sealed package, in bytes. */
  packageBytes: 10 * 1024 * 1024,
  title: 120,
  party: 80,
  fileName: 200,
} as const;

/** 32 bytes in unpadded base64url. */
export const key32 = z.string().refine((text) => isBase64url(text, 32), 'Expected 32 bytes in base64url');

/**
 * Characters that nobody sees but that change what is shown: control codes, which can clear a
 * terminal, and marks that reverse the direction of text. A receipt is written by the party that
 * is being checked, so its names must not be able to repaint the result.
 */
const HIDDEN = /[\p{Cc}\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/gu;

/** A name as a person means it. Copied text often brings invisible marks along. */
export const cleanLabel = (text: string): string => text.replace(HIDDEN, '').trim();

/** Canonical JSON cannot represent half of a surrogate pair. */
const label = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .refine((text) => text.isWellFormed(), 'Expected valid Unicode text')
    .refine((text) => cleanLabel(text) === text, 'Expected text without hidden characters');

export const fileName = label(LIMITS.fileName);

export const documentSchema = z.strictObject({
  name: fileName,
  size: z.number().int().nonnegative(),
  sha256: z.string().regex(/^[0-9a-f]{64}$/, 'Expected a SHA-256 digest in hex'),
});

const documents = z
  .array(documentSchema)
  .min(1)
  .max(LIMITS.documents)
  .refine((list) => new Set(list.map((entry) => entry.name)).size === list.length, {
    message: 'Each document needs its own file name',
  });

export const roundManifestSchema = z.strictObject({
  protocol: z.literal(PROTOCOL),
  kind: z.literal('round'),
  network: z.literal('testnet'),
  title: label(LIMITS.title),
  buyer: z.strictObject({
    name: label(LIMITS.party),
    /** Ed25519 key that signs the round record. */
    signingKey: key32,
    /** X25519 key that suppliers encrypt their opened bids to. */
    sealingKey: key32,
  }),
  /** Unix time in seconds. A bid counts when the time of its block is not later than this. */
  deadline: z.number().int().positive(),
  /** The round's own shielded address. Every record of the round must arrive here. */
  recordAddress: z.string().regex(/^utest1[a-z0-9]+$/, 'Expected a testnet unified address'),
  /**
   * Height of the chain when the round was prepared. Everybody who looks for its records starts to
   * read here. It is sealed, because whoever could choose a later start could hide records.
   */
  fromHeight: z.number().int().positive(),
  documents,
});

export const bidManifestSchema = z.strictObject({
  protocol: z.literal(PROTOCOL),
  kind: z.literal('bid'),
  /** Commitment of the round, so the bid is tied to the exact requirements and deadline. */
  round: key32,
  supplier: z.strictObject({
    name: label(LIMITS.party),
    signingKey: key32,
  }),
  documents,
});

export type DocumentEntry = z.infer<typeof documentSchema>;
export type RoundManifest = z.infer<typeof roundManifestSchema>;
export type BidManifest = z.infer<typeof bidManifestSchema>;
export type Manifest = RoundManifest | BidManifest;

export const manifestSchema = z.discriminatedUnion('kind', [roundManifestSchema, bidManifestSchema]);

/** A manifest with the random salt that hides it until someone chooses to show it. */
export type Opening<M extends Manifest = Manifest> = { manifest: M; salt: string };

export const roundOpeningSchema = z.strictObject({ manifest: roundManifestSchema, salt: key32 });
export const bidOpeningSchema = z.strictObject({ manifest: bidManifestSchema, salt: key32 });
