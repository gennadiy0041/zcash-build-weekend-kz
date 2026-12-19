import { useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useParams } from 'react-router';
import { ApiError } from '../../client/api.ts';
import type { OpenedRound, Supplier } from '../../client/buyer.ts';
import type { LocalFile } from '../../client/files.ts';
import type { RoundReport } from '../../client/report-pdf.ts';
import { verifyOnline } from '../../client/verifier.ts';
import { fingerprint } from '../../protocol/keys.ts';
import { LIMITS } from '../../protocol/manifest.ts';
import type { BidReceipt } from '../../protocol/receipt.ts';
import { readInbox, termsOf } from '../../protocol/records.ts';
import type { RankedBid } from '../../protocol/records.ts';
import { utcTime } from '../../protocol/verify.ts';
import type { Report } from '../../protocol/verify.ts';
import { Announcement, CopyField, Notice, Source, Spinner } from '../components/basics.tsx';
import { Dialog, Field, FileList } from '../components/forms.tsx';
import {
  marksOf,
  outcomeOfRecords,
  outcomeOfReport,
  recordOf,
  Register,
  rowButtonId,
} from '../components/register.tsx';
import type { Outcome, RegisterRow } from '../components/register.tsx';
import { ReportView } from '../components/report.tsx';
import { Outdated, PhaseTag, SealProgress, StillReading, TimeLeft } from '../components/round-parts.tsx';
import { Seal } from '../components/seal.tsx';
import { useTakeOverFocus } from '../lib/focus.ts';
import { explorerLink, integer, localTime, plural, shorten, zoneOf } from '../lib/format.ts';
import { fileSlug, messageOf, saveFile, useTask, useTitle } from '../lib/hooks.ts';
import { workspace } from '../lib/storage.ts';
import { useSession } from '../session.tsx';

/** One line of the register: an invited supplier with everything the chain says about it. */
type Entry = { supplier: Supplier; bids: RankedBid[]; counts: RankedBid | null };

/** A proposal that was decrypted in this browser. Its result is computed again while blocks arrive. */
type Opened = { receipt: BidReceipt; files: LocalFile[] };
type OpenedBids = { [supplier: string]: Opened };
type Reports = { [supplier: string]: { report: Report | undefined; problem: string | null } };

/** The server looks at a new round for the first time after some seconds. Nothing can be there before. */
const NEW_ROUND_MS = 60_000;

export function RoundPage() {
  const { id = '' } = useParams();
  const { buyer } = useSession();
  const { data: round, error } = useQuery({
    queryKey: ['round', id, buyer?.token],
    queryFn: () => buyer!.round(id),
    enabled: buyer !== null,
    refetchInterval: (query) => (query.state.data?.settled ? 30_000 : 6_000),
  });
  useTitle(round?.terms.title ?? 'Round');

  if (!buyer || (error && 'status' in error && error.status === 404)) return <NotYours />;
  if (error && !round) {
    return (
      <div className="page">
        <Notice tone="fail" title={messageOf(error)} />
      </div>
    );
  }
  if (!round) {
    return (
      <div className="page">
        <p className="loading">
          <Spinner label="" /> Opening the round
        </p>
      </div>
    );
  }
  return <RoundView round={round} problem={error ? messageOf(error) : null} />;
}

function NotYours() {
  return (
    <div className="page">
      <header className="page__head">
        <h1>This round is not in this browser</h1>
        <p>
          Rounds open only with the key of the workspace that created them. Use the browser in which you opened the
          round, or load its key file under Your rounds.
        </p>
      </header>
      <Link className="button" to="/rounds">
        Go to your rounds
      </Link>
    </div>
  );
}

