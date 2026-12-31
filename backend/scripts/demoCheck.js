/**
 * scripts/demoCheck.js
 *
 * Shows what the automatic check says about three sample reports. It needs no database, no
 * blockchain and no .env file:  node scripts/demoCheck.js
 */

import currentFactors from '../src/factors/index.js';
import { calculateReport } from '../src/services/reportCalculator.js';
import { checkReport } from '../src/services/reportCheck/checkReport.js';
import config from '../src/services/reportCheck/config.json' with { type: 'json' };

/** A workshop that reports about 1,200 kWh of electricity and 300 km of car travel each month. */
function monthlyReport(month, gridElectricityKwh, vehicleKm, approved = true) {
    const activities = {
        gridElectricityKwh, vehicleKm, dieselLitres: null, otherDirectCo2eKg: null,
        solarKwh: null, solarCapacityKw: null, recycledKg: null, treesPlanted: null,
    };
    return {
        id: `2025-${String(month).padStart(2, '0')}`,
        approved,
        periodStart: new Date(Date.UTC(2025, month - 1, 1)),
        periodEnd: new Date(Date.UTC(2025, month, 0)),
        activities,
        evidence: { reference: `Bill 2025-${month}`, sha256: null },
        preview: null,
        ...calculateReport(activities, currentFactors),
    };
}

const history = {
    facilityReports: [monthlyReport(6, '1180', '310'), monthlyReport(7, '1240', '290'), monthlyReport(8, '1215', '305'), monthlyReport(9, '1190', '320')],
    evidenceMatches: [],
};

const samples = {
    'Normal month': monthlyReport(10, '1205', '315', false),
    'Emissions cut to less than half': monthlyReport(10, '520', '130', false),
    'Megawatt-hours entered as kilowatt-hours': monthlyReport(10, '1.2', '315', false),
};

for (const [name, report] of Object.entries(samples)) {
    const { level, reasons } = checkReport(report, history, config);
    console.log(`\n${name}: ${report.debtKg} kg debt -> ${level}`);
    for (const { rule, message, values } of reasons) console.log(`  ${rule}: ${message} ${JSON.stringify(values)}`);
}
console.log('\nThe check only advises. An admin decides every report.');
