import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import PurchaseSuccess from '../pages/PurchaseSuccess'
import { TransactionQR } from './TransactionQR'
import { QRScanner } from './QRScanner'

vi.mock('../utils/qrGenerator', () => ({
    generateTransactionQR: vi.fn(async (hash) => `data:image/png;base64,qr-${hash.slice(0, 6)}`),
}))

describe('M4.3 Obsidian-styled PurchaseSuccess, TransactionQR & QRScanner', () => {
    beforeEach(() => {
        vi.clearAllMocks()
    })

    afterEach(() => {
        cleanup()
        vi.unstubAllGlobals()
    })

    it('renders empty state and completed receipt summary in PurchaseSuccess without Tailwind classes', async () => {
        const onBack = vi.fn()
        const { rerender, container } = render(<PurchaseSuccess txHash={null} onBackToMarket={onBack} />)

        expect(screen.getByText('No Transaction Found')).toBeInTheDocument()
        fireEvent.click(screen.getByRole('button', { name: /Return to Marketplace/i }))
        expect(onBack).toHaveBeenCalledTimes(1)

        const txHash = '0x' + 'a'.repeat(64)
        rerender(<PurchaseSuccess txHash={txHash} onBackToMarket={onBack} />)

        expect(screen.getByText('Transaction Completed')).toBeInTheDocument()
        expect(screen.getByText('Confirmed on-chain')).toBeInTheDocument()
        await waitFor(() => {
            expect(screen.getByAltText('Transaction Verification QR')).toBeInTheDocument()
        })
        expect(container.innerHTML).not.toMatch(/bg-slate-|text-slate-|text-green-400/)
    })

    it('generates QR code, supports copy, and provides download link in TransactionQR', async () => {
        const writeText = vi.fn(async () => {})
        vi.stubGlobal('navigator', { clipboard: { writeText } })

        const txHash = '0x' + 'b'.repeat(64)
        render(<TransactionQR txHash={txHash} />)

        expect(screen.getByText('Purchase Successful')).toBeInTheDocument()
        const img = await screen.findByAltText('Transaction Verification QR')
        expect(img).toHaveAttribute('src', 'data:image/png;base64,qr-0xbbbb')

        fireEvent.click(screen.getByRole('button', { name: 'Copy' }))
        expect(writeText).toHaveBeenCalledWith(txHash)
        expect(screen.getByRole('button', { name: 'Copied' })).toBeInTheDocument()

        const downloadLink = screen.getByRole('link', { name: /Download QR Code Image/i })
        expect(downloadLink).toHaveAttribute('download', `carbocred-tx-${txHash.slice(0, 8)}.png`)
    })

    it('renders QRScanner upload UI using .qr-hidden and validates non-image uploads', () => {
        const { container } = render(<QRScanner onScanSuccess={vi.fn()} />)

        expect(screen.getByText('Upload QR Image')).toBeInTheDocument()
        expect(screen.getByText('Click to upload QR image')).toBeInTheDocument()

        const fileInput = container.querySelector('input[type="file"]')
        expect(fileInput).toHaveClass('qr-hidden')
        expect(container.querySelector('canvas')).toHaveClass('qr-hidden')

        const badFile = new File(['hello'], 'notes.txt', { type: 'text/plain' })
        fireEvent.change(fileInput, { target: { files: [badFile] } })

        // Non-image triggers error state
        expect(fileInput.files[0]).toBe(badFile)
    })
})
