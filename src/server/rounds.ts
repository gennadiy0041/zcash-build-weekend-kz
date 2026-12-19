import { randomBytes } from 'node:crypto';
import { parseMemo, versionOf } from '../protocol/memo.ts';
import { deliveryProofSchema } from '../protocol/receipt.ts';
import type { DeliveryProof } from '../protocol/receipt.ts';
import { confirmations, readInbox, SETTLED_CONFIRMATIONS } from '../protocol/records.ts';
import type { ChainMemo, Evidence, Inbox } from '../protocol/records.ts';
import { paymentUri } from '../protocol/zip321.ts';
import type {
  EvidenceResponse,
  InvitationDetail,
  InvitationView,
  Phase,
  RoundDetail,
  RoundDraft,
  RoundSummary,
  SealView,
} from '../shared/api.ts';
import type { Billing } from './billing.ts';
import { CLOSING_DEPTH } from './chain/clock.ts';
import type { ChainReader } from './chain/reader.ts';
import type { AccountLedger, Registry } from './keystore.ts';
import { roundAccount } from './monitor.ts';
import type { Monitor } from './monitor.ts';
import { notFound, Problem } from './problem.ts';
import { RECORD_ZATOSHIS, REPLACED } from './relay.ts';
import type { Relay } from './relay.ts';
import type { InvitationRow, PaymentRow, RoundRow, SealRow, Store } from './store.ts';

export const FREE_INVITATIONS = 3;
export const PAID_INVITATIONS = 10;

const MAX_SEALS_PER_INVITATION = 10;
const MIN_LEAD_SECONDS = 2 * 60;
const MAX_LEAD_SECONDS = 400 * 24 * 60 * 60;
/** After this time in the queue a party is offered to pay for the record itself. */
const SLOW_RELAY_MS = 90_000;
const SLOW_RELAY = 'Our relay has not sent this record yet. It keeps trying until the deadline.';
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
  ledger: AccountLedger;
  billing: Billing;
  now?: () => number;
};

/** The rules of a round. Everything about bids is derived from what arrived on Zcash. */
export class Rounds {
  readonly #store: Store;
  readonly #monitor: Monitor;
  readonly #relay: Relay;
  readonly #reader: ChainReader;
  readonly #registry: Registry;
  readonly #ledger: AccountLedger;
  readonly #billing: Billing;
  readonly #now: () => number;

  constructor(dependencies: Dependencies) {
    this.#store = dependencies.store;
    this.#monitor = dependencies.monitor;
    this.#relay = dependencies.relay;
    this.#reader = dependencies.reader;
    this.#registry = dependencies.registry;
    this.#ledger = dependencies.ledger;
    this.#billing = dependencies.billing;
    this.#now = dependencies.now ?? (() => Math.floor(Date.now() / 1000));
  }

