import React, { useState, useEffect, useMemo } from 'react';
// eslint-disable-next-line no-unused-vars
import { motion, AnimatePresence } from 'framer-motion';
import { formatEther } from 'viem';
import { QRScanner } from '../components/QRScanner';
import { useTxVerification } from '../hooks/useTxVerification';
import { SpotlightCard } from '../components/SpotlightCard';
import { hashAccountId } from '../utils/hashAccountId';
import { apiGet } from '../lib/apiClient';
import { shortenAddr } from '../utils/formatters';

function getQueryHash() {
    if (typeof window === 'undefined') return '';
    const params = new URLSearchParams(window.location.search);
    return (params.get('tx') || params.get('hash') || '').trim();
}

function formatEth(weiValue) {
    if (weiValue == null) return null;
    try {
        return `${formatEther(BigInt(weiValue))} ETH`;
    } catch {
        return `${weiValue} wei`;
    }
}

function getErrorPresentation(error, receipt) {
    const msg = (error || '').toLowerCase();
    if (receipt?.status === 'reverted' || msg.includes('reverted')) {
        return {
            title: 'Transaction Reverted',
            description: 'This transaction was mined on-chain, but execution reverted and no CarboCred state changes occurred.',
        };
    }
    if (msg.includes('not a carbocred') || msg.includes('verifiable carbocred')) {
        return {
            title: 'Not a CarboCred Proof',
            description: 'This transaction exists on-chain, but it is not a verified CarboCred contract transaction.',
        };
    }
    if (msg.includes('invalid transaction hash')) {
        return {
            title: 'Invalid Transaction Hash',
            description: 'Please enter a valid 0x-prefixed 64-character Ethereum transaction hash.',
        };
    }
    return {
        title: 'Verification Failed',
        description: 'The requested transaction could not be located on the blockchain.',
    };
}

function EntityBadge({ label, address, businessName }) {
    if (!address) return null;
    return (
        <div style={s.entityRow}>
            {label && <span style={s.entityRole}>{label}</span>}
            <div style={s.entityInfo}>
                {businessName && <span style={s.entityName}>{businessName}</span>}
                <span style={s.entityAddress}>{address}</span>
            </div>
        </div>
    );
}

