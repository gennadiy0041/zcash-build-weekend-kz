import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Link } from 'react-router';
import { mergeFiles } from '../../client/files.ts';
import type { LocalFile } from '../../client/files.ts';
import { verifyOnline } from '../../client/verifier.ts';
import { fromUtf8 } from '../../protocol/bytes.ts';
import { fingerprint, parseFingerprint } from '../../protocol/keys.ts';
import { parseReceipt } from '../../protocol/receipt.ts';
import type { Receipt } from '../../protocol/receipt.ts';
import { RECEIPT_PROBLEMS } from '../../protocol/verify.ts';
import { Announcement, CopyField, Notice, Spinner } from '../components/basics.tsx';
import { Field, FileDrop, FileList } from '../components/forms.tsx';
import { ReportView } from '../components/report.tsx';
import { useTakeOverFocus } from '../lib/focus.ts';
import { localTime, zoneOf } from '../lib/format.ts';
import { messageOf, useTitle } from '../lib/hooks.ts';
import { useSession } from '../session.tsx';

export function VerifyPage() {
  useTitle('Verify a file');
  const [receipt, setReceipt] = useState<Receipt | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [files, setFiles] = useState<LocalFile[]>([]);
  const [buyerKey, setBuyerKey] = useState('');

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
    setFiles((current) => mergeFiles(current, rest));
  };

  const takeReceipt = (dropped: LocalFile[]) => {
    take(dropped);
    // A single file in this box was meant as the receipt, so an unsuitable one needs a word.
    const [file] = dropped;
    const parsed = file && dropped.length === 1 ? parseReceipt(decode(file)) : null;
    if (parsed && 'problem' in parsed) setProblem(`${file!.entry.name}: ${RECEIPT_PROBLEMS[parsed.problem]}`);
  };

  return (
    <div className="page">
      <header className="page__head">
        <h1>Verify a file</h1>
        <p>
          Free, without an account. You need the private receipt and the files it belongs to. The files stay on this
          device.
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
                hint="A file that ends in receipt.json. Its documents can come along"
                onFiles={takeReceipt}
              />
            )}
            {problem && <Notice tone="fail" title={problem} />}
            {receipt && (
              <Field
                label="Key of the buyer"
                hint="Optional. Paste the key that the buyer has published. It shows whether the round is really theirs."
                problem={
                  buyerKey.trim() && !parseFingerprint(buyerKey) ? 'A key has 16 characters: 07B4 A30C DBD5 91E4' : null
                }
              >
                {(ids) => (
                  <input
                    {...ids}
                    className="input"
                    value={buyerKey}
                    maxLength={40}
                    spellCheck={false}
                    autoComplete="off"
                    onChange={(event) => setBuyerKey(event.target.value)}
                  />
                )}
              </Field>
            )}
          </section>
          <section>
            <h2>2. Files</h2>
            {receipt && files.length === 0 && (
              <p className="fine">
                This receipt covers {receipt.opening.manifest.documents.map((entry) => entry.name).join(', ')}.
              </p>
            )}
            <FileDrop
              title="Drop the files here."
              hint="They are read on this device and never uploaded"
              onFiles={take}
            />
            {files.length > 0 && (
              <FileList files={files} onRemove={(file) => setFiles(files.filter((other) => other !== file))} />
            )}
          </section>
          <p className="fine">
            No receipt at hand? <Link to="/demo">The demonstration</Link> has one, with original and modified files.
          </p>
        </div>
        <div className="verify__result">
          {receipt ? (
            <Result receipt={receipt} files={files} buyerFingerprint={parseFingerprint(buyerKey)} />
          ) : (
            <Placeholder />
          )}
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
function asReceipt({ entry, bytes }: LocalFile) {
  const name = entry.name.toLowerCase();
  if (!name.endsWith('.json')) return null;
  const parsed = parseReceipt(decode({ entry, bytes }));
  // Any kind of file can be sealed, also one with the ending .json that is no valid JSON.
  return 'problem' in parsed && !name.includes('receipt') ? null : parsed;
}

function ReceiptCard({ receipt, onRemove }: { receipt: Receipt; onRemove: () => void }) {
  const round = receipt.kind === 'round' ? receipt.opening.manifest : receipt.round.manifest;
  const card = useTakeOverFocus<HTMLDivElement>();
  return (
    <div ref={card} className="receipt-card" role="group" aria-label="Receipt" tabIndex={-1}>
      <dl>
        <div>
          <dt>Round</dt>
          <dd>{round.title}</dd>
        </div>
        <div>
          <dt>Buyer</dt>
          <dd>
            {round.buyer.name}
            <small>Key {fingerprint(round.buyer.signingKey)}</small>
          </dd>
        </div>
        {receipt.kind === 'bid' && (
          <div>
            <dt>Supplier</dt>
            <dd>
              {receipt.opening.manifest.supplier.name}
              <small>Key {fingerprint(receipt.opening.manifest.supplier.signingKey)}</small>
            </dd>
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

function Result({
  receipt,
  files,
  buyerFingerprint,
}: {
  receipt: Receipt;
  files: LocalFile[];
  buyerFingerprint: string | null;
}) {
  const { api } = useSession();
  const { data, error } = useQuery({
    // The whole receipt, because two receipts of one record can differ in what they claim and prove.
    queryKey: ['verify', receipt, files.map((file) => `${file.entry.name}/${file.entry.sha256}`), buyerFingerprint],
    queryFn: () =>
      verifyOnline(
        api,
        receipt,
        files.map((file) => file.entry),
        buyerFingerprint,
      ),
    refetchInterval: (query) => (query.state.data?.verdict.code === 'confirming' ? 10_000 : false),
  });
  if (!data && !error) {
    return (
      <p className="loading">
        <Spinner label="" /> Reading the record from Zcash
      </p>
    );
  }
  if (data) {
    return (
      <>
        <Announcement report={data} />
        <ReportView report={data} />
        {data.evidence.scope === 'record' && receipt.auditKey && (
          <Notice tone="wait" title="This receipt can show more">
            <p>
              This server does not follow the round or has not read it yet, so it opened single records only. The
              receipt also contains the audit key of the round. The command line verifier reads every version with it,
              without our server:
            </p>
            <CopyField value="npm run verify -- receipt.json proposal.pdf" label="command" />
          </Notice>
        )}
      </>
    );
  }
  const unknown = 'code' in error && error.code === 'unknown-round';
  return (
    <Notice
      tone={unknown ? 'wait' : 'fail'}
      title={unknown ? 'This server does not follow that round' : messageOf(error)}
    >
      {unknown && (
        <>
          <p>
            The receipt has no delivery proof, so this server cannot find the record.{' '}
            {receipt.auditKey
              ? 'It has the audit key of the round, so the open-source command line verifier can check it:'
              : 'Ask for the final receipt. It is complete when the record is in a block.'}
          </p>
          {receipt.auditKey && <CopyField value="npm run verify -- receipt.json proposal.pdf" label="command" />}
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
