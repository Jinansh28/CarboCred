import { afterEach, describe, expect, it, vi } from 'vitest'
import { resolveChainConfig } from './chainConfig'
import { apiGet, apiPost } from './apiClient'
import { shortenAddr } from '../utils/formatters'

describe('chainConfig', () => {
    it('defaults to hardhat (31337) when VITE_CHAIN_ID is unset', () => {
        const cfg = resolveChainConfig({})
        expect(cfg.targetChainId).toBe(31337)
        expect(cfg.targetChain.name).toBe('Hardhat')
        expect(cfg.rpcUrl).toBe('http://127.0.0.1:8545')
    })

    it('selects sepolia (11155111) and custom VITE_RPC_URL when configured', () => {
        const cfg = resolveChainConfig({
            VITE_CHAIN_ID: '11155111',
            VITE_RPC_URL: 'https://eth-sepolia.example.invalid/v3/key',
        })
        expect(cfg.targetChainId).toBe(11155111)
        expect(cfg.targetChain.name).toBe('Sepolia')
        expect(cfg.rpcUrl).toBe('https://eth-sepolia.example.invalid/v3/key')
    })
})

describe('apiClient', () => {
    afterEach(() => {
        vi.unstubAllGlobals()
    })

    it('sends GET with Bearer token and returns JSON payload', async () => {
        const fetchMock = vi.fn(async () => ({
            ok: true,
            json: async () => ({ success: true, requests: [{ _id: '1' }] }),
        }))
        vi.stubGlobal('fetch', fetchMock)

        const data = await apiGet('/api/requests/mine', { token: 'jwt-123' })
        expect(data.requests).toHaveLength(1)
        expect(fetchMock).toHaveBeenCalledWith(
            expect.stringMatching(/\/api\/requests\/mine$/),
            { headers: { Authorization: 'Bearer jwt-123' } }
        )
    })

    it('sends POST JSON body and throws normalized errors on failure', async () => {
        vi.stubGlobal('fetch', vi.fn(async () => ({
            ok: false,
            status: 403,
            json: async () => ({ success: false, error: 'Forbidden' }),
        })))

        await expect(apiPost('/api/requests', { amount: 5 }, { token: 't' }))
            .rejects.toThrow('Forbidden')
    })
})

describe('formatters.shortenAddr', () => {
    it('shortens 0x addresses and hashes with default and custom lengths', () => {
        const addr = '0x1234567890abcdef1234567890abcdef12345678'
        expect(shortenAddr(addr)).toBe('0x1234…5678')
        expect(shortenAddr(addr, 8, 6)).toBe('0x123456…345678')
    })

    it('preserves special non-0x labels and handles empty values', () => {
        expect(shortenAddr('Emissions')).toBe('Emissions')
        expect(shortenAddr('Offset')).toBe('Offset')
        expect(shortenAddr(null)).toBe('—')
        expect(shortenAddr('')).toBe('—')
    })
})
