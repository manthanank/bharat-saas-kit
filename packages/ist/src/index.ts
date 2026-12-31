/**
 * Pure IST (Asia/Kolkata, UTC+05:30, zero DST) timezone utilities.
 * Uses deterministic epoch math so daily token resets, quiet hours, and
 * operating-hour checks never depend on host container timezone or ICU quirks.
 */

export const IST_TIMEZONE = "Asia/Kolkata";
export const IST_OFFSET_MS = (5 * 60 + 30) * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const;
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;

export interface IstDateParts {
  year: number;
  month: number; // 1..12
  day: number; // 1..31
  hour: number; // 0..23
  minute: number; // 0..59
  second: number; // 0..59
  weekday: number; // 0 (Sun) .. 6 (Sat)
}

export interface OperatingHours {
  is24x7?: boolean;
  /** Allowed weekdays where 0 = Sun ... 6 = Sat. */
  days: readonly number[];
  /** Opening time in 24h HH:MM format (IST). */
  open: string;
  /** Closing time in 24h HH:MM format (IST). Supports overnight windows (e.g. 06:00 -> 02:00). */
  close: string;
}

export interface CountdownResult {
  remainingMs: number;
  remainingSeconds: number;
  formatted: string;
  urgency: "critical" | "warning" | "normal" | "expired" | "none";
}

function toDate(value: Date | string | number): Date {
  return value instanceof Date ? value : new Date(value);
}

/** Extracts calendar & clock parts in Asia/Kolkata using pure UTC offset arithmetic. */
export function getIstParts(date: Date | string | number = new Date()): IstDateParts {
  const shifted = new Date(toDate(date).getTime() + IST_OFFSET_MS);
  return {
    year: shifted.getUTCFullYear(),
    month: shifted.getUTCMonth() + 1,
    day: shifted.getUTCDate(),
    hour: shifted.getUTCHours(),
    minute: shifted.getUTCMinutes(),
    second: shifted.getUTCSeconds(),
    weekday: shifted.getUTCDay(),
  };
}

/** Constructs a UTC `Date` representing the given wall-clock time in IST. */
export function fromIstParts(
  year: number,
  month: number,
  day: number,
  hour = 0,
  minute = 0,
  second = 0,
): Date {
  return new Date(Date.UTC(year, month - 1, day, hour, minute, second) - IST_OFFSET_MS);
}

/** Returns canonical `YYYY-MM-DD` business date in Asia/Kolkata. */
export function getIstDateString(date: Date | string | number = new Date()): string {
  const p = getIstParts(date);
  return `${p.year}-${String(p.month).padStart(2, "0")}-${String(p.day).padStart(2, "0")}`;
}

/** Returns integer hour 0..23 in Asia/Kolkata. */
export function getIstHour(date: Date | string | number = new Date()): number {
  return getIstParts(date).hour;
}

/** Returns `YYYY-MM-DDTHH:mm:ss+05:30`. */
export function formatTimestampIST(date: Date | string | number = new Date()): string {
  const p = getIstParts(date);
  const dd = String(p.day).padStart(2, "0");
  const mo = String(p.month).padStart(2, "0");
  const hh = String(p.hour).padStart(2, "0");
  const mi = String(p.minute).padStart(2, "0");
  const ss = String(p.second).padStart(2, "0");
  return `${p.year}-${mo}-${dd}T${hh}:${mi}:${ss}+05:30`;
}

/** Returns readable IST time like `"05:42 pm"`. */
export function formatIstTime(date: Date | string | number): string {
  const p = getIstParts(date);
  const period = p.hour >= 12 ? "pm" : "am";
  const hour12 = p.hour % 12 === 0 ? 12 : p.hour % 12;
  return `${String(hour12).padStart(2, "0")}:${String(p.minute).padStart(2, "0")} ${period}`;
}

