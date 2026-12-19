const NO_ANSWER =
  'The light wallet server does not answer. Try again in a minute, or set LIGHTWALLETD_URL to another server.';

/** Ends a command with one sentence for the person who typed it, and not with a stack trace. */
export function explainErrors(): void {
  process.on('uncaughtException', (error) => {
    console.error((error as { code?: unknown }).code === 'TRANSPORT_ERROR' ? NO_ANSWER : error.message);
    process.exit(2);
  });
}
