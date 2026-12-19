/**
 * An object with asynchronous methods that is created when one of them is called for the first
 * time, and again after a failure. The server can start this way while the network is down.
 */
export function lazily<T extends { close(): Promise<void> }>(create: () => Promise<T>): T {
  let created: Promise<T> | null = null;
  const instance = (): Promise<T> => {
    created ??= create().catch((error: unknown) => {
      created = null;
      throw error;
    });
    return created;
  };
  return new Proxy({} as T, {
    get(_, name) {
      // Without this, `await` would take the object for a promise.
      if (name === 'then') return undefined;
      return async (...args: unknown[]) => {
        if (name === 'close' && created === null) return undefined;
        const target = await instance();
        return (Reflect.get(target, name) as (...args: unknown[]) => unknown).apply(target, args);
      };
    },
  });
}
