import { randomBytes } from 'node:crypto';
import { parseMemo } from '../protocol/memo.ts';
import { deliveryProofSchema } from '../protocol/receipt.ts';
import type { AuditKey, DeliveryProof } from '../protocol/receipt.ts';
import { confirmations, readInbox, SETTLED_CONFIRMATIONS } from '../protocol/records.ts';
import type { ChainMemo, Evidence, Inbox } from '../protocol/records.ts';
import { paymentUri } from '../protocol/zip321.ts';
import type {
  EvidenceResponse,
  InvitationDetail,
  InvitationView,
  Phase,
  RoundDetail,
  RoundSummary,
  SealView,
} from '../shared/api.ts';
import type { Billing } from './billing.ts';
import type { ChainReader } from './chain/reader.ts';
import type { Registry } from './keystore.ts';
import type { Logger } from './logger.ts';
import { roundAccount } from './monitor.ts';
import type { Monitor } from './monitor.ts';
import { notFound, Problem } from './problem.ts';
import { RECORD_ZATOSHIS } from './relay.ts';
import type { Relay } from './relay.ts';
import type { InvitationRow, PaymentRow, RoundRow, SealRow, Store } from './store.ts';

export const FREE_INVITATIONS = 3;
export const PAID_INVITATIONS = 10;

const MAX_SEALS_PER_INVITATION = 10;
const MIN_LEAD_SECONDS = 2 * 60;
const MAX_LEAD_SECONDS = 400 * 24 * 60 * 60;
/** Each draft reserves a round account, so abandoned ones are given up quickly. */
const DRAFT_MS = 15 * 60 * 1000;
const MAX_DRAFTS = 16;

/** A round that has been published, so its terms are known. */
type LiveRound = RoundRow & { commitment: string; deadline: number; buyer_key: string; vault: string };

const newId = (): string => randomBytes(12).toString('base64url');

type Dependencies = {
  store: Store;
  monitor: Monitor;
  relay: Relay;
  reader: ChainReader;
  registry: Registry;
  billing: Billing;
  log: Logger;
  now?: () => number;
};

/** The rules of a round. Everything about bids is derived from what arrived on Zcash. */
export class Rounds {
  readonly #store: Store;
  readonly #monitor: Monitor;
  readonly #relay: Relay;
  readonly #reader: ChainReader;
  readonly #registry: Registry;
  readonly #billing: Billing;
  readonly #log: Logger;
  readonly #now: () => number;

  constructor(dependencies: Dependencies) {
    this.#store = dependencies.store;
    this.#monitor = dependencies.monitor;
    this.#relay = dependencies.relay;
    this.#reader = dependencies.reader;
    this.#registry = dependencies.registry;
    this.#billing = dependencies.billing;
    this.#log = dependencies.log;
    this.#now = dependencies.now ?? (() => Math.floor(Date.now() / 1000));
  }

  /**
   * Watches every published round: all of them after a restart, and later the ones that could not
   * be added because the network failed at that moment.
   */
  async resume(): Promise<void> {
    for (const round of this.#store.sealedRounds()) {
      if (this.#monitor.isWatching(roundAccount(round.id))) continue;
      const { viewingKey, fromHeight } = this.#auditKey(round);
      try {
        await this.#monitor.watch({ key: roundAccount(round.id), viewingKey, fromHeight });
      } catch (error) {
        this.#log.warn('A round cannot be watched yet, it will be tried again', error);
      }
    }
  }

  /** Called after each read of the chain. */
  async onRead(): Promise<void> {
    await this.resume();
    const { clock } = this.#monitor;
    if (!clock) return;
    for (const round of this.#published(this.#store.sealedRounds())) {
      if (this.#phase(round) !== 'closed') continue;
      if (round.closed_height === null) this.#store.markClosed(round.id, clock.height);
      this.#dropUnneededProposals(round);
    }
  }

  // Buyer ------------------------------------------------------------------------------------

  async createDraft(workspaceId: string): Promise<{ id: string; recordAddress: string }> {
    const { clock } = this.#monitor;
    if (!clock) {
      throw new Problem(503, 'chain-unavailable', 'Zcash testnet cannot be read right now. Try again in a minute.');
    }
    this.#store.ensureWorkspace(workspaceId);
    this.#store.deleteDrafts(Date.now() - DRAFT_MS, MAX_DRAFTS - 1);
    const used = this.#store.usedAccounts();
    const account = this.#registry.rounds.find(({ index }) => !used.has(index));
    if (!account) {
      throw new Problem(503, 'no-accounts', 'This server has no unused round accounts left.');
    }
    const id = newId();
    // Reserve the account before the first await, so two requests cannot get the same one.
    this.#store.createRound({
      id,
      workspaceId,
      accountIndex: account.index,
      recordAddress: '',
      // A short reorganisation must not move the first record before the start of the scan.
      fromHeight: Math.max(1, clock.height - 10),
    });
    const recordAddress = await this.#reader.addressOf(account.ufvk);
    this.#store.setRecordAddress(id, recordAddress);
    return { id, recordAddress };
  }

