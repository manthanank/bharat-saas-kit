// Pure integer-paise INR currency and GST utilities (zero floating-point drift).

const inrIntegerFormatter = new Intl.NumberFormat("en-IN");

/**
 * Formats integer paise into Indian Rupee display string using Indian lakh/crore grouping.
 * Examples:
 *   2500 -> "₹25"
 *   2550 -> "₹25.50"
 *   12500000 -> "₹1,25,000"
 */
export function formatINR(paise: number, options?: { alwaysDecimals?: boolean }): string {
  const safe = Math.trunc(Number.isFinite(paise) ? paise : 0);
  if (safe === 0) {
    return options?.alwaysDecimals ? "₹0.00" : "₹0";
  }
  const sign = safe < 0 ? "-" : "";
  const abs = Math.abs(safe);
  const rupees = Math.trunc(abs / 100);
  const rem = abs % 100;
  const rupeesStr = inrIntegerFormatter.format(rupees);
  if (rem === 0 && !options?.alwaysDecimals) {
    return `${sign}₹${rupeesStr}`;
  }
  return `${sign}₹${rupeesStr}.${String(rem).padStart(2, "0")}`;
}

/**
 * Converts integer paise to numeric INR rupees rounded to 2 decimal places (for JSON payloads).
 */
export function paiseToRupees(paise: number): number {
  if (!Number.isSafeInteger(Math.round(paise))) {
    throw new RangeError(`Unsafe paise value: ${paise}`);
  }
  return Math.round(paise) / 100;
}

/**
 * Formats positive integer paise as the exact decimal string required by NPCI UPI `am=`.
 * Examples: 2500 -> "25.00", 4550 -> "45.50"
 */
export function paiseToUpiAmount(paise: number): string {
  if (!Number.isSafeInteger(paise) || paise <= 0) {
    throw new RangeError(`UPI amount must be a positive safe integer in paise, got: ${paise}`);
  }
  const rupees = Math.trunc(paise / 100);
  const rem = paise % 100;
  return `${rupees}.${String(rem).padStart(2, "0")}`;
}

export interface ParseRupeesOptions {
  /** Allow "0" or "0.00" (default: false). */
  allowZero?: boolean;
  /** Strip "₹", commas, and surrounding whitespace (default: true). */
  stripFormatting?: boolean;
}

/**
 * Parses a rupee string or number (e.g. "25", "1,250.50", "₹45.5", 19.99) into integer paise
 * using exact decimal string splitting — never `parseFloat(val) * 100` (which breaks on 19.99 * 100).
 * Rejects negative numbers, NaN, scientific notation, and more than 2 fractional digits.
 */
export function rupeesInputToPaise(
  input: string | number,
  options?: ParseRupeesOptions,
): number | null {
  let raw: string;
  if (typeof input === "number") {
    if (!Number.isFinite(input) || input < 0) return null;
    raw = String(input);
  } else if (typeof input === "string") {
    raw = input;
  } else {
    return null;
  }

  const cleaned =
    options?.stripFormatting === false
      ? raw.trim()
      : raw.trim().replace(/[₹,\s]/g, "");

  if (!/^\d+(\.\d{1,2})?$/.test(cleaned)) {
    return null;
  }

  const [rupeePart = "0", fracPart = ""] = cleaned.split(".");
  const rupees = Number.parseInt(rupeePart, 10);
  const paise = Number.parseInt(fracPart.padEnd(2, "0"), 10);
  const total = rupees * 100 + paise;

  if (!Number.isSafeInteger(total)) return null;
  if (!options?.allowZero && total <= 0) return null;
  if (total < 0) return null;

  return total;
}

export interface GstCalculationInput {
  subtotalPaise: number;
  gstEnabled: boolean;
  gstRatePct: number;
  gstInclusive: boolean;
  deliveryFeePaise?: number;
}

export interface GstCalculationResult {
  subtotalPaise: number;
  taxableBasePaise: number;
  taxPaise: number;
  cgstPaise: number;
  sgstPaise: number;
  taxInclusive: boolean;
  deliveryFeePaise: number;
  totalPaise: number;
}

/**
 * Calculates authoritative GST + delivery totals using integer paise math.
 * Splits tax into CGST and SGST with zero lost paise (cgst + sgst === taxPaise).
 * - Exclusive GST: tax = round(subtotal * rate / 100), total = subtotal + tax + delivery
 * - Inclusive GST: taxableBase = round(subtotal * 100 / (100 + rate)), tax = subtotal - taxableBase, total = subtotal + delivery
 */
export function calculateGstTotals(input: GstCalculationInput): GstCalculationResult {
  const subtotalPaise = Math.max(0, Math.round(input.subtotalPaise));
  const deliveryFeePaise = Math.max(0, Math.round(input.deliveryFeePaise ?? 0));
  const rate = Math.max(0, Number.isFinite(input.gstRatePct) ? input.gstRatePct : 0);

  if (!input.gstEnabled || rate === 0) {
    return {
      subtotalPaise,
      taxableBasePaise: subtotalPaise,
      taxPaise: 0,
      cgstPaise: 0,
      sgstPaise: 0,
      taxInclusive: input.gstInclusive,
      deliveryFeePaise,
      totalPaise: subtotalPaise + deliveryFeePaise,
    };
  }

  if (input.gstInclusive) {
    const taxableBasePaise = Math.round((subtotalPaise * 100) / (100 + rate));
    const taxPaise = Math.max(0, subtotalPaise - taxableBasePaise);
    const cgstPaise = Math.floor(taxPaise / 2);
    const sgstPaise = taxPaise - cgstPaise;
    return {
      subtotalPaise,
      taxableBasePaise,
      taxPaise,
      cgstPaise,
      sgstPaise,
      taxInclusive: true,
      deliveryFeePaise,
      totalPaise: subtotalPaise + deliveryFeePaise,
    };
  }

  const taxPaise = Math.round((subtotalPaise * rate) / 100);
  const cgstPaise = Math.floor(taxPaise / 2);
  const sgstPaise = taxPaise - cgstPaise;
  return {
    subtotalPaise,
    taxableBasePaise: subtotalPaise,
    taxPaise,
    cgstPaise,
    sgstPaise,
    taxInclusive: false,
    deliveryFeePaise,
    totalPaise: subtotalPaise + taxPaise + deliveryFeePaise,
  };
}

/**
 * Computes percentage rounded to 1 decimal place using integer arithmetic.
 */
export function computeSharePct(part: number, total: number): number {
  if (total <= 0 || part <= 0) return 0;
  return Math.round((part * 1000) / total) / 10;
}

/**
 * Neutralizes spreadsheet CSV formula-injection prefixes (=, +, -, @, \t, \r)
 * and properly quotes RFC 4180 cells containing commas, quotes, or newlines.
 */
export function escapeCsvCell(value: string | number | boolean | null | undefined): string {
  const raw = value == null ? "" : String(value);
  const safe = /^[\s\uFEFF]*[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  if (/[",\n\r]/.test(safe)) {
    return `"${safe.replaceAll('"', '""')}"`;
  }
  return safe;
}
