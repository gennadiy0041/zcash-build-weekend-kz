import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import { createContext, use, useCallback, useEffect, useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import { Api, ApiError } from '../client/api.ts';
import { Buyer } from '../client/buyer.ts';
import { workspace } from './lib/storage.ts';

const api = new Api();

const queries = new QueryClient({
  defaultOptions: {
    queries: {
      // A refusal does not change by asking again. Only a lost connection does.
      retry: (count, error) => count < 2 && error instanceof ApiError && (error.status === 0 || error.status >= 500),
      staleTime: 2_000,
      // Without a network the requests fail and say so. By default they would wait in silence.
      networkMode: 'always',
      refetchOnReconnect: true,
    },
  },
});

type Session = {
  api: Api;
  /** The buyer of this browser, or `null` until a first round or a key file exists. */
  buyer: Buyer | null;
  /** Creates the workspace of this browser when it is needed for the first time. */
  ensureBuyer: () => Buyer;
  /** Switches this browser to the workspace of another secret. */
  switchBuyer: (secret: string) => void;
};

const SessionContext = createContext<Session | null>(null);

const makeBuyer = (secret: string): Buyer => new Buyer(api, secret, window.location.origin);

export function SessionProvider({ children }: { children: ReactNode }) {
  const [buyer, setBuyer] = useState<Buyer | null>(() => {
    const secret = workspace.secret();
    return secret ? makeBuyer(secret) : null;
  });
  const ensureBuyer = useCallback(() => {
    if (buyer) return buyer;
    const created = makeBuyer(workspace.ensure());
    setBuyer(created);
    return created;
  }, [buyer]);
  const switchBuyer = useCallback((secret: string) => {
    workspace.replace(secret);
    queries.clear();
    setBuyer(makeBuyer(secret));
  }, []);
  // Another tab can load a key file. This one must not go on with a key that is no longer stored.
  useEffect(
    () =>
      workspace.follow(() => {
        const secret = workspace.secret();
        queries.clear();
        setBuyer(secret ? makeBuyer(secret) : null);
      }),
    [],
  );
  const session = useMemo(() => ({ api, buyer, ensureBuyer, switchBuyer }), [buyer, ensureBuyer, switchBuyer]);
  return (
    <QueryClientProvider client={queries}>
      <SessionContext value={session}>{children}</SessionContext>
    </QueryClientProvider>
  );
}

export function useSession(): Session {
  const session = use(SessionContext);
  if (!session) throw new Error('SessionProvider is missing');
  return session;
}

export function useStatus() {
  return useQuery({ queryKey: ['status'], queryFn: api.status, refetchInterval: 15_000 });
}

export function usePrices() {
  return useQuery({ queryKey: ['prices'], queryFn: api.prices, staleTime: 5 * 60_000 });
}
