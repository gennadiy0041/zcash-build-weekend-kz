import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Link } from 'react-router';
import type { ListedRound } from '../../client/buyer.ts';
import type { LocalFile } from '../../client/files.ts';
import { Glyph, Notice, Source, Spinner } from '../components/basics.tsx';
import { FileDrop } from '../components/forms.tsx';
import { PhaseTag, TimeLeft } from '../components/round-parts.tsx';
import { Seal } from '../components/seal.tsx';
import { fromUtf8 } from '../../protocol/bytes.ts';
import { localTime, plural } from '../lib/format.ts';
import { messageOf, saveFile, useTitle } from '../lib/hooks.ts';
import { workspace } from '../lib/storage.ts';
import { useSession } from '../session.tsx';

export function RoundsPage() {
  useTitle('Your rounds');
  const { buyer } = useSession();
  const { data, error, isPending } = useQuery({
    queryKey: ['rounds', buyer?.token],
    queryFn: () => buyer!.rounds(),
    enabled: buyer !== null,
    refetchInterval: 12_000,
  });
  const rounds = data ?? [];
  return (
    <div className="page">
      <header className="page__head page__head--row">
        <div>
          <h1>Your rounds</h1>
          <p>Rounds belong to this browser. There is no account, so nobody can look them up by your name.</p>
        </div>
        {rounds.length > 0 && (
          <Link className="button" to="/rounds/new">
            Open a round
          </Link>
        )}
      </header>

      {error && <Notice tone="fail" title={messageOf(error)} />}
      {buyer && isPending && (
        <p className="loading">
          <Spinner label="" /> Loading your rounds
        </p>
      )}
      {(!buyer || (data && rounds.length === 0)) && <Empty />}
      {rounds.length > 0 && <RoundTable rounds={rounds} />}
      <WorkspaceKey />
    </div>
  );
}

function Empty() {
  return (
    <section className="empty">
      <Glyph name="none" className="is-muted" />
      <div>
        <h2>No rounds yet</h2>
        <p>
          Add your requirements, set a deadline and invite up to three suppliers. The first round is free. It takes
          about two minutes, and your documents leave this browser encrypted.
        </p>
        <div className="actions">
          <Link className="button" to="/rounds/new">
            Open your first round
          </Link>
          <Link className="button button--quiet" to="/demo">
            Look at a finished one
          </Link>
        </div>
      </div>
    </section>
  );
}

function RoundTable({ rounds }: { rounds: ListedRound[] }) {
  return (
    <div className="table-scroll">
      <table className="round-table">
        <thead>
          <tr>
            <th scope="col">Round</th>
            <th scope="col">Deadline</th>
            <th scope="col">Sealed bids</th>
            <th scope="col">Status</th>
          </tr>
        </thead>
        <tbody>
          {rounds.map((round) => (
            <tr key={round.id}>
              <th scope="row">
                <Seal value={round.commitment} />
                <div>
                  <Link to={`/rounds/${round.id}`}>{round.terms.title}</Link>
                  <small>{plural(round.terms.documents.length, 'document')}</small>
                </div>
              </th>
              <td>
                {localTime(round.deadline)}
                <small>
                  <TimeLeft deadline={round.deadline} phase={round.phase} />
                </small>
              </td>
              <td>
                {round.read ? `${round.sealedSuppliers} of ${round.invitations}` : 'Not read yet'}
                <small>{round.read ? <Source from="zcash" /> : 'The server is reading Zcash'}</small>
              </td>
              <td>
                <PhaseTag phase={round.phase} sealed={round.seal.progress === 'recorded'} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** Backup and restore. Losing the key means losing the ability to open proposals. */
function WorkspaceKey() {
  const { buyer, switchBuyer } = useSession();
  const [message, setMessage] = useState<'switched' | 'invalid' | null>(null);
  /** Another workspace that waits for a yes, because the key of the current one would be lost. */
  const [pending, setPending] = useState<string | null>(null);
  const save = () => saveFile('qalyp-workspace-key.json', workspace.keyFile());
  const switchTo = (secret: string) => {
    switchBuyer(secret);
    setPending(null);
    setMessage('switched');
  };
  const take = ([file]: LocalFile[]) => {
    const secret = file ? workspace.readKeyFile(textOf(file)) : null;
    setPending(null);
    if (!secret) setMessage('invalid');
    else if (buyer && secret !== workspace.secret()) setPending(secret);
    else switchTo(secret);
  };
  return (
    <details className="workspace-key">
      <summary>Key file for this workspace</summary>
      <div>
        <p>
          The key that opens your rounds and the proposals sent to you exists only in this browser. Save the key file if
          you want to use another browser, or if this one may be cleared. Anyone with the file can read your rounds.
        </p>
        <div className="workspace-key__actions">
          <button type="button" className="button button--quiet" disabled={!buyer} onClick={save}>
            Save the key file
          </button>
          <FileDrop
            title="Drop a key file to switch to its workspace."
            hint="Read on this device"
            multiple={false}
            accept="application/json,.json"
            onFiles={take}
          />
        </div>
        {pending && (
          <Notice tone="wait" title="This browser already has a workspace">
            <p>
              Switching removes its key from this browser. Without a saved key file nobody can open its rounds,
              proposals and paid orders again.
            </p>
            <div className="actions">
              <button type="button" className="button" onClick={save}>
                Save the current key file
              </button>
              <button type="button" className="button button--quiet" onClick={() => switchTo(pending)}>
                Switch now
              </button>
              <button type="button" className="button button--quiet" onClick={() => setPending(null)}>
                Cancel
              </button>
            </div>
          </Notice>
        )}
        {message === 'switched' && <Notice tone="pass" title="The workspace was opened in this browser." />}
        {message === 'invalid' && <Notice tone="fail" title="This is not a Qalyp Proof key file." />}
      </div>
    </details>
  );
}

function textOf(file: LocalFile): string {
  try {
    return fromUtf8(file.bytes);
  } catch {
    return '';
  }
}
