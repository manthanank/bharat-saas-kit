# @bharat-saas-kit/ist

Deterministic pure-epoch `Asia/Kolkata` (IST, UTC+05:30, zero DST) timezone utilities — immune to host container timezone and ICU quirks.

## Install

```bash
npm install @bharat-saas-kit/ist
```

## Usage

```ts
import {
  getIstDateString,
  fromIstParts,
  formatTimestampIST,
  formatIstDateTime,
  isWithinQuietHoursIst,
  nextAllowedSendTimeIst,
  isOpenNowIst,
  computeReminderScheduleIst,
  computeCountdown,
  formatElapsed,
} from "@bharat-saas-kit/ist";

getIstDateString("2026-12-28T18:30:00Z"); // "2026-12-29"

const lateNight = fromIstParts(2026, 12, 28, 22, 30);
isWithinQuietHoursIst(lateNight, "21:00", "08:00"); // true
formatTimestampIST(nextAllowedSendTimeIst(lateNight, "21:00", "08:00"));
// "2026-12-29T08:00:00+05:30"

isOpenNowIst({ days: [0, 1, 2, 3, 4, 5, 6], open: "06:00", close: "02:00" }, lateNight); // true
computeReminderScheduleIst(fromIstParts(2026, 12, 31, 17, 0), fromIstParts(2026, 12, 29, 12, 0));
// [{ daysBefore: 1, label: "T_MINUS_1D", scheduledForUtc: ... }]

computeCountdown(Date.now() + 5 * 60_000).urgency; // "critical"
formatElapsed(125); // "02:05"
```

## License

MIT
