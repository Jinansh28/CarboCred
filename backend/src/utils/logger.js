/**
 * backend/src/utils/logger.js
 *
 * Structured Pino logger with sensitive credential redaction.
 */

import pino from 'pino';

export function createLogger(options = {}) {
    return pino({
        level: process.env.LOG_LEVEL || 'info',
        redact: {
            paths: [
                'BACKEND_PRIVATE_KEY',
                'JWT_SECRET',
                'MONGO_URI',
                'password',
                '*.password',
                '*.privateKey',
                '*.token',
                'req.headers.authorization',
            ],
            censor: '[REDACTED]',
        },
        ...options,
    });
}

const logger = createLogger();
export default logger;
