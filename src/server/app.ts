import { serveStatic } from '@hono/node-server/serve-static';
import { Hono } from 'hono';
import type { Context, MiddlewareHandler } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { compress } from 'hono/compress';
import { secureHeaders } from 'hono/secure-headers';
import { z } from 'zod';
import { tokenHash } from '../protocol/keys.ts';
import { key32, LIMITS } from '../protocol/manifest.ts';
import { MEMO_CAPACITY } from '../protocol/memo.ts';
import type { Allowance, ApiProblem, ServerStatus, TransactionPlace } from '../shared/api.ts';
import type { Assistant, Reviews } from './assistant.ts';
import { REVIEW_TEXT } from './assistant.ts';
import { FREE_ROUNDS } from './billing.ts';
import type { Billing } from './billing.ts';
import type { ChainReader } from './chain/reader.ts';
import type { Demo } from './demo.ts';
import type { Logger } from './logger.ts';
import type { Monitor } from './monitor.ts';
import { notFound, Problem } from './problem.ts';
import { DAY_MS, MINUTE_MS, RateLimiter } from './rate-limit.ts';
import type { Relay } from './relay.ts';
import { FREE_INVITATIONS, PAID_INVITATIONS } from './rounds.ts';
import type { Rounds } from './rounds.ts';
import type { InvitationRow, Store } from './store.ts';

/** Encryption adds a nonce, a tag, a JSON index and an encapsulated key. */
const MAX_PACKAGE_BYTES = LIMITS.packageBytes + 64 * 1024;
const MAX_JSON_BYTES = 128 * 1024;

const memo = z.string().min(1).max(MEMO_CAPACITY);
const method = z.enum(['relay', 'wallet']);
/** Ciphertext in base64url. The server cannot check more than its form. */
const sealedText = (max: number) =>
  z
    .string()
    .regex(/^[A-Za-z0-9_-]+$/)
    .max(max);

const publishBody = z.strictObject({
  memo,
  method,
  vault: sealedText(64 * 1024),
  orderId: z.string().max(64).nullable(),
});
const vaultBody = z.strictObject({ vault: sealedText(64 * 1024) });
const inviteBody = z.strictObject({
  accessHash: z.string().regex(/^[0-9a-f]{64}$/),
  wrappedKey: sealedText(512),
  vault: sealedText(4 * 1024),
});
const acceptBody = z.strictObject({ supplierKey: key32 });
const openingHash = z.string().regex(/^[0-9a-f]{64}$/);
const bidBody = z.strictObject({ memo, openingHash, method, automatic: z.boolean() });
const evidenceBody = z.strictObject({ memo, recordAddress: z.string().max(400) });
const orderBody = z.strictObject({ product: z.enum(['round', 'review']) });
const reviewBody = z.strictObject({
  orderId: z.string().max(64),
  text: z.string().trim().min(REVIEW_TEXT.min).max(REVIEW_TEXT.max),
});

export type Services = {
  store: Store;
  monitor: Monitor;
  relay: Relay;
  rounds: Rounds;
  billing: Billing;
  reviews: Reviews;
  assistant: Assistant;
  reader: Pick<ChainReader, 'transaction'>;
  /** The public sample round, or `null` when none was recorded. */
  demo: Demo | null;
  log: Logger;
  /** Folder of the built web application, or `null` when Vite serves it. */
  webRoot: string | null;
  /** Folder with the public sample documents and receipts. */
  samplesRoot: string | null;
  /** Header in which the reverse proxy in front of this server reports the address of the visitor. */
  clientAddressHeader: string | null;
};

type Env = { Variables: { workspace: string; invitation: InvitationRow; owner: string } };

