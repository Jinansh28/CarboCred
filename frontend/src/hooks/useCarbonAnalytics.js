/**
 * src/hooks/useCarbonAnalytics.js
 *
 * Fetches the user's credits balance from the blockchain and feeds
 * user-provided infrastructure inputs through the carbon analytics engine.
 */

import { useState, useCallback } from 'react';
import { useAccount, useReadContract } from 'wagmi';
import { computeCarbonAnalytics } from '../utils/carbonAnalyticsEngine';

const DEFAULT_INPUTS = { electricityKWh: 0, waterKL: 0, directCO2Kg: 0, treesPlanted: 0 };

const TOKEN_ADDR = /** @type {`0x${string}`} */ (
    import.meta.env.VITE_CARBON_CREDIT_TOKEN_ADDRESS ?? '0x0'
);

const TOKEN_ABI = [
    { type: 'function', name: 'getPosition', stateMutability: 'view', inputs: [{ name: 'entity', type: 'address' }], outputs: [{ name: 'credits', type: 'uint256' }, { name: 'debt', type: 'uint256' }] },
];

export function useCarbonAnalytics(customInputs = null) {
    const { address, isConnected } = useAccount();

    // Manage dynamic user inputs for 'what-if' modeling
    const [inputs, setInputs] = useState(customInputs || DEFAULT_INPUTS);

    // Fetch credits directly from the blockchain
    const {
        data: positionData,
        isError: isContractError,
        isLoading: isContractLoading,
        refetch: refetchPosition
    } = useReadContract({
        address: TOKEN_ADDR,
        abi: TOKEN_ABI,
        functionName: 'getPosition',
        args: [address],
        query: { enabled: !!address && isConnected }
    });

    const metrics = positionData && isConnected ? computeCarbonAnalytics({
        ...inputs, creditsOwned: positionData[0], emissionsDebt: positionData[1],
    }) : null;
    const resetSimulator = () => setInputs(DEFAULT_INPUTS);

    const updateInputs = useCallback((newInputs) => {
        setInputs(prev => ({ ...prev, ...newInputs }));
    }, []);

    return {
        metrics,
        inputs,
        updateInputs,
        resetSimulator,
        loading: isContractLoading,
        error: isContractError ? 'Failed to read on-chain balance' : null,
        refresh: refetchPosition
    };
}
