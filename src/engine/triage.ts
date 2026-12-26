import type { Protocol } from '../config/protocol';
import type { Vitals } from './types';
import { t1 } from './text';

/** §4.1 紅：任一項成立即為熱急症，不論體溫 */
export const MENTAL_SIGNS = ['意識混亂', '躁動', '叫不應', '答非所問', '步態不穩', '抽搐', '倒下'] as const;
/** §4.1 醫療評估 */
export const CHEST_PAIN = '胸悶、胸痛';
/** 規格原列橙色；消防署指引把熱痙攣列為第三級（緊急後送），改由救護人員評估 */
export const CRAMP = '抽筋';
export const MEDICAL_SYMPTOMS = [CHEST_PAIN, '呼吸困難', '暈厥', CRAMP, '疑似一氧化碳／化學物質暴露'] as const;
/** §4.1 橙：症狀 */
export const HEAT_SYMPTOMS = ['頭痛', '噁心', '頭暈', '異常疲倦'] as const;
/** §4.1 橙：出場事件。只在出場快篩適用，降溫後重測不再計入。 */
export const LOW_AIR = '殘壓警報比同梯次早響';
export const CARRIED_OUT = '被隊友帶出';
export const EXIT_EVENTS = [CARRIED_OUT, LOW_AIR] as const;

export type TriageResult = 'RED' | 'MEDICAL' | 'ORANGE' | 'GREEN' | 'INCOMPLETE';

const has = (list: readonly string[], s: string) => list.includes(s);

/** 是否符合紅色條件。適用於任何一種評估，不限出場快篩。 */
export function redReasons(v: Vitals, p: Protocol): string[] {
  const reasons: string[] = [];
  if (v.mentalNormal === false) reasons.push('意識或步態異常');
  if (v.temp !== undefined && v.temp >= p.screen.redTempC) {
    reasons.push(`體溫 ${t1(v.temp)}°C（≥ ${t1(p.screen.redTempC)}°C）`);
  }
  return reasons;
}

/**
 * 進場前或放行評估時的強制轉送，不需填完其他項目。紅色條件須先判斷。
 * 胸悶胸痛、體溫達切點為 2026-12-26 指示；血壓、心率依消防署指引第二級；SpCO 依消防月刊。
 * prevHr 為前一次量到的心率，用來認定「持續」過快。
 */
export function forcedTransfer(v: Vitals, p: Protocol, prevHr?: number): { to: 'MEDICAL' | 'COOLING'; reasons: string[] } | undefined {
  const m = p.medical;
  const medical = v.symptoms?.includes(CHEST_PAIN) ? [CHEST_PAIN] : [];
  if (v.sbp !== undefined && v.sbp < m.sbpBelow) {
    medical.push(`收縮壓 ${v.sbp}（< ${v.sbp < m.sbpUrgentBelow ? `${m.sbpUrgentBelow}，需緊急救護` : m.sbpBelow}）`);
  }
  if (v.sbp !== undefined && v.sbp > m.sbpAbove) medical.push(`收縮壓 ${v.sbp}（> ${m.sbpAbove}）`);
  if (v.hr !== undefined && prevHr !== undefined && v.hr > m.hrAbove && prevHr > m.hrAbove) {
    medical.push(`心率持續過快 ${prevHr} → ${v.hr}（> ${m.hrAbove}）`);
  }
  if (v.spco !== undefined && v.spco > m.spcoAbove) medical.push(`SpCO ${v.spco}%（> ${m.spcoAbove}%，須給高濃度氧氣）`);
  const hot =
    v.temp !== undefined && v.temp >= p.release.forceCoolingTempC
      ? [`體溫 ${t1(v.temp)}°C（≥ ${t1(p.release.forceCoolingTempC)}°C）`]
      : [];
  if (medical.length) return { to: 'MEDICAL', reasons: [...medical, ...hot] };
  return hot.length ? { to: 'COOLING', reasons: hot } : undefined;
}

/**
 * §4.1 出場快篩：紅 → 醫療 → 橙 → 綠，符合較嚴重者即停止。
 * 未填齊時只有「意識異常」或「體溫達紅色」可以先判定，其餘回傳 INCOMPLETE，不會判為綠色。
 */
export function screen(v: Vitals, p: Protocol): { result: TriageResult; reasons: string[] } {
  const red = redReasons(v, p);
  if (red.length) return { result: 'RED', reasons: red };

  const missing: string[] = [];
  if (v.mentalNormal === undefined) missing.push('缺少意識');
  if (v.temp === undefined) missing.push('缺少體溫');
  if (v.symptoms === undefined) missing.push('缺少症狀');
  if (missing.length) return { result: 'INCOMPLETE', reasons: missing };

  const symptoms = v.symptoms!;
  const medical = symptoms.filter((s) => has(MEDICAL_SYMPTOMS, s));
  if (medical.length) return { result: 'MEDICAL', reasons: medical };

  const orange: string[] = [];
  if (v.temp! >= p.screen.orangeTempC) {
    orange.push(`體溫 ${t1(v.temp!)}°C（≥ ${t1(p.screen.orangeTempC)}°C）`);
  }
  orange.push(...symptoms.filter((s) => has(HEAT_SYMPTOMS, s) || has(EXIT_EVENTS, s)));
  if (orange.length) return { result: 'ORANGE', reasons: orange };

  return { result: 'GREEN', reasons: [] };
}
