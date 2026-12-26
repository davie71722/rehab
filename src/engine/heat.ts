import type { Protocol } from '../config/protocol';

export interface HeatLoad {
  applicable: boolean;
  heatIndexC?: number;
  withGearC?: number;
  /** 依修正後熱指數的不適程度 */
  level?: string;
  /** 該程度的對應措施 */
  action?: string;
}

/** §4.4 NWS Rothfusz 公式，以 °F 計算後換回 °C，再加防護服與陽光直射修正。只作情境提示，不影響放行。 */
export function heatLoad(airC: number, rh: number, p: Protocol, sun = false): HeatLoad {
  if (airC < p.heat.minAirTempC) return { applicable: false };
  const t = (airC * 9) / 5 + 32;
  const f =
    -42.379 + 2.04901523 * t + 10.14333127 * rh - 0.22475541 * t * rh - 6.83783e-3 * t * t -
    5.481717e-2 * rh * rh + 1.22874e-3 * t * t * rh + 8.5282e-4 * t * rh * rh - 1.99e-6 * t * t * rh * rh;
  const heatIndexC = ((f - 32) * 5) / 9;
  const withGearC = heatIndexC + p.heat.gearCorrectionC + (sun ? p.heat.sunCorrectionC : 0);
  // 分級以畫面顯示的一位小數判斷，避免顯示值與程度不一致
  const shown = Math.round(withGearC * 10) / 10;
  const level = p.heat.levels.filter((l) => shown >= l.minC).at(-1);
  return { applicable: true, heatIndexC, withGearC, level: level?.label, action: level?.action };
}
