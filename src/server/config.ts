import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { z } from 'zod';

const flag = (preset: 'on' | 'off') =>
  z
    .enum(['on', 'off'])
    .default(preset)
    .transform((value) => value === 'on');

const schema = z.object({
  /** Runtime data: database, viewing keys, relay wallet. Never inside version control. */
  QALYP_DATA_DIR: z.string().min(1).default('.data'),
  HOST: z.string().min(1).default('127.0.0.1'),
  PORT: z.coerce.number().int().min(1).max(65_535).default(8787),
  /** Public origin, used in invitation links. */
  PUBLIC_URL: z.url().optional(),
  LIGHTWALLETD_URL: z.url().default('https://testnet.zec.rocks:443'),
  /** This release handles testnet funds only. */
  ZCASH_NETWORK: z.literal('testnet').default('testnet'),
  /** Charge for rounds after the free one and for AI reviews. */
  BILLING: flag('on'),
  /** Sponsored records that the relay pays for within 24 hours, for everybody together. */
  RELAY_DAILY_RECORDS: z.coerce.number().int().min(1).default(200),
  /**
   * Header in which a reverse proxy reports the address of the visitor, such as X-Real-IP. Limits
   * then apply to visitors and not to the proxy. Set it only if the proxy overwrites the header.
   */
  CLIENT_ADDRESS_HEADER: z
    .string()
    .regex(/^[A-Za-z][A-Za-z0-9-]*$/, 'This is not the name of a header')
    .optional(),
  OVERPAY_TOKEN: z.string().trim().min(1).optional(),
  OVERPAY_URL: z.url().default('https://overpay.com'),
  OVERPAY_MODEL: z.string().min(1).default('~anthropic/claude-sonnet-latest'),
  /** Used when the provider of the first model is not available. Empty for none. */
  OVERPAY_FALLBACK_MODEL: z.string().trim().default('~anthropic/claude-haiku-latest'),
  /** Hard ceiling for one AI review, in US cents. */
  OVERPAY_MAX_CENTS: z.coerce.number().int().min(1).max(500).default(25),
  /** Reviews that the server buys within 24 hours, for everybody together. */
  OVERPAY_DAILY_REVIEWS: z.coerce.number().int().min(1).default(20),
});

export type Config = {
  dataDir: string;
  host: string;
  port: number;
  publicUrl: string;
  lightwalletdUrl: string;
  network: 'testnet';
  billing: boolean;
  relayDailyRecords: number;
  clientAddressHeader: string | null;
  overpay: {
    token: string;
    url: string;
    model: string;
    fallbackModel: string;
    maxCents: number;
    dailyReviews: number;
  } | null;
};

/** Reads `.env` in the current folder, if there is one. Variables that are already set win. */
function environment(): NodeJS.ProcessEnv {
  if (existsSync('.env')) process.loadEnvFile('.env');
  return process.env;
}

export function loadConfig(env: NodeJS.ProcessEnv = environment()): Config {
  // An empty value in .env means "not set".
  const present = Object.fromEntries(Object.entries(env).filter(([, value]) => value !== ''));
  const parsed = schema.safeParse(present);
  if (!parsed.success) {
    throw new Error(`Invalid configuration\n${z.prettifyError(parsed.error)}`);
  }
  const value = parsed.data;
  return {
    dataDir: resolve(value.QALYP_DATA_DIR),
    host: value.HOST,
    port: value.PORT,
    publicUrl: (value.PUBLIC_URL ?? `http://localhost:${value.PORT}`).replace(/\/+$/, ''),
    lightwalletdUrl: value.LIGHTWALLETD_URL,
    network: value.ZCASH_NETWORK,
    billing: value.BILLING,
    relayDailyRecords: value.RELAY_DAILY_RECORDS,
    clientAddressHeader: value.CLIENT_ADDRESS_HEADER ?? null,
    overpay: value.OVERPAY_TOKEN
      ? {
          token: value.OVERPAY_TOKEN,
          url: value.OVERPAY_URL,
          model: value.OVERPAY_MODEL,
          fallbackModel: value.OVERPAY_FALLBACK_MODEL,
          maxCents: value.OVERPAY_MAX_CENTS,
          dailyReviews: value.OVERPAY_DAILY_REVIEWS,
        }
      : null,
  };
}