  putPackage(workspaceId: string, roundId: string, ciphertext: Uint8Array): void {
    const round = this.#own(workspaceId, roundId);
    if (round.commitment) {
      throw new Problem(409, 'already-sealed', 'The requirements of this round are already sealed.');
    }
    this.#store.setPackage(roundId, ciphertext);
  }

  async publish(
    workspaceId: string,
    roundId: string,
    input: { memo: string; vault: string; method: 'relay' | 'wallet'; orderId: string | null },
  ): Promise<RoundDetail> {
    const round = this.#own(workspaceId, roundId);
    if (round.commitment) {
      // The same request again, for example after a lost response.
      if (this.#store.seal(input.memo)?.round_id === roundId) return this.detail(workspaceId, roundId);
      throw new Problem(409, 'already-sealed', 'The requirements of this round are already sealed.');
    }
    if (!this.#store.package(roundId)) {
      throw new Problem(409, 'no-package', 'Upload the encrypted requirements first.');
    }
    const parsed = parseMemo(input.memo);
    if (!parsed.ok || parsed.record.kind !== 'round') {
      throw new Problem(422, 'invalid-record', 'This is not a valid signed round record.');
    }
    const { record } = parsed;
    const lead = record.deadline - this.#now();
    if (lead < MIN_LEAD_SECONDS) {
      throw new Problem(422, 'deadline-too-soon', 'The deadline must be at least 2 minutes away.');
    }
    if (lead > MAX_LEAD_SECONDS) {
      throw new Problem(422, 'deadline-too-far', 'The deadline can be at most 400 days away.');
    }
    if (this.#store.roundByCommitment(record.commitment)) {
      throw new Problem(409, 'duplicate', 'A round with this seal already exists.');
    }
    this.#requireRelay(input.method);

    this.#store.transaction(() => {
      const orderId = this.#billing.takeRound(workspaceId, input.orderId);
      this.#store.publishRound(roundId, {
        commitment: record.commitment,
        deadline: record.deadline,
        buyerKey: record.key,
        vault: input.vault,
        orderId,
      });
      this.#store.createSeal({
        memo: input.memo,
        commitment: record.commitment,
        roundId,
        invitationId: null,
        method: input.method,
      });
    });
    // From here on the round exists, so a network problem must not look like a failed request.
    await this.resume();
    void this.#relay.work();
    return this.detail(workspaceId, roundId);
  }

  list(workspaceId: string): RoundSummary[] {
    return this.#published(this.#store.roundsOf(workspaceId)).map((round) => {
      const invitations = this.#store.invitationsOf(round.id);
      return {
        ...this.#summary(round),
        invitations: invitations.filter((invitation) => invitation.revoked_at === null).length,
        sealedSuppliers: this.#countSealed(this.#inbox(round), invitations),
      };
    });
  }

  detail(workspaceId: string, roundId: string): RoundDetail {
    const round = this.#ownPublished(workspaceId, roundId);
    const inbox = this.#inbox(round);
    const invitations = this.#store.invitationsOf(round.id);
    const proposals = this.#store.proposalsOfRound(round.id);
    const closed = this.#phase(round) === 'closed';
    return {
      ...this.#summary(round),
      recordAddress: round.record_address,
      invitationLimit: this.#invitationLimit(round),
      sealedSuppliers: this.#countSealed(inbox, invitations),
      invitations: invitations.map((invitation): InvitationView => {
        const effective = this.#effective(inbox, invitation);
        const own = proposals.filter((proposal) => proposal.invitation_id === invitation.id);
        return {
          id: invitation.id,
          vault: invitation.vault,
          supplierKey: invitation.supplier_key,
          acceptedAt: invitation.accepted_at,
          revokedAt: invitation.revoked_at,
          seals: this.#store
            .sealsOfInvitation(invitation.id)
            .map((seal) => ({ progress: this.#sealView(round, seal).progress })),
          proposals: own
            .filter((proposal) => this.#store.sealByCommitment(proposal.commitment) !== null)
            .map((proposal) => ({
              commitment: proposal.commitment,
              size: proposal.size,
              receivedAt: proposal.created_at,
              released: closed && proposal.commitment === effective,
            })),
        };
      }),
      evidence: this.#evidence(round),
      settled: this.#settled(round, inbox),
      closedHeight: round.closed_height,
    };
  }

  package(workspaceId: string, roundId: string): Uint8Array {
    this.#own(workspaceId, roundId);
    return this.#store.package(roundId) ?? raise(notFound('The round package'));
  }

  updateVault(workspaceId: string, roundId: string, vault: string): void {
    this.#ownPublished(workspaceId, roundId);
    this.#store.setVault(roundId, vault);
  }

  auditKey(workspaceId: string, roundId: string): AuditKey {
    return this.#auditKey(this.#ownPublished(workspaceId, roundId));
  }

  invite(
    workspaceId: string,
    roundId: string,
    input: { accessHash: string; wrappedKey: string; vault: string },
  ): { id: string } {
    const round = this.#ownPublished(workspaceId, roundId);
    if (this.#phase(round) !== 'open') {
      throw new Problem(409, 'round-closed', 'The deadline of this round has passed.');
    }
    const limit = this.#invitationLimit(round);
    const active = this.#store.invitationsOf(roundId).filter((invitation) => invitation.revoked_at === null);
    if (active.length >= limit) {
      throw new Problem(409, 'invitation-limit', `This round can have ${limit} suppliers.`);
    }
    if (this.#store.hasInvitation(input.accessHash)) {
      throw new Problem(409, 'duplicate', 'This invitation already exists.');
    }
    const id = newId();
    this.#store.createInvitation({ id, roundId, ...input });
    return { id };
  }

  /** An invitation can be taken back until the supplier has sealed a bid. */
  revoke(workspaceId: string, roundId: string, invitationId: string): void {
    this.#ownPublished(workspaceId, roundId);
    const invitation = this.#store.invitation(invitationId);
    if (!invitation || invitation.round_id !== roundId) throw notFound('The invitation');
    if (this.#store.sealsOfInvitation(invitationId).length > 0) {
      throw new Problem(409, 'already-sealed', 'This supplier has already sealed a bid. It stays on record.');
    }
    this.#store.revokeInvitation(invitationId);
  }

  /** Hands the encrypted proposal to the buyer, but only for the bid that counts in a closed round. */
  proposal(workspaceId: string, roundId: string, commitment: string): Uint8Array {
    const round = this.#ownPublished(workspaceId, roundId);
    const proposal = this.#store.proposal(commitment);
    const invitation = proposal && this.#store.invitation(proposal.invitation_id);
    if (!proposal || !invitation || invitation.round_id !== roundId) throw notFound('The proposal');
    if (this.#phase(round) !== 'closed') {
      throw new Problem(403, 'round-open', 'Proposals are released when the round has closed.');
    }
    if (this.#effective(this.#inbox(round), invitation) !== commitment) {
      throw new Problem(403, 'not-effective', 'Only the latest proposal sealed before the deadline is released.');
    }
    return proposal.ciphertext;
  }

  // Supplier ---------------------------------------------------------------------------------

  invitation(invitation: InvitationRow): InvitationDetail {
    const round = this.#roundOf(invitation);
    const phase = this.#phase(round);
    return {
      id: invitation.id,
      phase,
      settled: this.#settled(round, this.#inbox(round)),
      deadline: round.deadline,
      commitment: round.commitment,
      recordAddress: round.record_address,
      buyerKey: round.buyer_key,
      wrappedKey: invitation.wrapped_key,
      supplierKey: invitation.supplier_key,
      roundSeal: this.#sealView(round, this.#roundSeal(round)),
      seals: this.#store.sealsOfInvitation(invitation.id).map((seal) => this.#sealView(round, seal)),
      proposals: this.#store
        .proposalsOfRound(round.id)
        .filter((proposal) => proposal.invitation_id === invitation.id)
        .map((proposal) => ({ commitment: proposal.commitment, receivedAt: proposal.created_at })),
      evidence: this.#evidence(round, invitation.supplier_key ?? ''),
      auditKey: phase === 'closed' ? this.#auditKey(round) : null,
    };
  }

  invitationPackage(invitation: InvitationRow): Uint8Array {
    return this.#store.package(invitation.round_id) ?? raise(notFound('The round package'));
  }

  accept(invitation: InvitationRow, supplierKey: string): void {
    const round = this.#roundOf(invitation);
    if (invitation.supplier_key === supplierKey) return;
    if (this.#phase(round) !== 'open') {
      throw new Problem(409, 'round-closed', 'The deadline of this round has passed.');
    }
    if (supplierKey === round.buyer_key) {
      throw new Problem(422, 'same-key', 'The buyer cannot accept an invitation to the same round.');
    }
    if (!this.#store.acceptInvitation(invitation.id, supplierKey)) {
      throw new Problem(409, 'already-accepted', 'This invitation was already accepted in another browser.');
    }
  }

  /**
   * Stores an encrypted proposal. While the round is open the supplier leaves it here before
   * sealing. After closing, a supplier who kept the file can open the bid that counts.
   */
  putProposal(invitation: InvitationRow, commitment: string, ciphertext: Uint8Array): void {
    const round = this.#roundOf(invitation);
    const phase = this.#phase(round);
    const seal = this.#store.sealByCommitment(commitment);
    if (seal && seal.invitation_id !== invitation.id) throw notFound('The bid');
    if (phase === 'open') {
      if (seal) throw new Problem(409, 'already-sealed', 'This bid is already sealed.');
      for (const staged of this.#store.proposalsOfRound(round.id)) {
        const abandoned = staged.invitation_id === invitation.id && !this.#store.sealByCommitment(staged.commitment);
        if (abandoned) this.#store.deleteProposal(staged.commitment);
      }
    } else if (phase === 'closing') {
      throw new Problem(409, 'round-closing', 'The round is closing. Open your bid in a few minutes.');
    } else if (this.#effective(this.#inbox(round), invitation) !== commitment) {
      throw new Problem(409, 'not-effective', 'Only your latest bid sealed before the deadline can be opened.');
    }
    this.#store.putProposal({ commitment, invitationId: invitation.id, ciphertext });
  }

  sealBid(
    invitation: InvitationRow,
    input: { memo: string; method: 'relay' | 'wallet'; automatic: boolean },
  ): SealView {
    const round = this.#roundOf(invitation);
    const existing = this.#store.seal(input.memo);
    if (existing?.invitation_id === invitation.id) return this.#sealView(round, existing);
    if (this.#phase(round) !== 'open') {
      throw new Problem(409, 'round-closed', 'The deadline of this round has passed.');
    }
    const parsed = parseMemo(input.memo);
    if (!parsed.ok || parsed.record.kind !== 'bid') {
      throw new Problem(422, 'invalid-record', 'This is not a valid signed bid record.');
    }
    const { record } = parsed;
    if (record.round !== round.commitment) {
      throw new Problem(422, 'another-round', 'This bid was made for another round.');
    }
    if (record.key !== invitation.supplier_key) {
      throw new Problem(403, 'wrong-key', 'This bid is not signed with the key that accepted the invitation.');
    }
    if (existing || this.#store.sealByCommitment(record.commitment)) {
      throw new Problem(409, 'duplicate', 'This bid was already sealed.');
    }
    if (this.#store.sealsOfInvitation(invitation.id).length >= MAX_SEALS_PER_INVITATION) {
      throw new Problem(409, 'seal-limit', `One supplier can seal ${MAX_SEALS_PER_INVITATION} versions in a round.`);
    }
    if (input.automatic && this.#store.proposal(record.commitment)?.invitation_id !== invitation.id) {
      throw new Problem(409, 'no-proposal', 'Upload the encrypted proposal before sealing.');
    }
    this.#requireRelay(input.method);
    this.#store.createSeal({
      memo: input.memo,
      commitment: record.commitment,
      roundId: round.id,
      invitationId: invitation.id,
      method: input.method,
    });
    void this.#relay.work();
    return this.#sealView(round, this.#store.seal(input.memo)!);
  }

  // Anyone with a receipt --------------------------------------------------------------------

  /**
   * Evidence for one record. A memo contains two random-looking 256-bit values, so only someone
   * who holds the receipt, or the round's viewing key, can ask for it.
   */
  evidenceFor(memo: string): EvidenceResponse {
    const parsed = parseMemo(memo);
    if (!parsed.ok) throw new Problem(422, 'invalid-record', 'This is not a valid record.');
    const { record } = parsed;
    const round = this.#store.roundByCommitment(record.kind === 'round' ? record.commitment : record.round);
    if (!round || !isPublished(round) || !this.#monitor.isWatching(roundAccount(round.id))) {
      throw new Problem(404, 'unknown-round', 'This server does not follow that round.');
    }
    const invited =
      record.kind === 'round'
        ? record.key === round.buyer_key
        : this.#store
            .invitationsOf(round.id)
            .some((invitation) => invitation.supplier_key === record.key && invitation.revoked_at === null);
    const payment = this.#payments(round).find((candidate) => candidate.memo === memo);
    return {
      evidence: this.#evidence(round, record.kind === 'bid' ? record.key : ''),
      signer: invited ? 'invited' : 'not-invited',
      delivery: proofOf(payment),
      phase: this.#phase(round),
      settled: this.#settled(round, this.#inbox(round)),
    };
  }

  // Helpers ----------------------------------------------------------------------------------

  #auditKey(round: RoundRow): AuditKey {
    const account = this.#registry.rounds.find(({ index }) => index === round.account_index);
    if (!account) throw new Error('The registry has no key for a stored round');
    return { viewingKey: account.ufvk, fromHeight: round.from_height };
  }

  #own(workspaceId: string, roundId: string): RoundRow {
    const round = this.#store.round(roundId);
    if (!round || round.workspace_id !== workspaceId) throw notFound('The round');
    return round;
  }

  #ownPublished(workspaceId: string, roundId: string): LiveRound {
    const round = this.#own(workspaceId, roundId);
    if (!isPublished(round)) throw notFound('The round');
    return round;
  }

  #roundOf(invitation: InvitationRow): LiveRound {
    const round = this.#store.round(invitation.round_id);
    if (!round || !isPublished(round)) throw notFound('The round');
    return round;
  }

  #published(rounds: RoundRow[]): LiveRound[] {
    return rounds.filter(isPublished);
  }

  #phase(round: LiveRound): Phase {
    const { clock } = this.#monitor;
    if (round.closed_height !== null || (clock && clock.medianTime >= round.deadline)) return 'closed';
    return this.#now() >= round.deadline ? 'closing' : 'open';
  }

  #invitationLimit(round: RoundRow): number {
    return round.order_id || !this.#billing.enabled ? PAID_INVITATIONS : FREE_INVITATIONS;
  }

  #requireRelay(method: 'relay' | 'wallet'): void {
    if (method === 'relay' && !this.#relay.available) {
      throw new Problem(
        503,
        'relay-unavailable',
        'Sponsored records are not available right now. You can pay from your own wallet instead.',
      );
    }
  }

  #payments(round: RoundRow): PaymentRow[] {
    return this.#store.payments(roundAccount(round.id));
  }

  /** All records of the round, or only those that concern one supplier key. */
  #evidence(round: LiveRound, onlyKey?: string): Evidence {
    const { clock, lastRead } = this.#monitor;
    const onChain = this.#payments(round).filter((payment) => payment.memo !== null);
    const known = new Set(onChain.map((payment) => payment.memo));
    const unmined = this.#store
      .sealsOfRound(round.id)
      .filter((seal) => seal.state === 'sent' && seal.txid && !known.has(seal.memo));
    const memos: ChainMemo[] = [
      ...onChain.map((payment) => ({
        txid: payment.txid,
        outputIndex: payment.output_index,
        height: payment.height,
        transactionIndex: payment.transaction_index,
        blockTime: payment.block_time,
        memo: payment.memo!,
      })),
      ...unmined.map((seal) => ({
        txid: seal.txid!,
        outputIndex: 0,
        height: null,
        transactionIndex: null,
        blockTime: null,
        memo: seal.memo,
      })),
    ];
    return {
      network: 'testnet',
      source: 'live',
      scope: 'inbox',
      observedAt: (lastRead ?? new Date(0)).toISOString(),
      tipHeight: clock?.height ?? 0,
      memos: onlyKey === undefined ? memos : memos.filter(({ memo }) => concerns(memo, onlyKey)),
    };
  }

  #inbox(round: LiveRound): Inbox {
    const { commitment, deadline, buyer_key: buyerKey } = round;
    return readInbox(this.#evidence(round), { commitment, deadline, buyerKey });
  }

  /** Commitment of the bid that counts for an invitation, or `null`. */
  #effective(inbox: Inbox, invitation: InvitationRow): string | null {
    const bids = invitation.supplier_key ? (inbox.bids.get(invitation.supplier_key) ?? []) : [];
    return bids.find((bid) => bid.standing === 'effective')?.record.commitment ?? null;
  }

  #countSealed(inbox: Inbox, invitations: InvitationRow[]): number {
    return invitations.filter((invitation) => this.#effective(inbox, invitation) !== null).length;
  }

  #settled(round: LiveRound, inbox: Inbox): boolean {
    const tip = this.#monitor.clock?.height ?? 0;
    const onTime = [...inbox.bids.values()].flat().filter((bid) => bid.standing !== 'late');
    return (
      this.#phase(round) === 'closed' &&
      onTime.every((bid) => confirmations(bid.height, tip) >= SETTLED_CONFIRMATIONS)
    );
  }

  /** Replaced and late versions are never shown to the buyer, so their ciphertext is deleted. */
  #dropUnneededProposals(round: LiveRound): void {
    const proposals = this.#store.proposalsOfRound(round.id);
    if (proposals.length === 0) return;
    const inbox = this.#inbox(round);
    if (!this.#settled(round, inbox)) return;
    for (const proposal of proposals) {
      const invitation = this.#store.invitation(proposal.invitation_id);
      if (invitation && this.#effective(inbox, invitation) !== proposal.commitment) {
        this.#store.deleteProposal(proposal.commitment);
      }
    }
  }

  #roundSeal(round: LiveRound): SealRow {
    return this.#store.sealByCommitment(round.commitment) ?? raise(notFound('The round record'));
  }

  #summary(round: LiveRound): Omit<RoundSummary, 'invitations' | 'sealedSuppliers'> {
    return {
      id: round.id,
      vault: round.vault,
      commitment: round.commitment,
      deadline: round.deadline,
      phase: this.#phase(round),
      seal: this.#sealView(round, this.#roundSeal(round)),
      createdAt: round.created_at,
    };
  }

  #sealView(round: LiveRound, seal: SealRow): SealView {
    const payment = this.#payments(round).find((candidate) => candidate.memo === seal.memo);
    const tip = this.#monitor.clock?.height ?? 0;
    return {
      memo: seal.memo,
      commitment: seal.commitment,
      progress: payment?.height ? 'recorded' : seal.state,
      problem: payment ? null : seal.problem,
      payment:
        !payment && (seal.method === 'wallet' || seal.problem !== null)
          ? {
              uri: paymentUri({ address: round.record_address, amount: RECORD_ZATOSHIS, memo: seal.memo }),
              address: round.record_address,
              zatoshis: Number(RECORD_ZATOSHIS),
            }
          : null,
      txid: payment?.txid ?? seal.txid,
      height: payment?.height ?? null,
      blockTime: payment?.block_time ?? null,
      confirmations: confirmations(payment?.height ?? null, tip),
      delivery: proofOf(payment),
    };
  }
}

const isPublished = (round: RoundRow): round is LiveRound =>
  round.commitment !== null && round.deadline !== null && round.buyer_key !== null && round.vault !== null;

/** Round records are visible to every invited supplier, bid records to their signer only. */
function concerns(memo: string, key: string): boolean {
  const parsed = parseMemo(memo);
  return parsed.ok && (parsed.record.kind === 'round' || parsed.record.key === key);
}

function proofOf(payment: PaymentRow | undefined): DeliveryProof | null {
  return payment?.disclosure ? deliveryProofSchema.parse(JSON.parse(payment.disclosure)) : null;
}

function raise(error: Error): never {
  throw error;
}
