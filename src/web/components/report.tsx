import { useState } from 'react';
import { countDifferences } from '../../protocol/dots.ts';
import type { Check, Fact, Report } from '../../protocol/verify.ts';
import { explorerLink, shorten } from '../lib/format.ts';
import { fileSlug, saveFile, useTask } from '../lib/hooks.ts';
import { Glyph, Mark, Notice, Source, Spinner, VERDICT_LOOK } from './basics.tsx';
import { Seal } from './seal.tsx';
import { SecondSource } from './second-source.tsx';

/** The result of a verification: one verdict and the four separate answers behind it. */
export function ReportView({ report }: { report: Report }) {
  const { verdict, checks, seals, subject } = report;
  const look = VERDICT_LOOK[verdict.code];
  return (
    <article className="report" aria-label={`Verification result: ${verdict.title}`}>
      <div className="report__sides">
        <div>
          <header className="report__verdict">
            <p className="report__subject">
              {subject.kind === 'bid' ? `Proposal of ${subject.supplier}` : `Requirements of ${subject.buyer}`}
              <span>{subject.round}</span>
            </p>
            <h2 className={`is-${look.tone}`}>
              <Glyph name={look.glyph} />
              {verdict.title}
            </h2>
            <p>{verdict.summary}</p>
          </header>
          {seals.recorded && (
            <SealPair
              recorded={seals.recorded}
              recomputed={seals.recomputed}
              inChain={report.evidence.height !== null}
            />
          )}
        </div>
        <div>
          <ul className="checks">
            {checks.map((check) => (
              <CheckRow key={check.id} check={check} />
            ))}
          </ul>
          {subject.history.length > 1 && <History report={report} />}
          {report.evidence.source === 'snapshot' && (
            <Notice tone="wait" title="Saved evidence">
              The network was not available, so this result uses evidence that was saved at{' '}
              {new Date(report.evidence.observedAt).toLocaleString('en-GB')}.
            </Notice>
          )}
          <details className="limits">
            <summary>What this result does not prove</summary>
            <ul>
              {report.limits.map((limit) => (
                <li key={limit}>{limit}</li>
              ))}
            </ul>
          </details>
          <ReportActions report={report} />
        </div>
      </div>
    </article>
  );
}

function SealPair({
  recorded,
  recomputed,
  inChain,
}: {
  recorded: string;
  recomputed: string | null;
  inChain: boolean;
}) {
  const different = recomputed ? countDifferences(recorded, recomputed) : null;
  const same = different === 0;
  const name = inChain ? 'Recorded seal' : 'Seal in the receipt';
  return (
    <div className="seal-pair">
      <figure>
        <Seal value={recorded} label={name} />
        <figcaption>
          <b>{name}</b>
          <Source from={inChain ? 'zcash' : 'receipt'} />
        </figcaption>
      </figure>
      <div
        className={`seal-pair__sign ${different === null ? 'is-muted' : same ? 'is-pass' : 'is-fail'}`}
        aria-hidden="true"
      >
        {different === null ? '?' : same ? '=' : '≠'}
      </div>
      <figure>
        {recomputed ? (
          <Seal value={recomputed} recorded={recorded} tone={same ? 'pass' : 'ink'} label="Seal of these files" />
        ) : (
          <div className="seal-pair__empty">Add the files to compute their seal</div>
        )}
        <figcaption>
          <b>Seal of these files</b>
          {different !== null && <span>{same ? 'All 256 dots match' : `${different} of 256 dots differ`}</span>}
          <Source from="device" />
        </figcaption>
      </figure>
    </div>
  );
}

