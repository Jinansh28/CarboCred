/**
 * backend/src/utils/verifyWalletSignature.js
 *
 * Shared EIP-191 personal_sign verification helper.
 */

import { ethers } from 'ethers';

/**
 * Verifies that an EIP-191 signature over `message` recovers to `expectedAddress`.
 * @param {string} message - Exact plaintext challenge or payload signed by the wallet.
 * @param {string} signature - 65-byte hex EIP-191 signature.
 * @param {string} expectedAddress - Expected Ethereum signer address.
 * @returns {{ valid: true } | { valid: false, error: string }}
 */
export function verifyWalletSignature(message, signature, expectedAddress) {
    let recovered;
    try {
        recovered = ethers.verifyMessage(message, signature);
    } catch {
        return { valid: false, error: 'Invalid wallet signature.' };
    }

    if (recovered.toLowerCase() !== expectedAddress.toLowerCase()) {
        return { valid: false, error: 'Signature does not match walletAddress.' };
    }

    return { valid: true };
}
