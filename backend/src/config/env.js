/**
 * backend/src/config/env.js
 *
 * Zod-backed environment variable validation.
 * Exports pure validation helpers so tests can import index.js without side effects.
 */

import { z } from 'zod';
import { ethers } from 'ethers';

const DEFAULT_CORS_ORIGIN = 'http://localhost:3000';

// Example values from this public repository. Anyone could sign an admin token with them.
const PLACEHOLDER_SECRET = /replace[_-]?with|change[_-]?me/i;

const optionalNonEmptyString = (schema) =>
    z.preprocess((val) => (typeof val === 'string' && !val.trim() ? undefined : val), schema);

export const envSchema = z.object({
    PORT: z.preprocess(
        (val) => (val === '' || val === undefined ? undefined : val),
        z.coerce.number().int().min(1).max(65535).default(4000)
    ),
    MONGO_URI: z.string().trim().min(1, 'MONGO_URI is required'),
    RPC_URL: z
        .string()
        .trim()
        .url('RPC_URL must be a valid URL')
        .refine(
            (val) => /^(https?|wss?):\/\//i.test(val),
            'RPC_URL must use http://, https://, ws://, or wss://'
        ),
    BACKEND_PRIVATE_KEY: z
        .string()
        .trim()
        .refine(
            (val) => ethers.isHexString(val, 32) && !/^0x0{64}$/.test(val),
            'BACKEND_PRIVATE_KEY must be a valid non-zero 32-byte hex private key'
        ),
    CARBON_CREDIT_TOKEN_ADDRESS: z
        .string()
        .trim()
        .refine(
            (val) => ethers.isAddress(val),
            'CARBON_CREDIT_TOKEN_ADDRESS must be a valid Ethereum address'
        ),
    MARKETPLACE_ADDRESS: optionalNonEmptyString(
        z
            .string()
            .trim()
            .refine((val) => ethers.isAddress(val), 'MARKETPLACE_ADDRESS must be a valid Ethereum address')
            .optional()
    ),
    JWT_SECRET: z
        .string()
        .trim()
        .min(16, 'JWT_SECRET must be at least 16 characters')
        .refine(
            (val) => !PLACEHOLDER_SECRET.test(val),
            'JWT_SECRET is still the example value; generate a random one'
        ),
    // The block in which the contracts were deployed. Reading older blocks is wasted time.
    START_BLOCK: optionalNonEmptyString(z.coerce.number().int().min(0).default(0)),
    // How many reverse proxies sit in front of the server. 0 means clients connect directly.
    TRUST_PROXY: optionalNonEmptyString(z.coerce.number().int().min(0).max(5).default(0)),
    CORS_ORIGIN: optionalNonEmptyString(z.string().trim().default(DEFAULT_CORS_ORIGIN)),
});

/**
 * Splits a comma-separated CORS_ORIGIN string into normalized origin entries.
 * @param {string} [rawOrigin]
 * @returns {string[]}
 */
export function parseCorsOrigins(rawOrigin = DEFAULT_CORS_ORIGIN) {
    const source = typeof rawOrigin === 'string' && rawOrigin.trim() ? rawOrigin : DEFAULT_CORS_ORIGIN;
    return source
        .split(',')
        .map((origin) => origin.trim())
        .filter(Boolean);
}

/**
 * Validates environment variables and returns typed config or throws a descriptive Error.
 * @param {Record<string, string | undefined>} [rawEnv]
 */
export function validateEnv(rawEnv = process.env) {
    const result = envSchema.safeParse(rawEnv);
    if (!result.success) {
        const details = result.error.issues
            .map((issue) => `${issue.path.join('.') || 'env'}: ${issue.message}`)
            .join('; ');
        const err = new Error(`Invalid environment configuration: ${details}`);
        err.issues = result.error.issues;
        throw err;
    }

    return {
        ...result.data,
        CORS_ORIGINS: parseCorsOrigins(result.data.CORS_ORIGIN),
    };
}

export function loadEnv(rawEnv = process.env) {
    return validateEnv(rawEnv);
}
