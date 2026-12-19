import { useMemo } from 'react';
import { clockTime } from '../lib/format.ts';

/** Share of the width before the deadline. The rest is the zone where bids are late. */
const DEADLINE_AT = 0.88;

export type Scale = {
  start: number;
  deadline: number;
  position: (time: number) => number;
  ticks: { time: number; label: string }[];
};

const STEPS = [
  60,
  300,
  900,
  1_800,
  3_600,
  3 * 3_600,
  6 * 3_600,
  12 * 3_600,
  86_400,
  2 * 86_400,
  7 * 86_400,
  14 * 86_400,
  30 * 86_400,
];

/** Fits all records and the deadline into one line that every row shares. */
export function useScale(times: (number | null)[], deadline: number): Scale {
  const known = times.filter((time): time is number => time !== null);
  const key = known.join();
  return useMemo(() => {
    const first = Math.min(...known, deadline - 60);
    const span = Math.max(deadline - first, 60);
    const start = first - span * 0.04;
    const latest = Math.max(...known, deadline);
    const perSecond = DEADLINE_AT / (deadline - start);
    // Late records are squeezed into the zone after the deadline when they are very late.
    const lateSecond = Math.min(perSecond, ((1 - DEADLINE_AT) * 0.6) / Math.max(latest - deadline, 1));
    const position = (time: number) =>
      time <= deadline ? (time - start) * perSecond : DEADLINE_AT + 0.02 + (time - deadline) * lateSecond;

    const step = STEPS.find((candidate) => span / candidate <= 5) ?? STEPS.at(-1)!;
    const offset = new Date(deadline * 1000).getTimezoneOffset() * 60;
    const ticks: Scale['ticks'] = [];
    for (let time = Math.ceil((start - offset) / step) * step + offset; time < deadline; time += step) {
      // Leave room for the label of the deadline itself.
      if (position(time) < 0.6) ticks.push({ time, label: step >= 86_400 ? dayOf(time) : clockTime(time) });
    }
    return { start, deadline, position, ticks };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, deadline]);
}

const dayOf = (time: number): string =>
  new Date(time * 1000).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });

/** Positions are set through the style object, which the content security policy allows. */
const at = (position: number) => (element: HTMLElement | null) => {
  element?.style.setProperty('left', `${(position * 100).toFixed(3)}%`);
};

export function TimelineAxis({ scale }: { scale: Scale }) {
  return (
    <div className="timeline timeline--axis">
      <b>Timeline</b>
      {scale.ticks.map((tick) => (
        <span key={tick.time} ref={at(scale.position(tick.time))}>
          {tick.label}
        </span>
      ))}
      <span className="timeline__deadline-label" ref={at(DEADLINE_AT)}>
        Deadline {clockTime(scale.deadline)}
      </span>
      <i className="timeline__cut" ref={at(DEADLINE_AT)} />
    </div>
  );
}

export type TimelineMark = { time: number; kind: 'counts' | 'replaced' | 'late' };

const KIND_TEXT = { counts: 'Counts', replaced: 'Replaced', late: 'Late' } as const;

export function Timeline({ scale, marks, empty }: { scale: Scale; marks: TimelineMark[]; empty: string }) {
  return (
    <div className="timeline">
      <i className="timeline__cut" ref={at(DEADLINE_AT)} />
      {marks.length === 0 && <span className="timeline__empty">{empty}</span>}
      {marks.map((mark) => (
        <i
          key={`${mark.time}-${mark.kind}`}
          ref={at(scale.position(mark.time))}
          className={`timeline__mark ${mark.kind === 'counts' ? '' : `timeline__mark--${mark.kind}`}`}
          role="img"
          aria-label={`${KIND_TEXT[mark.kind]}, ${new Date(mark.time * 1000).toLocaleString('en-GB')}`}
          title={new Date(mark.time * 1000).toLocaleString('en-GB')}
        />
      ))}
    </div>
  );
}
