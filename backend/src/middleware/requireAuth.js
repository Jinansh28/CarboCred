/**
 * middleware/requireAuth.js
 * Verifies JWT from Authorization header and attaches req.user.
 */

import jwt from 'jsonwebtoken';
import User from '../models/User.js';

export default async function requireAuth(req, res, next) {
    const header = req.headers.authorization;
    if (!header || !header.startsWith('Bearer ')) {
        return res.status(401).json({ success: false, error: 'Unauthorized — no token provided.' });
    }

    const token = header.slice(7);
    let payload;
    try {
        payload = jwt.verify(token, process.env.JWT_SECRET);
    } catch {
        return res.status(401).json({ success: false, error: 'Invalid or expired token.' });
    }

    let user;
    try {
        // Fetch fresh user (so revoked accounts are rejected)
        user = await User.findById(payload.id);
    } catch (err) {
        // The token may be fine. A 401 here would log users out during a database outage.
        return next(err);
    }

    if (!user) return res.status(401).json({ success: false, error: 'User not found.' });
    req.user = user;
    next();
};
