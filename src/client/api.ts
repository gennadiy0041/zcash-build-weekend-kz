import type {
  Allowance,
  ApiProblem,
  DemoRound,
  EvidenceResponse,
  InvitationDetail,
  OrderView,
  PriceList,
  Product,
  ReviewResponse,
  RoundDetail,
  RoundDraft,
  RoundSummary,
  SealView,
  ServerStatus,
  TransactionPlace,
} from '../shared/api.ts';

/** A refusal from the server, with a message that can be shown as it is. */
export class ApiError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
  }
}

/**
 * Sends a request once more when its answer was lost. Only for requests that the server
 * recognises, because then the first one may have worked.
 */
export async function repeatWhenLost<T>(request: () => Promise<T>, attempts = 3): Promise<T> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await request();
    } catch (error) {
      const lost = error instanceof ApiError && error.status === 0;
      if (!lost || attempt >= attempts) throw error;
      await new Promise((resolve) => setTimeout(resolve, attempt * 700));
    }
  }
}

type Body = { json: unknown } | { bytes: Uint8Array };

/** Typed access to the HTTP API. Nothing readable about a round or a bid passes through it. */
export class Api {
  readonly #origin: string;
  readonly #fetch: typeof fetch;

  constructor(origin = '', fetcher: typeof fetch = (input, init) => fetch(input, init)) {
    this.#origin = origin;
    this.#fetch = fetcher;
  }

  async #send(method: string, path: string, token?: string, body?: Body): Promise<Response> {
    const headers: Record<string, string> = {};
    if (token) headers['Authorization'] = `Bearer ${token}`;
    if (body) headers['Content-Type'] = 'json' in body ? 'application/json' : 'application/octet-stream';
    let response: Response;
    try {
      response = await this.#fetch(`${this.#origin}/api${path}`, {
        method,
        headers,
        ...(body ? { body: 'json' in body ? JSON.stringify(body.json) : new Uint8Array(body.bytes) } : {}),
      });
    } catch {
      throw new ApiError(0, 'offline', 'The Qalyp server cannot be reached. Check your connection.');
    }
    if (response.ok) return response;
    const problem = (await response.json().catch(() => null)) as ApiProblem | null;
    throw new ApiError(
      response.status,
      problem?.error?.code ?? 'unknown',
      problem?.error?.message ?? 'The server could not answer this request.',
    );
  }

  async #json<T>(method: string, path: string, token?: string, json?: unknown): Promise<T> {
    const response = await this.#send(method, path, token, json === undefined ? undefined : { json });
    return (await response.json()) as T;
  }

  async #bytes(path: string, token?: string): Promise<Uint8Array> {
    return new Uint8Array(await (await this.#send('GET', path, token)).arrayBuffer());
  }

  status = () => this.#json<ServerStatus>('GET', '/status');
  prices = () => this.#json<PriceList>('GET', '/prices');

  // Buyer
  allowance = (token: string) => this.#json<Allowance>('GET', '/allowance', token);
  rounds = (token: string) => this.#json<RoundSummary[]>('GET', '/rounds', token);
  draftRound = (token: string) => this.#json<RoundDraft>('POST', '/rounds', token);
  round = (token: string, id: string) => this.#json<RoundDetail>('GET', `/rounds/${id}`, token);
  putPackage = async (token: string, id: string, bytes: Uint8Array): Promise<void> => {
    await this.#send('PUT', `/rounds/${id}/package`, token, { bytes });
  };
  package = (token: string, id: string) => this.#bytes(`/rounds/${id}/package`, token);
  sealRound = (
    token: string,
    id: string,
    body: { memo: string; vault: string; method: 'relay' | 'wallet'; orderId: string | null },
  ) => this.#json<RoundDetail>('POST', `/rounds/${id}/seal`, token, body);
  auditKey = (token: string, id: string) => this.#json<{ viewingKey: string }>('GET', `/rounds/${id}/audit-key`, token);
  invite = (token: string, id: string, body: { accessHash: string; wrappedKey: string; vault: string }) =>
    this.#json<{ id: string }>('POST', `/rounds/${id}/invitations`, token, body);
  revoke = async (token: string, id: string, invitation: string): Promise<void> => {
    await this.#send('DELETE', `/rounds/${id}/invitations/${invitation}`, token);
  };
  proposal = (token: string, id: string, commitment: string) =>
    this.#bytes(`/rounds/${id}/proposals/${commitment}`, token);

  // Supplier
  invitation = (token: string) => this.#json<InvitationDetail>('GET', '/invitation', token);
  invitationPackage = (token: string) => this.#bytes('/invitation/package', token);
  accept = async (token: string, supplierKey: string): Promise<void> => {
    await this.#send('POST', '/invitation/accept', token, { json: { supplierKey } });
  };
  putProposal = async (token: string, commitment: string, bytes: Uint8Array): Promise<void> => {
    await this.#send('PUT', `/invitation/proposals/${commitment}`, token, { bytes });
  };
  sealBid = (
    token: string,
    body: { memo: string; openingHash: string; method: 'relay' | 'wallet'; automatic: boolean },
  ) => this.#json<SealView>('POST', '/invitation/bids', token, body);

  // Anyone with a receipt
  evidence = (memo: string, recordAddress: string) =>
    this.#json<EvidenceResponse>('POST', '/evidence', undefined, { memo, recordAddress });
  transaction = (txid: string) => this.#bytes(`/transactions/${txid}`);
  demo = () => this.#json<DemoRound>('GET', '/demo');
  placeOf = (txid: string) => this.#json<TransactionPlace>('GET', `/transactions/${txid}/place`);

  // Payments and reviews
  orders = (token: string) => this.#json<OrderView[]>('GET', '/orders', token);
  createOrder = (token: string, product: Product) => this.#json<OrderView>('POST', '/orders', token, { product });
  order = (token: string, id: string) => this.#json<OrderView>('GET', `/orders/${id}`, token);
  startReview = (token: string, orderId: string, text: string) =>
    this.#json<ReviewResponse>('POST', '/reviews', token, { orderId, text });
  review = (token: string, orderId: string) => this.#json<ReviewResponse>('GET', `/reviews/${orderId}`, token);
}
