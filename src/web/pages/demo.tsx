import { useQuery } from '@tanstack/react-query';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router';
import type { Api } from '../../client/api.ts';
import { readFile } from '../../client/files.ts';
import type { LocalFile } from '../../client/files.ts';
import { Supplier } from '../../client/supplier.ts';
import { verifyOnline } from '../../client/verifier.ts';
import { newSecret } from '../../protocol/keys.ts';
import type { Receipt } from '../../protocol/receipt.ts';
import { readInbox, termsOf } from '../../protocol/records.ts';
import type { Inbox } from '../../protocol/records.ts';
import type { DemoRound } from '../../shared/api.ts';
import { Announcement, CopyField, Notice, Source, Spinner } from '../components/basics.tsx';
import { FileDrop } from '../components/forms.tsx';
import { marksOf, outcomeOfRecords, recordOf, Register } from '../components/register.tsx';
import type { RegisterRow } from '../components/register.tsx';
import { ReportView } from '../components/report.tsx';
import { explorerLink, fileSize, integer, localTime, plural, zoneOf } from '../lib/format.ts';
import { messageOf, useTitle } from '../lib/hooks.ts';
import { useSession } from '../session.tsx';

export function DemoPage() {
  useTitle('Demonstration');
  const { api } = useSession();
  const { data: demo, error } = useQuery({
    queryKey: ['demo'],
    queryFn: api.demo,
    staleTime: Infinity,
    // The first answer may be saved evidence. Ask again until the server has read Zcash.
    refetchInterval: (query) => (query.state.data?.evidence.source === 'snapshot' ? 4_000 : false),
  });
  if (demo) return <Demonstration demo={demo} />;
  return (
    <div className="page">
      <header className="page__head">
        <h1>Try to change the deal</h1>
      </header>
      {error ? (
        <Notice tone="fail" title={messageOf(error)} />
      ) : (
        <p className="loading">
          <Spinner label="" /> Loading the sample round
        </p>
      )}
    </div>
  );
}

function Demonstration({ demo }: { demo: DemoRound }) {
  const { manifest } = demo.round.receipt.opening;
  const inbox = useMemo(() => readInbox(demo.evidence, termsOf(demo.round.receipt.opening)), [demo]);
  return (
    <>
      <div className="page page--wide">
        <header className="page__head">
          <h1>Try to change the deal</h1>
          <p>
            This round is real. Its records were sent to Zcash testnet on{' '}
            {new Date(manifest.deadline * 1000).toLocaleDateString('en-GB', {
              day: 'numeric',
              month: 'long',
              year: 'numeric',
            })}
            , and the deadline has passed. Only the organisations are invented. Pick a trick and see what the record
            says.
          </p>
        </header>
        <Trial demo={demo} inbox={inbox} />
      </div>
      <Everybody demo={demo} inbox={inbox} />
      <Yourself demo={demo} inbox={inbox} />
    </>
  );
}

// Tricks -----------------------------------------------------------------------------------------

type Trick = {
  id: string;
  title: string;
  text: string;
  receipt: Receipt;
  /** Sample files to check. `null` when the visitor brings one. */
  files: string[] | null;
  /** The words in which the two copies differ, and where a picture of that line is. */
  wording?: { label: string; sealed: string; here: string; document: 'proposal' | 'requirements' };
};

