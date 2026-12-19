import { useEffect, useRef, useState } from 'react';
import {
  createBrowserRouter,
  Link,
  NavLink,
  Outlet,
  RouterProvider,
  ScrollRestoration,
  useLocation,
} from 'react-router';
import { Logo } from './components/basics.tsx';
import { integer } from './lib/format.ts';
import { theme } from './lib/storage.ts';
import { useStatus } from './session.tsx';
import { HomePage } from './pages/home.tsx';

const REPOSITORY = 'https://github.com/gennadiy0041/zcash-build-weekend-kz';

/** Pages are loaded when somebody opens them. The start page stays small that way. */
const router = createBrowserRouter([
  {
    element: <Shell />,
    HydrateFallback: () => null,
    ErrorBoundary: Broken,
    children: [
      { path: '/', element: <HomePage /> },
      { path: '/demo', lazy: async () => ({ Component: (await import('./pages/demo.tsx')).DemoPage }) },
      { path: '/verify', lazy: async () => ({ Component: (await import('./pages/verify.tsx')).VerifyPage }) },
      { path: '/review', lazy: async () => ({ Component: (await import('./pages/review.tsx')).ReviewPage }) },
      { path: '/security', lazy: async () => ({ Component: (await import('./pages/security.tsx')).SecurityPage }) },
      { path: '/rounds', lazy: async () => ({ Component: (await import('./pages/rounds.tsx')).RoundsPage }) },
      { path: '/rounds/new', lazy: async () => ({ Component: (await import('./pages/new-round.tsx')).NewRoundPage }) },
      { path: '/rounds/:id', lazy: async () => ({ Component: (await import('./pages/round.tsx')).RoundPage }) },
      {
        path: '/invitation',
        lazy: async () => ({ Component: (await import('./pages/invitation.tsx')).InvitationPage }),
      },
      { path: '*', lazy: async () => ({ Component: (await import('./pages/not-found.tsx')).NotFoundPage }) },
    ],
  },
]);

export const App = () => <RouterProvider router={router} />;

function Shell() {
  const { pathname } = useLocation();
  const shown = useRef(pathname);
  useEffect(() => {
    if (shown.current === pathname) return;
    shown.current = pathname;
    // A new page starts at its heading, also for people who use a keyboard or a screen reader.
    const heading = document.querySelector<HTMLElement>('main h1') ?? document.querySelector<HTMLElement>('main');
    if (!heading) return;
    heading.tabIndex = -1;
    heading.focus({ preventScroll: true });
  }, [pathname]);
  return (
    <>
      <a
        className="skip-link"
        href="#main"
        onClick={(event) => {
          // Following the link would replace the part of the address that holds an invitation secret.
          event.preventDefault();
          document.getElementById('main')?.focus();
        }}
      >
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

/** Shown when a page fails, for example because an open tab is older than the server. */
function Broken() {
  return (
    <main className="page">
      <header className="page__head">
        <h1>This page could not be shown</h1>
        <p>Reload it. Your keys and receipts are stored in this browser and are not affected.</p>
      </header>
      <div className="actions">
        <button type="button" className="button" onClick={() => window.location.reload()}>
          Reload the page
        </button>
        <a className="button button--quiet" href="/">
          Go to the start page
        </a>
      </div>
    </main>
  );
}

const LINKS = [
  { to: '/demo', label: 'Demonstration' },
  { to: '/verify', label: 'Verify' },
  { to: '/review', label: 'Review' },
  { to: '/security', label: 'Security' },
  { to: '/rounds', label: 'Rounds' },
];

function Header() {
  const [open, setOpen] = useState(false);
  return (
    <header className="top" onKeyDown={(event) => event.key === 'Escape' && setOpen(false)}>
      <Link className="brand" to="/">
        <Logo />
        Qalyp Proof
      </Link>
      <NetworkTrouble />
      <button
        type="button"
        className="top__menu"
        aria-expanded={open}
        aria-controls="navigation"
        onClick={() => setOpen(!open)}
      >
        {open ? 'Close' : 'Menu'}
      </button>
      <nav id="navigation" className={open ? 'is-open' : ''} aria-label="Main">
        {LINKS.map(({ to, label }) => (
          <NavLink key={to} to={to} onClick={() => setOpen(false)}>
            {label}
          </NavLink>
        ))}
        <NetworkStatus />
        <ThemeSwitch />
        <Link className="button button--small" to="/rounds/new" onClick={() => setOpen(false)}>
          Open a round
        </Link>
      </nav>
    </header>
  );
}

/** On a phone the state of the network is inside the closed menu, so trouble needs a place outside. */
function NetworkTrouble() {
  const { data, isError } = useStatus();
  if (!isError && data?.chain.state !== 'offline') return null;
  return <span className="top__trouble">{isError ? 'No connection' : 'Zcash not reachable'}</span>;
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

function ThemeSwitch() {
  const [chosen, setChosen] = useState(theme.read);
  const toggle = () => {
    const next = chosen === 'dark' ? 'light' : 'dark';
    document.documentElement.dataset['theme'] = next;
    theme.write(next);
    setChosen(next);
  };
  return (
    <button type="button" className="switch" role="switch" aria-checked={chosen === 'dark'} onClick={toggle}>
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
        This release runs on Zcash testnet. Testnet coins have no value, and the test network can be reset. Do not use
        it for a binding tender.
      </p>
    </footer>
  );
}
