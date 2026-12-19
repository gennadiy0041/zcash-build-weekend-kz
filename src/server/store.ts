import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { SQLInputValue } from 'node:sqlite';

/**
 * Application state. It holds ciphertext, public keys, hashes and record memos. It never holds a
 * document, a title, a name, a price or a salt in readable form: browsers encrypt those first.
 *
 * Nothing here decides whether a bid is valid. That is read from Zcash every time, and the
 * `payments` table is only a cache that is thrown away at every start.
 */
const SCHEMA = `
CREATE TABLE IF NOT EXISTS workspaces (
  id TEXT PRIMARY KEY,                 -- SHA-256 of the access token
  created_at INTEGER NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS rounds (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id),
  account_index INTEGER NOT NULL UNIQUE, -- ZIP 32 account that belongs to this round only
  record_address TEXT NOT NULL,
  from_height INTEGER NOT NULL,
  vault TEXT,                          -- encrypted for the buyer: title, names, keys, receipt
  package BLOB,                        -- encrypted for buyer and suppliers: requirements
  commitment TEXT UNIQUE,
  deadline INTEGER,
  buyer_key TEXT,
  order_id TEXT,
  sealed_height INTEGER,               -- block of the buyer's record
  closed_height INTEGER,
  created_at INTEGER NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS invitations (
  id TEXT PRIMARY KEY,
  round_id TEXT NOT NULL REFERENCES rounds(id) ON DELETE CASCADE,
  access_hash TEXT NOT NULL UNIQUE,
  wrapped_key TEXT NOT NULL,           -- package key, encrypted with the invitation secret
  vault TEXT NOT NULL,                 -- encrypted for the buyer: supplier name, secret
  supplier_key TEXT,
  owner_hash TEXT,                     -- SHA-256 of the token of the browser that accepted
  accepted_at INTEGER,
  revoked_at INTEGER,
  created_at INTEGER NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS seals (
  memo TEXT PRIMARY KEY,
  commitment TEXT NOT NULL UNIQUE,
  round_id TEXT NOT NULL REFERENCES rounds(id) ON DELETE CASCADE,
  invitation_id TEXT REFERENCES invitations(id) ON DELETE CASCADE,
  opening_hash TEXT,                   -- SHA-256 of a token that only the receipt yields
  method TEXT NOT NULL CHECK (method IN ('relay', 'wallet')),
  state TEXT NOT NULL CHECK (state IN ('queued', 'sending', 'sent', 'waiting', 'failed')),
  txid TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  problem TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS proposals (
  commitment TEXT PRIMARY KEY,
  invitation_id TEXT NOT NULL REFERENCES invitations(id) ON DELETE CASCADE,
  ciphertext BLOB NOT NULL,            -- encrypted to the buyer's key with HPKE
  created_at INTEGER NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS orders (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id),
  product TEXT NOT NULL CHECK (product IN ('round', 'review')),
  list_cents INTEGER NOT NULL,
  zatoshis INTEGER NOT NULL,
  usd_per_zec REAL NOT NULL,
  address TEXT NOT NULL UNIQUE,
  received INTEGER NOT NULL DEFAULT 0,
  txid TEXT,
  paid_at INTEGER,
  used_at INTEGER,
  cost_cents REAL NOT NULL DEFAULT 0,  -- what Overpay charged, failed attempts included
  result TEXT,                         -- finished review, emptied after a day
  created_at INTEGER NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS payments (
  account TEXT NOT NULL,
  txid TEXT NOT NULL,
  output_index INTEGER NOT NULL,
  height INTEGER,
  transaction_index INTEGER,
  block_time INTEGER,
  amount INTEGER NOT NULL,
  receiver TEXT,
  memo TEXT,
  disclosure TEXT,
  PRIMARY KEY (account, txid, output_index)
) STRICT;

CREATE INDEX IF NOT EXISTS rounds_by_workspace ON rounds(workspace_id, created_at);
CREATE INDEX IF NOT EXISTS invitations_by_round ON invitations(round_id, created_at);
CREATE INDEX IF NOT EXISTS seals_by_state ON seals(state, created_at);
CREATE INDEX IF NOT EXISTS payments_by_memo ON payments(memo);
`;