export default function VerifyTransaction({ initialHash = '', onReturnHome }) {
    const resolvedInitialHash = (initialHash || getQueryHash()).trim();

    const [mode, setMode] = useState(resolvedInitialHash ? 'MANUAL' : 'SCAN');
    const [inputHash, setInputHash] = useState(resolvedInitialHash);
    const [activeHash, setActiveHash] = useState(resolvedInitialHash);
    const [profileState, setProfileState] = useState({ hash: '', map: {} });

    const {
        loading,
        exists,
        confirmed,
        valid,
        contractType,
        receipt,
        decodedEvents,
        primaryEvent,
        error,
        timestamp,
        verifyTransaction,
    } = useTxVerification();

    useEffect(() => {
        if (!activeHash) return;
        const timer = setTimeout(() => {
            verifyTransaction(activeHash);
        }, 0);
        return () => clearTimeout(timer);
    }, [activeHash, verifyTransaction]);

    const participantAddresses = useMemo(() => {
        const list = [];
        const seen = new Set();
        const add = (addr) => {
            if (typeof addr === 'string' && addr.trim()) {
                const key = addr.trim().toLowerCase();
                if (!seen.has(key)) {
                    seen.add(key);
                    list.push(addr.trim());
                }
            }
        };

        if (primaryEvent) {
            add(primaryEvent.entity);
            add(primaryEvent.seller);
            add(primaryEvent.buyer);
            if (Array.isArray(primaryEvent.participants)) {
                primaryEvent.participants.forEach(add);
            }
        }
        if (receipt?.from) add(receipt.from);
        return list;
    }, [primaryEvent, receipt]);

    useEffect(() => {
        if (!activeHash || !confirmed || participantAddresses.length === 0) return;

        let cancelled = false;
        const lookupHash = activeHash;

        Promise.all(
            participantAddresses.map(async (addr) => {
                try {
                    const accountId = await hashAccountId(addr);
                    const data = await apiGet(`/entity/profile/${accountId}`);
                    const name = data?.exists !== false && data?.businessName ? data.businessName : null;
                    return [addr.toLowerCase(), name];
                } catch {
                    return [addr.toLowerCase(), null];
                }
            })
        ).then((entries) => {
            if (cancelled) return;
            const nextMap = {};
            for (const [key, name] of entries) {
                if (name) nextMap[key] = name;
            }
            setProfileState({ hash: lookupHash, map: nextMap });
        });

        return () => {
            cancelled = true;
        };
    }, [activeHash, confirmed, participantAddresses]);

    const profileMap = useMemo(
        () => (profileState.hash === activeHash ? profileState.map : {}),
        [profileState, activeHash]
    );

    const getBusinessName = (addr) => (addr ? profileMap[addr.toLowerCase()] || null : null);

    const handleScanSuccess = (decodedHash) => {
        const cleaned = typeof decodedHash === 'string' ? decodedHash.trim() : '';
        setInputHash(cleaned);
        setActiveHash(cleaned);
        setMode('MANUAL');
    };

    const handleManualVerify = (e) => {
        e.preventDefault();
        const cleaned = inputHash.trim();
        if (cleaned) {
            setInputHash(cleaned);
            setActiveHash(cleaned);
        }
    };

    const resetScanner = () => {
        setInputHash('');
        setActiveHash('');
        setMode('SCAN');
    };

    const renderParticipants = () => {
        if (primaryEvent?.seller || primaryEvent?.buyer) {
            return (
                <div style={s.participantsStack}>
                    <EntityBadge
                        label="Seller"
                        address={primaryEvent.seller}
                        businessName={getBusinessName(primaryEvent.seller)}
                    />
                    {primaryEvent.seller && primaryEvent.buyer && (
                        <div style={s.transferArrow}>↓</div>
                    )}
                    <EntityBadge
                        label="Buyer"
                        address={primaryEvent.buyer}
                        businessName={getBusinessName(primaryEvent.buyer)}
                    />
                </div>
            );
        }

        const primaryEntity = primaryEvent?.entity || receipt?.from;
        return (
            <EntityBadge
                label={primaryEvent?.entity ? 'Entity' : 'Sender'}
                address={primaryEntity}
                businessName={getBusinessName(primaryEntity)}
            />
        );
    };

    const renderVerificationStatus = () => {
        if (!activeHash) {
            return (
                <motion.div
                    initial={{ opacity: 0 }}
                    animate={{ opacity: 1 }}
                    style={s.statusPlaceholder}
                >
                    Input a transaction hash or scan a QR code to begin blockchain verification.
                </motion.div>
            );
        }

        if (loading) {
            return (
                <motion.div
                    initial={{ opacity: 0, scale: 0.98 }}
                    animate={{ opacity: 1, scale: 1 }}
                    style={s.statusCard}
                >
                    <span style={s.statusIconLarge}>📡</span>
                    <h3 style={s.statusTitle}>Querying RPC Nodes</h3>
                    <p style={s.statusText}>Validating contract address and decoding transaction logs...</p>
                    <div style={s.loaderBar}><div style={s.loaderProgress} /></div>
                </motion.div>
            );
        }

        if (error || !exists || valid === false) {
            const errInfo = getErrorPresentation(error, receipt);
            return (
                <motion.div
                    initial={{ scale: 0.9, opacity: 0 }}
                    animate={{ scale: 1, opacity: 1 }}
                    style={s.errorCard}
                >
                    <div style={s.cardHead}>
                        <span style={s.statusIcon}>❌</span>
                        <h3 style={s.errorTitle}>{errInfo.title}</h3>
                    </div>
                    <p style={s.errorText}>{errInfo.description}</p>
                    {error && <div style={s.errorDetail}>{error}</div>}
                </motion.div>
            );
        }

        if (!confirmed) {
            return (
                <motion.div
                    initial={{ scale: 0.9, opacity: 0 }}
                    animate={{ scale: 1, opacity: 1 }}
                    style={s.pendingCard}
                >
                    <div style={s.cardHead}>
                        <motion.span
                            animate={{ rotate: 360 }}
                            transition={{ repeat: Infinity, duration: 2, ease: 'linear' }}
                            style={s.statusIcon}
                        >
                            ⏳
                        </motion.span>
                        <h3 style={s.pendingTitle}>Pending Confirmation</h3>
                    </div>
                    <p style={s.pendingText}>The transaction exists in the mempool but has not yet been minted into a block.</p>
                </motion.div>
            );
        }

        return (
            <motion.div
                initial={{ scale: 0.9, opacity: 0 }}
                animate={{ scale: 1, opacity: 1 }}
                style={s.successCard}
            >
                <div style={s.successHeader}>
                    <div style={s.checkIcon}>✅</div>
                    <div style={{ flex: 1 }}>
                        <div style={s.badgeRow}>
                            <h3 style={s.successTitle}>Verified CarboCred Proof</h3>
                            {contractType && (
                                <span style={s.contractBadge}>{contractType}</span>
                            )}
                        </div>
                        <p style={s.successSub}>On-chain contract &amp; event logs validated.</p>
                    </div>
                </div>

                <div style={s.resultGrid}>
                    {primaryEvent && (
                        <div style={s.resultBox}>
                            <span style={s.resLabel}>Action Type</span>
                            <div style={s.resVal}>
                                {primaryEvent.actionLabel}
                                <span style={s.eventTag}>{primaryEvent.eventName}</span>
                            </div>
                        </div>
                    )}

                    {primaryEvent?.amount != null && (
                        <div style={s.resultBox}>
                            <span style={s.resLabel}>Credit Amount</span>
                            <span style={s.resValHighlight}>{primaryEvent.amount} credits</span>
                        </div>
                    )}

                    {primaryEvent?.listingId != null && (
                        <div style={s.resultBox}>
                            <span style={s.resLabel}>Listing ID</span>
                            <span style={s.resValMono}>#{primaryEvent.listingId}</span>
                        </div>
                    )}

                    {primaryEvent?.totalPrice != null && (
                        <div style={s.resultBox}>
                            <span style={s.resLabel}>Total Price</span>
                            <span style={s.resValMono}>{formatEth(primaryEvent.totalPrice)}</span>
                        </div>
                    )}

                    {primaryEvent?.pricePerCredit != null && (
                        <div style={s.resultBox}>
                            <span style={s.resLabel}>Price / Credit</span>
                            <span style={s.resValMono}>{formatEth(primaryEvent.pricePerCredit)}</span>
                        </div>
                    )}

                    {primaryEvent?.reason && (
                        <div style={{ ...s.resultBox, gridColumn: 'span 2' }}>
                            <span style={s.resLabel}>Reason / Activity</span>
                            <span style={s.resVal}>{primaryEvent.reason}</span>
                        </div>
                    )}

                    <div style={{ ...s.resultBox, gridColumn: 'span 2' }}>
                        <span style={s.resLabel}>Participating Entities</span>
                        {renderParticipants()}
                    </div>

                    <div style={s.resultBox}>
                        <span style={s.resLabel}>Block Number</span>
                        <span style={s.resValMono}>{receipt.blockNumber.toLocaleString()}</span>
                    </div>
                    <div style={s.resultBox}>
                        <span style={s.resLabel}>Timestamp</span>
                        <span style={s.resVal}>{timestamp || 'N/A'}</span>
                    </div>
                    <div style={{ ...s.resultBox, gridColumn: 'span 2' }}>
                        <span style={s.resLabel}>Transaction Hash ({shortenAddr(activeHash)})</span>
                        <div style={s.resValSmallMono}>{activeHash}</div>
                    </div>

                    {Array.isArray(decodedEvents) && decodedEvents.length > 1 && (
                        <div style={{ ...s.resultBox, gridColumn: 'span 2' }}>
                            <span style={s.resLabel}>Additional Decoded Events ({decodedEvents.length})</span>
                            <div style={s.eventTrail}>
                                {decodedEvents.map((ev, idx) => (
                                    <span key={`${ev.eventName}-${idx}`} style={s.trailPill}>
                                        {ev.eventName}{ev.amount != null ? ` (${ev.amount})` : ''}
                                    </span>
                                ))}
                            </div>
                        </div>
                    )}
                </div>
            </motion.div>
        );
    };

    return (
        <motion.div
            initial={{ opacity: 0, y: 15 }}
            animate={{ opacity: 1, y: 0 }}
            style={s.page}
        >
            <div style={s.header}>
                <div>
                    <h1 style={s.title}>Verify a transaction</h1>
                    <p style={s.subtitle}>
                        Reads the transaction from the blockchain and shows what it did. This proves that it happened, not that the report behind it is true.
                    </p>
                </div>
                {onReturnHome && (
                    <button onClick={onReturnHome} className="btn btn-outline">
                        Back to App
                    </button>
                )}
            </div>

            <div style={s.layout}>
                <div style={s.side}>
                    <div style={s.tabs}>
                        <button
                            style={mode === 'SCAN' ? s.tabActive : s.tab}
                            onClick={() => setMode('SCAN')}
                        >
                            📷 Scanner Mode
                        </button>
                        <button
                            style={mode === 'MANUAL' ? s.tabActive : s.tab}
                            onClick={() => setMode('MANUAL')}
                        >
                            ⌨️ Manual Hash
                        </button>
                    </div>

                    <AnimatePresence mode="wait">
                        {mode === 'SCAN' ? (
                            <motion.div
                                key="scan"
                                initial={{ opacity: 0, x: -10 }}
                                animate={{ opacity: 1, x: 0 }}
                                exit={{ opacity: 0, x: 10 }}
                                style={s.panel}
                            >
                                <QRScanner onScanSuccess={handleScanSuccess} />
                            </motion.div>
                        ) : (
                            <motion.div
                                key="manual"
                                initial={{ opacity: 0, x: -10 }}
                                animate={{ opacity: 1, x: 0 }}
                                exit={{ opacity: 0, x: 10 }}
                                style={s.panel}
                            >
                                <SpotlightCard style={s.formCard}>
                                    <form onSubmit={handleManualVerify} style={s.form}>
                                        <div style={s.field}>
                                            <label style={s.label} htmlFor="verify-hash">Transaction Hash (0x)</label>
                                            <input id="verify-hash"
                                                type="text"
                                                placeholder="0x..."
                                                style={s.input}
                                                value={inputHash}
                                                onChange={(e) => setInputHash(e.target.value)}
                                            />
                                        </div>
                                        <button
                                            type="submit"
                                            disabled={loading || !inputHash}
                                            className="btn btn-primary btn-full"
                                        >
                                            {loading ? 'Verifying...' : 'Verify Transaction'}
                                        </button>

                                        {activeHash && (
                                            <button
                                                type="button"
                                                onClick={resetScanner}
                                                style={s.btnReset}
                                            >
                                                Scan another code
                                            </button>
                                        )}
                                    </form>
                                </SpotlightCard>
                            </motion.div>
                        )}
                    </AnimatePresence>
                </div>

                <div style={s.main}>
                    <div style={s.sticky}>
                        {renderVerificationStatus()}
                    </div>
                </div>
            </div>
        </motion.div>
    );
}

