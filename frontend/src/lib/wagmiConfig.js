/**
 * lib/wagmiConfig.js
 * Configure wagmi with dynamically selected target chain and RPC transport.
 */
import { createConfig, http } from 'wagmi'
import { hardhat, sepolia } from 'wagmi/chains'
import { injected } from 'wagmi/connectors'
import { targetChain, rpcUrl } from './chainConfig'

export const wagmiConfig = createConfig({
    chains: targetChain.id === sepolia.id ? [sepolia, hardhat] : [hardhat, sepolia],
    connectors: [
        injected(), // MetaMask, Rabby, Coinbase Wallet, etc.
    ],
    transports: {
        [hardhat.id]: http(targetChain.id === hardhat.id ? rpcUrl : 'http://127.0.0.1:8545'),
        [sepolia.id]: http(targetChain.id === sepolia.id ? rpcUrl : undefined),
    },
})