export type RoundRow = {
  id: string;
  workspace_id: string;
  account_index: number;
  record_address: string;
  from_height: number;
  vault: string | null;
  commitment: string | null;
  deadline: number | null;
  buyer_key: string | null;
  order_id: string | null;
  sealed_height: number | null;
  closed_height: number | null;
  created_at: number;
};

export type InvitationRow = {
  id: string;
  round_id: string;
  access_hash: string;
  wrapped_key: string;
  vault: string;
  supplier_key: string | null;
  owner_hash: string | null;
  accepted_at: number | null;
  revoked_at: number | null;
  created_at: number;
};

export type SealState = 'queued' | 'sending' | 'sent' | 'waiting' | 'failed';
export type SealRow = {
  memo: string;
  commitment: string;
  round_id: string;
  invitation_id: string | null;
  opening_hash: string | null;
  method: 'relay' | 'wallet';
  state: SealState;
  txid: string | null;
  attempts: number;
  problem: string | null;
  created_at: number;
  updated_at: number;
};

export type OrderRow = {
  id: string;
  workspace_id: string;
  product: 'round' | 'review';
  list_cents: number;
  zatoshis: number;
  usd_per_zec: number;
  address: string;
  received: number;
  txid: string | null;
  paid_at: number | null;
  used_at: number | null;
  cost_cents: number;
  result: string | null;
  created_at: number;
};

export type PaymentRow = {
  account: string;
  txid: string;
  output_index: number;
  height: number | null;
  transaction_index: number | null;
  block_time: number | null;
  amount: number;
  receiver: string | null;
  memo: string | null;
  disclosure: string | null;
};

const ROUND_COLUMNS =
  'id, workspace_id, account_index, record_address, from_height, vault, commitment, deadline, buyer_key, order_id, sealed_height, closed_height, created_at';

export class Store {
  readonly #db: DatabaseSync;

