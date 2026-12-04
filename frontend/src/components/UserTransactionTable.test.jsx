import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { UserTransactionTable } from './UserTransactionTable';

const hash = '0x' + 'ab'.repeat(32);
const transactions = [{ id: hash, txHash: hash, amount: 10n, blockNumber: 5n, type: 'BUY' }];

afterEach(() => {
    cleanup();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
});

it.each(['31337', '999'])('shows a copyable hash without an explorer link on chain %s', chain => {
    vi.stubEnv('VITE_CHAIN_ID', chain);
    const writeText = vi.fn();
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    render(<UserTransactionTable transactions={transactions} />);
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
    expect(screen.getByTitle(hash)).toHaveTextContent('0xabab…abab');
    fireEvent.click(screen.getByTitle('Copy Hash'));
    expect(writeText).toHaveBeenCalledWith(hash);
});

it.each([['11155111', 'sepolia.etherscan.io'], ['1', 'etherscan.io']])(
    'links to the configured explorer on chain %s', (chain, host) => {
        vi.stubEnv('VITE_CHAIN_ID', chain);
        render(<UserTransactionTable transactions={transactions} />);
        expect(screen.getByRole('link')).toHaveAttribute('href', `https://${host}/tx/${hash}`);
    });
