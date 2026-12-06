import { GRID_KG_PER_KWH, TREE_KG_PER_YEAR, nonNegativeAmount } from '../lib/carbonCalculator';

const WATER_KG_PER_KL = 0.344;

// Every balance, emission and removal is measured in kg CO₂e.
export function computeCarbonAnalytics(inputs = {}) {
    const electricityCO2Kg = nonNegativeAmount(inputs.electricityKWh) * GRID_KG_PER_KWH;
    const waterCO2Kg = nonNegativeAmount(inputs.waterKL) * WATER_KG_PER_KL;
    const directCO2Kg = nonNegativeAmount(inputs.directCO2Kg);
    const onChainEmissions = nonNegativeAmount(inputs.emissionsDebt);
    const creditsOwned = nonNegativeAmount(inputs.creditsOwned);
    const totalEmissions = electricityCO2Kg + waterCO2Kg + directCO2Kg + onChainEmissions;
    const totalRemovals = nonNegativeAmount(inputs.treesPlanted) * TREE_KG_PER_YEAR;
    const totalMitigation = totalRemovals + creditsOwned;

    // --- 3. Compute Net Position ---
    const netCO2 = totalEmissions - totalMitigation;

    const carbonDeficit = netCO2 > 0 ? netCO2 : 0;
    const carbonSurplus = netCO2 < 0 ? Math.abs(netCO2) : 0;

    // --- 4. Net Zero Progress ---
    // Formula: clamp((totalRemovals + creditsOwned) / totalEmissions, 0, 1.5)
    // If emissions are 0 and mitigation is > 0, progress is technically infinite, clamp at 1.5 (150%)
    let progressRatio = 0;
    if (totalEmissions > 0) {
        progressRatio = totalMitigation / totalEmissions;
    } else if (totalMitigation > 0) {
        progressRatio = 1.5;
    }

    // Clamp between 0 and 1.5
    const netZeroProgress = Math.max(0, Math.min(progressRatio, 1.5));

    // Status Label
    let statusLabel = 'Neutral';
    if (netCO2 < 0) statusLabel = 'Net Positive';
    else if (netCO2 > 0) statusLabel = 'Carbon Deficit';

    // Hotspot Label
    let hotspot = 'None';
    if (totalEmissions > 0) {
        if (onChainEmissions / totalEmissions > 0.5) hotspot = 'On-Chain Debt';
        else if (directCO2Kg / totalEmissions > 0.5) hotspot = 'Direct Operations';
        else if (electricityCO2Kg / totalEmissions > 0.5) hotspot = 'Grid Electricity';
        else if (waterCO2Kg / totalEmissions > 0.5) hotspot = 'Water Consumption';
    }

    return {
        breakdown: {
            onChainDebt: Number(onChainEmissions.toFixed(2)),
            directCO2: Number(directCO2Kg.toFixed(2)),
            electricityCO2: Number(electricityCO2Kg.toFixed(2)),
            waterCO2: Number(waterCO2Kg.toFixed(2)),
        },
        totals: {
            emissions: Number(totalEmissions.toFixed(2)),
            removals: Number(totalRemovals.toFixed(2)),
            creditsOwned: Number(creditsOwned.toFixed(2)),
            mitigation: Number(totalMitigation.toFixed(2))
        },
        position: {
            netCO2: Number(netCO2.toFixed(2)),
            carbonDeficit: Number(carbonDeficit.toFixed(2)),
            carbonSurplus: Number(carbonSurplus.toFixed(2)),
        },
        insight: {
            netZeroProgress: Number(netZeroProgress.toFixed(4)), // e.g. 0.85 = 85%
            progressPercentage: Math.round(netZeroProgress * 100),
            statusLabel,
            hotspot
        }
    };
}

/** End-of-day wallet balances reconstructed from deduplicated ERC-1155 logs.
 * If any timestamp is missing, use blocks for the entire series to preserve ordering.
 */
export function aggregateCarbonTrends(transactions = [], walletAddress) {
    if (!walletAddress) return [];
    const wallet = walletAddress.toLowerCase();
    const logs = transactions.filter(log =>
        (log.eventName === 'TransferSingle' || log.eventName === 'TransferBatch') &&
        [log.args.from, log.args.to].some(address => address.toLowerCase() === wallet)
    );
    const byDay = logs.every(log => Number.isFinite(log.timestamp));
    const buckets = new Map();
    for (const { args, timestamp, blockNumber, eventName } of logs) {
        const bucket = byDay ? new Date(timestamp).toISOString().slice(0, 10) : blockNumber;
        const delta = buckets.get(bucket) ?? { credits: 0n, debt: 0n };
        const incoming = args.to.toLowerCase() === wallet ? 1n : 0n;
        const outgoing = args.from.toLowerCase() === wallet ? 1n : 0n;
        const ids = eventName === 'TransferBatch' ? args.ids : [args.id];
        const values = eventName === 'TransferBatch' ? args.values : [args.value];
        ids.forEach((id, index) => {
            const change = (incoming - outgoing) * BigInt(values[index]);
            if (BigInt(id) === 0n) delta.credits += change;
            if (BigInt(id) === 1n) delta.debt += change;
        });
        buckets.set(bucket, delta);
    }

    let credits = 0n;
    let debt = 0n;
    return [...buckets.keys()].sort((a, b) => a < b ? -1 : a > b ? 1 : 0).map(bucket => {
        const delta = buckets.get(bucket);
        credits += delta.credits;
        debt += delta.debt;
        return {
            name: byDay ? bucket : `Block ${bucket}`,
            Credits: Number(credits), Debt: Number(debt), Net: Number(credits - debt),
        };
    });
}