/** Finds the sample receipts by what happened to them, so the texts cannot disagree with the chain. */
function tricksOf(demo: DemoRound, inbox: Inbox): Trick[] {
  const { round, suppliers } = demo;
  const bids = suppliers.flatMap((supplier) => supplier.bids);
  const standing = (wanted: string) =>
    bids.find(({ receipt }) =>
      inbox.bids
        .get(receipt.opening.manifest.supplier.signingKey)
        ?.some((bid) => bid.memo === receipt.memo && bid.standing === wanted),
    );
  const quote = bids[0]!;
  const late = standing('late');
  const older = standing('superseded');
  const price = { label: 'Price', sealed: '$15,000', document: 'proposal' } as const;
  const tricks: Trick[] = [
    {
      id: 'nothing',
      title: 'Change nothing',
      text: 'The supplier hands over the quote exactly as it was sealed.',
      receipt: quote.receipt,
      files: quote.files,
      wording: { ...price, here: '$15,000' },
    },
    {
      id: 'price',
      title: 'Raise the price',
      text: 'One character of the quote is different. The name and the size of the file stay the same.',
      receipt: quote.receipt,
      files: ['documents/modified/proposal.pdf'],
      wording: { ...price, here: '$19,000' },
    },
    {
      id: 'support',
      title: 'Ask for more support',
      text: 'The buyer swaps the requirements after the bids have arrived.',
      receipt: round.receipt,
      files: ['documents/modified/requirements.pdf'],
      wording: { label: 'Support', sealed: '30 days', here: '90 days', document: 'requirements' },
    },
  ];
  if (late) {
    tricks.push({
      id: 'late',
      title: 'Bid after the deadline',
      text: 'The file is untouched, but its seal reached Zcash too late.',
      receipt: late.receipt,
      files: late.files,
    });
  }
  if (older) {
    tricks.push({
      id: 'older',
      title: 'Show an older version',
      text: 'The supplier sealed a new bid, and now says that the first one counts.',
      receipt: older.receipt,
      files: older.files,
    });
  }
  return [
    ...tricks,
    {
      id: 'invented',
      title: 'Invent a record',
      text: 'A receipt with a valid signature, for a bid that was never sent.',
      receipt: quote.receipt,
      files: quote.files,
    },
    {
      id: 'own',
      title: 'Use a file of your own',
      text: 'Any file from this device, checked against the sealed quote.',
      receipt: quote.receipt,
      files: null,
    },
  ];
}

async function loadSample(path: string): Promise<LocalFile> {
  const response = await fetch(`/samples/${path}`);
  if (!response.ok) throw new Error('The sample file is missing');
  return readFile({ name: path.split('/').at(-1)!, arrayBuffer: () => response.arrayBuffer() });
}

/** Signs a bid with a new key and does not send it. The seal and the signature are valid. */
function inventReceipt(api: Api, demo: DemoRound, files: LocalFile[]): Receipt {
  const nobody = new Supplier(api, newSecret(), newSecret());
  return nobody.prepareBid({
    name: 'A company that never sealed a bid',
    files,
    round: demo.round.receipt.opening,
    version: 1,
  });
}

function Trial({ demo, inbox }: { demo: DemoRound; inbox: Inbox }) {
  const { api } = useSession();
  const tricks = useMemo(() => tricksOf(demo, inbox), [demo, inbox]);
  const [chosen, setChosen] = useState('price');
  const [own, setOwn] = useState<LocalFile[]>([]);
  const trick = tricks.find(({ id }) => id === chosen) ?? tricks[0]!;
  const result = useRef<HTMLDivElement>(null);
  const moved = useRef(false);
  const choose = (id: string) => {
    moved.current = true;
    setChosen(id);
  };

  const { data, error } = useQuery({
    queryKey: ['trial', trick.id, demo.evidence.source, own.map((file) => file.entry.sha256)],
    enabled: trick.files !== null || own.length > 0,
    staleTime: Infinity,
    queryFn: async () => {
      const files = trick.files ? await Promise.all(trick.files.map(loadSample)) : own;
      const receipt = trick.id === 'invented' ? inventReceipt(api, demo, files) : trick.receipt;
      return {
        files,
        report: await verifyOnline(
          api,
          receipt,
          files.map((file) => file.entry),
        ),
      };
    },
  });

  // The verdict is what changes, so it must be on the screen after a choice, on small ones too.
  useEffect(() => {
    if (data && moved.current) result.current?.querySelector('.report__verdict')?.scrollIntoView({ block: 'nearest' });
  }, [data]);

  return (
    <div className="trial">
      <fieldset className="trial__tricks">
        <legend className="visually-hidden">What to try</legend>
        {tricks.map(({ id, title, text }) => (
          <label key={id} className="option">
            <input type="radio" name="trick" checked={id === trick.id} onChange={() => choose(id)} />
            <strong>{title}</strong>
            <span>{text}</span>
          </label>
        ))}
      </fieldset>
      <div ref={result} className="trial__result" aria-busy={!data && !error}>
        <Announcement report={data?.report} />
        {trick.files === null && (
          <FileDrop title="Drop a file here." hint="It stays on this device" multiple={false} onFiles={setOwn} />
        )}
        {trick.wording && <Papers wording={trick.wording} />}
        {data && <ReportView key={trick.id} report={data.report} />}
        {data && <Copies trick={trick} files={data.files} />}
        {error && <Notice tone="fail" title={messageOf(error)} />}
        {!data && !error && trick.files !== null && (
          <p className="loading">
            <Spinner label="" /> Computing the seal of the file and reading the record
          </p>
        )}
      </div>
    </div>
  );
}

