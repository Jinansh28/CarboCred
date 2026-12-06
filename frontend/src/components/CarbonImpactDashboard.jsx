import { useId, useState } from 'react';
import { useCarbonAnalytics } from '../hooks/useCarbonAnalytics';
import { useUserTransactions } from '../hooks/useUserTransactions';
import { EmissionBreakdownChart } from './EmissionBreakdownChart';
import { NetZeroGauge } from './NetZeroGauge';
import { CarbonTrendChart } from './CarbonTrendChart';
import '../styles/analytics.css';

export function CarbonImpactDashboard() {
    const { metrics, inputs, updateInputs, resetSimulator, loading, error, refresh } = useCarbonAnalytics();
    const history = useUserTransactions();
    const [isEditing, setIsEditing] = useState(false);

    if (loading && !metrics) {
        return (
            <div className="ca-loading">
                <div className="ca-skeleton-title"></div>
                <div className="ca-stats-grid">
                    {[1, 2, 3, 4].map(i => <div key={i} className="ca-skeleton-card"></div>)}
                </div>
                <div className="ca-charts-grid-2" style={{ marginTop: '1.5rem' }}>
                    <div className="ca-skeleton-chart"></div>
                    <div className="ca-skeleton-chart"></div>
                </div>
            </div>
        );
    }

    if (error && !metrics) {
        return (
            <div className="ca-error">
                <div className="ca-error-box">
                    <strong>Analytics Error:</strong> {error}
                </div>
            </div>
        );
    }

    if (!metrics) return <div className="ca-chart-empty">On-chain position unavailable.</div>;
    const chainNet = metrics.totals.creditsOwned - metrics.breakdown.onChainDebt;
    const hasScenario = Object.values(inputs).some(value => Number(value) > 0);

    return (
        <div className="ca-dashboard">
            {/* Header & Controls */}
            <div className="ca-header">
                <div>
                    <h2 className="ca-title">Carbon Impact Analytics</h2>
                    <p className="ca-subtitle">Wallet balances and cumulative on-chain activity.</p>
                </div>

                <div className="ca-controls">
                    <button
                        onClick={() => setIsEditing(!isEditing)}
                        className="btn btn-outline text-sm"
                    >
                        {isEditing ? 'Close Simulator' : 'Open What-If Simulator'}
                    </button>
                    <button
                        onClick={() => { refresh(); history.refresh(); }}
                        disabled={loading}
                        className="btn btn-primary text-sm flex items-center gap-2"
                    >
                        {loading ? '↻ Syncing' : '↻ Sync Chain'}
                    </button>
                </div>
            </div>

            {/* Input Editor Panel (Collapsible) */}
            {isEditing && (
                <div className="ca-editor-panel">
                    <h3 className="ca-editor-title">What-If Scenario Simulator</h3>
                    <p>Inputs start at 0. Changes preview a hypothetical footprint locally and are never saved on-chain.</p>
                    <button className="btn btn-outline text-sm" onClick={resetSimulator}>Reset to 0</button>
                    <div className="ca-editor-grid">
                        <InputGroup
                            label="Electricity (kWh/mo)"
                            value={inputs.electricityKWh}
                            onChange={(e) => updateInputs({ electricityKWh: e.target.value })}
                        />
                        <InputGroup
                            label="Water (KL/mo)"
                            value={inputs.waterKL}
                            onChange={(e) => updateInputs({ waterKL: e.target.value })}
                        />
                        <InputGroup
                            label="Direct Scope 1 (kg CO₂e)"
                            value={inputs.directCO2Kg}
                            onChange={(e) => updateInputs({ directCO2Kg: e.target.value })}
                        />
                        <InputGroup
                            label="Physical Trees Planted"
                            value={inputs.treesPlanted}
                            onChange={(e) => updateInputs({ treesPlanted: e.target.value })}
                        />
                    </div>
                </div>
            )}

            {/* Top Stat Cards */}
            <div className="ca-stats-grid" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))' }}>
                <StatCard title="On-Chain Debt" value={metrics.breakdown.onChainDebt} unit="kg CO₂e" color="ca-text-red" />
                <StatCard title="On-Chain Net Position" value={chainNet} unit="kg CO₂e"
                    color={chainNet > 0 ? 'ca-text-green' : chainNet < 0 ? 'ca-text-red' : ''} />
                <StatCard title="Credits Owned" value={metrics.totals.creditsOwned} unit="kg CO₂e" color="ca-text-green" />
            </div>

            <h3 className="ca-chart-title">{hasScenario ? 'What-If Scenario Projection' : 'Current Footprint'}</h3>
            <div className="ca-stats-grid">
                <StatCard title="Gross Emissions" value={metrics.totals.emissions} unit="kg CO₂e" color="ca-text-red" />
                <StatCard title="Physical Removals" value={metrics.totals.removals} unit="kg CO₂e" color="ca-text-blue" />
                <StatCard
                    title="Net Emissions"
                    value={metrics.position.netCO2}
                    unit="kg CO₂e"
                    color={metrics.position.netCO2 > 0 ? "ca-text-yellow" : "ca-text-green"}
                />
            </div>

            {/* Middle Row: Charts */}
            <div className="ca-charts-grid-2">
                <EmissionBreakdownChart breakdown={metrics.breakdown} />
                <NetZeroGauge insight={metrics.insight} />
            </div>

            {/* Bottom Row: Trends and Insights */}
            <div className="ca-charts-grid-3">
                <div>
                    <CarbonTrendChart transactions={history.balanceLogs} address={history.address}
                        loading={history.loading} error={history.error} />
                </div>

                <div>
                    {/* Hotspot Insight */}
                    <div className="ca-insight-panel">
                        <h3 className="ca-insight-title">
                            <span>💡</span> Intelligence Analysis
                        </h3>

                        <div>
                            <InsightRow
                                label="Primary Emission Hotspot"
                                value={metrics.insight.hotspot}
                                critical={metrics.insight.hotspot !== 'None'}
                            />

                            <InsightRow
                                label="Carbon Deficit"
                                value={`${metrics.position.carbonDeficit} kg CO₂e`}
                                critical={metrics.position.carbonDeficit > 0}
                            />

                            <InsightRow
                                label="Carbon Surplus"
                                value={`${metrics.position.carbonSurplus} kg CO₂e`}
                                good={metrics.position.carbonSurplus > 0}
                            />
                        </div>

                        {metrics.position.carbonDeficit > 0 && (
                            <div className="ca-recommendation">
                                <strong>Recommendation:</strong> Offset the {metrics.position.carbonDeficit} kg CO₂e deficit with {Math.ceil(metrics.position.carbonDeficit)} credits.
                            </div>
                        )}
                    </div>
                </div>
            </div>
        </div>
    );
}

// Helper Components
function StatCard({ title, value, unit, color }) {
    return (
        <div className="ca-stat-card">
            <div className="ca-stat-title">{title}</div>
            <div className="ca-stat-value-wrap">
                <span className={`ca-stat-value ${color}`}>{value}</span>
                <span className="ca-stat-unit">{unit}</span>
            </div>
        </div>
    );
}

function InputGroup({ label, value, onChange }) {
    const id = useId();
    return (
        <div className="ca-input-group">
            <label className="ca-input-label" htmlFor={id}>{label}</label>
            <input
                id={id}
                min="0"
                type="number"
                value={value}
                onChange={onChange}
                className="ca-input"
            />
        </div>
    );
}

function InsightRow({ label, value, critical, good }) {
    let valueClass = 'ca-insight-value';
    if (critical) valueClass += ' critical';
    if (good) valueClass += ' good';

    return (
        <div className="ca-insight-row">
            <span className="ca-insight-label">{label}</span>
            <span className={valueClass}>{value}</span>
        </div>
    );
}