function RoundView({ round, problem }: { round: OpenedRound; problem: string | null }) {
  const inbox = useMemo(() => readInbox(round.evidence, termsOf(round.receipt.opening)), [round]);
  const entries = useMemo(
    () =>
      round.suppliers
        .filter((supplier) => supplier.revokedAt === null)
        .map((supplier): Entry => {
          const bids = supplier.supplierKey ? (inbox.bids.get(supplier.supplierKey) ?? []) : [];
          return { supplier, bids, counts: bids.find((bid) => bid.standing === 'effective') ?? null };
        }),
    [round, inbox],
  );
  const [selected, setSelected] = useState<string | null>(null);
  const [opened, setOpened] = useState<OpenedBids>({});
  const reports = useReports(opened);
  const [inviting, setInviting] = useState(false);
  const sealed = round.seal.progress === 'recorded';
  const current = entries.find((entry) => entry.supplier.id === selected) ?? null;
  const sealedCount = entries.filter((entry) => entry.counts).length;
  const checked = current && reports[current.supplier.id];
  const result = checked?.report;
  const invitationsLeft = round.invitationLimit - entries.length;
  const state = stateOf(round);

  return (
    <>
      <div className="page page--wide">
        <header className="page__head page__head--row">
          <div>
            <p className="crumb">
              <Link to="/rounds">Your rounds</Link>
            </p>
            <h1>{round.terms.title}</h1>
            <p className="tags">
              <PhaseTag phase={round.phase} sealed={sealed} />
              <span className="tag">Zcash testnet</span>
            </p>
          </div>
          {round.phase === 'open' && invitationsLeft > 0 && (
            <button type="button" className="button" onClick={() => setInviting(true)}>
              Invite a supplier
            </button>
          )}
          {round.phase === 'open' && invitationsLeft <= 0 && (
            <p className="fine">
              All {round.invitationLimit} invitations of this round are used. A free round has 3, a paid one 10.
            </p>
          )}
        </header>
        {!sealed && (
          <section className="being-sealed">
            <div>
              <h2>{round.phase === 'open' ? 'Sealing your requirements' : 'Your requirements were not sealed'}</h2>
              <p>
                {round.phase === 'open'
                  ? 'You can invite suppliers now. They see the requirements as soon as the record is in a block.'
                  : 'The record did not reach Zcash before the deadline, so this round did not take place. No supplier has seen the requirements. You can use your free round or your payment for another one.'}
              </p>
            </div>
            <SealProgress seal={round.seal} phase={round.phase} />
          </section>
        )}
        {problem && <Outdated problem={problem} />}
        {!round.read && Date.now() - round.createdAt > NEW_ROUND_MS && <StillReading />}
        {inbox.foreignRound && (
          <Notice tone="fail" title="This round cannot be used">
            Somebody recorded another round at its address first, so no bid in it could be verified. Suppliers are not
            let in. Open a new round.
          </Notice>
        )}
        <KeyReminder />
        {round.phase === 'closing' && (
          <Notice tone="wait" title="The deadline has passed. The chain is closing the round.">
            The next block could still carry an earlier time, and the newest blocks could still be replaced. Usually
            after about seven minutes neither can bring a bid in time any more.
          </Notice>
        )}
      </div>

      <dl className="round-facts">
        <div>
          <dt>Deadline</dt>
          <dd>{localTime(round.deadline)}</dd>
          <dd className="round-facts__note">
            {zoneOf(round.deadline)}. <TimeLeft deadline={round.deadline} phase={round.phase} />
          </dd>
          <dd>
            <Source from={round.seal.height ? 'zcash' : 'device'} />
          </dd>
        </div>
        <div>
          <dt>Sealed on time</dt>
          <dd>{entries.length === 0 ? 'No bids yet' : `${sealedCount} of ${plural(entries.length, 'supplier')}`}</dd>
          <dd className="round-facts__note">
            {plural([...inbox.bids.values()].flat().length, 'bid record')} at the round address
          </dd>
          <dd>
            <Source from="zcash" />
          </dd>
        </div>
        <div>
          <dt>Requirements</dt>
          <dd>{plural(round.terms.documents.length, 'document')}</dd>
          <dd className="round-facts__note">
            {round.seal.height ? `Sealed in block ${integer(round.seal.height)}` : 'Not in a block yet'}
          </dd>
          <dd>
            <Source from={round.seal.height ? 'zcash' : 'server'} />
          </dd>
        </div>
        <div>
          <dt>Result</dt>
          <dd>{state.title}</dd>
          <dd className="round-facts__note">{state.note}</dd>
          <dd>
            <Source from={round.phase === 'closed' ? 'zcash' : 'server'} />
          </dd>
        </div>
      </dl>

      <div className={`desk ${current ? 'desk--open' : ''}`}>
        <Register
          people={{ from: 'server', text: 'You and Qalyp server', short: 'You and Qalyp' }}
          rows={rowsOf(round, entries, reports)}
          deadline={round.deadline}
          since={Math.floor(round.createdAt / 1000)}
          selected={selected}
          onSelect={(supplier) => setSelected(supplier === selected ? null : supplier)}
        >
          {entries.length === 0 && (
            <div className="register__empty">
              <p>No suppliers yet. Each one gets a private link, so they do not see each other.</p>
              {round.phase === 'open' && (
                <button type="button" className="button" onClick={() => setInviting(true)}>
                  Invite the first supplier
                </button>
              )}
            </div>
          )}
        </Register>
        {current && (
          <SupplierPanel
            key={current.supplier.id}
            round={round}
            entry={current}
            opened={opened[current.supplier.id] ?? null}
            report={result ?? null}
            problem={checked?.problem ?? null}
            onOpened={(proposal) => setOpened((all) => ({ ...all, [current.supplier.id]: proposal }))}
            onClose={() => {
              setSelected(null);
              document.getElementById(rowButtonId(current.supplier.id))?.focus();
            }}
          />
        )}
      </div>
      <Announcement report={result} />
      {result && (
        <section className="opened" id="result" key={current!.supplier.id}>
          <ReportView report={result} />
        </section>
      )}

      <div className="page page--wide page--tight">
        <Exports
          round={round}
          entries={entries}
          opened={opened}
          onOpened={(more) => setOpened((all) => ({ ...all, ...more }))}
        />
      </div>
      <InviteDialog round={round} open={inviting} onClose={() => setInviting(false)} />
    </>
  );
}

