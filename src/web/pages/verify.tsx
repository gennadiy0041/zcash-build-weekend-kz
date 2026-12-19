import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Link } from 'react-router';
import type { LocalFile } from '../../client/files.ts';
import { verifyOnline } from '../../client/verifier.ts';
import { fromUtf8 } from '../../protocol/bytes.ts';
import { parseReceipt } from '../../protocol/receipt.ts';
import type { Receipt } from '../../protocol/receipt.ts';
import { RECEIPT_PROBLEMS } from '../../protocol/verify.ts';
import { CopyField, Notice, Spinner } from '../components/basics.tsx';
import { FileDrop, FileList } from '../components/forms.tsx';
import { ReportView } from '../components/report.tsx';
import { localTime, zoneOf } from '../lib/format.ts';
import { messageOf, useTitle } from '../lib/hooks.ts';
import { useSession } from '../session.tsx';

export function VerifyPage() {
  useTitle('Verify a file');
  const [receipt, setReceipt] = useState<Receipt | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [files, setFiles] = useState<LocalFile[]>([]);

  /** People drop everything at once, so a receipt is recognised wherever it lands. */
  const take = (dropped: LocalFile[]) => {
    const rest: LocalFile[] = [];
    setProblem(null);
    for (const file of dropped) {
      const found = asReceipt(file);
      if (found === null) rest.push(file);
      else if ('problem' in found) setProblem(`${file.entry.name}: ${RECEIPT_PROBLEMS[found.problem]}`);
      else setReceipt(found);
    }
    setFiles((current) => {
      const names = new Set(rest.map((file) => file.entry.name));
      return [...current.filter((file) => !names.has(file.entry.name)), ...rest];
    });
  };

  const takeReceipt = ([file]: LocalFile[]) => {
    if (!file) return;
    const parsed = parseReceipt(decode(file));
    if ('problem' in parsed) {
      setReceipt(null);
      setProblem(`${file.entry.name}: ${RECEIPT_PROBLEMS[parsed.problem]}`);
    } else {
      setProblem(null);
      setReceipt(parsed);
    }
  };

  return (
    <div className="page">
      <header className="page__head">
        <h1>Verify a file</h1>
        <p>
          Free, without an account. You need the private receipt and the files it belongs to. The files stay on this device.
        </p>
      </header>
      <div className="verify">
        <div className="verify__inputs">
          <section>
            <h2>1. Receipt</h2>
            {receipt ? (
              <ReceiptCard receipt={receipt} onRemove={() => setReceipt(null)} />
            ) : (
              <FileDrop
                title="Drop the receipt here."
                hint="A file that ends in receipt.json"
                multiple={false}
                accept="application/json,.json"
                onFiles={takeReceipt}
              />
            )}
            {problem && <Notice tone="fail" title={problem} />}
          </section>
          <section>
            <h2>2. Files</h2>
            {receipt && files.length === 0 && (
              <p className="fine">
                This receipt covers {receipt.opening.manifest.documents.map((entry) => entry.name).join(', ')}.
              </p>
            )}
            <FileDrop title="Drop the files here." hint="They are read on this device and never uploaded" onFiles={take} />
            {files.length > 0 && (
              <FileList files={files} onRemove={(file) => setFiles(files.filter((other) => other !== file))} />
            )}
          </section>
          <p className="fine">
            No receipt at hand? <Link to="/demo">The demonstration</Link> has one, with original and modified files.
          </p>
        </div>
        <div className="verify__result">
          {receipt ? <Result receipt={receipt} files={files} /> : <Placeholder />}
        </div>
      </div>
    </div>
  );
}

const decode = (file: LocalFile): string => {
  try {
    return fromUtf8(file.bytes);
  } catch {
    return '';
  }
};

/** Reads a dropped file as a receipt. `null` means that it is an ordinary document. */
function asReceipt(file: LocalFile) {
  if (!file.entry.name.toLowerCase().endsWith('.json')) return null;
  const parsed = parseReceipt(decode(file));
  return 'problem' in parsed && parsed.problem === 'not-a-receipt' ? null : parsed;
}

function ReceiptCard({ receipt, onRemove }: { receipt: Receipt; onRemove: () => void }) {
  const round = receipt.kind === 'round' ? receipt.opening.manifest : receipt.round.manifest;
  return (
    <div className="receipt-card">
      <dl>
        <div>
          <dt>Round</dt>
          <dd>{round.title}</dd>
        </div>
        <div>
          <dt>Buyer</dt>
          <dd>{round.buyer.name}</dd>
        </div>
        {receipt.kind === 'bid' && (
          <div>
            <dt>Supplier</dt>
            <dd>{receipt.opening.manifest.supplier.name}</dd>
          </div>
        )}
        <div>
          <dt>Deadline</dt>
          <dd>
            {localTime(round.deadline)} {zoneOf(round.deadline)}
          </dd>
        </div>
      </dl>
      <button type="button" className="link-button" onClick={onRemove}>
        Use another receipt
      </button>
    </div>
  );
}

function Result({ receipt, files }: { receipt: Receipt; files: LocalFile[] }) {
  const { api } = useSession();
  const { data, error, isPending } = useQuery({
    queryKey: ['verify', receipt.memo, files.map((file) => `${file.entry.name}/${file.entry.sha256}`)],
    queryFn: () => verifyOnline(api, receipt, files.map((file) => file.entry)),
    // Keep the last result on screen while files change or confirmations arrive.
    placeholderData: (previous) => previous,
    refetchInterval: (query) => (query.state.data?.verdict.code === 'confirming' ? 10_000 : false),
  });
  if (data) return <ReportView report={data} />;
  if (isPending) {
    return (
      <p className="loading">
        <Spinner label="" /> Reading the record from Zcash
      </p>
    );
  }
  const unknown = 'code' in error && error.code === 'unknown-round';
  return (
    <Notice tone={unknown ? 'wait' : 'fail'} title={unknown ? 'This server does not follow that round' : messageOf(error)}>
      {unknown && (
        <>
          <p>
            The receipt has no delivery proof, so this server cannot find the record. Ask for the final receipt, or check it
            with the open-source command line verifier:
          </p>
          <CopyField value="npm run verify -- receipt.json proposal.pdf" label="command" />
        </>
      )}
    </Notice>
  );
}

function Placeholder() {
  return (
    <div className="placeholder">
      <h2>Four separate answers</h2>
      <p>A single score would hide which part failed, so each check stands alone.</p>
      <dl>
        <div>
          <dt>Document integrity</dt>
          <dd>Are these files byte for byte the sealed ones?</dd>
        </div>
        <div>
          <dt>Blockchain inclusion</dt>
          <dd>Is the seal in a Zcash block, and how deep?</dd>
        </div>
        <div>
          <dt>Deadline compliance</dt>
          <dd>Is the time of that block before the deadline that was sealed with the round?</dd>
        </div>
        <div>
          <dt>Identity</dt>
          <dd>Did the key that accepted the invitation sign it? Who holds the key stays your question to answer.</dd>
        </div>
      </dl>
    </div>
  );
}
