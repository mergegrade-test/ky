/** A reading and how it is priced. */
export interface Reading {
  kind: "metered" | "raw";
  value: number;
}

const SURCHARGE = 1.17;
const DISCOUNT = 0.83;
const THRESHOLD = 37;

/** The price of one reading: metered readings above the threshold get a surcharge or a discount. */
export function priceOf(reading: Reading, surcharge: boolean): number {
  if (reading.kind !== "metered" || reading.value <= THRESHOLD) return 0;
  return reading.value * (surcharge ? SURCHARGE : DISCOUNT);
}

/** Prices every reading; the input is never changed. */
export function priceAll(readings: readonly Reading[], surcharge: boolean): number[] {
  return readings.map((r) => priceOf(r, surcharge));
}
