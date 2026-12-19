import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useState } from 'react';
import { Link, useLocation } from 'react-router';
import { checkFiles, mergeFiles } from '../../client/files.ts';
import type { LocalFile } from '../../client/files.ts';
import { Supplier } from '../../client/supplier.ts';
import type { InvitedRound } from '../../client/supplier.ts';
import { verifyOnline } from '../../client/verifier.ts';
import { commit } from '../../protocol/commitment.ts';
import { fingerprint } from '../../protocol/keys.ts';
import { key32, LIMITS } from '../../protocol/manifest.ts';
import { versionOf } from '../../protocol/memo.ts';
import { checkReceipt, makeRoundReceipt, parseReceipt } from '../../protocol/receipt.ts';
import type { BidReceipt } from '../../protocol/receipt.ts';
import { readInbox } from '../../protocol/records.ts';
import type { BidStanding } from '../../protocol/records.ts';
import type { InvitationDetail, SealView } from '../../shared/api.ts';
import { Mark, NextHeading, Notice, Source, Spinner } from '../components/basics.tsx';
import { Field, FileDrop, FileList, Option } from '../components/forms.tsx';
import { ReportView } from '../components/report.tsx';
import { Outdated, PhaseTag, SealProgress, StillReading, TimeLeft } from '../components/round-parts.tsx';
import { Seal } from '../components/seal.tsx';
import { integer, localTime, zoneOf } from '../lib/format.ts';
import { fileSlug, messageOf, saveFile, useTask, useTitle } from '../lib/hooks.ts';
import { invitations } from '../lib/storage.ts';
import type { SavedInvitation } from '../lib/storage.ts';
import { useSession, useStatus } from '../session.tsx';

export function InvitationPage() {
  const { hash } = useLocation();
  const secret = key32.safeParse(hash.slice(1));
  if (!secret.success) return <Unusable title="This invitation link is incomplete" />;
  return <Invitation key={secret.data} secret={secret.data} />;
}

function Unusable({ title, children }: { title: string; children?: string }) {
  useTitle('Invitation');
  return (
    <div className="page">
      <header className="page__head">
        <h1>{title}</h1>
        <p>
          {children ??
            'Copy the whole link from your invitation, including the part after the # sign. If it still does not open, ask the buyer for a new one.'}
        </p>
      </header>
      <Link className="button button--quiet" to="/">
        What is Qalyp Proof?
      </Link>
    </div>
  );
}

const codeOf = (error: Error | null): unknown => (error && 'code' in error ? error.code : null);

