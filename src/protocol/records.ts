import { parseMemo } from './memo.ts';
import type { BidRecord, RoundRecord } from './memo.ts';

/** One received memo, exactly as a viewing key reads it from the chain. */
export type ChainMemo = {
  txid: string;
  outputIndex: number;
  /** `null` while the transaction waits to be mined. */
  height: number | null;
  transactionIndex: number | null;
  /** Time in the block header, Unix seconds. */
  blockTime: number | null;
  memo: string;
};

/** What was read from Zcash, when, and up to which block. */
export type Evidence = {
  network: 'testnet';
  /** `live`: read from the network by this check. `snapshot`: saved earlier, labelled as such. */
  source: 'live' | 'snapshot';
  /**
   * `inbox`: everything that arrived at the round's address, read with a viewing key.
   * `record`: one record, opened with a delivery proof. Other versions stay unknown.
   */
  scope: 'inbox' | 'record';
  observedAt: string;
  tipHeight: number;
  memos: ChainMemo[];
};

/**
 * Confirmations after which a record is treated as settled. Zcash has no absolute finality, so
 * the report always shows the actual number next to the verdict.
 */
export const SETTLED_CONFIRMATIONS = 10;

export type Located<R> = ChainMemo & { record: R };
export type BidStanding = 'effective' | 'superseded' | 'late' | 'unconfirmed';
export type RankedBid = Located<BidRecord> & { standing: BidStanding };

export type Inbox = {
  /** The record that seals this round, or `null` if the chain has none. */
  roundRecord: Located<RoundRecord> | null;
  /**
   * Signed records of other round versions at the same address. An address belongs to one
   * round, so these show that the buyer sealed more than one version of the requirements.
   */
  conflictingRounds: Located<RoundRecord>[];
  /** Bid records of this round, per supplier key, in chain order. */
  bids: Map<string, RankedBid[]>;
  /** Memos that are not valid records of this round. They never count. */
  ignored: number;
};

export function confirmations(height: number | null, tipHeight: number): number {
  return height === null ? 0 : Math.max(0, tipHeight - height + 1);
}

/** Chain order: block, position in the block, position in the transaction. Unmined last. */
function byChainOrder(a: ChainMemo, b: ChainMemo): number {
  if (a.height === null || b.height === null) {
    return a.height === b.height ? 0 : a.height === null ? 1 : -1;
  }
  return (
    a.height - b.height ||
    (a.transactionIndex ?? 0) - (b.transactionIndex ?? 0) ||
    a.outputIndex - b.outputIndex
  );
}

/**
 * Reads every memo in a round's inbox and applies the rules of the round:
 *
 * - only signed records that name this round count;
 * - a memo that appears twice counts once, at its first position, so replaying an old record
 *   cannot bring a replaced bid back;
 * - a bid is on time when its block time is not later than the deadline;
 * - the latest on-time bid of a supplier is effective, earlier ones are superseded.
 */
export function readInbox(
  evidence: Pick<Evidence, 'memos'>,
  round: { commitment: string; deadline: number },
): Inbox {
  let roundRecord: Located<RoundRecord> | null = null;
  const conflictingRounds: Located<RoundRecord>[] = [];
  const bids = new Map<string, RankedBid[]>();
  const seen = new Set<string>();
  let ignored = 0;

  for (const memo of [...evidence.memos].sort(byChainOrder)) {
    const parsed = parseMemo(memo.memo);
    if (!parsed.ok) {
      ignored += 1;
      continue;
    }
    if (seen.has(memo.memo)) continue;
    seen.add(memo.memo);
    const { record } = parsed;
    if (record.kind === 'round') {
      if (record.commitment === round.commitment) roundRecord ??= { ...memo, record };
      else conflictingRounds.push({ ...memo, record });
    } else if (record.round === round.commitment) {
      const list = bids.get(record.key) ?? [];
      list.push({ ...memo, record, standing: standingOf(memo, round.deadline) });
      bids.set(record.key, list);
    } else {
      ignored += 1;
    }
  }

  for (const list of bids.values()) {
    const onTime = list.filter((bid) => bid.standing === 'effective');
    for (const bid of onTime.slice(0, -1)) bid.standing = 'superseded';
  }
  return { roundRecord, conflictingRounds, bids, ignored };
}

function standingOf(memo: ChainMemo, deadline: number): BidStanding {
  if (memo.blockTime === null) return 'unconfirmed';
  return memo.blockTime <= deadline ? 'effective' : 'late';
}
