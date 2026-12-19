import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { serve } from '@hono/node-server';
import axe from 'axe-core';
import { chromium } from 'playwright-core';
import type { Browser, Page } from 'playwright-core';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { Demo } from '../../src/server/demo.ts';
import { silentLogger as log } from '../../src/server/logger.ts';
import { ShieldedChain } from '../support/shielded-chain.ts';
import { startServer } from '../support/test-server.ts';
import type { TestServer } from '../support/test-server.ts';

/**
 * A complete round, clicked through in a real browser. Website, server and cryptography are the
 * real ones. Only the chain is a test chain, because a test cannot wait for a deadline on testnet.
 * Buyer, supplier and outsider have separate browser profiles, like three people.
 */

const REQUIREMENTS = 'demo/documents/original/requirements.pdf';
const PROPOSAL = 'demo/documents/original/proposal.pdf';
const CHANGED = 'demo/documents/modified/proposal.pdf';
const SUPPLIER = 'Pewter Latch Security';

/** Errors of any page. A script or a style that the security headers block is one of them. */
const problems: string[] = [];
const chain = new ShieldedChain();
let server: TestServer;
let website: ReturnType<typeof serve>;
let origin: string;
let browser: Browser;

beforeAll(async () => {
  browser = await openBrowser();
  // The browser shows the time that is left, so the test chain starts at the present.
  chain.pass(Math.floor(Date.now() / 1000) - chain.time);
  const read = () => Promise.reject(new Error('This test does not use the network.'));
  server = await startServer({
    chain,
    webRoot: 'dist/web',
    samplesRoot: 'demo',
    demo: Demo.open('demo', { read, log }),
  });
  website = serve({ fetch: server.app.fetch, hostname: '127.0.0.1', port: 0 });
  await once(website, 'listening');
  origin = `http://127.0.0.1:${(website.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await browser?.close();
  website?.close();
  server?.stop();
});

async function openBrowser(): Promise<Browser> {
  for (const channel of ['chrome', 'msedge', 'chromium']) {
    try {
      return await chromium.launch({ channel });
    } catch {
      // Not installed here. Try the next one.
    }
  }
  throw new Error('Install Chrome or Edge, or run: npx playwright-core install chromium');
}

async function visit(path: string, width = 1280): Promise<Page> {
  const context = await browser.newContext({
    baseURL: origin,
    acceptDownloads: true,
    viewport: { width, height: 900 },
  });
  const page = await context.newPage();
  page.on('pageerror', (error) => problems.push(`${page.url()}: ${error.message}`));
  page.on('console', (message) => {
    if (message.type() === 'error') problems.push(`${page.url()}: ${message.text()}`);
  });
  await page.goto(path);
  return page;
}

/** The relay sends, a block is mined and the server reads it. */
async function settle(): Promise<void> {
  await server.tick();
  chain.pass(25);
  await server.tick();
}

const button = (page: Page, name: string | RegExp) => page.getByRole('button', { name });
const heading = (page: Page, name: string | RegExp) => page.getByRole('heading', { name });

it('takes a round from sealed requirements to a rejected copy', async () => {
  const buyer = await visit('/rounds/new');
  await buyer.getByLabel('Title').fill('Security review of the libfarthing payments library');
  await buyer.getByLabel('Your organisation').fill('Openwissel Foundation');
  await buyer.locator('input[type=file]').setInputFiles(REQUIREMENTS);
  await button(buyer, 'In 10 minutes').click();
  await button(buyer, 'Seal the requirements').click();
  await heading(buyer, 'Sealing your requirements').waitFor();
  await settle();

  await button(buyer, 'Invite the first supplier').click();
  await buyer.getByLabel('Name of the supplier').fill(SUPPLIER);
  await button(buyer, 'Create the link').click();
  const link = await buyer.locator('.dialog .copy code').innerText();
  await button(buyer, 'Done').click();

  const supplier = await visit(link, 390);
  await supplier.getByLabel('Your company').fill(SUPPLIER);
  await button(supplier, 'Accept the invitation').click();
  await supplier.locator('input[type=file]').setInputFiles(PROPOSAL);
  await button(supplier, 'Seal my bid').click();
  await heading(supplier, 'Your bid, version 1').waitFor();
  await settle();
  await supplier.getByText('In block').waitFor();
  const saving = supplier.waitForEvent('download');
  await button(supplier, 'Save the receipt').click();
  const saved = await saving;
  const receipt = { name: saved.suggestedFilename(), mimeType: '', buffer: await readFile(await saved.path()) };

  // The buyer cannot open anything before the chain has passed the deadline for good.
  await button(buyer, SUPPLIER).click();
  expect(await button(buyer, /Open and verify/).count()).toBe(0);
  chain.pass(20 * 60);
  await server.tick();
  await button(buyer, /Open and verify/).click();
  await heading(buyer, 'Verified').waitFor();

  const outsider = await visit('/verify');
  await outsider.locator('input[type=file]').first().setInputFiles(receipt);
  await outsider.locator('input[type=file]').last().setInputFiles(CHANGED);
  await heading(outsider, 'Does not match the seal').waitFor();
  await button(outsider, /^Remove/).click();
  await outsider.locator('input[type=file]').last().setInputFiles(PROPOSAL);
  await heading(outsider, 'Verified').waitFor();
  await outsider.getByLabel('Key of the buyer').fill('0000 0000 0000 0000');
  await heading(outsider, 'Verified').waitFor({ state: 'detached' });
  expect(problems).toEqual([]);
});

it('has no page with an accessibility problem that axe-core finds', async () => {
  const found: string[] = [];
  for (const path of ['/', '/demo', '/verify', '/review', '/security', '/rounds', '/rounds/new']) {
    for (const width of [1280, 390]) {
      const page = await visit(path, width);
      await page.waitForLoadState('networkidle');
      await page.evaluate(axe.source);
      const { violations } = await page.evaluate(() => (window as unknown as { axe: typeof axe }).axe.run());
      found.push(...violations.map(({ id, nodes }) => `${path} at ${width}px: ${id}, ${nodes[0]?.html}`));
      await page.context().close();
    }
  }
  expect(found).toEqual([]);
});