function Invitation({ secret }: { secret: string }) {
  const { api } = useSession();
  const [saved, setSaved] = useState<SavedInvitation>(() => invitations.open(secret));
  const supplier = useMemo(() => new Supplier(api, secret, saved.ownSecret), [api, secret, saved.ownSecret]);
  const save: Save = (change) => setSaved(invitations.save(secret, change));
  useEffect(() => invitations.follow(() => setSaved(invitations.open(secret))), [secret]);

  const opened = useQuery({
    queryKey: ['invited', supplier.token],
    queryFn: () => supplier.open(),
    staleTime: Infinity,
    // The link can arrive before the buyer's record is in a block. The page then opens by itself.
    refetchInterval: (query) => (codeOf(query.state.error) === 'not-sealed-yet' ? 5_000 : false),
  });
  const live = useQuery({
    queryKey: ['invitation', supplier.token],
    queryFn: () => supplier.detail(),
    enabled: opened.isSuccess,
    refetchInterval: (query) => (query.state.data?.settled ? 60_000 : 6_000),
  });
  useTitle(opened.data?.opening.manifest.title ?? 'Invitation');

  if (codeOf(opened.error) === 'not-sealed-yet') {
    return (
      <div className="page">
        <header className="page__head">
          <h1>The buyer is sealing the requirements</h1>
          <p>
            You can read them as soon as the buyer’s record is in a Zcash block. This usually takes a minute, and the
            page opens by itself.
          </p>
        </header>
        <p className="loading" role="status">
          <Spinner label="" /> Waiting for the record of the buyer
        </p>
      </div>
    );
  }
  if (codeOf(opened.error) === 'never-sealed') {
    return <Unusable title="This round did not take place">{messageOf(opened.error)}</Unusable>;
  }
  const failure = opened.error ?? (codeOf(live.error) === 'unknown-invitation' ? live.error : null);
  if (failure) {
    return codeOf(failure) === 'unknown-invitation' ? (
      <Unusable title="This invitation is no longer valid">
        The buyer has taken it back, or the link was copied incompletely. Ask the buyer for a new link.
      </Unusable>
    ) : (
      <Unusable title="The invitation could not be opened">{messageOf(failure)}</Unusable>
    );
  }
  if (!opened.data) {
    return (
      <div className="page">
        <p className="loading">
          <Spinner label="" /> Opening and checking the requirements on this device
        </p>
      </div>
    );
  }
  const detail = live.data ?? opened.data.detail;
  const taken = detail.supplierKey !== null && detail.supplierKey !== supplier.signingKey;

  return (
    <div className="page">
      <Head round={opened.data} detail={detail} />
      {live.error && <Outdated problem={messageOf(live.error)} />}
      {!detail.read && <StillReading />}
      <div className="columns">
        <div className="form">
          <Requirements round={opened.data} detail={detail} />
          {taken ? (
            <Elsewhere supplier={supplier} detail={detail} />
          ) : opened.data.genuine ? (
            detail.supplierKey === null ? (
              <Accept supplier={supplier} saved={saved} save={save} detail={detail} />
            ) : (
              <Bids supplier={supplier} saved={saved} save={save} round={opened.data} detail={detail} />
            )
          ) : null}
        </div>
        <Guide detail={detail} signingKey={supplier.signingKey} accepted={detail.supplierKey === supplier.signingKey} />
      </div>
    </div>
  );
}

/** The page in a browser that did not accept the invitation: of a colleague, or after a loss of data. */
function Elsewhere({ supplier, detail }: { supplier: Supplier; detail: InvitationDetail }) {
  const [receipt, setReceipt] = useState<BidReceipt | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const take = ([file]: LocalFile[]) => {
    const parsed = file ? parseReceipt(new TextDecoder().decode(file.bytes)) : null;
    const fits =
      parsed !== null &&
      !('problem' in parsed) &&
      parsed.kind === 'bid' &&
      checkReceipt(parsed).ok &&
      commit(parsed.round) === detail.commitment &&
      parsed.opening.manifest.supplier.signingKey === detail.supplierKey;
    setReceipt(fits ? parsed : null);
    setProblem(fits ? null : 'This is not a receipt of the supplier who accepted this invitation.');
  };
  return (
    <>
      <Notice tone="wait" title="This invitation was accepted in another browser">
        Bids can only be sealed there, because the signing key never leaves that browser. If it was not you or your
        colleague, tell the buyer now.
      </Notice>
      <section className="form__section">
        <h2>Open your bid with the receipt</h2>
        {detail.phase !== 'closed' ? (
          <p>
            If you keep your proposal yourself and lose that browser, come back after closing with the receipt you
            saved.
          </p>
        ) : receipt ? (
          <OpenBid supplier={supplier} receipt={receipt} />
        ) : (
          <>
            <p>
              If you kept your proposal yourself, you can hand it over here. You need the receipt of the bid that
              counts.
            </p>
            <FileDrop title="Drop the receipt here." hint="Checked on this device" multiple={false} onFiles={take} />
            {problem && <Notice tone="fail" title={problem} />}
          </>
        )}
      </section>
    </>
  );
}

function Head({ round, detail }: { round: InvitedRound; detail: InvitationDetail }) {
  const { manifest } = round.opening;
  return (
    <header className="page__head">
      <p className="crumb">Invitation from {manifest.buyer.name}</p>
      <h1>{manifest.title}</h1>
      <p className="tags">
        <PhaseTag phase={detail.phase} sealed={detail.roundSeal.progress === 'recorded'} />
        <span className="tag">
          {localTime(detail.deadline)} {zoneOf(detail.deadline)}
        </span>
        {detail.phase !== 'closed' && (
          <span className="tag">
            <TimeLeft deadline={detail.deadline} phase={detail.phase} />
          </span>
        )}
      </p>
    </header>
  );
}