const s = {
    page: { maxWidth: '1000px', margin: '0 auto', padding: '2rem 1.5rem', width: '100%' },
    header: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '2.5rem', gap: '1rem', flexWrap: 'wrap' },
    title: { fontFamily: "'Space Grotesk', sans-serif", fontSize: '2rem', fontWeight: 800, color: 'var(--obs-text-1)', margin: '0 0 0.4rem' },
    subtitle: { color: 'var(--obs-text-3)', fontSize: '0.95rem', maxWidth: '600px', lineHeight: 1.5 },
    layout: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))', gap: '2rem' },
    side: { display: 'flex', flexDirection: 'column', gap: '1.5rem' },
    main: { minHeight: '300px' },
    sticky: { position: 'sticky', top: '2rem' },
    tabs: { display: 'flex', background: 'var(--obs-surface)', padding: '0.25rem', borderRadius: '0.85rem', border: '1px solid var(--obs-border)' },
    tab: { flex: 1, padding: '0.75rem', fontSize: '0.85rem', fontWeight: 600, color: 'var(--obs-text-3)', background: 'none', border: 'none', cursor: 'pointer', borderRadius: '0.65rem', transition: 'all 0.2s' },
    tabActive: { flex: 1, padding: '0.75rem', fontSize: '0.85rem', fontWeight: 700, color: 'var(--obs-text-1)', background: 'var(--obs-surface-2)', border: '1px solid var(--obs-border)', cursor: 'default', borderRadius: '0.65rem', boxShadow: '0 2px 8px rgba(0,0,0,0.08)' },
    panel: { width: '100%' },
    formCard: { background: 'var(--obs-surface)', border: '1px solid var(--obs-border)', borderRadius: '1rem', padding: '1.5rem' },
    form: { display: 'flex', flexDirection: 'column', gap: '1.25rem' },
    field: { display: 'flex', flexDirection: 'column', gap: '0.5rem' },
    label: { fontSize: '0.7rem', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.05em', color: 'var(--obs-text-3)' },
    input: { background: 'var(--obs-surface-2)', border: '1px solid var(--obs-border)', borderRadius: '0.65rem', padding: '0.75rem 1rem', color: 'var(--obs-text-1)', fontFamily: 'monospace', fontSize: '0.9rem', outline: 'none' },
    btnReset: { background: 'none', border: 'none', color: 'var(--obs-text-3)', fontSize: '0.8rem', cursor: 'pointer', marginTop: '0.5rem' },

    statusPlaceholder: { padding: '3rem 2rem', textAlign: 'center', color: 'var(--obs-text-3)', border: '2px dashed var(--obs-border)', borderRadius: '1rem', fontSize: '0.95rem' },
    statusCard: { padding: '2.5rem', textAlign: 'center', background: 'var(--obs-surface)', border: '1px solid var(--obs-border)', borderRadius: '1.25rem', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '1rem' },
    statusIconLarge: { fontSize: '2.5rem' },
    statusTitle: { fontSize: '1.25rem', fontWeight: 700, color: 'var(--obs-text-1)', margin: 0 },
    statusText: { color: 'var(--obs-text-2)', fontSize: '0.9rem' },
    loaderBar: { width: '100%', height: '4px', background: 'var(--obs-border)', borderRadius: '2px', overflow: 'hidden', marginTop: '1rem' },
    loaderProgress: { width: '40%', height: '100%', background: 'var(--obs-green)', animation: 'load 1.5s infinite ease-in-out' },

    errorCard: { padding: '2rem', background: 'var(--obs-red-dim)', border: '1px solid rgba(248,113,113,0.25)', borderRadius: '1rem' },
    cardHead: { display: 'flex', alignItems: 'center', gap: '0.75rem', marginBottom: '1rem' },
    statusIcon: { fontSize: '1.5rem' },
    errorTitle: { fontSize: '1.25rem', fontWeight: 700, color: 'var(--obs-red)', margin: 0 },
    errorText: { color: 'var(--obs-red)', fontSize: '0.95rem', marginBottom: '1rem' },
    errorDetail: { padding: '0.75rem', background: 'var(--obs-surface-2)', border: '1px solid rgba(248,113,113,0.2)', borderRadius: '0.5rem', color: 'var(--obs-red)', fontFamily: 'monospace', fontSize: '0.75rem', wordBreak: 'break-all' },

    pendingCard: { padding: '2rem', background: 'rgba(234,179,8,0.08)', border: '1px solid rgba(234,179,8,0.3)', borderRadius: '1rem' },
    pendingTitle: { fontSize: '1.25rem', fontWeight: 700, color: '#d97706', margin: 0 },
    pendingText: { color: 'var(--obs-text-2)', fontSize: '0.95rem' },

    successCard: { padding: '2rem', background: 'var(--obs-green-glow)', border: '1px solid rgba(16,185,129,0.25)', borderRadius: '1.25rem', boxShadow: '0 0 40px -10px rgba(16,185,129,0.1)' },
    successHeader: { display: 'flex', alignItems: 'center', gap: '1rem', paddingBottom: '1.5rem', borderBottom: '1px solid rgba(16,185,129,0.15)', marginBottom: '1.5rem' },
    checkIcon: { width: '44px', height: '44px', background: 'var(--obs-green)', color: '#fff', borderRadius: '50%', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: '1.25rem', boxShadow: '0 4px 12px rgba(16,185,129,0.3)', flexShrink: 0 },
    badgeRow: { display: 'flex', alignItems: 'center', gap: '0.6rem', flexWrap: 'wrap' },
    successTitle: { fontSize: '1.35rem', fontWeight: 800, color: 'var(--obs-green)', margin: 0 },
    contractBadge: { fontSize: '0.7rem', fontWeight: 700, color: 'var(--obs-green)', background: 'var(--obs-green-dim)', border: '1px solid rgba(16,185,129,0.3)', padding: '0.2rem 0.55rem', borderRadius: '9999px', fontFamily: 'monospace' },
    successSub: { color: 'var(--obs-text-2)', fontSize: '0.85rem', margin: '0.25rem 0 0' },
    resultGrid: { display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '1rem' },
    resultBox: { padding: '0.85rem 1rem', background: 'var(--obs-surface-2)', borderRadius: '0.75rem', border: '1px solid var(--obs-border)' },
    resLabel: { fontSize: '0.65rem', fontWeight: 700, color: 'var(--obs-text-3)', textTransform: 'uppercase', letterSpacing: '0.05em', display: 'block', marginBottom: '0.25rem' },
    resVal: { color: 'var(--obs-text-1)', fontWeight: 600, fontSize: '0.95rem', display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' },
    resValHighlight: { color: 'var(--obs-green)', fontWeight: 800, fontSize: '1.1rem', fontFamily: 'monospace' },
    eventTag: { fontSize: '0.7rem', fontFamily: 'monospace', color: 'var(--obs-green)', background: 'var(--obs-green-dim)', padding: '0.15rem 0.45rem', borderRadius: '0.35rem' },
    resValMono: { color: 'var(--obs-text-1)', fontWeight: 700, fontSize: '1.05rem', fontFamily: 'monospace' },
    resValSmallMono: { color: 'var(--obs-green)', fontSize: '0.75rem', fontFamily: 'monospace', wordBreak: 'break-all' },

    participantsStack: { display: 'flex', flexDirection: 'column', gap: '0.45rem' },
    entityRow: { display: 'flex', alignItems: 'baseline', gap: '0.6rem', flexWrap: 'wrap' },
    entityRole: { fontSize: '0.7rem', fontWeight: 700, textTransform: 'uppercase', color: 'var(--obs-text-3)', minWidth: '46px' },
    entityInfo: { display: 'flex', flexDirection: 'column', gap: '0.1rem' },
    entityName: { color: 'var(--obs-text-1)', fontWeight: 700, fontSize: '0.95rem' },
    entityAddress: { color: 'var(--obs-text-2)', fontFamily: 'monospace', fontSize: '0.75rem', wordBreak: 'break-all' },
    transferArrow: { color: 'var(--obs-green)', fontWeight: 700, fontSize: '0.9rem', paddingLeft: '0.25rem' },

    eventTrail: { display: 'flex', flexWrap: 'wrap', gap: '0.4rem', marginTop: '0.2rem' },
    trailPill: { fontSize: '0.72rem', fontFamily: 'monospace', color: 'var(--obs-text-2)', background: 'var(--obs-surface)', border: '1px solid var(--obs-border)', padding: '0.2rem 0.5rem', borderRadius: '0.4rem' },
};