  /** Follows all published rounds again after a restart. */
  resume(): void {
    for (const round of this.#store.sealedRounds()) this.#follow(round);
  }

  #follow(round: RoundRow): void {
    this.#monitor.follow({
      key: roundAccount(round.id),
      viewingKey: this.#auditKey(round),
      fromHeight: round.from_height,
      // A delivery proof shows the record address only, so records at other addresses cannot count.
      onlyAddress: round.record_address,
    });
  }

  /** Called after each read of the chain. */
  onRead(): void {
    const { clock } = this.#monitor;
    if (!clock) return;
    for (const round of this.#published(this.#store.sealedRounds())) {
      if (round.sealed_height === null) {
        // With a foreign round at its address this one can never be verified, so nobody is let in.
        const { roundRecord, foreignRound } = this.#inbox(round);
        if (roundRecord?.height && !foreignRound) this.#store.markSealed(round.id, roundRecord.height);
      }
      if (this.#phase(round) !== 'closed') continue;
      if (round.closed_height === null) this.#store.markClosed(round.id, clock.height - CLOSING_DEPTH);
      // Without its record on Zcash the round did not take place, so nobody pays for it.
      const took = round.sealed_height !== null || this.#inbox(round).roundRecord !== null;
      if (!took && round.order_id !== null && this.#isRead(round)) this.#store.refundRound(round.id);
      this.#deleteReplacedProposals(round);
    }
  }

  // Buyer ------------------------------------------------------------------------------------

  async createDraft(workspaceId: string): Promise<RoundDraft> {
    const { clock } = this.#monitor;
    if (!clock) {
      throw new Problem(503, 'chain-unavailable', 'Zcash testnet cannot be read right now. Try again in a minute.');
    }
    this.#store.ensureWorkspace(workspaceId);
    this.#store.deleteDrafts(Date.now() - DRAFT_MS, MAX_DRAFTS - 1);
    const used = this.#store.usedAccounts();
    const account = this.#registry.rounds.find(({ index }) => !used.has(index) && !this.#ledger.isUsed(index));
    if (!account) {
      throw new Problem(503, 'no-accounts', 'This server has no unused round accounts left.');
    }
    const id = newId();
    // A short reorganisation must not move the first record before the start of the scan.
    const fromHeight = Math.max(1, clock.height - 10);
    // Reserve the account before the first await, so two requests cannot get the same one.
    this.#store.createRound({ id, workspaceId, accountIndex: account.index, recordAddress: '', fromHeight });
    const recordAddress = await this.#reader.addressOf(account.ufvk);
    this.#store.setRecordAddress(id, recordAddress);
    return { id, recordAddress, fromHeight };
  }

  putPackage(workspaceId: string, roundId: string, ciphertext: Uint8Array): void {
    const round = this.#own(workspaceId, roundId);
    if (round.commitment) {
      throw new Problem(409, 'already-sealed', 'The requirements of this round are already sealed.');
    }
    this.#store.setPackage(roundId, ciphertext);
  }

  publish(
    workspaceId: string,
    roundId: string,
    input: { memo: string; vault: string; method: 'relay' | 'wallet'; orderId: string | null },
  ): RoundDetail {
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

    this.#ledger.markUsed(round.account_index);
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
        openingHash: null,
        method: input.method,
      });
    });
    this.#follow(round);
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
    const read = this.#isRead(round);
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
              receivedAt: proposal.created_at,
              released: closed && read && proposal.commitment === effective,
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

  auditKey(workspaceId: string, roundId: string): { viewingKey: string } {
    return { viewingKey: this.#auditKey(this.#ownPublished(workspaceId, roundId)) };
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
    for (const proposal of this.#store.proposalsOfRound(roundId)) {
      if (proposal.invitation_id === invitationId) this.#store.deleteProposal(proposal.commitment);
    }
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
    this.#requireRead(round);
    if (this.#effective(this.#inbox(round), invitation) !== commitment) {
      throw new Problem(403, 'not-effective', 'Only the latest proposal sealed before the deadline is released.');
    }
    return proposal.ciphertext;
  }

  // Supplier ---------------------------------------------------------------------------------

  /**
   * The page of an invitation. The buyer wrote the link and could open it too, so everything about
   * the bids is shown only to the browser that accepted the invitation.
   */
  invitation(invitation: InvitationRow, owner: string): InvitationDetail {
    const round = this.#sealedRoundOf(invitation);
    const phase = this.#phase(round);
    const own = isOwner(invitation, owner);
    const seals = own ? this.#store.sealsOfInvitation(invitation.id) : [];
    const proposals = own ? this.#store.proposalsOfRound(round.id) : [];
    return {
      id: invitation.id,
      phase,
      read: this.#isRead(round),
      settled: this.#settled(round, this.#inbox(round)),
      deadline: round.deadline,
      commitment: round.commitment,
      recordAddress: round.record_address,
      fromHeight: round.from_height,
      buyerKey: round.buyer_key,
      wrappedKey: invitation.wrapped_key,
      supplierKey: invitation.supplier_key,
      roundSeal: this.#sealView(round, this.#roundSeal(round)),
      seals: seals.map((seal) => this.#sealView(round, seal)),
      proposals: proposals
        .filter((proposal) => proposal.invitation_id === invitation.id)
        .map((proposal) => ({ commitment: proposal.commitment, receivedAt: proposal.created_at })),
      evidence: this.#evidence(round, own ? (invitation.supplier_key ?? '') : ''),
      auditKey: own && phase === 'closed' ? this.#auditKey(round) : null,
    };
  }

  invitationPackage(invitation: InvitationRow): Uint8Array {
    this.#sealedRoundOf(invitation);
    return this.#store.package(invitation.round_id) ?? raise(notFound('The round package'));
  }

  accept(invitation: InvitationRow, owner: string, supplierKey: string): void {
    const round = this.#sealedRoundOf(invitation);
    if (invitation.supplier_key === supplierKey && isOwner(invitation, owner)) return;
    if (this.#phase(round) !== 'open') {
      throw new Problem(409, 'round-closed', 'The deadline of this round has passed.');
    }
    if (supplierKey === round.buyer_key) {
      throw new Problem(422, 'same-key', 'The buyer cannot accept an invitation to the same round.');
    }
    if (invitation.supplier_key !== null || !this.#store.acceptInvitation(invitation.id, supplierKey, owner)) {
      throw new Problem(409, 'already-accepted', 'This invitation was already accepted in another browser.');
    }
  }

  /**
   * Stores an encrypted proposal. While the round is open the supplier leaves it here before
   * sealing. After closing, a supplier who kept the file can open the bid that counts, also in
   * another browser with the receipt. The first delivery stays: what the buyer can already read
   * must not be replaced by something else.
   */
  putProposal(invitation: InvitationRow, owner: string, commitment: string, ciphertext: Uint8Array): void {
    const round = this.#sealedRoundOf(invitation);
    const phase = this.#phase(round);
    const seal = this.#store.sealByCommitment(commitment);
    const hasReceipt = phase === 'closed' && seal !== null && seal.opening_hash === owner;
    if (!hasReceipt) requireOwner(invitation, owner);
    if (seal && seal.invitation_id !== invitation.id) throw notFound('The bid');
    if (phase === 'open') {
      if (seal) throw new Problem(409, 'already-sealed', 'This bid is already sealed.');
      for (const staged of this.#store.proposalsOfRound(round.id)) {
        const abandoned = staged.invitation_id === invitation.id && !this.#store.sealByCommitment(staged.commitment);
        if (abandoned) this.#store.deleteProposal(staged.commitment);
      }
    } else if (phase === 'closing') {
      throw new Problem(409, 'round-closing', 'The round is closing. Open your bid in a few minutes.');
    } else {
      this.#requireRead(round);
      if (this.#effective(this.#inbox(round), invitation) !== commitment) {
        throw new Problem(409, 'not-effective', 'Only your latest bid sealed before the deadline can be opened.');
      }
      if (this.#store.proposal(commitment)) return;
    }
    this.#store.putProposal({ commitment, invitationId: invitation.id, ciphertext });
  }

  sealBid(
    invitation: InvitationRow,
    owner: string,
    input: { memo: string; openingHash: string; method: 'relay' | 'wallet'; automatic: boolean },
  ): SealView {
    const round = this.#sealedRoundOf(invitation);
    requireOwner(invitation, owner);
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
    const earlier = this.#store.sealsOfInvitation(invitation.id);
    if (earlier.some((seal) => versionOf(seal.memo) >= record.version)) {
      throw new Problem(
        409,
        'version-used',
        'You sealed another version in the meantime. Reload the page and seal this one again.',
      );
    }
    if (earlier.length >= MAX_SEALS_PER_INVITATION) {
      throw new Problem(409, 'seal-limit', `One supplier can seal ${MAX_SEALS_PER_INVITATION} versions in a round.`);
    }
    if (input.automatic && this.#store.proposal(record.commitment)?.invitation_id !== invitation.id) {
      throw new Problem(409, 'no-proposal', 'Upload the encrypted proposal before sealing.');
    }
    this.#requireRelay(input.method);
    this.#store.transaction(() => {
      // Only the highest version counts, so there is no use in paying for an older one or storing it.
      // But a version that the supplier wants to pay for may never arrive. The older one then counts.
      for (const { memo, state, commitment } of earlier) {
        if (state !== 'waiting' && !(state === 'queued' && input.method === 'relay')) continue;
        this.#store.updateSeal(memo, { state: 'failed', problem: REPLACED });
        this.#store.deleteProposal(commitment);
      }
      this.#store.createSeal({
        memo: input.memo,
        commitment: record.commitment,
        roundId: round.id,
        invitationId: invitation.id,
        openingHash: input.openingHash,
        method: input.method,
      });
    });
    void this.#relay.work();
    return this.#sealView(round, this.#store.seal(input.memo)!);
  }

  // Anyone with a receipt --------------------------------------------------------------------

  /**
   * Evidence for one record. A memo contains two random-looking 256-bit values, so only someone
   * who holds the receipt, or the round's viewing key, can ask for it. An invented round can name
   * the address of a real one. Then the records at that address show which round was there first.
   */
  evidenceFor(memo: string, recordAddress: string): EvidenceResponse {
    const parsed = parseMemo(memo);
    if (!parsed.ok) throw new Problem(422, 'invalid-record', 'This is not a valid record.');
    const { record } = parsed;
    const round =
      this.#store.roundByCommitment(record.kind === 'round' ? record.commitment : record.round) ??
      this.#store.roundByAddress(recordAddress);
    if (!round || !isPublished(round)) {
      throw new Problem(404, 'unknown-round', 'This server does not follow that round.');
    }
    this.#requireRead(round);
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

  #auditKey(round: RoundRow): string {
    const account = this.#registry.rounds.find(({ index }) => index === round.account_index);
    if (!account) throw new Error('The registry has no key for a stored round');
    return account.ufvk;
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

  /**
   * The round of an invitation. Suppliers learn nothing about it, above all not its address,
   * before the buyer's record is in a block. So nobody can put another round there first.
   */
  #sealedRoundOf(invitation: InvitationRow): LiveRound {
    const round = this.#store.round(invitation.round_id);
    if (!round || !isPublished(round)) throw notFound('The round');
    if (round.sealed_height !== null) return round;
    if (this.#phase(round) !== 'open') {
      throw new Problem(
        409,
        'never-sealed',
        'The buyer’s record did not reach Zcash before the deadline, so this round did not take place.',
      );
    }
    throw new Problem(409, 'not-sealed-yet', 'The buyer’s record is not in a block yet. This usually takes a minute.');
  }

  #published(rounds: RoundRow[]): LiveRound[] {
    return rounds.filter(isPublished);
  }

  #phase(round: LiveRound): Phase {
    const { clock } = this.#monitor;
    if (round.closed_height !== null || (clock && clock.settledTime >= round.deadline)) return 'closed';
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

  /**
   * Whether everything that matters was read from the chain. After a restart, or when the light
   * wallet server is behind, a missing record means nothing.
   */
  #isRead(round: RoundRow): boolean {
    const { clock } = this.#monitor;
    return (
      clock !== null && this.#monitor.hasRead(roundAccount(round.id)) && clock.height >= (round.closed_height ?? 0)
    );
  }

  #requireRead(round: RoundRow): void {
    if (this.#isRead(round)) return;
    throw new Problem(503, 'chain-behind', 'This server is still reading the round from Zcash. Try again in a minute.');
  }

  /**
   * All records of the round, or only those that concern one supplier key. A bid that is in no
   * block yet is shown to its supplier only: a buyer could send a signed record a second time.
   */
  #evidence(round: LiveRound, onlyKey?: string): Evidence {
    const { clock, lastRead } = this.#monitor;
    const onChain = this.#payments(round).filter((payment) => payment.memo !== null);
    const known = new Set(onChain.map((payment) => payment.memo));
    const unmined = this.#store
      .sealsOfRound(round.id)
      .filter((seal) => seal.state === 'sent' && seal.txid && !known.has(seal.memo))
      .filter((seal) => seal.invitation_id === null || onlyKey !== undefined);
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
      this.#isRead(round) &&
      onTime.every((bid) => confirmations(bid.height, tip) >= SETTLED_CONFIRMATIONS)
    );
  }

  /**
   * Replaced and late versions are never shown to the buyer, so their ciphertext is deleted. Only
   * records on the chain can prove that. A missing record alone is no reason to delete.
   */
  #deleteReplacedProposals(round: LiveRound): void {
    const proposals = this.#store.proposalsOfRound(round.id);
    if (proposals.length === 0) return;
    const inbox = this.#inbox(round);
    if (!this.#settled(round, inbox)) return;
    const bids = [...inbox.bids.values()].flat();
    for (const { commitment, invitation_id: id } of proposals) {
      const invitation = this.#store.invitation(id);
      const counts = invitation && this.#effective(inbox, invitation);
      const late = bids.some((bid) => bid.record.commitment === commitment && bid.standing === 'late');
      if (late || (counts && counts !== commitment)) this.#store.deleteProposal(commitment);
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
      read: this.#isRead(round),
      seal: this.#sealView(round, this.#roundSeal(round)),
      createdAt: round.created_at,
    };
  }

  #sealView(round: LiveRound, seal: SealRow): SealView {
    const payment = this.#payments(round).find((candidate) => candidate.memo === seal.memo);
    const tip = this.#monitor.clock?.height ?? 0;
    const slow = seal.state === 'queued' && Date.now() - seal.created_at > SLOW_RELAY_MS;
    const problem = payment ? null : (seal.problem ?? (slow ? SLOW_RELAY : null));
    return {
      memo: seal.memo,
      commitment: seal.commitment,
      progress: payment?.height ? 'recorded' : seal.state,
      problem,
      payment:
        !payment && problem !== REPLACED && (seal.method === 'wallet' || problem !== null)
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

const isOwner = (invitation: InvitationRow, owner: string): boolean =>
  invitation.owner_hash === null || invitation.owner_hash === owner;

function requireOwner(invitation: InvitationRow, owner: string): void {
  if (isOwner(invitation, owner)) return;
  throw new Problem(403, 'not-owner', 'This invitation was accepted in another browser.');
}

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
