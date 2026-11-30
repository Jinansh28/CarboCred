/**
 * backend/src/middleware/rateLimiters.js
 *
 * Configurable rate limiters for authentication and request-submission endpoints.
 */

import rateLimit from 'express-rate-limit';

function createLimiter(defaults, overrides = {}) {
    return rateLimit({
        standardHeaders: 'draft-7',
        legacyHeaders: false,
        handler: (_req, res) => {
            res.status(429).json({
                success: false,
                error: 'Too many requests, please try again later.',
            });
        },
        ...defaults,
        ...overrides,
    });
}

export function createAuthRateLimiter(overrides = {}) {
    return createLimiter(
        {
            windowMs: 15 * 60 * 1000,
            limit: 50,
        },
        overrides
    );
}

export function createApiRateLimiter(overrides = {}) {
    return createLimiter(
        {
            windowMs: 15 * 60 * 1000,
            limit: 100,
        },
        overrides
    );
}