function Requirements({ round, detail }: { round: InvitedRound; detail: InvitationDetail }) {
  const { roundSeal } = detail;
  return (
    <section className="form__section">
      <h2>Requirements</h2>
      {!round.genuine ? (
        <Notice tone="fail" title="Do not bid on these documents">
          They do not match the seal of this round. Someone replaced them after sealing. Contact the buyer through
          another channel.
        </Notice>
      ) : (
        <div className="genuine">
          <Seal value={detail.commitment} label="Seal of the round" />
          <div>
            <strong>
              <Mark status="pass" /> These are the sealed requirements
            </strong>
            <p>
              The documents, the deadline and the buyer’s key produce exactly the seal{' '}
              {roundSeal.height ? `in block ${integer(roundSeal.height)}` : 'that the buyer recorded'}. If the buyer
              changes a single character later, your bid will still name this version.
            </p>
            <Source from="device" />
          </div>
        </div>
      )}
      <FileList
        files={round.requirements}
        action={(file) => (
          <button type="button" className="link-button" onClick={() => saveFile(file.entry.name, file.bytes)}>
            Save<span className="visually-hidden"> {file.entry.name}</span>
          </button>
        )}
      />
    </section>
  );
}

type Save = (change: { name?: string; receipt?: BidReceipt }) => void;

type Shared = {
  supplier: Supplier;
  saved: SavedInvitation;
  save: Save;
  detail: InvitationDetail;
};

function Accept({ supplier, saved, save, detail }: Shared) {
  const queries = useQueryClient();
  const [name, setName] = useState(saved.name);
  const accepting = useTask();
  if (detail.phase !== 'open') {
    return (
      <Notice tone="wait" title="The deadline has passed">
        This invitation was not accepted in time, so no bid can be sealed any more.
      </Notice>
    );
  }
  return (
    <form
      className="form__section"
      onSubmit={(event) => {
        event.preventDefault();
        void accepting.run(async () => {
          save({ name: name.trim() });
          await supplier.accept();
          await queries.invalidateQueries({ queryKey: ['invitation', supplier.token] });
        });
      }}
    >
      <h2>Accept the invitation</h2>
      <p>
        Accepting creates a signing key in this browser. Nobody else, not even the buyer, can seal a bid in your name.
        You are not obliged to bid.
      </p>
      <Field label="Your company" hint="The buyer sees this name when your bid is opened." problem={accepting.problem}>
        {(ids) => (
          <input
            {...ids}
            className="input"
            value={name}
            maxLength={LIMITS.party}
            autoComplete="organization"
            required
            onChange={(event) => setName(event.target.value)}
          />
        )}
      </Field>
      <div className="actions">
        <button type="submit" className="button" disabled={!name.trim() || accepting.running}>
          {accepting.running && <Spinner label="Accepting" />}
          Accept the invitation
        </button>
      </div>
    </form>
  );
}

// Bids -------------------------------------------------------------------------------------------

function Bids({ supplier, saved, save, round, detail }: Shared & { round: InvitedRound }) {
  const inbox = useMemo(() => readInbox(detail.evidence, detail), [detail]);
  const ranked = inbox.bids.get(supplier.signingKey) ?? [];
  const [replacing, setReplacing] = useState(false);
  const sealedVersions = [...detail.seals].reverse();
  const open = detail.phase === 'open';
  const showForm = open && (detail.seals.length === 0 || replacing);
  return (
    <>
      {sealedVersions.map((seal, index) => (
        <Version
          key={seal.memo}
          number={versionOf(seal.memo)}
          seal={seal}
          replaced={index > 0}
          standing={ranked.find((bid) => bid.memo === seal.memo)?.standing ?? null}
          receipt={saved.receipts.find((receipt) => receipt.memo === seal.memo) ?? null}
          supplier={supplier}
          detail={detail}
        />
      ))}
      {showForm && (
        <SealForm
          supplier={supplier}
          saved={saved}
          save={save}
          round={round}
          detail={detail}
          replacing={replacing}
          onDone={() => setReplacing(false)}
        />
      )}
      {open && !showForm && (
        <div className="actions">
          <button type="button" className="button button--quiet" onClick={() => setReplacing(true)}>
            Replace my bid
          </button>
          <p className="fine">The newest version before the deadline counts. Earlier ones stay visible on record.</p>
        </div>
      )}
      {!open && detail.seals.length === 0 && (
        <Notice tone="wait" title="The deadline has passed">
          You did not seal a bid in this round.
        </Notice>
      )}
    </>
  );
}

