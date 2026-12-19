/**
 * lib/chainConfig.js
 * Dynamic chain & RPC configuration resolved from VITE_CHAIN_ID and VITE_RPC_URL.
 * Defaults to local Hardhat (31337) and supports Sepolia (11155111).
 */

import { http } from 'viem'
import { hardhat, sepolia } from 'viem/chains'

export const SUPPORTED_CHAINS = {
    [hardhat.id]: hardhat,
    [sepolia.id]: sepolia,
}

export function resolveChainConfig(env = import.meta.env) {
    const rawChainId = env?.VITE_CHAIN_ID
    const parsedChainId = rawChainId ? Number.parseInt(String(rawChainId), 10) : hardhat.id
    const targetChain = SUPPORTED_CHAINS[parsedChainId] ?? hardhat
    const defaultRpc = targetChain.id === hardhat.id
        ? 'http://127.0.0.1:8545'
        : targetChain.rpcUrls.default.http[0]
    const rpcUrl = (env?.VITE_RPC_URL && String(env.VITE_RPC_URL).trim()) || defaultRpc

    return {
        targetChain,
        targetChainId: targetChain.id,
        rpcUrl,
        transport: http(rpcUrl),
    }
}

const initialConfig = resolveChainConfig()

export const targetChain = initialConfig.targetChain
export const targetChainId = initialConfig.targetChainId
export const rpcUrl = initialConfig.rpcUrl
export const targetTransport = initialConfig.transport
