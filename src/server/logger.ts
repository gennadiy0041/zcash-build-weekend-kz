/**
 * Operational log. Messages are fixed text with counts and public chain facts. Never pass
 * tokens, links, memos, addresses or request bodies to it.
 */
export type Logger = {
  info(message: string): void;
  warn(message: string, error?: unknown): void;
};

const reason = (error: unknown): string => {
  if (error === undefined) return '';
  const code = (error as { code?: unknown } | null)?.code;
  if (typeof code === 'string') return ` (${code})`;
  return error instanceof Error ? ` (${error.name})` : '';
};

const time = () => new Date().toISOString().slice(11, 19);

export const consoleLogger: Logger = {
  info: (message) => console.log(`${time()}  ${message}`),
  warn: (message, error) => console.warn(`${time()}  ${message}${reason(error)}`),
};

export const silentLogger: Logger = { info: () => undefined, warn: () => undefined };