/** Losing the key means losing every proposal, so the reminder stays until there is a key file. */
function KeyReminder() {
  const [saved, setSaved] = useState(workspace.hasKeyFile);
  if (saved) return null;
  return (
    <Notice tone="wait" title="Save your key file">
      <p>
        Only this browser can open the proposals of your rounds. If its data is cleared, nobody can open them any more,
        not even we.
      </p>
      <button
        type="button"
        className="button button--small"
        onClick={() => {
          saveFile('qalyp-workspace-key.json', workspace.keyFile());
          setSaved(true);
        }}
      >
        Save the key file
      </button>
    </Notice>
  );
}

/** The last of the four facts under the title. */
function stateOf({ phase, seal, settled, closedHeight, evidence }: OpenedRound): { title: string; note: string } {
  if (phase !== 'closed') return { title: 'Bids are locked', note: 'Released when the chain has closed the round' };
  if (seal.progress !== 'recorded') return { title: 'Not sealed', note: 'The round did not take place' };
  return settled
    ? { title: 'Final list', note: `Closed by the chain at block ${integer(closedHeight ?? evidence.tipHeight)}` }
    : { title: 'Confirming', note: 'Waiting for 10 confirmations' };
}

/** Verifies every opened proposal, and again every ten seconds while confirmations are missing. */
function useReports(opened: OpenedBids): Reports {
  const { api } = useSession();
  const ids = Object.keys(opened);
  const results = useQueries({
    queries: ids.map((id) => ({
      queryKey: ['opened', opened[id]!.receipt, opened[id]!.files.map((file) => file.entry)],
      queryFn: () =>
        verifyOnline(
          api,
          opened[id]!.receipt,
          opened[id]!.files.map((file) => file.entry),
        ),
      staleTime: Infinity,
      refetchInterval: (query: { state: { data?: Report } }) =>
        query.state.data?.verdict.code === 'confirming' ? 10_000 : (false as const),
    })),
  });
  return Object.fromEntries(
    ids.map((id, index) => {
      const { data, error } = results[index]!;
      return [id, { report: data, problem: error && !data ? messageOf(error) : null }];
    }),
  );
}