/** The sealed file and the file at hand, as a person would compare them. */
function Copies({ trick, files }: { trick: Trick; files: LocalFile[] }) {
  const sealed = trick.receipt.opening.manifest.documents[0]!;
  const file = files[0]!.entry;
  const { wording } = trick;
  const path = trick.files?.[0];
  return (
    <>
      <table className="copies">
        <thead>
          <tr>
            <td />
            <th scope="col">File</th>
            <th scope="col">Size</th>
            {wording && <th scope="col">{wording.label}</th>}
          </tr>
        </thead>
        <tbody>
          <tr>
            <th scope="row">{trick.id === 'invented' ? 'In the receipt' : 'Sealed'}</th>
            <td>{sealed.name}</td>
            <td>{fileSize(sealed.size)}</td>
            {wording && <td className="mono">{wording.sealed}</td>}
          </tr>
          <tr>
            <th scope="row">This copy</th>
            <td>{file.name}</td>
            <td>{fileSize(file.size)}</td>
            {wording && <td className={`mono ${wording.here === wording.sealed ? '' : 'is-fail'}`}>{wording.here}</td>}
          </tr>
        </tbody>
      </table>
      {path && (
        <p className="fine">
          <a href={`/samples/${path}`} target="_blank" rel="noreferrer">
            Open this copy as a PDF
          </a>
        </p>
      )}
    </>
  );
}

const PEOPLE = { from: 'receipt', text: 'From the published files', short: 'Published files' } as const;

/** The place is reserved before the pictures arrive, so the verdict below does not jump. */
const PREVIEW_SIZE = { proposal: { width: 1360, height: 148 }, requirements: { width: 1300, height: 168 } } as const;

/** The decisive line of both documents, cut out of the PDF files. */
function Papers({ wording }: { wording: NonNullable<Trick['wording']> }) {
  const { label, sealed, here, document } = wording;
  const papers = [
    { title: 'Sealed', text: sealed, version: 'original' },
    ...(here === sealed ? [] : [{ title: 'This copy', text: here, version: 'modified' }]),
  ];
  return (
    <div className="papers">
      {papers.map(({ title, text, version }) => (
        <figure key={version}>
          <figcaption>{title}</figcaption>
          <img
            src={`/samples/documents/previews/${document}-${version}.png`}
            {...PREVIEW_SIZE[document]}
            alt={`${label} in the PDF file: ${text}`}
          />
        </figure>
      ))}
    </div>
  );
}

// Register ---------------------------------------------------------------------------------------