function SealForm({
  supplier,
  saved,
  save,
  round,
  detail,
  replacing,
  onDone,
}: Shared & { round: InvitedRound; replacing: boolean; onDone: () => void }) {
  const queries = useQueryClient();
  const status = useStatus();
  const [files, setFiles] = useState<LocalFile[]>([]);
  const [automatic, setAutomatic] = useState(true);
  const [chosenMethod, setMethod] = useState<'relay' | 'wallet' | null>(null);
  const [name, setName] = useState(saved.name);
  const sealing = useTask();
  const relayReady = status.data?.relay.available ?? false;
  const method = chosenMethod ?? (status.data && !relayReady ? 'wallet' : 'relay');

  const submit = () =>
    void sealing.run(async () => {
      checkFiles(files);
      const version = supplier.nextVersion(detail);
      const receipt = supplier.prepareBid({ name: name.trim(), files, round: round.opening, version });
      // The receipt is kept before anything is sent, so a lost connection cannot lose it.
      save({ name: name.trim(), receipt });
      await supplier.sealBid(receipt, files, { method, automatic });
      await queries.invalidateQueries({ queryKey: ['invitation', supplier.token] });
      onDone();
    });

  return (
    <form
      className="form__section"
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      <NextHeading>{replacing ? 'Replace your bid' : 'Seal your bid'}</NextHeading>
      <div className="field">
        <span className="field__label">Proposal</span>
        <FileDrop
          title="Drop your proposal here."
          hint={`Any file type, up to ${LIMITS.packageBytes / 1024 / 1024} MB together`}
          onFiles={(added) => setFiles((current) => mergeFiles(current, added))}
        />
        {files.length > 0 && (
          <FileList files={files} onRemove={(file) => setFiles(files.filter((other) => other !== file))} />
        )}
      </div>
      <Field label="Your company" hint="Sealed together with the proposal.">
        {(ids) => (
          <input
            {...ids}
            className="input"
            value={name}
            maxLength={LIMITS.party}
            required
            onChange={(event) => setName(event.target.value)}
          />
        )}
      </Field>
      <fieldset>
        <legend className="field__label">How the buyer gets the proposal</legend>
        <Option
          name="delivery"
          title="Release it when the round closes"
          checked={automatic}
          onSelect={() => setAutomatic(true)}
        >
          The proposal is uploaded now, encrypted to the buyer’s key. Qalyp cannot read it and hands it over only after
          the round has closed. You do not have to come back.
        </Option>
        <Option
          name="delivery"
          title="Keep it and open it myself"
          checked={!automatic}
          onSelect={() => setAutomatic(false)}
        >
          Nothing is uploaded now. After closing you return to this link and open the bid. Choose this if the buyer runs
          this server, or if you do not want to rely on Qalyp to hold the proposal back.
        </Option>
      </fieldset>
      <fieldset>
        <legend className="field__label">Record on Zcash</legend>
        <Option
          name="method"
          title="Qalyp sends it"
          checked={method === 'relay'}
          disabled={!relayReady}
          onSelect={() => setMethod('relay')}
        >
          {relayReady
            ? 'We pay the network fee. The record is signed by you, so we cannot change it.'
            : 'Not available right now: the paying wallet of this server is empty or has reached its daily limit.'}
        </Option>
        <Option
          name="method"
          title="I send it from my own wallet"
          checked={method === 'wallet'}
          onSelect={() => setMethod('wallet')}
        >
          You get a payment link and a QR code for any shielded testnet wallet.
        </Option>
      </fieldset>
      {sealing.problem && <Notice tone="fail" title={sealing.problem} />}
      <div className="actions">
        <button type="submit" className="button" disabled={files.length === 0 || !name.trim() || sealing.running}>
          {sealing.running && <Spinner label="Sealing" />}
          {sealing.running ? 'Encrypting and sealing' : 'Seal my bid'}
        </button>
        {replacing && (
          <button type="button" className="button button--quiet" onClick={onDone}>
            Cancel
          </button>
        )}
      </div>
    </form>
  );
}

