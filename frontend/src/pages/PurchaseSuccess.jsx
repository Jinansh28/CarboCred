import React from 'react';
import { TransactionQR } from '../components/TransactionQR';
import { targetChain } from '../lib/chainConfig';

/**
 * Dedicated success page shown immediately after a marketplace purchase.
 * Renders the deterministic QR code for public verification.
 */
export default function PurchaseSuccess({ txHash, onBackToMarket }) {
    if (!txHash) {
        return (
            <div className="ps-empty">
                <div className="ps-empty-icon">⚠️</div>
                <h2 className="ps-empty-title">No Transaction Found</h2>
                <p className="ps-empty-text">
                    We couldn't locate a recent transaction hash in your session.
                </p>
                <button
                    onClick={onBackToMarket}
                    className="btn btn-outline"
                >
                    Return to Marketplace
                </button>
            </div>
        );
    }

    return (
        <div className="ps-page">
            <div className="ps-hero">
                <h1 className="ps-hero-title">Transaction Completed</h1>
                <p className="ps-hero-sub">
                    The credits were transferred to your wallet. If you had carbon debt, some of them were used to offset it.
                </p>
            </div>

            <div className="ps-grid">
                {/* Left Column: Summary */}
                <div className="ps-card">
                    <h3 className="ps-card-title">Receipt Summary</h3>

                    <ul className="ps-list">
                        <li className="ps-row">
                            <span className="ps-label">Status</span>
                            <span className="ps-status-pill">Confirmed on-chain</span>
                        </li>
                        <li className="ps-row">
                            <span className="ps-label">Asset</span>
                            <span className="ps-val-mono">Carbon Credit (CT)</span>
                        </li>
                        <li className="ps-row">
                            <span className="ps-label">Network</span>
                            <span className="ps-val-mono">{targetChain.name}</span>
                        </li>
                        <li className="ps-row ps-row--top-border">
                            <span className="ps-label">Verification</span>
                            <span>Scan the code to check it</span>
                        </li>
                    </ul>

                    <button
                        onClick={onBackToMarket}
                        className="ps-btn-back"
                    >
                        Return to Marketplace
                    </button>
                </div>

                {/* Right Column: QR Generator */}
                <div className="ps-qr-col">
                    <TransactionQR txHash={txHash} />
                </div>
            </div>
        </div>
    );
}