function CheckRow({ check }: { check: Check }) {
  const [open, setOpen] = useState(check.status === 'fail');
  return (
    <li className={check.status === 'fail' ? 'checks__fail' : ''}>
      <h3>
        <Mark status={check.status} />
        {check.title}
      </h3>
      <div>
        <p>{check.summary}</p>
        {check.facts.length > 0 && (
          <button
            type="button"
            className="link-button checks__more"
            aria-expanded={open}
            onClick={() => setOpen(!open)}
          >
            {open ? 'Hide details' : 'Details'}
            <span className="visually-hidden"> of {check.title}</span>
          </button>
        )}
      </div>
      <Source from={check.from} />
      {open && (
        <dl className="facts-list">
          {check.facts.map((fact, index) => (
            <FactRow key={`${fact.label}-${index}`} fact={fact} />
          ))}
        </dl>
      )}
    </li>
  );
}

function FactRow({ fact }: { fact: Fact }) {
  return (
    <div>
      <dt>{fact.label}</dt>
      <dd className={fact.state === 'differ' ? 'is-fail' : undefined}>
        {fact.kind === 'txid' ? (
          <a href={explorerLink(fact.value)} target="_blank" rel="noreferrer">
            <code>{shorten(fact.value, 12, 8)}</code> on ZecBlock
          </a>
        ) : fact.kind === 'hash' ? (
          <code className="breakable">{fact.value}</code>
        ) : (
          fact.value
        )}
        {fact.compared && <small>{fact.state === 'match' ? 'Same' : 'Different'}</small>}
      </dd>
      <dd>
        <Source from={fact.from} />
      </dd>
    </div>
  );
}

const STANDING: { [S in Report['subject']['history'][number]['standing']]: string } = {
  effective: 'Counts',
  superseded: 'Replaced',
  late: 'Late',
  unconfirmed: 'Not in a block yet',
  sealed: 'Sealed',
};

function History({ report }: { report: Report }) {
  return (
    <section className="report__history">
      <h3>All records of this supplier in the round</h3>
      <table>
        <thead>
          <tr>
            <th scope="col">Version</th>
            <th scope="col">Status</th>
            <th scope="col">Block</th>
            <th scope="col">Block time, UTC</th>
            <th scope="col">Transaction on ZecBlock</th>
          </tr>
        </thead>
        <tbody>
          {report.subject.history.map((entry) => (
            <tr key={entry.txid} aria-current={entry.current || undefined}>
              <td>{entry.version}</td>
              <td>
                {STANDING[entry.standing]}
                {entry.current && ', this one'}
              </td>
              <td>{entry.height?.toLocaleString('en-US') ?? 'Waiting'}</td>
              <td>
                {entry.blockTime ? new Date(entry.blockTime * 1000).toISOString().slice(0, 19).replace('T', ' ') : ''}
              </td>
              <td>
                <a href={explorerLink(entry.txid)} target="_blank" rel="noreferrer">
                  <code>{shorten(entry.txid, 8, 4)}</code>
                </a>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <Source from="zcash" />
    </section>
  );
}

function ReportActions({ report }: { report: Report }) {
  const pdf = useTask();
  const name = `qalyp-report-${fileSlug(report.subject.supplier ?? report.subject.buyer)}`;
  return (
    <footer className="report__actions">
      <button
        type="button"
        className="button"
        disabled={pdf.running}
        onClick={() =>
          void pdf.run(async () => {
            const { reportPdf } = await import('../lib/report-pdf.ts');
            saveFile(`${name}.pdf`, await reportPdf([{ report }]));
          })
        }
      >
        {pdf.running && <Spinner label="Creating the PDF" />}
        Download report
      </button>
      <button
        type="button"
        className="button button--quiet"
        onClick={() => saveFile(`${name}.json`, JSON.stringify(report, null, 2))}
      >
        Download data (JSON)
      </button>
      {report.evidence.height !== null && report.evidence.blockTime !== null && report.evidence.txid && (
        <SecondSource
          height={report.evidence.height}
          blockTime={report.evidence.blockTime}
          txid={report.evidence.txid}
        />
      )}
      {pdf.problem && (
        <p className="field__problem" role="alert">
          {pdf.problem}
        </p>
      )}
    </footer>
  );
}
