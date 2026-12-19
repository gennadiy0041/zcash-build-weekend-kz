import { z } from 'zod';
import { newSecret, tokenHash } from '../../protocol/keys.ts';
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
/** Says which workspace has a key file, without its secret. */
const SAVED_KEY = 'qalyp.saved-key';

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

/** Runs `change` when another tab changes the stored value. Returns the function that stops it. */
function follow(key: string, change: () => void): () => void {
  const listener = (event: StorageEvent) => {
    // Without a key everything was cleared.
    if (event.key === key || event.key === null) change();
  };
  window.addEventListener('storage', listener);
  return () => window.removeEventListener('storage', listener);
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
  /** The contents of the key file. From now on the interface does not remind of it any more. */
  keyFile(): string {
    const secret = workspace.ensure();
    write(SAVED_KEY, tokenHash(secret).slice(0, 16));
    return JSON.stringify({ format: 'qalyp-proof-workspace/1', secret, savedAt: new Date().toISOString() }, null, 2);
  },
  hasKeyFile(): boolean {
    const secret = workspace.secret();
    return secret !== null && read(SAVED_KEY) === tokenHash(secret).slice(0, 16);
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
  follow: (change: () => void) => follow(WORKSPACE, change),
};

/** The chosen colours. A browser that blocks site data still shows the pages. */
export const theme = {
  read(): 'light' | 'dark' {
    try {
      const stored = localStorage.getItem('qalyp.theme');
      if (stored === 'light' || stored === 'dark') return stored;
    } catch {
      // Nothing is stored in such a browser.
    }
    return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  },
  write(chosen: 'light' | 'dark'): void {
    try {
      localStorage.setItem('qalyp.theme', chosen);
    } catch {
      // The choice then lasts until the next visit.
    }
  },
};

export const buyerName = {
  read: (): string =>
    z
      .string()
      .catch('')
      .parse(read(BUYER_NAME) ?? ''),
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
  follow: (change: () => void) => follow(INVITATIONS, change),
};