// Register ---------------------------------------------------------------------------------------

function outcomeOf({ supplier, bids }: Entry, round: OpenedRound, report?: Report): Outcome {
  if (report) return outcomeOfReport(report);
  const recorded = outcomeOfRecords(bids, round.deadline);
  if (recorded) return recorded;
  const moving = supplier.seals.some((seal) => ['queued', 'sending', 'sent', 'waiting'].includes(seal.progress));
  if (round.phase !== 'open') return { glyph: 'none', tone: 'is-muted', title: 'No record', note: 'Nothing to verify' };
  if (moving) return { glyph: 'waiting', tone: 'is-wait', title: 'Sealing now', note: 'Waiting for a block' };
  return supplier.acceptedAt
    ? { glyph: 'waiting', tone: 'is-muted', title: 'Accepted', note: 'Working on a bid' }
    : { glyph: 'none', tone: 'is-muted', title: 'Invited', note: 'Not accepted yet' };
}

function rowsOf(round: OpenedRound, entries: Entry[], reports: Reports): RegisterRow[] {
  const { blockTime, height } = round.seal;
  const own: RegisterRow = {
    id: 'requirements',
    name: 'Your requirements',
    note: plural(round.terms.documents.length, 'document'),
    marks: blockTime ? [{ time: blockTime, kind: 'counts' }] : [],
    empty: 'Not in a block yet',
    record: blockTime && height ? { seal: round.commitment, time: blockTime, height, faded: false } : null,
    outcome: height
      ? { glyph: 'fits', tone: 'is-pass', title: 'Sealed', note: 'Fixed for both sides' }
      : round.phase === 'open'
        ? { glyph: 'waiting', tone: 'is-wait', title: 'Sealing now', note: 'Waiting for a block' }
        : { glyph: 'none', tone: 'is-fail', title: 'Not on Zcash', note: 'The round did not take place' },
    fixed: true,
  };
  return [
    own,
    ...entries.map((entry): RegisterRow => ({
      id: entry.supplier.id,
      name: entry.supplier.name,
      note: entry.supplier.acceptedAt ? 'Invitation accepted' : 'Invited',
      marks: marksOf(entry.bids),
      empty: 'Nothing recorded',
      record: recordOf(entry.bids),
      outcome: outcomeOf(entry, round, reports[entry.supplier.id]?.report),
    })),
  ];
}

/** Names are typed by hand, once by the buyer and once by the supplier. */
const sameName = (a: string | null, b: string): boolean => a?.trim().toLowerCase() === b.trim().toLowerCase();

// Supplier panel ---------------------------------------------------------------------------------

const STANDING = { effective: 'Counts', superseded: 'Replaced', late: 'Late', unconfirmed: 'Waiting' } as const;