  constructor(path: string) {
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    this.#db = new DatabaseSync(path);
    // Deleted rows are overwritten, because some of them hold things that must really be gone.
    this.#db.exec(
      'PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000; PRAGMA secure_delete = ON;',
    );
    this.#db.exec(SCHEMA);
    this.#db.exec('DELETE FROM payments');
  }

  close(): void {
    this.#db.close();
  }

  #all<T>(sql: string, ...values: SQLInputValue[]): T[] {
    return this.#db.prepare(sql).all(...values) as T[];
  }

  #get<T>(sql: string, ...values: SQLInputValue[]): T | null {
    return (this.#db.prepare(sql).get(...values) as T | undefined) ?? null;
  }

  #run(sql: string, ...values: SQLInputValue[]): number {
    return Number(this.#db.prepare(sql).run(...values).changes);
  }

  /** All statements inside `work` succeed together or not at all. */
  transaction<T>(work: () => T): T {
    this.#db.exec('BEGIN IMMEDIATE');
    try {
      const result = work();
      this.#db.exec('COMMIT');
      return result;
    } catch (error) {
      this.#db.exec('ROLLBACK');
      throw error;
    }
  }

  // Workspaces -------------------------------------------------------------------------------

  ensureWorkspace(id: string): void {
    this.#run('INSERT OR IGNORE INTO workspaces (id, created_at) VALUES (?, ?)', id, Date.now());
  }

  // Rounds -----------------------------------------------------------------------------------

  usedAccounts(): Set<number> {
    const rows = this.#all<{ account_index: number }>('SELECT account_index FROM rounds');
    return new Set(rows.map((row) => row.account_index));
  }

  createRound(round: {
    id: string;
    workspaceId: string;
    accountIndex: number;
    recordAddress: string;
    fromHeight: number;
  }): void {
    this.#run(
      `INSERT INTO rounds (id, workspace_id, account_index, record_address, from_height, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
      round.id,
      round.workspaceId,
      round.accountIndex,
      round.recordAddress,
      round.fromHeight,
      Date.now(),
    );
  }

  round(id: string): RoundRow | null {
    return this.#get(`SELECT ${ROUND_COLUMNS} FROM rounds WHERE id = ?`, id);
  }

  roundByCommitment(commitment: string): RoundRow | null {
    return this.#get(`SELECT ${ROUND_COLUMNS} FROM rounds WHERE commitment = ?`, commitment);
  }

  roundByAddress(recordAddress: string): RoundRow | null {
    return this.#get(
      `SELECT ${ROUND_COLUMNS} FROM rounds WHERE record_address = ? AND commitment IS NOT NULL`,
      recordAddress,
    );
  }

  roundsOf(workspaceId: string): RoundRow[] {
    return this.#all(
      `SELECT ${ROUND_COLUMNS} FROM rounds WHERE workspace_id = ? AND commitment IS NOT NULL ORDER BY created_at DESC`,
      workspaceId,
    );
  }

  sealedRounds(): RoundRow[] {
    return this.#all(`SELECT ${ROUND_COLUMNS} FROM rounds WHERE commitment IS NOT NULL ORDER BY created_at`);
  }

  /** Rounds without a payment. One that closed without its record on Zcash did not take place. */
  countFreeRounds(workspaceId: string): number {
    return this.#get<{ count: number }>(
      `SELECT COUNT(*) AS count FROM rounds WHERE workspace_id = ? AND commitment IS NOT NULL AND order_id IS NULL
       AND (sealed_height IS NOT NULL OR closed_height IS NULL)`,
      workspaceId,
    )!.count;
  }

  /** Gives the payment for a round back that did not take place. It can be used for another one. */
  refundRound(roundId: string): void {
    this.transaction(() => {
      this.#run('UPDATE orders SET used_at = NULL WHERE id = (SELECT order_id FROM rounds WHERE id = ?)', roundId);
      this.#run('UPDATE rounds SET order_id = NULL WHERE id = ?', roundId);
    });
  }

  setRecordAddress(roundId: string, address: string): void {
    this.#run('UPDATE rounds SET record_address = ? WHERE id = ?', address, roundId);
  }

  setPackage(roundId: string, ciphertext: Uint8Array): void {
    this.#run('UPDATE rounds SET package = ? WHERE id = ?', ciphertext, roundId);
  }

  package(roundId: string): Uint8Array | null {
    return (
      this.#get<{ package: Uint8Array | null }>('SELECT package FROM rounds WHERE id = ?', roundId)?.package ?? null
    );
  }

  setVault(roundId: string, vault: string): void {
    this.#run('UPDATE rounds SET vault = ? WHERE id = ?', vault, roundId);
  }

  publishRound(
    roundId: string,
    terms: { commitment: string; deadline: number; buyerKey: string; vault: string; orderId: string | null },
  ): void {
    this.#run(
      'UPDATE rounds SET commitment = ?, deadline = ?, buyer_key = ?, vault = ?, order_id = ? WHERE id = ?',
      terms.commitment,
      terms.deadline,
      terms.buyerKey,
      terms.vault,
      terms.orderId,
      roundId,
    );
  }

  markSealed(roundId: string, height: number): void {
    this.#run('UPDATE rounds SET sealed_height = ? WHERE id = ? AND sealed_height IS NULL', height, roundId);
  }

  markClosed(roundId: string, height: number): void {
    this.#run('UPDATE rounds SET closed_height = ? WHERE id = ? AND closed_height IS NULL', height, roundId);
  }

  /** Keeps only the newest drafts. A draft lives for seconds, between its creation and its seal. */
  deleteDrafts(olderThan: number, keep: number): void {
    this.#run(
      `DELETE FROM rounds WHERE commitment IS NULL AND (created_at < ? OR id NOT IN
         (SELECT id FROM rounds WHERE commitment IS NULL ORDER BY created_at DESC LIMIT ?))`,
      olderThan,
      keep,
    );
  }

  // Invitations ------------------------------------------------------------------------------

  createInvitation(invitation: {
    id: string;
    roundId: string;
    accessHash: string;
    wrappedKey: string;
    vault: string;
  }): void {
    this.#run(
      'INSERT INTO invitations (id, round_id, access_hash, wrapped_key, vault, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      invitation.id,
      invitation.roundId,
      invitation.accessHash,
      invitation.wrappedKey,
      invitation.vault,
      Date.now(),
    );
  }

  invitation(id: string): InvitationRow | null {
    return this.#get('SELECT * FROM invitations WHERE id = ?', id);
  }

  invitationByAccess(accessHash: string): InvitationRow | null {
    return this.#get('SELECT * FROM invitations WHERE access_hash = ? AND revoked_at IS NULL', accessHash);
  }

  hasInvitation(accessHash: string): boolean {
    return this.#get('SELECT 1 FROM invitations WHERE access_hash = ?', accessHash) !== null;
  }

  invitationsOf(roundId: string): InvitationRow[] {
    return this.#all('SELECT * FROM invitations WHERE round_id = ? ORDER BY created_at, id', roundId);
  }

  /** The first key wins. Returns false when another key already accepted the invitation. */
  acceptInvitation(id: string, supplierKey: string, ownerHash: string): boolean {
    this.#run(
      'UPDATE invitations SET supplier_key = ?, owner_hash = ?, accepted_at = ? WHERE id = ? AND supplier_key IS NULL',
      supplierKey,
      ownerHash,
      Date.now(),
      id,
    );
    return this.invitation(id)?.supplier_key === supplierKey;
  }

  revokeInvitation(id: string): void {
    this.#run('UPDATE invitations SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL', Date.now(), id);
  }

  // Seals ------------------------------------------------------------------------------------

  createSeal(seal: {
    memo: string;
    commitment: string;
    roundId: string;
    invitationId: string | null;
    openingHash: string | null;
    method: 'relay' | 'wallet';
  }): void {
    const now = Date.now();
    this.#run(
      `INSERT INTO seals (memo, commitment, round_id, invitation_id, opening_hash, method, state, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      seal.memo,
      seal.commitment,
      seal.roundId,
      seal.invitationId,
      seal.openingHash,
      seal.method,
      seal.method === 'relay' ? 'queued' : 'waiting',
      now,
      now,
    );
  }

  seal(memo: string): SealRow | null {
    return this.#get('SELECT * FROM seals WHERE memo = ?', memo);
  }

  sealByCommitment(commitment: string): SealRow | null {
    return this.#get('SELECT * FROM seals WHERE commitment = ?', commitment);
  }

  sealsOfRound(roundId: string): SealRow[] {
    return this.#all('SELECT * FROM seals WHERE round_id = ? ORDER BY created_at', roundId);
  }

  sealsOfInvitation(invitationId: string): SealRow[] {
    return this.#all('SELECT * FROM seals WHERE invitation_id = ? ORDER BY created_at', invitationId);
  }

  sealsIn(...states: SealState[]): SealRow[] {
    const marks = states.map(() => '?').join(', ');
    return this.#all(`SELECT * FROM seals WHERE state IN (${marks}) ORDER BY created_at`, ...states);
  }

  countRelaySeals(since: number): number {
    const row = this.#get<{ count: number }>(
      "SELECT COUNT(*) AS count FROM seals WHERE method = 'relay' AND created_at >= ?",
      since,
    );
    return row?.count ?? 0;
  }

  /**
   * Whether a later version makes this one useless. One that the supplier wants to pay for, but has
   * not paid for yet, may never arrive, so it does not count.
   */
  hasNewerVersion(seal: SealRow): boolean {
    const newer = `SELECT 1 FROM seals WHERE invitation_id = ? AND rowid > (SELECT rowid FROM seals WHERE memo = ?)
       AND (method = 'relay' OR state = 'sent') LIMIT 1`;
    return this.#get(newer, seal.invitation_id, seal.memo) !== null;
  }

  updateSeal(
    memo: string,
    change: { state: SealState; txid?: string | null; problem?: string | null; attempt?: boolean },
  ): void {
    this.#run(
      `UPDATE seals SET state = ?, txid = COALESCE(?, txid), problem = ?, attempts = attempts + ?, updated_at = ?
       WHERE memo = ?`,
      change.state,
      change.txid ?? null,
      change.problem ?? null,
      change.attempt ? 1 : 0,
      Date.now(),
      memo,
    );
  }

  // Proposals --------------------------------------------------------------------------------

  putProposal(proposal: { commitment: string; invitationId: string; ciphertext: Uint8Array }): void {
    this.#run(
      `INSERT INTO proposals (commitment, invitation_id, ciphertext, created_at) VALUES (?, ?, ?, ?)
       ON CONFLICT (commitment) DO UPDATE SET ciphertext = excluded.ciphertext, created_at = excluded.created_at
       WHERE invitation_id = excluded.invitation_id`,
      proposal.commitment,
      proposal.invitationId,
      proposal.ciphertext,
      Date.now(),
    );
  }

  proposal(
    commitment: string,
  ): { commitment: string; invitation_id: string; ciphertext: Uint8Array; created_at: number } | null {
    return this.#get('SELECT * FROM proposals WHERE commitment = ?', commitment);
  }

  proposalsOfRound(roundId: string): { commitment: string; invitation_id: string; size: number; created_at: number }[] {
    return this.#all(
      `SELECT p.commitment, p.invitation_id, LENGTH(p.ciphertext) AS size, p.created_at
       FROM proposals p JOIN invitations i ON i.id = p.invitation_id WHERE i.round_id = ?`,
      roundId,
    );
  }

  deleteProposal(commitment: string): void {
    this.#run('DELETE FROM proposals WHERE commitment = ?', commitment);
  }

  // Orders -----------------------------------------------------------------------------------

  createOrder(order: {
    id: string;
    workspaceId: string;
    product: 'round' | 'review';
    listCents: number;
    zatoshis: number;
    usdPerZec: number;
    address: string;
  }): void {
    this.#run(
      `INSERT INTO orders (id, workspace_id, product, list_cents, zatoshis, usd_per_zec, address, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      order.id,
      order.workspaceId,
      order.product,
      order.listCents,
      order.zatoshis,
      order.usdPerZec,
      order.address,
      Date.now(),
    );
  }

  order(id: string): OrderRow | null {
    return this.#get('SELECT * FROM orders WHERE id = ?', id);
  }

  ordersOf(workspaceId: string): OrderRow[] {
    return this.#all('SELECT * FROM orders WHERE workspace_id = ? ORDER BY created_at DESC LIMIT 100', workspaceId);
  }

  openOrders(): OrderRow[] {
    return this.#all('SELECT * FROM orders WHERE paid_at IS NULL');
  }

  markPaid(id: string): void {
    this.#run('UPDATE orders SET paid_at = ? WHERE id = ?', Date.now(), id);
  }

  recordPayment(orderId: string, received: number, txid: string, paid: boolean): void {
    this.#run(
      'UPDATE orders SET received = ?, txid = ?, paid_at = CASE WHEN ? THEN COALESCE(paid_at, ?) ELSE paid_at END WHERE id = ?',
      received,
      txid,
      paid ? 1 : 0,
      Date.now(),
      orderId,
    );
  }

  /** Takes a paid order once. Returns false when it is unpaid or already used. */
  useOrder(id: string): boolean {
    return (
      this.#run(
        'UPDATE orders SET used_at = ? WHERE id = ? AND paid_at IS NOT NULL AND used_at IS NULL',
        Date.now(),
        id,
      ) === 1
    );
  }

  /** Gives a used order back when the AI service failed, and remembers what the attempt cost us. */
  releaseOrder(id: string, costCents: number): void {
    this.#run(
      'UPDATE orders SET used_at = NULL, cost_cents = cost_cents + ? WHERE id = ? AND result IS NULL',
      costCents,
      id,
    );
  }

  /** A restart ends a running review. The order becomes usable again. */
  releaseInterruptedReviews(): void {
    this.#run("UPDATE orders SET used_at = NULL WHERE product = 'review' AND result IS NULL");
  }

  finishReview(id: string, result: string, costCents: number): void {
    this.#run('UPDATE orders SET result = ?, cost_cents = cost_cents + ? WHERE id = ?', result, costCents, id);
  }

  /** Empties old results, also in the log file of SQLite. An empty one still says that the review was delivered. */
  forgetReviews(olderThan: number): void {
    const emptied = this.#run(
      "UPDATE orders SET result = '' WHERE product = 'review' AND result <> '' AND used_at < ?",
      olderThan,
    );
    if (emptied > 0) this.#db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  }

  // Chain cache ------------------------------------------------------------------------------

  replacePayments(account: string, payments: Omit<PaymentRow, 'account'>[]): void {
    this.transaction(() => {
      this.#run('DELETE FROM payments WHERE account = ?', account);
      const insert = this.#db.prepare(
        `INSERT INTO payments (account, txid, output_index, height, transaction_index, block_time, amount, receiver, memo, disclosure)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const row of payments) {
        insert.run(
          account,
          row.txid,
          row.output_index,
          row.height,
          row.transaction_index,
          row.block_time,
          row.amount,
          row.receiver,
          row.memo,
          row.disclosure,
        );
      }
    });
  }

  /** In the order of the chain, so the first copy of a repeated record comes first. */
  payments(account: string): PaymentRow[] {
    return this.#all(
      'SELECT * FROM payments WHERE account = ? ORDER BY height IS NULL, height, transaction_index, output_index',
      account,
    );
  }
}
