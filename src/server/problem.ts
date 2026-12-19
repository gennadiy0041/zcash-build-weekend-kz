import type { ContentfulStatusCode } from 'hono/utils/http-status';

/** An expected failure with a message that can be shown to the person who caused it. */
export class Problem extends Error {
  readonly status: ContentfulStatusCode;
  readonly code: string;

  constructor(status: ContentfulStatusCode, code: string, message: string) {
    super(message);
    this.name = 'Problem';
    this.status = status;
    this.code = code;
  }
}

export const notFound = (what: string): Problem => new Problem(404, 'not-found', `${what} was not found.`);
