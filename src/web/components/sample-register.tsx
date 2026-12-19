import { useQuery } from '@tanstack/react-query';
import { useMemo } from 'react';
import { readInbox, termsOf } from '../../protocol/records.ts';
import type { DemoRound } from '../../shared/api.ts';
import { plural } from '../lib/format.ts';
import { useSession } from '../session.tsx';
import { marksOf, outcomeOfRecords, recordOf, Register } from './register.tsx';
import type { RegisterRow } from './register.tsx';

/** The round in the folder `demo`, with records that were really sent to Zcash testnet. */
export function useSampleRound() {
  const { api } = useSession();
  return useQuery({
    queryKey: ['demo'],
    queryFn: api.demo,
    staleTime: Infinity,
    // The first answer may be saved evidence. Ask again until the server has read Zcash.
    refetchInterval: (query) => (query.state.data?.evidence.source === 'snapshot' ? 4_000 : false),
  });
}

const PEOPLE = { from: 'receipt', text: 'From the published files', short: 'Published files' } as const;
const NOTHING = { glyph: 'none', tone: 'is-muted', title: 'No record', note: 'Nothing to verify' } as const;

/** All participants of the sample round on one timeline, as its records on the chain show them. */
export function SampleRegister({ demo }: { demo: DemoRound }) {
  const { manifest } = demo.round.receipt.opening;
  const rows = useMemo((): RegisterRow[] => {
    const inbox = readInbox(demo.evidence, termsOf(demo.round.receipt.opening));
    const sealed = inbox.roundRecord;
    const buyer: RegisterRow = {
      id: 'requirements',
      name: manifest.buyer.name,
      note: 'Buyer, sealed requirements',
      marks: sealed?.blockTime ? [{ time: sealed.blockTime, kind: 'counts' }] : [],
      empty: 'Nothing recorded',
      record:
        sealed?.blockTime && sealed.height
          ? { seal: sealed.record.commitment, time: sealed.blockTime, height: sealed.height, faded: false }
          : null,
      outcome: sealed ? { glyph: 'fits', tone: 'is-pass', title: 'Sealed', note: 'Fixed for both sides' } : NOTHING,
      fixed: true,
    };
    const suppliers = demo.suppliers.map(({ name, bids }): RegisterRow => {
      const key = bids[0]?.receipt.opening.manifest.supplier.signingKey;
      const records = key ? (inbox.bids.get(key) ?? []) : [];
      return {
        id: name,
        name,
        note: plural(records.length, 'record'),
        marks: marksOf(records),
        empty: 'Nothing recorded',
        record: recordOf(records),
        outcome: outcomeOfRecords(records, manifest.deadline) ?? NOTHING,
        fixed: true,
      };
    });
    return [buyer, ...suppliers];
  }, [demo, manifest]);
  return <Register people={PEOPLE} rows={rows} deadline={manifest.deadline} />;
}