/** Returns readable date string from `YYYY-MM-DD`, e.g. `"Mon, 28 Dec 2026"`. */
export function formatIstDisplayDate(dateStr: string): string {
  if (!isValidDateString(dateStr)) {
    throw new Error(`Invalid date string: '${dateStr}'`);
  }
  const [y = 2026, m = 1, d = 1] = dateStr.split("-").map((v) => Number.parseInt(v, 10));
  const dt = new Date(Date.UTC(y, m - 1, d, 12, 0, 0));
  const wd = WEEKDAYS[dt.getUTCDay()] ?? "Mon";
  const mon = MONTHS[dt.getUTCMonth()] ?? "Jan";
  return `${wd}, ${d} ${mon} ${y}`;
}

/** Formats a UTC timestamp as `"28 Dec 2026, 05:00 PM IST"`. */
export function formatIstDateTime(date: Date | string | number): string {
  const p = getIstParts(date);
  const mon = MONTHS[p.month - 1] ?? "Jan";
  const period = p.hour >= 12 ? "PM" : "AM";
  const hour12 = p.hour % 12 === 0 ? 12 : p.hour % 12;
  return `${String(p.day).padStart(2, "0")} ${mon} ${p.year}, ${String(hour12).padStart(2, "0")}:${String(p.minute).padStart(2, "0")} ${period} IST`;
}

