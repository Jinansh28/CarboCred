/**
 * backend/src/controllers/entityProfile.controller.js
 *
 * Controller for business identity profile operations.
 * POST /entity/profile requires JWT authentication (requireAuth) plus an EIP-191
 * signature over `CarboCred Profile: <accountId> -> <trimmedBusinessName>` proving
 * ownership of the wallet whose SHA-256 hash matches `accountId`.
 */

import { ethers } from 'ethers';
import EntityProfile from '../models/EntityProfile.js';
import { hashAccountId } from '../utils/hashAccountId.js';
import { verifyWalletSignature } from '../utils/verifyWalletSignature.js';

/**
 * Deterministic EIP-191 message format shared with frontend `useEntityProfile`.
 * @param {string} accountId - 64-char lowercase hex SHA-256 hash of wallet address.
 * @param {string} businessName - Trimmed business name.
 * @returns {string}
 */
export function buildProfileSignatureMessage(accountId, businessName) {
    return `CarboCred Profile: ${String(accountId).toLowerCase()} -> ${String(businessName).trim()}`;
}

/**
 * Get profile by accountId.
 * GET /entity/profile/:accountId
 */
export const getProfile = async (req, res) => {
    try {
        const { accountId } = req.params;
        if (!accountId) {
            return res.status(400).json({ error: 'accountId required' });
        }

        const profile = await EntityProfile.findOne({ accountId: accountId.trim().toLowerCase() });

        if (profile) {
            return res.json({ exists: true, businessName: profile.businessName });
        } else {
            return res.json({ exists: false });
        }
    } catch (err) {
        console.error('[API] /entity/profile/:accountId error:', err.message);
        res.status(500).json({ error: err.message });
    }
};

/**
 * Upsert profile (JWT + EIP-191 wallet ownership signature required).
 * POST /entity/profile
 */
export const upsertProfile = async (req, res) => {
    try {
        const { accountId, businessName, walletAddress, signature } = req.body ?? {};

        if (
            typeof accountId !== 'string' || !accountId.trim() ||
            typeof businessName !== 'string' || !businessName.trim() ||
            typeof walletAddress !== 'string' || !walletAddress.trim() ||
            typeof signature !== 'string' || !signature.trim()
        ) {
            return res.status(400).json({
                success: false,
                error: 'accountId, businessName, walletAddress, and signature are required',
            });
        }

        const trimmedName = businessName.trim();
        if (trimmedName.length < 2 || trimmedName.length > 100) {
            return res.status(400).json({
                success: false,
                error: 'businessName must be between 2 and 100 characters',
            });
        }

        const normalizedAccountId = accountId.trim().toLowerCase();
        if (!/^[a-f0-9]{64}$/.test(normalizedAccountId)) {
            return res.status(400).json({ success: false, error: 'Invalid accountId format' });
        }

        if (!ethers.isAddress(walletAddress)) {
            return res.status(400).json({ success: false, error: 'Invalid walletAddress' });
        }

        const normalizedWallet = walletAddress.toLowerCase();

        // If caller has a linked wallet on their User account, forbid mutating other wallets' profiles
        if (req.user?.walletAddress && req.user.walletAddress.toLowerCase() !== normalizedWallet) {
            return res.status(403).json({
                success: false,
                error: 'walletAddress does not match your linked wallet.',
            });
        }

        // Ensure accountId corresponds deterministically to walletAddress
        const expectedAccountId = hashAccountId(normalizedWallet);
        if (normalizedAccountId !== expectedAccountId) {
            return res.status(403).json({
                success: false,
                error: 'accountId does not match walletAddress.',
            });
        }

        // Verify EIP-191 personal_sign ownership proof
        const expectedMessage = buildProfileSignatureMessage(normalizedAccountId, trimmedName);
        const sigCheck = verifyWalletSignature(expectedMessage, signature, normalizedWallet);
        if (!sigCheck.valid) {
            return res.status(403).json({ success: false, error: sigCheck.error });
        }

        const profile = await EntityProfile.findOneAndUpdate(
            { accountId: normalizedAccountId },
            { businessName: trimmedName },
            { new: true, upsert: true, runValidators: true }
        );

        res.json({ success: true, profile });
    } catch (err) {
        console.error('[API] POST /entity/profile error:', err.message);
        res.status(500).json({ success: false, error: err.message });
    }
};
