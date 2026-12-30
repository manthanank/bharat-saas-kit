import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  calculateGstTotals,
  computeSharePct,
  escapeCsvCell,
  formatINR,
  paiseToRupees,
  paiseToUpiAmount,
  rupeesInputToPaise,
} from "@bharat-saas-kit/money";

describe("@bharat-saas-kit/money", () => {
  it("formats INR with Indian lakh/crore grouping", () => {
    assert.equal(formatINR(0), "₹0");
    assert.equal(formatINR(0, { alwaysDecimals: true }), "₹0.00");
    assert.equal(formatINR(-0), "₹0");
    assert.equal(formatINR(2500), "₹25");
    assert.equal(formatINR(2550), "₹25.50");
    assert.equal(formatINR(12500000), "₹1,25,000");
    assert.equal(formatINR(-4599), "-₹45.99");
  });

  it("formats exact positive paise for UPI am= parameter", () => {
    assert.equal(paiseToUpiAmount(2500), "25.00");
    assert.equal(paiseToUpiAmount(1999), "19.99");
    assert.equal(paiseToUpiAmount(5), "0.05");
    assert.throws(() => paiseToUpiAmount(0), RangeError);
    assert.throws(() => paiseToUpiAmount(-100), RangeError);
    assert.throws(() => paiseToUpiAmount(10.5), RangeError);
  });

  it("parses decimal rupees without floating-point drift", () => {
    assert.equal(rupeesInputToPaise("19.99"), 1999);
    assert.equal(rupeesInputToPaise(19.99), 1999);
    assert.equal(rupeesInputToPaise("₹1,250.5"), 125050);
    assert.equal(rupeesInputToPaise("0", { allowZero: true }), 0);
    assert.equal(rupeesInputToPaise("0"), null);
    assert.equal(rupeesInputToPaise("19.999"), null);
    assert.equal(rupeesInputToPaise("-10"), null);
    assert.equal(rupeesInputToPaise("1e-7"), null);
    assert.equal(rupeesInputToPaise(Number.NaN), null);
    assert.equal(paiseToRupees(1999), 19.99);
  });

  it("calculates exclusive and inclusive GST with exact CGST + SGST split", () => {
    const exclusive = calculateGstTotals({
      subtotalPaise: 10000,
      gstEnabled: true,
      gstRatePct: 5,
      gstInclusive: false,
      deliveryFeePaise: 2000,
    });
    assert.equal(exclusive.taxPaise, 500);
    assert.equal(exclusive.cgstPaise + exclusive.sgstPaise, exclusive.taxPaise);
    assert.equal(exclusive.totalPaise, 12500);

    const oddTax = calculateGstTotals({
      subtotalPaise: 1050,
      gstEnabled: true,
      gstRatePct: 5,
      gstInclusive: false,
    });
    assert.equal(oddTax.taxPaise, 53);
    assert.equal(oddTax.cgstPaise, 26);
    assert.equal(oddTax.sgstPaise, 27);

    const inclusive = calculateGstTotals({
      subtotalPaise: 10500,
      gstEnabled: true,
      gstRatePct: 5,
      gstInclusive: true,
    });
    assert.equal(inclusive.taxableBasePaise, 10000);
    assert.equal(inclusive.taxPaise, 500);
    assert.equal(inclusive.totalPaise, 10500);
  });

  it("computes integer share pct and escapes CSV formula injection", () => {
    assert.equal(computeSharePct(1, 3), 33.3);
    assert.equal(computeSharePct(0, 100), 0);
    assert.equal(escapeCsvCell("=CMD|' /C calc'!A0"), "'=CMD|' /C calc'!A0");
    assert.equal(escapeCsvCell("Masala Chai, Large"), '"Masala Chai, Large"');
    assert.equal(escapeCsvCell('Said "hi"'), '"Said ""hi"""');
  });
});