const STANDING_TEXT: { [S in BidStanding]: { text: string; className: string } } = {
  effective: { text: 'Counts', className: 'tag tag--pass' },
  superseded: { text: 'Replaced', className: 'tag' },
  late: { text: 'After the deadline', className: 'tag tag--fail' },
  unconfirmed: { text: 'Waiting', className: 'tag tag--wait' },
};

function Version({
  number,
  seal,
  replaced,
  standing,
  receipt,
  supplier,
  detail,
}: {
  number: number;
  seal: SealView;
  /** Whether a newer version exists. */
  replaced: boolean;
  standing: BidStanding | null;
  receipt: BidReceipt | null;
  supplier: Supplier;
  detail: InvitationDetail;
}) {
  const complete: BidReceipt | null = receipt && {
    ...receipt,
    roundSeal: { memo: detail.roundSeal.memo, delivery: detail.roundSeal.delivery },
    delivery: seal.delivery ?? receipt.delivery,
    auditKey: detail.auditKey ?? receipt.auditKey,
  };
  const delivered = detail.proposals.some((proposal) => proposal.commitment === seal.commitment);
  const tag = standing && STANDING_TEXT[standing];
  return (
    <section className="form__section version">
      <div className="version__head">
        <NextHeading>Your bid, version {number}</NextHeading>
        {tag && <span className={tag.className}>{tag.text}</span>}
      </div>
      <div className="version__body">
        <Seal value={seal.commitment} label="Seal of your bid" tone={standing === 'superseded' ? 'faded' : 'ink'} />
        <div>
          <SealProgress seal={seal} phase={detail.phase} replaced={replaced} />
          {seal.blockTime && (
            <p className="fine">
              Block time {localTime(seal.blockTime)} {zoneOf(seal.blockTime)}
            </p>
          )}
        </div>
      </div>
      {replaced && seal.progress === 'failed' ? null : complete ? (
        <ReceiptBox receipt={complete} detail={detail} />
      ) : (
        <Notice tone="wait" title="The receipt of this version is not in this browser">
          Use the receipt file that you saved.
        </Notice>
      )}
      {standing === 'effective' && detail.phase === 'closed' && !delivered && complete && (
        <OpenBid supplier={supplier} receipt={complete} />
      )}
      {delivered && (standing === 'effective' || (standing === null && detail.phase === 'open' && !replaced)) && (
        <p className="fine">
          {detail.phase === 'closed'
            ? 'Your proposal was released to the buyer.'
            : 'Your encrypted proposal is stored and will be released when the round closes.'}
        </p>
      )}
    </section>
  );
}

function ReceiptBox({ receipt, detail }: { receipt: BidReceipt; detail: InvitationDetail }) {
  const name = `qalyp-${fileSlug(receipt.opening.manifest.supplier.name)}-${commit(receipt.opening).slice(0, 6)}-receipt.json`;
  return (
    <div className="receipt-box">
      <div>
        <strong>Private receipt</strong>
        <p>
          {receipt.auditKey
            ? 'Complete. It now includes the audit key, so you can check every record of the round without Qalyp.'
            : receipt.delivery
              ? 'It includes delivery proofs: anyone you show it to can see that your record reached the buyer’s address, and which deadline the buyer had sealed.'
              : 'Save it now. Save it again when the record is in a block, because the delivery proof is added then.'}
        </p>
        <p className="fine">
          {detail.phase === 'closed'
            ? 'Keep it with the original proposal.'
            : 'Keep it private until the round has closed. It can confirm the contents of your bid.'}
        </p>
      </div>
      <button
        type="button"
        className="button button--quiet"
        onClick={() => saveFile(name, JSON.stringify(receipt, null, 2))}
      >
        Save the receipt
      </button>
    </div>
  );
}

