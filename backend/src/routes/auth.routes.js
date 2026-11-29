/**
 * routes/auth.routes.js
 *
 * POST /auth/register    — create account (always USER role; admins are seeded via CLI)
 * POST /auth/login       — returns JWT
 * GET  /auth/me          — returns current user (requires token)
 * GET  /auth/nonce       — issue single-use EIP-191 challenge nonce (requires token)
 * POST /auth/link-wallet — verify EIP-191 signature and bind walletAddress (requires token)
 */

import crypto from 'crypto';
import express from 'express';
import jwt from 'jsonwebtoken';
import { ethers } from 'ethers';
import User from '../models/User.js';
import requireAuth from '../middleware/requireAuth.js';
import { verifyWalletSignature } from '../utils/verifyWalletSignature.js';

const router = express.Router();
const WALLET_NONCE_TTL_MS = 10 * 60 * 1000;

export function buildWalletLinkMessage(nonce) {
    return `Link wallet to CarboCred account\nNonce: ${nonce}`;
}

function formatAuthUser(user) {
    return {
        id: user._id,
        email: user.email,
        role: user.role,
        walletAddress: user.walletAddress || null,
    };
}

// ── Helper: sign a JWT ────────────────────────────────────────────────────
function signToken(userId) {
    return jwt.sign({ id: userId }, process.env.JWT_SECRET, {
        expiresIn: '7d',
    });
}

// ── POST /auth/register ───────────────────────────────────────────────────
router.post('/register', async (req, res) => {
    try {
        const { email, password } = req.body ?? {};

        if (typeof email !== 'string' || !email.trim() || typeof password !== 'string' || !password) {
            return res.status(400).json({ success: false, error: 'email and password are required.' });
        }
        if (password.length < 6) {
            return res.status(400).json({ success: false, error: 'Password must be at least 6 characters.' });
        }

        const normalizedEmail = email.trim().toLowerCase();

        // Check if email is already taken
        const existing = await User.findOne({ email: normalizedEmail });
        if (existing) {
            return res.status(409).json({ success: false, error: 'An account with this email already exists.' });
        }

        // Public registration always creates USER regardless of any role/adminSeedKey in body
        const user = await User.create({ email: normalizedEmail, password, role: 'USER' });

        const token = signToken(user._id);
        console.log(`[Auth] New USER registered: ${normalizedEmail}`);

        res.status(201).json({
            success: true,
            token,
            user: formatAuthUser(user),
        });
    } catch (err) {
        console.error('[Auth] Register error:', err.message);
        res.status(500).json({ success: false, error: err.message });
    }
});

// ── POST /auth/login ──────────────────────────────────────────────────────
router.post('/login', async (req, res) => {
    try {
        const { email, password } = req.body ?? {};

        if (typeof email !== 'string' || !email.trim() || typeof password !== 'string' || !password) {
            return res.status(400).json({ success: false, error: 'email and password are required.' });
        }

        const normalizedEmail = email.trim().toLowerCase();

        // .select('+password') overrides the schema's select:false
        const user = await User.findOne({ email: normalizedEmail }).select('+password');
        if (!user) {
            return res.status(401).json({ success: false, error: 'Invalid email or password.' });
        }

        const ok = await user.comparePassword(password);
        if (!ok) {
            return res.status(401).json({ success: false, error: 'Invalid email or password.' });
        }

        const token = signToken(user._id);
        console.log(`[Auth] Login: ${normalizedEmail} (${user.role})`);

        res.json({
            success: true,
            token,
            user: formatAuthUser(user),
        });
    } catch (err) {
        console.error('[Auth] Login error:', err.message);
        res.status(500).json({ success: false, error: err.message });
    }
});

// ── GET /auth/me ──────────────────────────────────────────────────────────
router.get('/me', requireAuth, (req, res) => {
    res.json({ success: true, user: formatAuthUser(req.user) });
});

// ── GET /auth/nonce ───────────────────────────────────────────────────────
router.get('/nonce', requireAuth, async (req, res) => {
    try {
        const nonce = crypto.randomBytes(16).toString('hex');
        const expiresAt = new Date(Date.now() + WALLET_NONCE_TTL_MS);

        const updated = await User.findByIdAndUpdate(
            req.user._id,
            { $set: { walletNonce: nonce, walletNonceExpiresAt: expiresAt } },
            { new: true }
        );
        if (!updated) {
            return res.status(401).json({ success: false, error: 'User not found.' });
        }

        const message = buildWalletLinkMessage(nonce);
        res.json({ success: true, nonce, message });
    } catch (err) {
        console.error('[Auth] Nonce error:', err.message);
        res.status(500).json({ success: false, error: err.message });
    }
});

// ── POST /auth/link-wallet ────────────────────────────────────────────────
router.post('/link-wallet', requireAuth, async (req, res) => {
    try {
        const { walletAddress, signature } = req.body ?? {};

        if (typeof walletAddress !== 'string' || !ethers.isAddress(walletAddress)) {
            return res.status(400).json({ success: false, error: 'Valid walletAddress is required.' });
        }
        if (typeof signature !== 'string' || !signature.trim()) {
            return res.status(400).json({ success: false, error: 'signature is required.' });
        }

        const nonce = req.user.walletNonce;
        const expiresAtMs = req.user.walletNonceExpiresAt
            ? new Date(req.user.walletNonceExpiresAt).getTime()
            : 0;

        if (!nonce || !Number.isFinite(expiresAtMs) || expiresAtMs <= Date.now()) {
            return res.status(400).json({
                success: false,
                error: 'Wallet verification nonce is missing or expired. Request GET /auth/nonce first.',
            });
        }

        const normalizedWallet = walletAddress.toLowerCase();
        const expectedMessage = buildWalletLinkMessage(nonce);
        const sigCheck = verifyWalletSignature(expectedMessage, signature, normalizedWallet);
        if (!sigCheck.valid) {
            return res.status(403).json({ success: false, error: sigCheck.error });
        }

        const existingOwner = await User.findOne({
            walletAddress: normalizedWallet,
            _id: { $ne: req.user._id },
        });
        if (existingOwner) {
            return res.status(409).json({
                success: false,
                error: 'This wallet address is already linked to another account.',
            });
        }

        const updatedUser = await User.findOneAndUpdate(
            {
                _id: req.user._id,
                walletNonce: nonce,
                walletNonceExpiresAt: { $gt: new Date() },
            },
            {
                $set: {
                    walletAddress: normalizedWallet,
                    walletNonce: null,
                    walletNonceExpiresAt: null,
                },
            },
            { new: true }
        );

        if (!updatedUser) {
            return res.status(400).json({
                success: false,
                error: 'Wallet verification nonce has already been used or expired.',
            });
        }

        res.json({ success: true, user: formatAuthUser(updatedUser) });
    } catch (err) {
        if (err?.code === 11000) {
            return res.status(409).json({
                success: false,
                error: 'This wallet address is already linked to another account.',
            });
        }
        console.error('[Auth] Link wallet error:', err.message);
        res.status(500).json({ success: false, error: err.message });
    }
});

export default router;
