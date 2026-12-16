// Every "proposed default" from the build prompt lives here so the owner can
// change it without touching code. Hard rules (paper only, cash only, long only,
// 3-day exit, 10% cap) are enforced in lib/rules and are not configurable here
// beyond the numeric values below.

export const PILOT = {
  // Window and calendar
  pilotStart: "2026-12-16",
  pilotEnd: "2026-12-30",
  marketTz: "America/New_York",
  displayTz: "Asia/Kolkata",
  targetCompletedTrades: 20,
  families: 14,
  startingCash: 100_000,

  // Sizing and risk (items 13-17)
  positionSizePct: 0.08,
  maxPositionPct: 0.1, // hard rule: never above 10%
  cashFloorPct: 0.2,
  maxNewBuysPerDay: 3,
  stopLossPct: 0.05,
  dailyLossLimitPct: 0.03,
  maxHoldTradingDays: 3, // hard rule

  // Grades (item 18)
  gradeAMin: 70, // owner decision 16 Dec 2026: Grade A lowered from 75 to 70 (the statement makes this threshold the owner's call)
  gradeBMin: 60,

  // Trust (item 19)
  trustStart: 0.7,
  trustStep: 0.05,
  trustMin: 0.1,
  trustMax: 1.0,

  // Orders (item 20)
  limitPriceMaxAbovePct: 0.005,
  cancelUnfilledAtIst: "21:15",

  // News
  newsWindowHours: 48,
  maxItemsPerDay: 150,
  itemsPerGeminiCall: 10,

  // Scoring condition 7: minimum average daily dollar volume (open decision 23), set by the owner to $20M on 15 Dec 2026.
  // Measured on full-market SIP daily bars over the last 20 completed sessions (bug 22 fix, 16 Dec); IEX is used only
  // as a fallback if SIP is refused, and that fallback is logged. null would block scoring.
  minAvgDailyDollarVolume: 20_000_000 as number | null,
  maxGapPct: 0.08,

  // Schedule (IST) - item 6. Display values for a normal December day; the code derives every time from the
  // Alpaca calendar (lib/time.ts): sourcing open-120 min, report open-60, orders open+15, unfilled buys cancelled
  // open+75, exits close-60 (close-30 on an early close), close-out close+30.
  schedule: {
    inboxMonitorEveryMin: 5,
    sourcing: "18:00",
    report: "19:00",
    orders: "20:15",
    monitorEveryMin: 15,
    exits: "01:30",
    closeOut: "03:00",
    monthlyDay: 5,
    monthlyTime: "04:00",
  },

  // Gemini model (open decision 4). Confirmed 15 Dec 2026: keys 2 and 3 answer on
  // gemini-3.5-flash and gemini-3.5-flash-lite; gemini-2.5-flash is closed to new users.
  // Key 1 was rejected as invalid on every model and endpoint tried.
  geminiModel: "gemini-3.5-flash",
  geminiFallbackModel: "gemini-3.5-flash-lite",
  // Owner decision 15 Dec 2026: run on keys 2 and 3 only. Failover skips key 1.
  geminiKeysInUse: [2, 3] as readonly number[],

  // Gemini pricing used only for the running-cost estimate (item 22), USD per 1M tokens.
  // Confirm against the current list price of the model chosen at build time.
  llmListPrice: { inputPerM: 0.3, outputPerM: 2.5 },
} as const;

export type Pilot = typeof PILOT;
