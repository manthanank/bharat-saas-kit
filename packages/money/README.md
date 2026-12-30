# @bharat-saas-kit/money

Zero-float integer-paise INR formatting, strict decimal-string rupee parsing, GST (CGST + SGST) calculation, and spreadsheet-safe CSV escaping.

## Install

```bash
npm install @bharat-saas-kit/money
```

## Usage

```ts
import {
  formatINR,
  paiseToUpiAmount,
  paiseToRupees,
  rupeesInputToPaise,
  calculateGstTotals,
  computeSharePct,
  escapeCsvCell,
} from "@bharat-saas-kit/money";

formatINR(12500000); // "₹1,25,000"
formatINR(2550);     // "₹25.50"
paiseToUpiAmount(1999); // "19.99"
paiseToRupees(1999);    // 19.99

rupeesInputToPaise("₹1,250.5"); // 125050
rupeesInputToPaise("19.999");   // null (rejects 3+ decimal places)

calculateGstTotals({
  subtotalPaise: 1050,
  gstEnabled: true,
  gstRatePct: 5,
  gstInclusive: false,
});
// { subtotalPaise: 1050, taxableBasePaise: 1050, taxPaise: 53, cgstPaise: 26, sgstPaise: 27, totalPaise: 1103, ... }

computeSharePct(1, 3); // 33.3
escapeCsvCell("=CMD|' /C calc'!A0"); // "'=CMD|' /C calc'!A0"
```

## License

MIT