function SupplierPanel({
  round,
  entry,
  opened,
  report,
  problem,
  onOpened,
  onClose,
}: {
  round: OpenedRound;
  entry: Entry;
  opened: Opened | null;
  report: Report | null;
  /** Why the opened proposal could not be checked. */
  problem: string | null;
  onOpened: (opened: Opened) => void;
  onClose: () => void;
}) {
  const { supplier, bids, counts } = entry;
  const { buyer } = useSession();
  const queries = useQueryClient();
  const opening = useTask();
  const revoking = useTask();
  const released = supplier.proposals.find((proposal) => proposal.released);

  // On a narrow screen the details open below the register, where nobody would notice them.
  const panel = useRef<HTMLElement>(null);
  useEffect(() => {
    if (panel.current && panel.current.getBoundingClientRect().top > window.innerHeight - 160)
      panel.current.scrollIntoView();
  }, []);

  return (
    <aside ref={panel} className="panel" aria-label={`Details of ${supplier.name}`}>
      <div className="panel__head">
        <h2>{supplier.name}</h2>
        <button type="button" className="icon-button" onClick={onClose} aria-label="Close details">
          <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
            <path d="M3 3l10 10M13 3L3 13" stroke="currentColor" strokeWidth="1.6" />
          </svg>
        </button>
      </div>

      {opened ? (
        <>
          <FileList
            files={opened.files}
            action={(file) => (
              <button type="button" className="link-button" onClick={() => saveFile(file.entry.name, file.bytes)}>
                Save<span className="visually-hidden"> {file.entry.name}</span>
              </button>
            )}
          />
          {report ? (
            <>
              <p className="panel__note">These files were decrypted in this browser. {report.verdict.summary}</p>
              {!sameName(report.subject.supplier, supplier.name) && (
                <Notice tone="wait" title="The bid names another company">
                  You invited {supplier.name}. The sealed proposal says {report.subject.supplier}. Ask the supplier
                  which name is right.
                </Notice>
              )}
              <ResultLink />
            </>
          ) : problem ? (
            <Notice tone="fail" title={problem} />
          ) : (
            <p className="loading">
              <Spinner label="" /> Comparing them with the record on Zcash
            </p>
          )}
        </>
      ) : (
        <>
          {bids.length > 0 && (
            <ol className="versions">
              {[...bids].reverse().map((bid) => (
                <li key={bid.memo}>
                  <Seal value={bid.record.commitment} tone={bid.standing === 'effective' ? 'ink' : 'faded'} />
                  <div>
                    <b>Version {bid.record.version}</b>
                    <small>{bid.blockTime ? utcTime(bid.blockTime) : 'Not in a block yet'}</small>
                    <small>
                      <a href={explorerLink(bid.txid)} target="_blank" rel="noreferrer">
                        <code>{shorten(bid.txid, 8, 6)}</code> on ZecBlock
                      </a>
                    </small>
                  </div>
                  <span className={bid.standing === 'late' ? 'is-fail' : 'is-muted'}>{STANDING[bid.standing]}</span>
                </li>
              ))}
            </ol>
          )}
          {supplier.supplierKey && (
            <dl className="panel__facts">
              <div>
                <dt>Key fingerprint</dt>
                <dd>
                  <code>{fingerprint(supplier.supplierKey)}</code>
                </dd>
                <dd className="fine">Compare it with the supplier by phone to be sure who accepted the invitation.</dd>
              </div>
            </dl>
          )}
          {released ? (
            <div className="panel__open">
              <button
                type="button"
                className="button"
                disabled={opening.running}
                onClick={() =>
                  void opening.run(async () => onOpened(await buyer!.openProposal(round.id, released.commitment)))
                }
              >
                {opening.running && <Spinner label="Opening" />}
                Open and verify the proposal
              </button>
              <p className="fine">It is decrypted and checked in this browser.</p>
            </div>
          ) : (
            <p className="panel__note">{proposalNote(round, entry)}</p>
          )}
          {opening.problem && <Notice tone="fail" title={opening.problem} />}
          {round.phase === 'open' && (
            <section className="panel__link">
              <h3>Private invitation link</h3>
              <CopyField value={supplier.link} label="invitation link" />
              <p className="fine">Whoever has the link can read the requirements. Send it to this supplier only.</p>
              {!counts && supplier.seals.length === 0 && (
                <button
                  type="button"
                  className="link-button"
                  disabled={revoking.running}
                  onClick={() =>
                    void revoking.run(async () => {
                      await buyer!.revoke(round.id, supplier.id);
                      await queries.invalidateQueries({ queryKey: ['round', round.id] });
                    })
                  }
                >
                  Take the invitation back
                </button>
              )}
              {revoking.problem && <Notice tone="fail" title={revoking.problem} />}
            </section>
          )}
        </>
      )}
    </aside>
  );
}

/** Takes the place of the button that opened the proposal. */
function ResultLink() {
  const link = useTakeOverFocus<HTMLAnchorElement>();
  return (
    <a ref={link} className="button button--quiet" href="#result">
      See the full result
    </a>
  );
}

