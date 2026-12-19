import { useEffect, useState } from 'react';
import { createBrowserRouter, Link, NavLink, Outlet, RouterProvider, ScrollRestoration, useLocation } from 'react-router';
import { Logo } from './components/basics.tsx';
import { integer } from './lib/format.ts';
import { useStatus } from './session.tsx';
import { DemoPage } from './pages/demo.tsx';
import { HomePage } from './pages/home.tsx';
import { InvitationPage } from './pages/invitation.tsx';
import { NewRoundPage } from './pages/new-round.tsx';
import { NotFoundPage } from './pages/not-found.tsx';
import { RoundPage } from './pages/round.tsx';
import { RoundsPage } from './pages/rounds.tsx';
import { SecurityPage } from './pages/security.tsx';
import { VerifyPage } from './pages/verify.tsx';

const REPOSITORY = 'https://github.com/gennadiy0041/zcash-build-weekend-kz';

const router = createBrowserRouter([
  {
    element: <Shell />,
    children: [
      { path: '/', element: <HomePage /> },
      { path: '/demo', element: <DemoPage /> },
      { path: '/verify', element: <VerifyPage /> },
      { path: '/security', element: <SecurityPage /> },
      { path: '/rounds', element: <RoundsPage /> },
      { path: '/rounds/new', element: <NewRoundPage /> },
      { path: '/rounds/:id', element: <RoundPage /> },
      { path: '/invitation', element: <InvitationPage /> },
      { path: '*', element: <NotFoundPage /> },
    ],
  },
]);

export const App = () => <RouterProvider router={router} />;

function Shell() {
  return (
    <>
      <a className="skip-link" href="#main">
        Skip to content
      </a>
      <Header />
      <main id="main" tabIndex={-1}>
        <Outlet />
      </main>
      <Footer />
      <ScrollRestoration />
    </>
  );
}

const LINKS = [
  { to: '/demo', label: 'Demonstration' },
  { to: '/verify', label: 'Verify' },
  { to: '/security', label: 'Security' },
  { to: '/rounds', label: 'Rounds' },
];

function Header() {
  const [open, setOpen] = useState(false);
  const { pathname } = useLocation();
  useEffect(() => setOpen(false), [pathname]);
  return (
    <header className="top">
      <Link className="brand" to="/">
        <Logo />
        Qalyp Proof
      </Link>
      <button type="button" className="top__menu" aria-expanded={open} aria-controls="navigation" onClick={() => setOpen(!open)}>
        {open ? 'Close' : 'Menu'}
      </button>
      <nav id="navigation" className={open ? 'is-open' : ''} aria-label="Main">
        {LINKS.map(({ to, label }) => (
          <NavLink key={to} to={to}>
            {label}
          </NavLink>
        ))}
        <NetworkStatus />
        <ThemeSwitch />
        <Link className="button button--small" to="/rounds/new">
          Open a round
        </Link>
      </nav>
    </header>
  );
}

function NetworkStatus() {
  const { data, isError } = useStatus();
  const { state, height } = data?.chain ?? { state: 'starting', height: null };
  const ready = !isError && state === 'ready' && height !== null;
  return (
    <span className="network" title="The network that this server reads">
      <i className={ready ? 'is-ready' : ''} aria-hidden="true" />
      {ready ? `Zcash testnet, block ${integer(height)}` : isError ? 'Server not reachable' : 'Connecting to testnet'}
    </span>
  );
}

type Theme = 'light' | 'dark';

function ThemeSwitch() {
  const [theme, setTheme] = useState<Theme>(() => (document.documentElement.dataset['theme'] === 'dark' ? 'dark' : 'light'));
  const toggle = () => {
    const next = theme === 'dark' ? 'light' : 'dark';
    document.documentElement.dataset['theme'] = next;
    localStorage.setItem('qalyp.theme', next);
    setTheme(next);
  };
  return (
    <button type="button" className="switch" role="switch" aria-checked={theme === 'dark'} onClick={toggle}>
      Dark
      <i aria-hidden="true" />
    </button>
  );
}

function Footer() {
  return (
    <footer className="foot">
      <div>
        <Link className="brand" to="/">
          <Logo />
          Qalyp Proof
        </Link>
        <p>Private bids. Verifiable deadlines.</p>
      </div>
      <nav aria-label="Product">
        <Link to="/demo">Demonstration</Link>
        <Link to="/verify">Verify a file</Link>
        <Link to="/rounds">Your rounds</Link>
        <Link to="/#pricing">Pricing</Link>
      </nav>
      <nav aria-label="Trust">
        <Link to="/security">Security and privacy</Link>
        <a href={`${REPOSITORY}/blob/main/docs/PROTOCOL.md`} target="_blank" rel="noreferrer">
          Protocol
        </a>
        <a href={REPOSITORY} target="_blank" rel="noreferrer">
          Source code
        </a>
      </nav>
      <p className="foot__note">
        This release runs on Zcash testnet. Testnet coins have no value, and the test network can be reset. Do not use it
        for a binding tender.
      </p>
    </footer>
  );
}
