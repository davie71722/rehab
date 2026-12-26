import type { Protocol } from '../config/protocol';
import type { TempMethod, Vitals } from '../engine/types';

export type VitalField = 'temp' | 'hr' | 'sbp' | 'dbp' | 'spo2' | 'rr' | 'spco';
export type NumField = VitalField | 'airC' | 'rh';
export const FIELD_LABEL: Record<NumField, string> = {
  temp: '體溫 °C', hr: '心率', sbp: '收縮壓', dbp: '舒張壓', spo2: 'SpO₂ %', rr: '呼吸', spco: 'SpCO %', airC: '氣溫 °C', rh: '相對濕度 %',
};
export type Digits = Partial<Record<NumField, string>>;

const TEMP_DIGITS = 3;
/** 有一位小數的欄位 */
const decimal = (f: NumField) => f === 'temp' || f === 'airC';
export const maxDigits = 3;

/** 體溫只按數字：374 → 37.4 */
export function display(field: NumField, digits = ''): string {
  if (!digits) return '—';
  if (!decimal(field)) return digits;
  const d = digits.padEnd(TEMP_DIGITS, '_');
  return `${d.slice(0, 2)}.${d[2]}`;
}

/** 位數已確定時自動跳下一格：體溫三位；心率、血壓、SpO₂ 開頭為 1、2 者三位，其餘兩位；呼吸兩位 */
export function isFull(field: NumField, digits: string): boolean {
  if (decimal(field)) return digits.length === TEMP_DIGITS;
  if (field === 'spco' || field === 'rh') return digits.length === maxDigits;
  if (field === 'rr') return digits.length === 2;
  return digits.length === (/^[12]/.test(digits) ? 3 : 2);
}

/** 未填完或超出可輸入範圍時回傳 undefined */
export function parse(field: NumField, digits: string | undefined, p: Protocol): number | undefined {
  if (!digits || (decimal(field) && digits.length < TEMP_DIGITS)) return undefined;
  const n = decimal(field) ? Number(digits) / 10 : Number(digits);
  const [lo, hi] = p.inputLimits[field];
  return n >= lo && n <= hi ? n : undefined;
}

export const toDigits = (v: Vitals): Digits => ({
  temp: v.temp === undefined ? undefined : String(Math.round(v.temp * 10)),
  hr: v.hr?.toString(), sbp: v.sbp?.toString(), dbp: v.dbp?.toString(), spo2: v.spo2?.toString(), rr: v.rr?.toString(),
  spco: v.spco?.toString(),
});

const METHOD_KEY = 'rehab.tempMethod';
/** 沿用上次的量測方式，快篩時不必每人重選 */
export const lastMethod = (): TempMethod => (localStorage.getItem(METHOD_KEY) as TempMethod | null) ?? '耳溫';
export const rememberMethod = (m: TempMethod) => localStorage.setItem(METHOD_KEY, m);
