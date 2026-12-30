import React, { useState, useEffect } from 'react';
import { generateTransactionQR } from '../utils/qrGenerator';

export function TransactionQR({ txHash }) {
    const [qrDataUrl, setQrDataUrl] = useState(null);
    const [loading, setLoading] = useState(true);
    const [copied, setCopied] = useState(false);

    useEffect(() => {
        if (!txHash) return;

        generateTransactionQR(txHash)
            .then(url => {
                setQrDataUrl(url);
                setLoading(false);
            })
            .catch(err => {
                console.error(err);
                setLoading(false);
            });
    }, [txHash]);

    const handleCopy = () => {
        navigator.clipboard.writeText(txHash);
        setCopied(true);
        setTimeout(() => setCopied(false), 2000);
    };

    if (!txHash) return null;

    return (
        <div className="txqr-card">
            <div className="txqr-header">
                <div className="txqr-check">✓</div>
                <h3 className="txqr-title">Purchase Successful</h3>
            </div>

            <div className="txqr-frame">
                {loading || !qrDataUrl ? (
                    <div className="txqr-placeholder">
                        <span>Generating QR...</span>
                    </div>
                ) : (
                    <img
                        src={qrDataUrl}
                        alt="Transaction Verification QR"
                        className="txqr-img"
                    />
                )}
            </div>

            <p className="txqr-desc">
                Scan this QR code using the CarboCred verification portal to trustlessly validate this transaction on-chain.
            </p>

            <div className="txqr-actions">
                <div className="txqr-hash-bar">
                    <div className="txqr-hash-tag">TX</div>
                    <div className="txqr-hash-value">{txHash}</div>
                    <button
                        type="button"
                        onClick={handleCopy}
                        className="txqr-copy-btn"
                        title="Copy Hash"
                    >
                        {copied ? 'Copied' : 'Copy'}
                    </button>
                </div>

                {qrDataUrl && (
                    <a
                        href={qrDataUrl}
                        download={`carbocred-tx-${txHash.slice(0, 8)}.png`}
                        className="txqr-download-btn"
                    >
                        <span>⬇️</span> Download QR Code Image
                    </a>
                )}
            </div>
        </div>
    );
}