export function createApp(services: Services): Hono<Env> {
  const { store, monitor, relay, rounds, billing, reviews, assistant, reader, demo, log } = services;
  const app = new Hono<Env>();

  // Links carry secrets after `#`. Browsers never put that part into a referrer, and the first
  // header keeps the rest of the address private too.
  const headers = { referrerPolicy: 'no-referrer', xFrameOptions: 'DENY' } as const;
  const application = secureHeaders({
    ...headers,
    contentSecurityPolicy: {
      defaultSrc: ["'none'"],
      scriptSrc: ["'self'"],
      styleSrc: ["'self'"],
      fontSrc: ["'self'"],
      imgSrc: ["'self'", 'data:', 'blob:'],
      // The second one is contacted only when someone asks for a second opinion on a block.
      connectSrc: ["'self'", 'https://api.testnet.zecblock.com'],
      manifestSrc: ["'self'"],
      baseUri: ["'none'"],
      formAction: ["'self'"],
      frameAncestors: ["'none'"],
    },
  });
  // The PDF viewers of some browsers do not work under the policy of the application.
  const samples = secureHeaders(headers);
  app.use((c, next) => (c.req.path.startsWith('/samples/') ? samples : application)(c, next));

  app.onError((error, c) => {
    if (error instanceof Problem) return problem(c, error);
    if (error instanceof z.ZodError) {
      return problem(c, new Problem(422, 'invalid-request', 'The request has missing or unexpected fields.'));
    }
    if (error instanceof SyntaxError) {
      return problem(c, new Problem(400, 'invalid-json', 'The request is not valid JSON.'));
    }
    log.warn('Request failed', error);
    return problem(c, new Problem(500, 'internal', 'Something went wrong on the server. Try again.'));
  });

  const api = new Hono<Env>();
  api.use(async (c, next) => {
    await next();
    c.header('Cache-Control', 'no-store');
  });

  const limited = (perMinute: number, perDay = Infinity): MiddlewareHandler<Env> => {
    const minute = new RateLimiter(perMinute, MINUTE_MS);
    const day = new RateLimiter(perDay, DAY_MS);
    return async (c, next) => {
      const client = clientOf(c, services.clientAddressHeader);
      if (!minute.allow(client)) {
        throw new Problem(429, 'too-many-requests', 'Too many requests. Wait a minute and try again.');
      }
      if (!day.allow(client)) {
        throw new Problem(
          429,
          'too-many-requests',
          'This is enough for one day on a public server. Try again tomorrow.',
        );
      }
      await next();
    };
  };

  const json = bodyLimit({ maxSize: MAX_JSON_BYTES, onError: tooLarge });
  const binary = bodyLimit({ maxSize: MAX_PACKAGE_BYTES, onError: tooLarge });

  /** The token never reaches the database or a log. Its hash is the workspace ID. */
  const asBuyer: MiddlewareHandler<Env> = async (c, next) => {
    c.set('workspace', tokenHash(bearer(c, 1)[0]!));
    await next();
  };
  /** The first part comes from the link, the second one from the browser of the supplier. */
  const asSupplier: MiddlewareHandler<Env> = async (c, next) => {
    const [access, owner] = bearer(c, 2) as [string, string];
    const invitation = store.invitationByAccess(tokenHash(access));
    if (!invitation) throw new Problem(404, 'unknown-invitation', 'This invitation does not exist or was taken back.');
    c.set('invitation', invitation);
    c.set('owner', tokenHash(owner));
    await next();
  };

  // Server -------------------------------------------------------------------------------------

  api.get('/status', (c) => {
    const { clock } = monitor;
    return c.json({
      network: 'testnet',
      chain: {
        state: monitor.state,
        height: clock?.height ?? null,
        blockTime: clock?.blockTime ?? null,
        settledTime: clock?.settledTime ?? null,
        readAt: monitor.lastRead?.toISOString() ?? null,
      },
      // No balance and no number of coins: whoever watched them could tell when a bid is sealed.
      relay: { available: relay.available },
      billing: {
        enabled: billing.enabled,
        freeRounds: FREE_ROUNDS,
        freeInvitations: FREE_INVITATIONS,
        paidInvitations: PAID_INVITATIONS,
      },
      assistant: { available: assistant.available, model: assistant.model, maxCents: assistant.maxCents },
    } satisfies ServerStatus);
  });

  // Buyer --------------------------------------------------------------------------------------

  api.get('/allowance', asBuyer, (c) =>
    c.json({ freeRounds: billing.freeRoundsLeft(c.get('workspace')) } satisfies Allowance),
  );

  api.get('/rounds', asBuyer, (c) => c.json(rounds.list(c.get('workspace'))));

  api.post('/rounds', asBuyer, limited(12, 12), async (c) => c.json(await rounds.createDraft(c.get('workspace')), 201));

  api.get('/rounds/:id', asBuyer, (c) => c.json(rounds.detail(c.get('workspace'), c.req.param('id'))));

  api.put('/rounds/:id/package', asBuyer, limited(20), binary, async (c) => {
    rounds.putPackage(c.get('workspace'), c.req.param('id'), await bytes(c));
    return c.body(null, 204);
  });

  api.get('/rounds/:id/package', asBuyer, (c) => ciphertext(c, rounds.package(c.get('workspace'), c.req.param('id'))));

  api.post('/rounds/:id/seal', asBuyer, limited(20), json, async (c) =>
    c.json(rounds.publish(c.get('workspace'), c.req.param('id'), publishBody.parse(await c.req.json()))),
  );

  api.put('/rounds/:id/vault', asBuyer, json, async (c) => {
    rounds.updateVault(c.get('workspace'), c.req.param('id'), vaultBody.parse(await c.req.json()).vault);
    return c.body(null, 204);
  });

  api.get('/rounds/:id/audit-key', asBuyer, (c) => c.json(rounds.auditKey(c.get('workspace'), c.req.param('id'))));

  api.post('/rounds/:id/invitations', asBuyer, limited(40, 400), json, async (c) =>
    c.json(rounds.invite(c.get('workspace'), c.req.param('id'), inviteBody.parse(await c.req.json())), 201),
  );

  api.delete('/rounds/:id/invitations/:invitation', asBuyer, (c) => {
    rounds.revoke(c.get('workspace'), c.req.param('id'), c.req.param('invitation'));
    return c.body(null, 204);
  });

  api.get('/rounds/:id/proposals/:commitment', asBuyer, (c) =>
    ciphertext(c, rounds.proposal(c.get('workspace'), c.req.param('id'), c.req.param('commitment'))),
  );

  // Supplier -----------------------------------------------------------------------------------

  api.get('/invitation', limited(120), asSupplier, (c) =>
    c.json(rounds.invitation(c.get('invitation'), c.get('owner'))),
  );

  api.get('/invitation/package', asSupplier, (c) => ciphertext(c, rounds.invitationPackage(c.get('invitation'))));

  api.post('/invitation/accept', asSupplier, json, async (c) => {
    rounds.accept(c.get('invitation'), c.get('owner'), acceptBody.parse(await c.req.json()).supplierKey);
    return c.body(null, 204);
  });

  api.put('/invitation/proposals/:commitment', asSupplier, limited(20), binary, async (c) => {
    rounds.putProposal(c.get('invitation'), c.get('owner'), key32.parse(c.req.param('commitment')), await bytes(c));
    return c.body(null, 204);
  });

  api.post('/invitation/bids', asSupplier, limited(20, 120), json, async (c) =>
    c.json(rounds.sealBid(c.get('invitation'), c.get('owner'), bidBody.parse(await c.req.json())), 201),
  );

  // Anyone with a receipt ----------------------------------------------------------------------

  api.post('/evidence', limited(60), json, async (c) => {
    const { memo, recordAddress } = evidenceBody.parse(await c.req.json());
    return c.json(demo?.evidenceFor(memo, recordAddress) ?? rounds.evidenceFor(memo, recordAddress));
  });

  api.get('/demo', (c) => {
    if (!demo) throw notFound('The sample round');
    return c.json(demo.view());
  });

  // Public chain data, so a browser can open a delivery proof on its own.
  const publicTransaction = async (c: Context) => {
    const txid = z
      .string()
      .regex(/^[0-9a-f]{64}$/)
      .parse(c.req.param('txid'));
    const transaction = await reader.transaction(txid);
    if (!transaction) throw notFound('The transaction');
    return transaction;
  };

  api.get('/transactions/:txid', limited(60), async (c) => ciphertext(c, (await publicTransaction(c)).raw));

  api.get('/transactions/:txid/place', limited(60), async (c) => {
    const { height, blockTime } = await publicTransaction(c);
    return c.json({ height, blockTime, tipHeight: monitor.clock?.height ?? height ?? 0 } satisfies TransactionPlace);
  });

  // Payments and reviews -----------------------------------------------------------------------

  api.get('/prices', async (c) => c.json(await billing.prices()));

  api.get('/orders', asBuyer, (c) => c.json(billing.orders(c.get('workspace'))));

  api.post('/orders', asBuyer, limited(12, 60), json, async (c) => {
    const { product } = orderBody.parse(await c.req.json());
    if (product === 'review') reviews.requireBudget();
    return c.json(await billing.createOrder(c.get('workspace'), product), 201);
  });

  api.get('/orders/:id', asBuyer, (c) => c.json(billing.order(c.get('workspace'), c.req.param('id'))));

  api.post('/reviews', asBuyer, limited(6), json, async (c) => {
    const { orderId, text } = reviewBody.parse(await c.req.json());
    return c.json(reviews.start(c.get('workspace'), orderId, text), 202);
  });

  api.get('/reviews/:id', asBuyer, (c) => c.json(reviews.get(c.get('workspace'), c.req.param('id'))));

  api.all('*', () => {
    throw notFound('This address');
  });

  app.route('/api', api);

  if (services.samplesRoot) {
    const root = services.samplesRoot;
    const files = serveStatic({ root, rewriteRequestPath: (path) => path.replace(/^\/samples/, '') });
    app.get('/samples/:folder{documents|round}/*', files);
    app.get('/samples/*', (c) => c.text('Not found', 404));
  }

  if (services.webRoot) {
    const root = services.webRoot;
    app.use(compress());
    app.use('/assets/*', async (c, next) => {
      await next();
      if (c.res.ok) c.header('Cache-Control', 'public, max-age=31536000, immutable');
    });
    app.get('*', serveStatic({ root }));
    // After an update an open page can still ask for a script that is gone.
    app.get('/assets/*', (c) => c.text('Not found', 404));
    // Every other address belongs to the single-page application.
    app.get('*', serveStatic({ root, path: 'index.html' }));
  }
  return app;
}

