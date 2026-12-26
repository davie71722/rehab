import type { Protocol } from '../config/protocol';
import { minutesBetween } from './time';

export type SupplyLevel = 'OK' | 'ORANGE' | 'RED';
export interface Count { at: number; remaining: number }

export interface SupplyStatus {
  minutesLeft?: number;
  /** 沒有足夠盤點、以人數估算 */
  estimated: boolean;
  level?: SupplyLevel;
}

export function supplyLevel(minutesLeft: number, resupplyMin: number, p: Protocol): SupplyLevel {
  if (minutesLeft <= resupplyMin) return 'RED';
  return minutesLeft <= resupplyMin + p.supply.orangeBufferMin ? 'ORANGE' : 'OK';
}

/** 飲用水無盤點時的估算消耗（箱／分） */
export const estimatedWaterPerMin = (persons: number, p: Protocol) =>
  persons / p.supply.waterPersons / p.supply.waterMinutes;

export interface Receipt { at: number; qty: number }

/**
 * §7 以最近兩次盤點算消耗速度。盤點不足或沒有減少時，有 fallbackPerMin 就用估算，否則回傳未知。
 * 兩次盤點之間點收的數量會補回，不會被當成沒有消耗；給 now 時扣掉盤點後經過的時間。
 */
export function supplyStatus(
  counts: readonly Count[],
  resupplyMin: number,
  p: Protocol,
  fallbackPerMin?: number,
  receipts: readonly Receipt[] = [],
  now?: number,
): SupplyStatus {
  const sorted = [...counts].sort((a, b) => a.at - b.at);
  const last = sorted.at(-1);
  if (!last) return { estimated: false };
  const prev = sorted.at(-2);
  const received = (from: number, to: number) =>
    receipts.filter((r) => r.at > from && r.at <= to).reduce((sum, r) => sum + r.qty, 0);
  let rate = 0;
  if (prev && last.at > prev.at) rate = (prev.remaining + received(prev.at, last.at) - last.remaining) / minutesBetween(prev.at, last.at);
  const estimated = rate <= 0;
  if (estimated) rate = fallbackPerMin ?? 0;
  if (rate <= 0) return { estimated: false };
  const stock = last.remaining + (now === undefined ? 0 : received(last.at, now));
  const minutesLeft = Math.max(0, stock / rate - (now === undefined ? 0 : minutesBetween(last.at, now)));
  return { minutesLeft, estimated, level: supplyLevel(minutesLeft, resupplyMin, p) };
}
