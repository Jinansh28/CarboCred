import { aggregateCarbonTrends } from '../utils/carbonAnalyticsEngine';
import { LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip, Legend, ResponsiveContainer } from 'recharts';

export function CarbonTrendChart({ transactions, address, loading, error }) {
    if (error) return <div className="ca-chart-empty" role="alert">On-chain history unavailable: {error}</div>;
    if (loading && !transactions?.length) return <div className="ca-chart-empty">Loading on-chain history…</div>;
    const data = aggregateCarbonTrends(transactions, address);
    if (!data.length) return <div className="ca-chart-empty">No on-chain activity recorded yet.</div>;

    return (
        <div className="ca-chart-card" style={{ height: '28rem' }}>
            <h3 className="ca-chart-title" style={{ marginBottom: '1rem' }}>On-chain balances (kg CO₂e)</h3>
            <div className="ca-chart-container">
                <ResponsiveContainer width="100%" height="100%">
                    <LineChart
                        data={data}
                        margin={{ top: 5, right: 30, left: 0, bottom: 5 }}
                    >
                        <CartesianGrid strokeDasharray="3 3" stroke="#334155" vertical={false} />
                        <XAxis
                            dataKey="name"
                            stroke="#94a3b8"
                            tick={{ fill: '#94a3b8' }}
                            axisLine={{ stroke: '#475569' }}
                        />
                        <YAxis
                            stroke="#94a3b8"
                            tick={{ fill: '#94a3b8' }}
                            axisLine={{ stroke: '#475569' }}
                            tickFormatter={(value) => `${value} kg`}
                        />
                        <Tooltip
                            formatter={value => `${value} kg CO₂e`}
                            contentStyle={{ backgroundColor: '#1e293b', borderColor: '#334155', color: '#f8fafc', borderRadius: '8px' }}
                            itemStyle={{ color: '#e2e8f0' }}
                            labelStyle={{ color: '#94a3b8', marginBottom: '8px' }}
                        />
                        <Legend verticalAlign="top" height={36} iconType="circle" />

                        <Line type="stepAfter" dataKey="Credits" stroke="#22c55e" strokeWidth={3} dot={{ r: 4 }} activeDot={{ r: 6 }} />
                        <Line type="stepAfter" dataKey="Debt" stroke="#f43f5e" strokeWidth={3} dot={{ r: 4 }} activeDot={{ r: 6 }} />
                        <Line type="stepAfter" dataKey="Net" stroke="#eab308" strokeWidth={3} strokeDasharray="5 5" dot={{ r: 4 }} activeDot={{ r: 6 }} />
                    </LineChart>
                </ResponsiveContainer>
            </div>
        </div>
    );
}
