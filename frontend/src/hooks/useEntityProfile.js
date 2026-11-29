/**
 * hooks/useEntityProfile.js
 *
 * Manages the connection between the wallet address and the anonymous
 * business identity stored in the backend.
 * Saving a profile requires JWT authentication and an EIP-191 wallet signature
 * over `CarboCred Profile: <accountId> -> <trimmedBusinessName>`.
 */

import { useState, useEffect, useCallback } from 'react';
import { useAccount, useSignMessage } from 'wagmi';
import { useAuth } from '../context/AuthContext';
import { hashAccountId } from '../utils/hashAccountId';

const BACKEND_URL = import.meta.env.VITE_BACKEND_URL || 'http://localhost:4000';

export function useEntityProfile() {
    const { address, isConnected } = useAccount();
    const { signMessageAsync } = useSignMessage();
    const { token } = useAuth();

    const [accountId, setAccountId] = useState(null);
    const [businessName, setBusinessName] = useState(null);
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState(null);
    const [exists, setExists] = useState(false);

    /**
     * Fetch profile from backend using hashed accountId.
     */
    const checkProfile = useCallback(async (id) => {
        setLoading(true);
        setError(null);
        try {
            const res = await fetch(`${BACKEND_URL}/entity/profile/${id}`);
            const data = await res.json();

            if (data.exists) {
                setBusinessName(data.businessName);
                setExists(true);
            } else {
                setBusinessName(null);
                setExists(false);
            }
        } catch (err) {
            console.error('[useEntityProfile] checkProfile error:', err);
            setError('Failed to load profile');
        } finally {
            setLoading(false);
        }
    }, []);

    /**
     * Create or update profile with JWT + EIP-191 ownership signature.
     */
    const createProfile = async (name) => {
        if (!accountId || !address) {
            setError('Wallet not connected.');
            return false;
        }
        if (!token) {
            setError('Authentication required to save profile.');
            return false;
        }
        const trimmedName = typeof name === 'string' ? name.trim() : '';
        if (trimmedName.length < 2 || trimmedName.length > 100) {
            setError('Business name must be between 2 and 100 characters.');
            return false;
        }

        setLoading(true);
        setError(null);
        try {
            const message = `CarboCred Profile: ${accountId.toLowerCase()} -> ${trimmedName}`;
            const signature = await signMessageAsync({ message });

            const res = await fetch(`${BACKEND_URL}/entity/profile`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    Authorization: `Bearer ${token}`,
                },
                body: JSON.stringify({
                    accountId,
                    businessName: trimmedName,
                    walletAddress: address,
                    signature,
                }),
            });

            const data = await res.json();
            if (res.ok && data.success) {
                setBusinessName(data.profile?.businessName ?? trimmedName);
                setExists(true);
                return true;
            } else {
                throw new Error(data.error || 'Failed to save profile');
            }
        } catch (err) {
            setError(err.message);
            return false;
        } finally {
            setLoading(false);
        }
    };

    // When address changes, re-hash and check profile
    useEffect(() => {
        if (isConnected && address) {
            hashAccountId(address).then(id => {
                setAccountId(id);
                checkProfile(id);
            });
        } else {
            setAccountId(null);
            setBusinessName(null);
            setExists(false);
        }
    }, [address, isConnected, checkProfile]);

    return {
        accountId,
        businessName,
        exists,
        needsOnboarding: isConnected && !loading && !exists && accountId,
        loading,
        error,
        createProfile,
        refreshKey: accountId // useful for triggering re-renders
    };
}
