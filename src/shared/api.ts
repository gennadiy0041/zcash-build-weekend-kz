import type { BidReceipt, DeliveryProof, RoundReceipt } from '../protocol/receipt.ts';
import type { Evidence } from '../protocol/records.ts';

/** Shapes of the HTTP API, used by the server and the web application. */

/**
 * `open`     bids can still arrive in time.
 * `closing`  the deadline has passed, but the next block may still carry an earlier time.
 * `closed`   the median time of the last 11 blocks reached the deadline, so by consensus no
 *            later block can contain an on-time record.
 */
export type Phase = 'open' | 'closing' | 'closed';

export type SealProgress = 'queued' | 'sending' | 'waiting' | 'sent' | 'recorded' | 'failed';

export type SealView = {
  memo: string;
  commitment: string;
  progress: SealProgress;
  /** Why the record is not on its way, for example after the network refused it. */
  problem: string | null;
  /** Lets the party pay from its own wallet, by choice or because the relay has trouble. */
  payment: { uri: string; address: string; zatoshis: number } | null;
  txid: string | null;
  height: number | null;
  blockTime: number | null;
  confirmations: number;
  delivery: DeliveryProof | null;
};

/** A reserved round account, and the height from which its records are read. */
export type RoundDraft = { id: string; recordAddress: string; fromHeight: number };

export type RoundSummary = {
  id: string;
  /** Encrypted with the workspace key. Only the buyer's browser can read it. */
  vault: string;
  commitment: string;
  deadline: number;
  phase: Phase;
  /** False while this server has not read the round from Zcash completely. Then missing records mean nothing. */
  read: boolean;
  seal: SealView;
  invitations: number;
  /** Invited suppliers with at least one record before the deadline. */
  sealedSuppliers: number;
  createdAt: number;
};

export type InvitationView = {
  id: string;
  vault: string;
  supplierKey: string | null;
  acceptedAt: number | null;
  revokedAt: number | null;
  /**
   * How far each version of the bid is. The record itself is not shown before it is on the chain:
   * a buyer who had it could send a version that the supplier gave up.
   */
  seals: Pick<SealView, 'progress'>[];
  proposals: { commitment: string; receivedAt: number; released: boolean }[];
};

export type RoundDetail = Omit<RoundSummary, 'invitations'> & {
  recordAddress: string;
  invitationLimit: number;
  invitations: InvitationView[];
  /** Everything that arrived at the round's address. */
  evidence: Evidence;
  /** Closed, and every on-time record has enough confirmations. */
  settled: boolean;
  closedHeight: number | null;
};

export type InvitationDetail = {
  id: string;
  phase: Phase;
  /** See `RoundSummary`. */
  read: boolean;
  settled: boolean;
  deadline: number;
  commitment: string;
  recordAddress: string;
  fromHeight: number;
  buyerKey: string;
  wrappedKey: string;
  supplierKey: string | null;
  roundSeal: SealView;
  seals: SealView[];
  proposals: { commitment: string; receivedAt: number }[];
  /** The round record and this supplier's own records. Other suppliers stay hidden. */
  evidence: Evidence;
  /** Released to every invited supplier when the round closes. */
  auditKey: string | null;
};

export type EvidenceResponse = {
  evidence: Evidence;
  signer: 'invited' | 'not-invited';
  delivery: DeliveryProof | null;
  phase: Phase;
  settled: boolean;
};

/** Where a public transaction is on the chain. */
export type TransactionPlace = { height: number | null; blockTime: number | null; tipHeight: number };

/** The public sample round: real records on testnet, invented organisations. */
export type DemoRound = {
  round: { receipt: RoundReceipt; files: string[] };
  suppliers: { name: string; bids: { receipt: BidReceipt; files: string[] }[] }[];
  evidence: Evidence;
};

export type Product = 'round' | 'review';

export type Price = {
  product: Product;
  listCents: number;
  /** Testnet coins are scarce, so testnet charges a fraction of the list price. */
  testnetPercent: number;
  zatoshis: number;
};

export type PriceList = { usdPerZec: number; rateSource: string; prices: Price[] };

export type OrderView = {
  id: string;
  product: Product;
  listCents: number;
  zatoshis: number;
  usdPerZec: number;
  address: string;
  uri: string;
  status: 'waiting' | 'partial' | 'paid' | 'used';
  received: number;
  txid: string | null;
  createdAt: number;
};

/** Rounds a workspace can open without paying. `null` when the server does not charge. */
export type Allowance = { freeRounds: number | null };

export type ServerStatus = {
  network: 'testnet';
  chain: {
    state: 'starting' | 'ready' | 'offline';
    height: number | null;
    blockTime: number | null;
    /** Rounds with a deadline up to this moment are closed for good. */
    settledTime: number | null;
    readAt: string | null;
  };
  /** Whether the server can send and pay for records right now. */
  relay: { available: boolean };
  billing: { enabled: boolean; freeRounds: number; freeInvitations: number; paidInvitations: number };
  assistant: { available: boolean; model: string | null; maxCents: number | null };
};

export type ReviewFinding = {
  severity: 'high' | 'medium' | 'low';
  kind: 'ambiguity' | 'missing' | 'risk';
  title: string;
  detail: string;
  quote: string | null;
  suggestion: string;
};

export type Review = {
  summary: string;
  findings: ReviewFinding[];
  checklist: { criterion: string; weight: number; evidence: string }[];
  questions: string[];
};

export type ReviewResponse = {
  orderId: string;
  status: 'running' | 'done' | 'failed';
  review: Review | null;
  problem: string | null;
  model: string | null;
  /** What Overpay charged for this order in US cents, failed attempts included. */
  costCents: number;
  listCents: number;
};

export type ApiProblem = { error: { code: string; message: string } };
