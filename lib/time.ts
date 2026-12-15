// Time and trading-calendar helpers. US session dates (America/New_York) are used
// everywhere for trading days, day counts and exits; IST is for display only.
// All job times are anchored to the market open so they stay correct across US
// daylight saving changes (open decision 7).

export interface CalDay {
  date: string; // YYYY-MM-DD, US session date
  open: string; // HH:MM, America/New_York
  close: string; // HH:MM, America/New_York (earlier than 16:00 on early-close days)
}

const NY = "America/New_York";

/** The US session date (America/New_York) of an instant. A 1:30 am IST job belongs to the previous evening's session. */
export function sessionDate(at: Date): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: NY, year: "numeric", month: "2-digit", day: "2-digit" }).format(at);
}

function nyOffsetMinutes(at: Date): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: NY, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit",
  }).formatToParts(at);
  const g = (t: string) => Number(parts.find((p) => p.type === t)!.value);
  const asUtc = Date.UTC(g("year"), g("month") - 1, g("day"), g("hour"), g("minute"), g("second"));
  return Math.round((asUtc - at.getTime()) / 60000);
}

/** Convert a New York wall-clock date + HH:MM to a UTC instant. */
export function nyToUtc(date: string, hhmm: string): Date {
  const [y, m, d] = date.split("-").map(Number);
  const [hh, mm] = hhmm.split(":").map(Number);
  const guess = new Date(Date.UTC(y, m - 1, d, hh, mm));
  const off = nyOffsetMinutes(guess);
  let utc = new Date(guess.getTime() - off * 60000);
  const off2 = nyOffsetMinutes(utc);
  if (off2 !== off) utc = new Date(guess.getTime() - off2 * 60000);
  return utc;
}

const addMin = (d: Date, m: number) => new Date(d.getTime() + m * 60000);

export const isEarlyClose = (day: CalDay) => day.close < "16:00";

/** Job moments for one trading session, as offsets from the market open/close (matches the IST timeline: 6:00 pm, 7:00 pm, 8:15 pm, 9:15 pm, 1:30 am, 3:00 am). */
export function sessionSchedule(day: CalDay) {
  const open = nyToUtc(day.date, day.open);
  const close = nyToUtc(day.date, day.close);
  return {
    open,
    close,
    sourcing: addMin(open, -120),
    report: addMin(open, -60),
    orders: addMin(open, 15),
    cancelUnfilled: addMin(open, 75),
    firstMonitor: addMin(open, 15),
    lastMonitor: addMin(close, -15),
    // 1:30 am IST normally (close - 60 min); 11:00 pm IST on a 1:00 pm ET early close (close - 30 min).
    exits: addMin(close, isEarlyClose(day) ? -30 : -60),
    closeOut: addMin(close, 30),
  };
}

export const findDay = (cal: CalDay[], date: string) => cal.find((d) => d.date === date);
export const isTradingDay = (cal: CalDay[], date: string) => !!findDay(cal, date);

/** Day number of a position on `date`, counting the buy session as day 1 and skipping weekends and holidays. */
export function tradingDayNumber(cal: CalDay[], buyDate: string, date: string): number {
  if (date < buyDate) return 0;
  return cal.filter((d) => d.date >= buyDate && d.date <= date).length;
}

/** The session date of a position's 3rd trading day (or `n`-th), counting the buy session as day 1. */
export function nthTradingDay(cal: CalDay[], buyDate: string, n: number): string | null {
  const days = cal.filter((d) => d.date >= buyDate);
  return days[n - 1]?.date ?? null;
}

export function formatIst(at: Date): string {
  return new Intl.DateTimeFormat("en-IN", {
    timeZone: "Asia/Kolkata", day: "numeric", month: "short", hour: "numeric", minute: "2-digit", hour12: true,
  }).format(at);
}

export const monthOf = (date: string) => date.slice(0, 7);