function bearer(c: Context, parts: number): string[] {
  const tokens = (c.req.header('Authorization') ?? '').replace(/^Bearer /, '').split('.');
  if (tokens.length !== parts || !tokens.every((token) => /^[A-Za-z0-9_-]{43}$/.test(token))) {
    throw new Problem(401, 'no-access', 'This request needs an access key.');
  }
  return tokens;
}

async function bytes(c: Context): Promise<Uint8Array> {
  const body = new Uint8Array(await c.req.arrayBuffer());
  if (body.length < 32) throw new Problem(422, 'empty', 'The encrypted file is empty.');
  return body;
}

function ciphertext(c: Context, body: Uint8Array): Response {
  return c.body(new Uint8Array(body), 200, { 'Content-Type': 'application/octet-stream' });
}

function tooLarge(): never {
  const megabytes = Math.round(LIMITS.packageBytes / 1024 / 1024);
  throw new Problem(413, 'too-large', `All documents together can have at most ${megabytes} MB.`);
}

function problem(c: Context, { status, code, message }: Problem): Response {
  return c.json({ error: { code, message } } satisfies ApiProblem, status);
}

/** Used for rate limits only. It stays in memory and is never stored or logged. */
function clientOf(c: Context, header: string | null): string {
  // In a list the proxy appends the address it saw. Everything before it was written by the client.
  const reported = header ? c.req.header(header)?.split(',').at(-1)?.trim() : undefined;
  if (reported) return reported;
  const incoming = (c.env as { incoming?: { socket?: { remoteAddress?: string } } } | undefined)?.incoming;
  return incoming?.socket?.remoteAddress ?? 'local';
}
