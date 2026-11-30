/**
 * backend/src/middleware/errorHandler.js
 *
 * Centralized 4-argument Express error handler.
 * Maps malformed JSON to 400 and masks internal details on 500 responses.
 */

import logger from '../utils/logger.js';

export function createErrorHandler({ log = logger } = {}) {
    return function errorHandler(err, req, res, next) {
        if (res.headersSent) {
            return next(err);
        }

        if (err instanceof SyntaxError && err.status === 400 && 'body' in err) {
            log.warn({ err, method: req.method, path: req.originalUrl }, 'Malformed JSON request body');
            return res.status(400).json({ success: false, error: 'Invalid JSON payload.' });
        }

        if (err?.type === 'entity.too.large' || err?.status === 413) {
            return res.status(413).json({ success: false, error: 'Request payload too large.' });
        }

        const statusCode = Number.isInteger(err?.statusCode)
            ? err.statusCode
            : Number.isInteger(err?.status)
                ? err.status
                : 500;

        if (statusCode >= 500) {
            log.error({ err, method: req.method, path: req.originalUrl }, 'Unhandled server error');
            return res.status(statusCode).json({
                success: false,
                error: 'Internal server error.',
            });
        }

        return res.status(statusCode).json({
            success: false,
            error: err.publicMessage || err.message || 'Request failed.',
        });
    };
}

export default createErrorHandler();
