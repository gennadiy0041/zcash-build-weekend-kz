import type { ReactNode } from 'react';
import type { CheckStatus, Provenance, Report, VerdictCode } from '../../protocol/verify.ts';
import { useTakeOverFocus } from '../lib/focus.ts';
import { useCopy } from '../lib/hooks.ts';

const SOURCES: { [P in Provenance]: { className: string; text: string } } = {
  device: { className: 'source', text: 'Computed on this device' },
  receipt: { className: 'source', text: 'From the receipt' },
  zcash: { className: 'source source--zcash', text: 'Zcash, read by this server' },
  server: { className: 'source source--server', text: 'Reported by Qalyp server' },
};

/** Says where a fact comes from. Every fact in the product carries one. */
export function Source({ from, children }: { from: Provenance; children?: ReactNode }) {
  const { className, text } = SOURCES[from];
  return <span className={className}>{children ?? text}</span>;
}

const MARKS: { [S in CheckStatus]: { className: string; text: string } } = {
  pass: { className: 'mark', text: 'Passed' },
  note: { className: 'mark mark--note', text: 'Passed with a note' },
  fail: { className: 'mark mark--fail', text: 'Failed' },
  pending: { className: 'mark mark--pending', text: 'Waiting' },
  unknown: { className: 'mark mark--unknown', text: 'Not checked' },
};

export function Mark({ status }: { status: CheckStatus }) {
  const { className, text } = MARKS[status];
  return <span className={className} role="img" aria-label={text} />;
}

export type GlyphName = 'fits' | 'changed' | 'late' | 'none' | 'waiting';

const DOT_GRID = 'M3 3h18.1M3 9h18.1M3 15h18.1M3 21h18.1';

/** Status icons: the seal reduced to four by four. */
export function Glyph({ name, className = '' }: { name: GlyphName; className?: string }) {
  const dots = (width: number) => (
    <path
      fill="none"
      stroke="currentColor"
      strokeWidth={width}
      strokeLinecap="round"
      strokeDasharray="0 6"
      d={DOT_GRID}
    />
  );
  return (
    <svg className={`glyph ${className}`} viewBox="0 0 24 24" aria-hidden="true">
      {name === 'fits' && dots(4.4)}
      {name === 'none' && dots(2)}
      {name === 'waiting' && (
        <>
          {dots(2)}
          <path
            fill="none"
            stroke="currentColor"
            strokeWidth="4.4"
            strokeLinecap="round"
            d="M3 3h0M9 3h0M15 3h0M21 3h0M3 9h0M9 9h0"
          />
        </>
      )}
      {name === 'changed' && (
        <>
          <path
            fill="none"
            stroke="currentColor"
            strokeWidth="4.4"
            strokeLinecap="round"
            d="M9 3h0M21 3h0M3 9h0M15 15h0M21 15h0M3 21h0M15 21h0"
          />
          <path
            fill="currentColor"
            d="M1 1h4v4h-4zM13 1h4v4h-4zM7 7h4v4h-4zM13 7h4v4h-4zM19 7h4v4h-4zM1 13h4v4h-4zM7 13h4v4h-4zM7 19h4v4h-4zM19 19h4v4h-4z"
          />
        </>
      )}
      {name === 'late' && (
        <path
          fill="currentColor"
          d="M1 0h2v24h-2zM7 1h4v4h-4zM13 1h4v4h-4zM19 1h4v4h-4zM7 7h4v4h-4zM13 7h4v4h-4zM19 7h4v4h-4zM7 13h4v4h-4zM13 13h4v4h-4zM19 13h4v4h-4zM7 19h4v4h-4zM13 19h4v4h-4zM19 19h4v4h-4z"
        />
      )}
    </svg>
  );
}

