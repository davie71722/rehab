export const MIN = 60_000;

/** 時間差（毫秒）。一律由時間戳相減，不累加；裝置時鐘倒退時不出現負值。 */
export const elapsed = (from: number, now: number) => Math.max(0, now - from);

export const minutesBetween = (from: number, now: number) => elapsed(from, now) / MIN;

/** 依輪次（1 起算）取值，超出長度沿用最後一個 */
export function byRound(values: readonly number[], round: number): number {
  return values[Math.min(Math.max(round, 1), values.length) - 1]!;
}

const pad = (n: number) => String(n).padStart(2, '0');

/** 計時顯示：65 分 3 秒 → 1:05:03；5 分 3 秒 → 05:03 */
export function clock(ms: number): string {
  const s = Math.floor(Math.max(0, ms) / 1000);
  const h = Math.floor(s / 3600);
  const mm = pad(Math.floor((s % 3600) / 60));
  return h > 0 ? `${h}:${mm}:${pad(s % 60)}` : `${mm}:${pad(s % 60)}`;
}

export function hhmm(at: number): string {
  const d = new Date(at);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export const wholeMin = (ms: number) => Math.floor(Math.max(0, ms) / MIN);