function proposalNote(round: OpenedRound, { supplier, counts, bids }: Entry): string {
  const delivered = supplier.proposals.some((proposal) => proposal.commitment === counts?.record.commitment);
  if (round.phase === 'closed') {
    if (counts)
      return 'The supplier kept the proposal and has not opened it yet. You can ask them to open it through their link.';
    return bids.length > 0
      ? 'The record came after the deadline, so the proposal is not released.'
      : 'This supplier has no record in this round.';
  }
  if (counts) {
    return delivered
      ? 'The proposal has arrived encrypted. It is released when the round closes.'
      : 'The supplier will open the proposal after the round closes.';
  }
  return supplier.acceptedAt
    ? 'The supplier has opened the requirements and has not sealed a bid yet.'
    : 'The supplier has not accepted the invitation yet. We cannot see whether the link was opened.';
}

// Export -----------------------------------------------------------------------------------------

function Exports({
  round,
  entries,
  opened,
  onOpened,
}: {
  round: OpenedRound;
  entries: Entry[];
  opened: OpenedBids;
  onOpened: (results: OpenedBids) => void;
}) {
  const { api, buyer } = useSession();
  const reporting = useTask();
  const archiving = useTask();
  const slug = fileSlug(round.terms.title);

  const report = () =>
    void reporting.run(async () => {
      const requirements = await buyer!.requirements(round.id);
      const own = await verifyOnline(
        api,
        round.receipt,
        requirements.map((file) => file.entry),
      );
      const proposals: OpenedBids = {};
      const reports: RoundReport[] = [{ report: own }];
      const others: { name: string; status: string; note: string }[] = [];
      for (const entry of entries) {
        const { supplier } = entry;
        const released = supplier.proposals.find((proposal) => proposal.released);
        if (!released) {
          const { title, note } = outcomeOf(entry, round);
          others.push({ name: supplier.name, status: title, note });
          continue;
        }
        try {
          const proposal = opened[supplier.id] ?? (await buyer!.openProposal(round.id, released.commitment));
          proposals[supplier.id] = proposal;
          // Verified at this moment, so the report never repeats an older result.
          const report = await verifyOnline(
            api,
            proposal.receipt,
            proposal.files.map((file) => file.entry),
          );
          reports.push({
            report,
            invitedAs: sameName(report.subject.supplier, supplier.name) ? undefined : supplier.name,
          });
        } catch (error) {
          // One bad proposal must not stop the report about all the others. A lost connection does.
          if (error instanceof ApiError) throw error;
          others.push({ name: supplier.name, status: 'Not readable', note: messageOf(error) });
        }
      }
      onOpened(proposals);
      const { reportPdf } = await import('../lib/report-pdf.ts');
      saveFile(`${slug}-report.pdf`, await reportPdf(reports, { title: round.terms.title, others }));
    });

  return (
    <section className="exports">
      <div>
        <h2>Report for the file</h2>
        <p>
          Opens and verifies every released proposal in this browser, and puts the results with all block data into one
          PDF.
        </p>
        <button
          type="button"
          className="button"
          disabled={round.phase !== 'closed' || !round.read || reporting.running}
          onClick={report}
        >
          {reporting.running && <Spinner label="Creating the report" />}
          Create the round report
        </button>
        {round.phase !== 'closed' && <p className="fine">Available when the round has closed.</p>}
        {reporting.problem && <Notice tone="fail" title={reporting.problem} />}
      </div>
      <div>
        <h2>Access for an auditor</h2>
        <p>
          The round receipt contains a read-only key for this round. It shows every record, and nothing of your other
          rounds. It cannot spend and cannot open files.
        </p>
        <p>
          The fingerprint of your signing key in this round is <code>{fingerprint(round.terms.buyer.signingKey)}</code>.
          Publish it with your call for bids. Then everybody can tell your round from one that uses your name.
        </p>
        <button
          type="button"
          className="button button--quiet"
          disabled={archiving.running}
          onClick={() =>
            void archiving.run(async () => {
              const receipt = await buyer!.completeReceipt(round);
              saveFile(`${slug}-round-receipt.json`, JSON.stringify(receipt, null, 2));
            })
          }
        >
          {archiving.running && <Spinner label="Preparing" />}
          Save the round receipt
        </button>
        {archiving.problem && <Notice tone="fail" title={archiving.problem} />}
      </div>
      <div>
        <h2>Your sealed documents</h2>
        <p>The exact requirements of this round, decrypted on this device.</p>
        <Requirements round={round} />
      </div>
    </section>
  );
}