/** Validates strict `YYYY-MM-DD` calendar format. */
export function isValidDateString(dateStr: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return false;
  const [y = 0, m = 0, d = 0] = dateStr.split("-").map((v) => Number.parseInt(v, 10));
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

/** Shifts a `YYYY-MM-DD` date string by `deltaDays` deterministically. */
export function shiftDateString(dateStr: string, deltaDays: number): string {
  if (!isValidDateString(dateStr)) {
    throw new Error(`Invalid date string: '${dateStr}'`);
  }
  const [y = 2026, m = 1, d = 1] = dateStr.split("-").map((v) => Number.parseInt(v, 10));
  const dt = new Date(Date.UTC(y, m - 1, d + deltaDays, 12, 0, 0));
  return dt.toISOString().slice(0, 10);
}

/** Parses `"HH:MM"` or `"HH:MM:SS"` into minutes since midnight (`0..1439`). */
export function parseTimeToMinutes(hhmm: string): number {
  const match = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(hhmm.trim());
  if (!match) {
    throw new Error(`Invalid time string: '${hhmm}'`);
  }
  const h = Number(match[1]);
  const m = Number(match[2]);
  const s = match[3] ? Number(match[3]) : 0;
  if (h < 0 || h > 23 || m < 0 || m > 59 || s < 0 || s > 59) {
    throw new Error(`Invalid time string: '${hhmm}'`);
  }
  return h * 60 + m;
}

/**
 * Checks whether `utcNow` falls within quiet hours in IST.
 * Handles overnight windows (e.g. `21:00` -> `08:00`) and same-day windows (`13:00` -> `15:00`).
 */
export function isWithinQuietHoursIst(
  utcNow: Date | string | number,
  quietStart: string,
  quietEnd: string,
): boolean {
  const startMin = parseTimeToMinutes(quietStart);
  const endMin = parseTimeToMinutes(quietEnd);
  if (startMin === endMin) return false;
  const p = getIstParts(utcNow);
  const currentMin = p.hour * 60 + p.minute;
  if (startMin > endMin) {
    return currentMin >= startMin || currentMin < endMin;
  }
  return currentMin >= startMin && currentMin < endMin;
}

/**
 * If `utcNow` is inside quiet hours, returns the next UTC `Date` when quiet hours end in IST.
 * Otherwise returns a copy of `utcNow`.
 */
export function nextAllowedSendTimeIst(
  utcNow: Date | string | number,
  quietStart: string,
  quietEnd: string,
): Date {
  const now = toDate(utcNow);
  if (!isWithinQuietHoursIst(now, quietStart, quietEnd)) {
    return new Date(now.getTime());
  }
  const endMin = parseTimeToMinutes(quietEnd);
  const endHour = Math.floor(endMin / 60);
  const endMinute = endMin % 60;
  const p = getIstParts(now);
  const candidateToday = fromIstParts(p.year, p.month, p.day, endHour, endMinute, 0);
  if (candidateToday.getTime() > now.getTime()) {
    return candidateToday;
  }
  return new Date(candidateToday.getTime() + DAY_MS);
}

/** Checks whether a tenant/store is currently open based on IST operating hours. */
export function isOpenNowIst(hours: OperatingHours, now: Date | string | number = new Date()): boolean {
  if (hours.is24x7) return true;
  const p = getIstParts(now);
  const currentMin = p.hour * 60 + p.minute;
  const openMin = parseTimeToMinutes(hours.open);
  const closeMin = parseTimeToMinutes(hours.close);

  if (closeMin >= openMin) {
    return hours.days.includes(p.weekday) && currentMin >= openMin && currentMin <= closeMin;
  }
  const prevWeekday = (p.weekday + 6) % 7;
  return (
    (hours.days.includes(p.weekday) && currentMin >= openMin) ||
    (hours.days.includes(prevWeekday) && currentMin <= closeMin)
  );
}

export interface ReminderSlot {
  daysBefore: number;
  label: string;
  scheduledForUtc: Date;
}

/**
 * Computes deadline reminder timestamps (default T-3d and T-1d at 09:00 AM IST).
 * Skips any reminder already in the past or at/after the deadline.
 */
export function computeReminderScheduleIst(
  deadlineUtc: Date | string | number,
  nowUtc: Date | string | number,
  options?: {
    daysBefore?: readonly number[];
    reminderHourIst?: number;
    reminderMinuteIst?: number;
  },
): ReminderSlot[] {
  const deadline = toDate(deadlineUtc);
  const now = toDate(nowUtc);
  const offsets = options?.daysBefore ?? [3, 1];
  const hour = options?.reminderHourIst ?? 9;
  const minute = options?.reminderMinuteIst ?? 0;

  const d = getIstParts(deadline);
  const deadlineMidnightUtc = fromIstParts(d.year, d.month, d.day, 0, 0, 0);

  const results: ReminderSlot[] = [];
  for (const daysBefore of offsets) {
    const targetDayUtc = new Date(deadlineMidnightUtc.getTime() - daysBefore * DAY_MS);
    const tp = getIstParts(targetDayUtc);
    const scheduled = fromIstParts(tp.year, tp.month, tp.day, hour, minute, 0);
    if (scheduled.getTime() > now.getTime() && scheduled.getTime() < deadline.getTime()) {
      results.push({
        daysBefore,
        label: `T_MINUS_${daysBefore}D`,
        scheduledForUtc: scheduled,
      });
    }
  }
  return results;
}

/** Computes a live departure / pickup countdown with urgency classification. */
export function computeCountdown(
  targetAt: Date | string | number | null | undefined,
  nowMs: number = Date.now(),
  thresholds?: { warningSeconds?: number; criticalSeconds?: number; emptyLabel?: string },
): CountdownResult {
  if (targetAt == null) {
    return {
      remainingMs: Number.POSITIVE_INFINITY,
      remainingSeconds: Number.POSITIVE_INFINITY,
      formatted: thresholds?.emptyLabel ?? "Flexible",
      urgency: "none",
    };
  }
  const targetMs = toDate(targetAt).getTime();
  const remainingMs = targetMs - nowMs;
  const remainingSeconds = Math.floor(remainingMs / 1000);

  if (remainingSeconds <= 0) {
    const overdue = Math.abs(remainingSeconds);
    const m = Math.floor(overdue / 60);
    const s = overdue % 60;
    return {
      remainingMs,
      remainingSeconds,
      formatted: `-${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`,
      urgency: "expired",
    };
  }

  const m = Math.floor(remainingSeconds / 60);
  const s = remainingSeconds % 60;
  const warningSec = thresholds?.warningSeconds ?? 15 * 60;
  const criticalSec = thresholds?.criticalSeconds ?? 8 * 60;

  let urgency: CountdownResult["urgency"] = "normal";
  if (remainingSeconds <= criticalSec) urgency = "critical";
  else if (remainingSeconds <= warningSec) urgency = "warning";

  return {
    remainingMs,
    remainingSeconds,
    formatted: `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`,
    urgency,
  };
}

/** Formats elapsed seconds as `MM:SS`. */
export function formatElapsed(seconds: number): string {
  const safe = Math.max(0, Math.floor(seconds));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}
