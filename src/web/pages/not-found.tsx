import { Link } from 'react-router';
import { useTitle } from '../lib/hooks.ts';

export function NotFoundPage() {
  useTitle('Page not found');
  return (
    <div className="page">
      <header className="page__head">
        <h1>This page does not exist</h1>
        <p>
          The link may be incomplete. Invitation links are long: copy the whole link, including the part after the #
          sign.
        </p>
      </header>
      <div className="actions">
        <Link className="button" to="/">
          Go to the start page
        </Link>
        <Link className="button button--quiet" to="/verify">
          Verify a file
        </Link>
      </div>
    </div>
  );
}
