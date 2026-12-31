export const WALLET = "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266";

const NOTHING = {
    gridElectricityKwh: null, dieselLitres: null, vehicleKm: null, otherDirectCo2eKg: null,
    solarKwh: null, solarCapacityKw: null, recycledKg: null, treesPlanted: null,
};

/** A valid request body for October 2025. Pass only what a test wants to change. */
export function reportBody({ activities, ...changes } = {}) {
    return {
        report: {
            facilityName: "Pune workshop",
            fromMonth: "2025-10",
            toMonth: "2025-10",
            activities: { ...NOTHING, gridElectricityKwh: "1200.50", vehicleKm: "340", solarKwh: "400", solarCapacityKw: "5", ...activities },
            otherDirectNote: "",
            evidence: { reference: "Bill 2025-10", sha256: null },
            ...changes,
        },
    };
}