function Requirements({ round }: { round: OpenedRound }) {
  const { buyer } = useSession();
  const [files, setFiles] = useState<LocalFile[] | null>(null);
  const loading = useTask();
  if (files) {
    return (
      <FileList
        files={files}
        action={(file) => (
          <button type="button" className="link-button" onClick={() => saveFile(file.entry.name, file.bytes)}>
            Save<span className="visually-hidden"> {file.entry.name}</span>
          </button>
        )}
      />
    );
  }
  return (
    <>
      <button
        type="button"
        className="button button--quiet"
        disabled={loading.running}
        onClick={() => void loading.run(async () => setFiles(await buyer!.requirements(round.id)))}
      >
        {loading.running && <Spinner label="Decrypting" />}
        Show the documents
      </button>
      {loading.problem && <Notice tone="fail" title={loading.problem} />}
    </>
  );
}

// Invitations ------------------------------------------------------------------------------------

function InviteDialog({ round, open, onClose }: { round: OpenedRound; open: boolean; onClose: () => void }) {
  const { buyer } = useSession();
  const queries = useQueryClient();
  const [name, setName] = useState('');
  const [invitation, setInvitation] = useState<{ name: string; link: string } | null>(null);
  const creating = useTask();
  useEffect(() => {
    if (!open) return;
    setInvitation(null);
    setName('');
  }, [open]);
  const { clear } = creating;
  useEffect(clear, [open, clear]);

  const full = round.suppliers.filter((supplier) => supplier.revokedAt === null).length >= round.invitationLimit;
  const mail = invitation
    ? `mailto:?subject=${encodeURIComponent(`Invitation to bid: ${round.terms.title}`)}&body=${encodeURIComponent(
        `Hello,\n\n${round.terms.buyer.name} invites you to bid for "${round.terms.title}".\n\n` +
          `Deadline: ${utcTime(round.deadline)}\n\nThis private link opens the requirements and lets you seal your proposal. Please do not forward it:\n${invitation.link}\n`,
      )}`
    : '';

  return (
    <Dialog title={invitation ? `Link for ${invitation.name}` : 'Invite a supplier'} open={open} onClose={onClose}>
      {invitation ? (
        <>
          <CopyField value={invitation.link} label="invitation link" />
          <p>
            The link opens the requirements and can be accepted once. The part after the # sign is a secret that never
            reaches our server, so we cannot send the link for you.
          </p>
          <div className="dialog__foot">
            <a className="button button--quiet" href={mail}>
              Write an email
            </a>
            <button
              type="button"
              className="button button--quiet"
              disabled={full}
              onClick={() => {
                setInvitation(null);
                setName('');
              }}
            >
              Invite another
            </button>
            <button type="button" className="button" onClick={onClose}>
              Done
            </button>
          </div>
        </>
      ) : (
        <form
          className="form"
          onSubmit={(event) => {
            event.preventDefault();
            void creating.run(async () => {
              const { link } = await buyer!.invite(round.id, name);
              setInvitation({ name: name.trim(), link });
              await queries.invalidateQueries({ queryKey: ['round', round.id] });
            });
          }}
        >
          <Field
            label="Name of the supplier"
            hint="Only you see this name. It is stored encrypted."
            problem={creating.problem}
          >
            {(ids) => (
              <input
                {...ids}
                className="input"
                data-autofocus
                value={name}
                maxLength={LIMITS.party}
                required
                onChange={(event) => setName(event.target.value)}
              />
            )}
          </Field>
          <div className="dialog__foot">
            <button type="button" className="button button--quiet" onClick={onClose}>
              Cancel
            </button>
            <button type="submit" className="button" disabled={creating.running || !name.trim()}>
              {creating.running && <Spinner label="Creating the link" />}
              Create the link
            </button>
          </div>
        </form>
      )}
    </Dialog>
  );
}
