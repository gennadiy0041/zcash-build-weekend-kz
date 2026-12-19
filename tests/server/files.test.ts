import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FakeChain, startServer } from '../support/test-server.ts';
import type { TestServer } from '../support/test-server.ts';

let server: TestServer;
beforeAll(async () => {
  server = await startServer({ chain: new FakeChain(), webRoot: 'tests/support/site', samplesRoot: 'demo' });
});
afterAll(() => server.stop());

const get = (path: string) => server.app.request(path);

describe('files of the application', () => {
  it('answers every page address with the application', async () => {
    for (const path of ['/', '/demo', '/rounds/new']) {
      const response = await get(path);
      expect(response.status).toBe(200);
      expect(await response.text()).toContain('<title>Application</title>');
    }
  });

  it('lets browsers keep a script, because its name changes with its contents', async () => {
    const response = await get('/assets/app-1234.js');
    expect(response.headers.get('content-type')).toContain('javascript');
    expect(response.headers.get('cache-control')).toContain('immutable');
  });

  it('never answers a missing script with a page that the browser would keep for a year', async () => {
    const response = await get('/assets/app-0000.js');
    expect(response.status).toBe(404);
    expect(response.headers.get('cache-control')).toBeNull();
  });
});

describe('files of the sample round', () => {
  it('are public, with a policy that PDF viewers accept', async () => {
    const response = await get('/samples/documents/original/proposal.pdf');
    expect(response.headers.get('content-type')).toBe('application/pdf');
    expect(response.headers.get('content-security-policy')).toBeNull();
    expect(response.headers.get('x-content-type-options')).toBe('nosniff');
  });

  it.each(['/samples/record-round.ts', '/samples/round/../../package.json', '/samples/round/%2e%2e/%2e%2e/package.json', '/samples/round/missing.json'])(
    'does not give out %s',
    async (path) => {
      const response = await get(path);
      const text = await response.text();
      expect(text).not.toContain('"dependencies"');
      expect(text).not.toContain('import ');
    },
  );
});