function Everybody({ demo, inbox }: { demo: DemoRound; inbox: Inbox }) {
  const { manifest } = demo.round.receipt.opening;
  const sealed = inbox.roundRecord;
  const rows: RegisterRow[] = [
    {
      id: 'requirements',
      name: manifest.buyer.name,
      note: 'Buyer, sealed requirements',
      marks: sealed?.blockTime ? [{ time: sealed.blockTime, kind: 'counts' }] : [],
      empty: 'Nothing recorded',
      record:
        sealed?.blockTime && sealed.height
          ? { seal: sealed.record.commitment, time: sealed.blockTime, height: sealed.height, faded: false }
          : null,
      outcome: { glyph: 'fits', tone: 'is-pass', title: 'Sealed', note: 'Fixed for both sides' },
      fixed: true,
    },
    ...demo.suppliers.map(({ name, bids }): RegisterRow => {
      const key = bids[0]?.receipt.opening.manifest.supplier.signingKey;
      const records = key ? (inbox.bids.get(key) ?? []) : [];
      return {
        id: name,
        name,
        note: plural(records.length, 'record'),
        marks: marksOf(records),
        empty: 'Nothing recorded',
        record: recordOf(records),
        outcome: outcomeOfRecords(records, manifest.deadline) ?? {
          glyph: 'none',
          tone: 'is-muted',
          title: 'No record',
          note: 'Nothing to verify',
        },
        fixed: true,
      };
    }),
  ];
  const { auditKey, opening } = demo.round.receipt;
  return (
    <section>
      <div className="section-head">
        <h2>One deadline, drawn through every bid</h2>
        <p>
          All records of a round arrive at one address that belongs to this round only. A supplier cannot seal several
          versions in secret and show the convenient one later, because every version is already in this register.
        </p>
      </div>
      <div className="desk">
        <Register people={PEOPLE} rows={rows} deadline={manifest.deadline} />
      </div>
      <div className="audit">
        <div>
          <h3>Read with one key that can only read</h3>
          <p>
            The audit key opens the {plural(demo.evidence.memos.length, 'record')} of this round, nothing of any other
            round, and it cannot spend. After closing, every invited supplier receives it. Here it is public, so you can
            import it into a testnet wallet and look.
          </p>
        </div>
        <div>
          {auditKey && <CopyField value={auditKey} label="audit key" />}
          <Source from="zcash">
            {demo.evidence.source === 'live'
              ? `Read from Zcash at ${localTime(Date.parse(demo.evidence.observedAt) / 1000)}, blocks ${integer(opening.manifest.fromHeight)} to ${integer(demo.evidence.tipHeight)}`
              : 'Saved evidence. The server is reading Zcash right now.'}
          </Source>
        </div>
      </div>
    </section>
  );
}

// Independent check ------------------------------------------------------------------------------

function Yourself({ demo, inbox }: { demo: DemoRound; inbox: Inbox }) {
  const quote = demo.suppliers[0]!.bids[0]!;
  const record = inbox.bids
    .get(quote.receipt.opening.manifest.supplier.signingKey)
    ?.find((bid) => bid.memo === quote.receipt.memo);
  const { deadline } = demo.round.receipt.opening.manifest;
  const downloads = [
    { path: 'round/quote-receipt.json', label: 'Receipt of the quote' },
    { path: 'documents/original/proposal.pdf', label: 'Original quote' },
    { path: 'documents/modified/proposal.pdf', label: 'Modified quote' },
  ];
  return (
    <section>
      <div className="section-head">
        <h2>Do not take our word for it</h2>
        <p>
          The check is open source and repeatable. It needs the receipt, the file and any Zcash testnet light wallet
          server. The deadline was {localTime(deadline)} {zoneOf(deadline)}.
        </p>
      </div>
      <div className="yourself">
        <div>
          <h3>In this browser</h3>
          <p>
            Download the receipt and a quote, and drop both on the verification page. Then replace the quote with the
            other one.
          </p>
          <ul>
            {downloads.map(({ path, label }) => (
              <li key={path}>
                <a href={`/samples/${path}`} download>
                  {label}
                </a>
              </li>
            ))}
          </ul>
          <Link className="button button--quiet" to="/verify">
            Go to verification
          </Link>
        </div>
        <div>
          <h3>On your own computer</h3>
          <p>
            The command line verifier reads Zcash itself, without a Qalyp server. Run this in a clone of the repository,
            after <code>npm install</code>.
          </p>
          <CopyField
            value="npm run verify -- demo/round/quote-receipt.json demo/documents/modified/proposal.pdf"
            label="command"
          />
        </div>
        <div>
          <h3>In a block explorer</h3>
          <p>
            An outsider sees one shielded payment: no sender, no receiver, no amount, no memo. Nothing tells them that a
            bid was made.
          </p>
          {record && (
            <a className="button button--quiet" href={explorerLink(record.txid)} target="_blank" rel="noreferrer">
              See the quote on ZecBlock
            </a>
          )}
        </div>
      </div>
    </section>
  );
}
