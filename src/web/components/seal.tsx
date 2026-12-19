import { useMemo } from 'react';
import { countDifferences, DOTS_PER_ROW, dotsOf, rowsOf } from '../../protocol/dots.ts';
import type { Dot } from '../../protocol/dots.ts';

const CELL = 10;

const cellOf = (index: number) => ({ x: (index % DOTS_PER_ROW) * CELL, y: Math.floor(index / DOTS_PER_ROW) * CELL });

/** One path for all dots of a kind. A line of no length with a round cap draws as a circle. */
const circles = (dots: Dot[], wanted: Dot): string =>
  dots.map((dot, index) => (dot === wanted ? `M${cellOf(index).x + 5} ${cellOf(index).y + 5}h0` : '')).join('');

const squares = (dots: Dot[], wanted: Dot, side: number): string => {
  const inset = (CELL - side) / 2;
  return dots
    .map((dot, index) =>
      dot === wanted ? `M${cellOf(index).x + inset} ${cellOf(index).y + inset}h${side}v${side}h${-side}z` : '',
    )
    .join('');
};

/**
 * A 256-bit seal as 16 by 16 dots. With `recorded`, bits that fit the recorded seal stay round
 * and bits that do not fit become squares: filled when the file has one too many, hollow when
 * one is missing.
 */
export function Seal({
  value,
  recorded,
  tone = 'ink',
  label,
}: {
  value: string;
  recorded?: string;
  tone?: 'ink' | 'pass' | 'faded';
  label?: string;
}) {
  const dots = useMemo(() => dotsOf(value, recorded), [value, recorded]);
  return (
    <div className={`seal ${tone === 'ink' ? '' : `seal--${tone}`}`}>
      <svg
        viewBox="0 0 160 160"
        role={label ? 'img' : undefined}
        aria-label={label}
        aria-hidden={label ? undefined : true}
      >
        <g fill="none" strokeLinecap="round">
          <path className="off" d={circles(dots, 'off')} strokeWidth="1.5" />
          <path className="on" d={circles(dots, 'on')} strokeWidth="7" />
        </g>
        <path className="extra" d={squares(dots, 'extra', 6.4)} />
        <path className="lost" d={squares(dots, 'lost', 5.2)} strokeWidth="1.2" />
      </svg>
    </div>
  );
}

/** The large seal of the demonstration. Dots turn into squares in a diagonal wave. */
export function SealField({ value, recorded }: { value: string; recorded: string }) {
  const dots = dotsOf(value, recorded);
  const rows = rowsOf(value);
  const recordedRows = rowsOf(recorded);
  const different = countDifferences(value, recorded);
  return (
    <div
      className="seal-field"
      role="img"
      aria-label={
        different === 0
          ? 'All 256 dots of this copy match the recorded seal.'
          : `${different} of 256 dots of this copy differ from the recorded seal.`
      }
    >
      {rows.map((row, line) => [
        ...dots
          .slice(line * DOTS_PER_ROW, (line + 1) * DOTS_PER_ROW)
          .map((dot, column) => (
            <i
              key={`${line}-${column}`}
              className={dot}
              ref={(cell) => cell?.style.setProperty('--d', String(line + column))}
            />
          )),
        <code key={line} aria-hidden="true">
          {[...row].map((digit, position) =>
            digit === recordedRows[line]![position] ? digit : <b key={position}>{digit}</b>,
          )}
        </code>,
      ])}
    </div>
  );
}
