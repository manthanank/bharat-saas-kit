import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  computeCountdown,
  computeReminderScheduleIst,
  formatElapsed,
  formatIstDateTime,
  formatIstDisplayDate,
  formatIstTime,
  formatTimestampIST,
  fromIstParts,
  getIstDateString,
  isOpenNowIst,
  isValidDateString,
  isWithinQuietHoursIst,
  nextAllowedSendTimeIst,
  shiftDateString,
} from "@bharat-saas-kit/ist";

describe("@bharat-saas-kit/ist", () => {
  it("converts UTC boundary timestamps to canonical IST business dates", () => {
    // 2026-12-28T18:29:59Z === 2026-12-28 23:59:59 IST
    assert.equal(getIstDateString("2026-12-28T18:29:59Z"), "2026-12-28");
    // 2026-12-28T18:30:00Z === 2026-12-29 00:00:00 IST
    assert.equal(getIstDateString("2026-12-28T18:30:00Z"), "2026-12-29");
    assert.equal(formatTimestampIST("2026-12-28T18:30:00Z"), "2026-12-29T00:00:00+05:30");
    assert.equal(formatIstTime("2026-12-28T18:30:00Z"), "12:00 am");
    assert.equal(formatIstDateTime(fromIstParts(2026, 12, 28, 17, 0)), "28 Dec 2026, 05:00 PM IST");
    assert.equal(formatIstDisplayDate("2026-12-28"), "Mon, 28 Dec 2026");
  });

  it("validates and shifts YYYY-MM-DD strings deterministically", () => {
    assert.equal(isValidDateString("2026-12-31"), true);
    assert.equal(isValidDateString("2026-02-30"), false);
    assert.equal(shiftDateString("2026-12-31", 1), "2027-01-01");
    assert.equal(shiftDateString("2027-01-01", -1), "2026-12-31");
  });

  it("enforces overnight and same-day quiet hours in IST", () => {
    const lateNight = fromIstParts(2026, 12, 28, 22, 30);
    const earlyMorning = fromIstParts(2026, 12, 29, 6, 15);
    const daytime = fromIstParts(2026, 12, 29, 10, 0);

    assert.equal(isWithinQuietHoursIst(lateNight, "21:00", "08:00"), true);
    assert.equal(isWithinQuietHoursIst(earlyMorning, "21:00", "08:00"), true);
    assert.equal(isWithinQuietHoursIst(daytime, "21:00", "08:00"), false);

    assert.equal(
      formatTimestampIST(nextAllowedSendTimeIst(lateNight, "21:00", "08:00")),
      "2026-12-29T08:00:00+05:30",
    );
    assert.equal(
      formatTimestampIST(nextAllowedSendTimeIst(earlyMorning, "21:00", "08:00")),
      "2026-12-29T08:00:00+05:30",
    );
    assert.equal(nextAllowedSendTimeIst(daytime, "21:00", "08:00").getTime(), daytime.getTime());
  });

  it("handles overnight store operating hours", () => {
    const hours = { days: [0, 1, 2, 3, 4, 5, 6], open: "06:00", close: "02:00" };
    assert.equal(isOpenNowIst(hours, fromIstParts(2026, 12, 29, 1, 30)), true);
    assert.equal(isOpenNowIst(hours, fromIstParts(2026, 12, 29, 4, 0)), false);
    assert.equal(isOpenNowIst(hours, fromIstParts(2026, 12, 29, 14, 0)), true);
  });

  it("schedules T-3d and T-1d reminders skipping past slots", () => {
    const deadline = fromIstParts(2026, 12, 31, 17, 0);
    const now = fromIstParts(2026, 12, 29, 12, 0);
    const slots = computeReminderScheduleIst(deadline, now);
    assert.equal(slots.length, 1);
    assert.equal(slots[0]?.label, "T_MINUS_1D");
    assert.equal(formatTimestampIST(slots[0]!.scheduledForUtc), "2026-12-30T09:00:00+05:30");
  });

  it("classifies countdown urgency and elapsed duration", () => {
    const now = 1_000_000;
    assert.equal(computeCountdown(null, now).urgency, "none");
    assert.equal(computeCountdown(now + 20 * 60_000, now).urgency, "normal");
    assert.equal(computeCountdown(now + 12 * 60_000, now).urgency, "warning");
    assert.equal(computeCountdown(now + 5 * 60_000, now).urgency, "critical");
    assert.equal(computeCountdown(now - 90_000, now).formatted, "-01:30");
    assert.equal(formatElapsed(125), "02:05");
  });
});