/** Glyph and colour of a verdict. */
export const VERDICT_LOOK: { [V in VerdictCode]: { glyph: GlyphName; tone: 'pass' | 'fail' | 'wait' | 'muted' } } = {
  verified: { glyph: 'fits', tone: 'pass' },
  'on-time': { glyph: 'fits', tone: 'pass' },
  changed: { glyph: 'changed', tone: 'fail' },
  late: { glyph: 'late', tone: 'fail' },
  superseded: { glyph: 'none', tone: 'muted' },
  conflict: { glyph: 'changed', tone: 'wait' },
  confirming: { glyph: 'waiting', tone: 'wait' },
  missing: { glyph: 'none', tone: 'fail' },
  unproven: { glyph: 'none', tone: 'wait' },
  'wrong-key': { glyph: 'changed', tone: 'fail' },
  'unsealed-terms': { glyph: 'none', tone: 'fail' },
  incomplete: { glyph: 'waiting', tone: 'muted' },
  'receipt-altered': { glyph: 'changed', tone: 'fail' },
};

/** The heading of a section that appears in place of the button that opened it. */
export function NextHeading({ children }: { children: ReactNode }) {
  const heading = useTakeOverFocus<HTMLHeadingElement>();
  return (
    <h2 ref={heading} tabIndex={-1}>
      {children}
    </h2>
  );
}

/** Says a result to people who cannot see it appear: the verdict and one sentence, not the whole page. */
export const Announcement = ({ report }: { report: Report | null | undefined }) => (
  <p role="status" className="visually-hidden">
    {report && `${report.verdict.title}. ${report.verdict.summary}`}
  </p>
);

export function Logo() {
  return (
    <svg className="logo" viewBox="0 0 25 25" aria-hidden="true">
      <path
        fill="none"
        stroke="currentColor"
        strokeWidth="4.2"
        strokeLinecap="round"
        d="M7.5 2.5h0M12.5 2.5h0M17.5 2.5h0M2.5 7.5h0M22.5 7.5h0M2.5 12.5h0M22.5 12.5h0M2.5 17.5h0M22.5 17.5h0M7.5 22.5h0M12.5 22.5h0M17.5 22.5h0"
      />
      <path fill="currentColor" d="M15.5 15.5h4v4h-4zM20.5 20.5h4v4h-4z" />
    </svg>
  );
}

export function Notice({
  tone = 'plain',
  title,
  children,
}: {
  tone?: 'plain' | 'fail' | 'wait' | 'pass';
  title?: string;
  children?: ReactNode;
}) {
  const status: { [T in typeof tone]: CheckStatus | null } = {
    plain: null,
    fail: 'fail',
    wait: 'unknown',
    pass: 'pass',
  };
  const mark = status[tone];
  return (
    <div className={`notice ${tone === 'plain' ? '' : `notice--${tone}`}`} role={tone === 'fail' ? 'alert' : undefined}>
      {mark && <Mark status={mark} />}
      <div>
        {title && <strong>{title}</strong>}
        {children}
      </div>
    </div>
  );
}

/** A value that people copy whole, such as a link or an address. */
export function CopyField({ value, label }: { value: string; label: string }) {
  const [copied, copy] = useCopy();
  return (
    <div className="copy">
      <code title={value}>{value}</code>
      <button type="button" onClick={() => copy(value)} aria-label={`Copy ${label}`}>
        {copied ? 'Copied' : 'Copy'}
      </button>
      <span className="visually-hidden" role="status">
        {copied ? `${label} copied` : ''}
      </span>
    </div>
  );
}

export function CopyButton({
  value,
  children,
  className = 'button button--quiet button--small',
}: {
  value: string;
  children: ReactNode;
  className?: string;
}) {
  const [copied, copy] = useCopy();
  return (
    <button type="button" className={className} onClick={() => copy(value)}>
      <span aria-live="polite">{copied ? 'Copied' : children}</span>
    </button>
  );
}

export function Spinner({ label }: { label: string }) {
  return (
    <>
      <span className="spinner" aria-hidden="true" />
      <span className="visually-hidden">{label}</span>
    </>
  );
}
