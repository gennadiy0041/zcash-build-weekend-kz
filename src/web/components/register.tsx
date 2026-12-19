import type { ReactNode } from 'react';
import type { RankedBid } from '../../protocol/records.ts';
import { duration } from '../../protocol/verify.ts';
import type { Provenance, Report, VerdictCode } from '../../protocol/verify.ts';
import { integer, localTime } from '../lib/format.ts';
import { Glyph, Source, VERDICT_LOOK } from './basics.tsx';
import type { GlyphName } from './basics.tsx';
import { Seal } from './seal.tsx';
import { Timeline, TimelineAxis, useScale } from './timeline.tsx';
import type { TimelineMark } from './timeline.tsx';

export type Outcome = { glyph: GlyphName; tone: string; title: string; note: string };

export type RegisterRow = {
  id: string;
  name: string;
  note: string;
  marks: TimelineMark[];
  /** Text in place of the marks when there are none. */
  empty: string;
  record: { seal: string; time: number; height: number; faded: boolean } | null;
  outcome: Outcome;
  /** The buyer's own line has no details to open. */
  fixed?: boolean;
};

/** The button that opens a row, so the focus can return to it. */
export const rowButtonId = (id: string): string => `participant-${id}`;

/** Timeline marks of one supplier, in the order in which the records arrived. */
export const marksOf = (bids: readonly RankedBid[]): TimelineMark[] =>
  bids.flatMap((bid) =>
    bid.blockTime === null
      ? []
      : [
          {
            time: bid.blockTime,
            kind: bid.standing === 'effective' ? 'counts' : bid.standing === 'late' ? 'late' : 'replaced',
          },
        ],
  );

/** The record that counts, or the latest one when none counts. */
export function recordOf(bids: readonly RankedBid[]): RegisterRow['record'] {
  const counts = bids.find((bid) => bid.standing === 'effective');
  const shown = counts ?? bids.at(-1);
  if (!shown?.blockTime || !shown.height) return null;
  return { seal: shown.record.commitment, time: shown.blockTime, height: shown.height, faded: !counts };
}

/** What the records alone say about a supplier, before any file was opened. */
export function outcomeOfRecords(bids: readonly RankedBid[], deadline: number): Outcome | null {
  if (bids.some((bid) => bid.standing === 'effective')) {
    const revised = bids.filter((bid) => bid.standing === 'superseded').length;
    const note = revised === 0 ? 'One version' : `Revised ${revised === 1 ? 'once' : `${revised} times`}`;
    return { glyph: 'fits', tone: 'is-pass', title: 'Sealed on time', note };
  }
  const late = bids.find((bid) => bid.standing === 'late');
  return late
    ? {
        glyph: 'late',
        tone: 'is-fail',
        title: 'After the deadline',
        note: `Late by ${duration(late.blockTime! - deadline)}`,
      }
    : null;
}

export function outcomeOfReport({ verdict }: Report): Outcome {
  const { glyph, tone } = VERDICT_LOOK[verdict.code];
  const notes: { [code in VerdictCode]?: string } = {
    verified: 'Files match the seal',
    confirming: 'Fewer than 10 confirmations',
  };
  return { glyph, tone: `is-${tone}`, title: verdict.title, note: notes[verdict.code] ?? 'See the result' };
}

/**
 * All participants of a round on one shared timeline. The columns are grouped by the source of
 * their facts, and the deadline is a single line through every row.
 */
export function Register({
  rows,
  deadline,
  since,
  selected = null,
  onSelect,
  children,
  people,
}: {
  rows: readonly RegisterRow[];
  /** Where the first column comes from: names are never read from Zcash. */
  people: { from: Provenance; text: string; short: string };
  deadline: number;
  /** Start of the timeline while there are no records yet. */
  since?: number;
  selected?: string | null;
  onSelect?: (id: string) => void;
  children?: ReactNode;
}) {
  const times = rows.flatMap((row) => row.marks.map((mark) => mark.time));
  const scale = useScale(times.length === 0 && since ? [since] : times, deadline);
  return (
    <div className="register-scroll">
      <table className="register">
        <colgroup>
          <col />
          <col />
          <col />
          <col />
        </colgroup>
        <thead>
          <tr className="register__sources">
            <th>
              <span className={people.from === 'server' ? 'group group--server' : 'group'}>{people.text}</span>
            </th>
            <th colSpan={2}>
              <span className="group group--zcash">Zcash, read by this server</span>
            </th>
            <th>
              <span className="group">Computed on this device</span>
            </th>
          </tr>
          <tr>
            <th scope="col">Participant</th>
            <th scope="col" className="register__axis">
              <TimelineAxis scale={scale} />
            </th>
            <th scope="col">Record</th>
            <th scope="col">Result</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => {
            const open = onSelect && !row.fixed ? () => onSelect(row.id) : undefined;
            return (
              <tr
                key={row.id}
                className={open ? 'register__row' : undefined}
                aria-current={row.id === selected || undefined}
                onClick={open}
              >
                <th scope="row">
                  {open ? (
                    <button
                      type="button"
                      id={rowButtonId(row.id)}
                      aria-expanded={row.id === selected}
                      onClick={(event) => {
                        event.stopPropagation();
                        open();
                      }}
                    >
                      {row.name}
                    </button>
                  ) : (
                    <b>{row.name}</b>
                  )}
                  <small>{row.note}</small>
                  <span className="only-narrow">
                    <Source from={people.from}>{people.short}</Source>
                  </span>
                </th>
                <td className="lane">
                  <Timeline scale={scale} marks={row.marks} empty={row.empty} />
                </td>
                <td>
                  {row.record ? <Record record={row.record} /> : <span className="is-muted">None</span>}
                  <span className="only-narrow">
                    <Source from="zcash">Zcash</Source>
                  </span>
                </td>
                <td>
                  <div className="outcome">
                    <Glyph name={row.outcome.glyph} className={row.outcome.tone} />
                    <div>
                      <b>{row.outcome.title}</b>
                      <small>{row.outcome.note}</small>
                    </div>
                  </div>
                  <span className="only-narrow">
                    <Source from="device">This device</Source>
                  </span>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {children}
      <ul className="legend" aria-label="Legend">
        <li>
          <i className="timeline__mark" /> Counts
        </li>
        <li>
          <i className="timeline__mark timeline__mark--replaced" /> Replaced
        </li>
        <li>
          <i className="timeline__mark timeline__mark--late" /> Late
        </li>
      </ul>
    </div>
  );
}

function Record({ record }: { record: NonNullable<RegisterRow['record']> }) {
  return (
    <div className="record">
      <Seal value={record.seal} tone={record.faded ? 'faded' : 'ink'} />
      <div>
        <time dateTime={new Date(record.time * 1000).toISOString()}>{localTime(record.time)}</time>
        <small>Block {integer(record.height)}</small>
      </div>
    </div>
  );
}
