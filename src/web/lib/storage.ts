import { z } from 'zod';
import { newSecret } from '../../protocol/keys.ts';
import { key32 } from '../../protocol/manifest.ts';
import { receiptSchema } from '../../protocol/receipt.ts';
import type { BidReceipt } from '../../protocol/receipt.ts';

/**
 * Secrets of this browser. They are never sent anywhere. Losing them means losing access, so the
 * interface offers a key file for the buyer and a receipt file for the supplier.
 */
const WORKSPACE = 'qalyp.workspace';
const INVITATIONS = 'qalyp.invitations';
const BUYER_NAME = 'qalyp.buyer-name';

const keyFileSchema = z.strictObject({
  format: z.literal('qalyp-proof-workspace/1'),
  secret: key32,
  savedAt: z.string(),
});

const invitationSchema = z.object({
  /** Key material of the supplier, made in this browser. */
  ownSecret: key32,
  name: z.string().catch(''),
  receipts: z.array(receiptSchema).catch([]),
});
const invitationsSchema = z.record(z.string(), invitationSchema).catch({});
export type SavedInvitation = { ownSecret: string; name: string; receipts: BidReceipt[] };

function read(key: string): unknown {
  try {
    return JSON.parse(localStorage.getItem(key) ?? 'null');
  } catch {
    return null;
  }
}

/** Throws when the browser refuses to store data, for example in a full or blocked storage. */
function write(key: string, value: unknown): void {
  localStorage.setItem(key, JSON.stringify(value));
}

export const workspace = {
  secret(): string | null {
    const parsed = key32.safeParse(read(WORKSPACE));
    return parsed.success ? parsed.data : null;
  },
  ensure(): string {
    const existing = workspace.secret();
    if (existing) return existing;
    const secret = newSecret();
    write(WORKSPACE, secret);
    return secret;
  },
  keyFile(): string {
    const file = { format: 'qalyp-proof-workspace/1', secret: workspace.ensure(), savedAt: new Date().toISOString() };
    return JSON.stringify(file, null, 2);
  },
  /** The secret in a key file, or `null` when the file is something else. */
  readKeyFile(text: string): string | null {
    try {
      return keyFileSchema.parse(JSON.parse(text)).secret;
    } catch {
      return null;
    }
  },
  /** Replaces the workspace of this browser. The old secret is gone afterwards. */
  replace(secret: string): void {
    write(WORKSPACE, secret);
  },
};

export const buyerName = {
  read: (): string => z.string().catch('').parse(read(BUYER_NAME) ?? ''),
  write: (name: string): void => write(BUYER_NAME, name),
};

/** Invitations are stored under the invitation secret, because one browser can hold several. */
export const invitations = {
  open(secret: string): SavedInvitation {
    const all = invitationsSchema.parse(read(INVITATIONS) ?? {});
    const saved = all[secret];
    if (saved) {
      return { ...saved, receipts: saved.receipts.filter((receipt): receipt is BidReceipt => receipt.kind === 'bid') };
    }
    const fresh: SavedInvitation = { ownSecret: newSecret(), name: '', receipts: [] };
    write(INVITATIONS, { ...all, [secret]: fresh });
    return fresh;
  },
  /** Adds to what is stored, so two tabs with the same invitation cannot lose each other's receipts. */
  save(secret: string, change: { name?: string; receipt?: BidReceipt }): SavedInvitation {
    const stored = invitations.open(secret);
    const receipts = stored.receipts.filter((receipt) => receipt.memo !== change.receipt?.memo);
    const next: SavedInvitation = {
      ownSecret: stored.ownSecret,
      name: change.name ?? stored.name,
      receipts: change.receipt ? [...receipts, change.receipt] : receipts,
    };
    write(INVITATIONS, { ...invitationsSchema.parse(read(INVITATIONS) ?? {}), [secret]: next });
    return next;
  },
};