function OpenBid({ supplier, receipt }: { supplier: Supplier; receipt: BidReceipt }) {
  const queries = useQueryClient();
  const [files, setFiles] = useState<LocalFile[]>([]);
  const [done, setDone] = useState(false);
  const opening = useTask();
  if (done) return <Notice tone="pass" title="Your proposal was delivered to the buyer." />;
  return (
    <div className="open-bid">
      <h3>Open your bid for the buyer</h3>
      <p>
        Add the proposal exactly as you sealed it:{' '}
        {receipt.opening.manifest.documents.map((entry) => entry.name).join(', ')}.
      </p>
      <FileDrop
        title="Drop the sealed files here."
        hint="Checked on this device first"
        onFiles={(added) => setFiles((current) => mergeFiles(current, added))}
      />
      {files.length > 0 && (
        <FileList files={files} onRemove={(file) => setFiles(files.filter((other) => other !== file))} />
      )}
      {opening.problem && <Notice tone="fail" title={opening.problem} />}
      <div className="actions">
        <button
          type="button"
          className="button"
          disabled={files.length === 0 || opening.running}
          onClick={() =>
            void opening.run(async () => {
              await supplier.openBid(receipt, files);
              setDone(true);
              await queries.invalidateQueries({ queryKey: ['invitation', supplier.token] });
            })
          }
        >
          {opening.running && <Spinner label="Opening" />}
          Open my bid
        </button>
      </div>
    </div>
  );
}

// Side -------------------------------------------------------------------------------------------

function Guide({ detail, signingKey, accepted }: { detail: InvitationDetail; signingKey: string; accepted: boolean }) {
  return (
    <aside className="departures">
      <h2>What you can rely on</h2>
      <dl>
        <div>
          <dt>The terms are fixed</dt>
          <dd>Your bid names the exact requirements and deadline above. The buyer cannot swap them afterwards.</dd>
        </div>
        <div>
          <dt>Your price stays closed</dt>
          <dd>
            The proposal is encrypted on this device to the buyer’s key. Qalyp cannot read it and releases it only after
            closing. Other suppliers do not see that you bid.
          </dd>
        </div>
        <div>
          <dt>Seal in time</dt>
          <dd>
            The time of the Zcash block counts, not the moment you press the button. Seal at least 15 minutes before the
            deadline.
          </dd>
        </div>
        {accepted && (
          <div>
            <dt>Your key fingerprint</dt>
            <dd>
              <code>{fingerprint(signingKey)}</code>
            </dd>
            <dd>Tell it to the buyer by phone, so they know the bid is really yours.</dd>
          </div>
        )}
        {detail.phase === 'closed' && accepted && detail.seals.length > 0 && (
          <div>
            <dt>The round is closed</dt>
            <dd>
              Your receipt now contains the audit key. It shows how many bids arrived and when, without their contents.
            </dd>
          </div>
        )}
      </dl>
      <RoundCheck detail={detail} />
    </aside>
  );
}

/** Runs the same verification that anyone can run, for the buyer's requirements. */
function RoundCheck({ detail }: { detail: InvitationDetail }) {
  const { api } = useSession();
  const { hash } = useLocation();
  const [open, setOpen] = useState(false);
  const { data, error } = useQuery({
    queryKey: ['round-check', detail.commitment],
    enabled: open,
    queryFn: async () => {
      const saved = invitations.open(hash.slice(1));
      const round = await new Supplier(api, hash.slice(1), saved.ownSecret).open();
      const receipt = makeRoundReceipt(round.opening, detail.roundSeal.memo);
      return verifyOnline(
        api,
        receipt,
        round.requirements.map((file) => file.entry),
      );
    },
  });
  if (!detail.roundSeal.height) return null;
  return (
    <details className="round-check" onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>Check the buyer’s seal yourself</summary>
      {data ? (
        <ReportView report={data} />
      ) : error ? (
        <Notice tone="fail" title={messageOf(error)} />
      ) : (
        <p className="loading">
          <Spinner label="" /> Reading the record
        </p>
      )}
    </details>
  );
}
