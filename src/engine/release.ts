import type { Protocol } from '../config/protocol';
import { byRound } from './time';
import { releaseCriteria, t1 } from './text';
import type { Vitals } from './types';

export type ReleaseKey = 'rest' | 'mental' | 'symptoms' | 'temp' | 'hr' | 'bp' | 'spo2' | 'spco' | 'rr' | 'hydrated' | 'medic';
export type ItemState = 'pass' | 'fail' | 'missing' | 'exempt';

export interface ReleaseItem {
  key: ReleaseKey;
  label: string;
  criterion: string;
  state: ItemState;
  value?: string;
}

export interface ReleaseContext {
  /** 計休息用的輪次，見 restRounds() */
  rounds: number;
  /** 已休息分鐘 */
  restMin: number;
  /** 熱急症尚未解除，或已因熱急症停止出勤 */
  locked: boolean;
}

export interface ReleaseResult {
  passed: boolean;
  items: ReleaseItem[];
  failed: ReleaseItem[];
  missing: ReleaseItem[];
  reasons: string[];
}

/**
 * 只有「從未進場、也沒被轉進休息站」的人免計休息。
 * 還沒進場就被轉降溫或醫療的人，回來一樣要休息滿。
 */
export const restRounds = (completedRounds: number, restStartedAt?: number) =>
  Math.max(completedRounds, restStartedAt === undefined ? 0 : 1);

export const requiredRestMin = (rounds: number, p: Protocol) =>
  rounds <= 0 ? 0 : byRound(p.release.restMinByRound, rounds);

const within = (x: number, lo: number | null, hi: number | null) =>
  (lo === null || x >= lo) && (hi === null || x <= hi);

/** §4.2 放行評估：全部符合才通過；未填視為未通過。 */
export function evaluateRelease(v: Vitals, ctx: ReleaseContext, p: Protocol): ReleaseResult {
  const r = p.release;
  const text = releaseCriteria(p, ctx.rounds);
  const items: ReleaseItem[] = [];
  const add = (key: ReleaseKey, state: ItemState, value?: string) =>
    items.push({ key, label: text[key].label, criterion: text[key].criterion, state, value });
  const judge = (ok: boolean): ItemState => (ok ? 'pass' : 'fail');

  if (ctx.rounds <= 0) add('rest', 'exempt');
  else add('rest', judge(ctx.restMin >= requiredRestMin(ctx.rounds, p)), `${Math.floor(ctx.restMin)} 分鐘`);

  add(
    'mental',
    v.mentalNormal === undefined ? 'missing' : judge(v.mentalNormal),
    v.mentalNormal === undefined ? undefined : v.mentalNormal ? '正常' : '異常',
  );
  add(
    'symptoms',
    v.symptoms === undefined ? 'missing' : judge(v.symptoms.length === 0),
    v.symptoms === undefined ? undefined : v.symptoms.join('、') || '無',
  );
  add(
    'temp',
    v.temp === undefined ? 'missing' : judge(v.temp < r.tempBelowC),
    v.temp === undefined ? undefined : `${t1(v.temp)}°C`,
  );
  add('hr', v.hr === undefined ? 'missing' : judge(v.hr <= (ctx.rounds <= 0 ? r.hrMaxFirstEntry : r.hrMax)), v.hr?.toString());

  const bpMissing = v.sbp === undefined || v.dbp === undefined;
  const sbpBad = v.sbp !== undefined && !within(v.sbp, r.sbpMin, r.sbpMax);
  const dbpBad = v.dbp !== undefined && !within(v.dbp, r.dbpMin, r.dbpMax);
  add(
    'bp',
    sbpBad || dbpBad ? 'fail' : bpMissing ? 'missing' : 'pass',
    v.sbp === undefined && v.dbp === undefined ? undefined : `${v.sbp ?? '—'}/${v.dbp ?? '—'}`,
  );

  add('spo2', v.spo2 === undefined ? 'missing' : judge(v.spo2 >= r.spo2Min), v.spo2 === undefined ? undefined : `${v.spo2}%`);
  // 有儀器才量，未量不擋
  add('spco', v.spco === undefined ? 'exempt' : judge(v.spco <= r.spcoMax), v.spco === undefined ? undefined : `${v.spco}%`);
  add('rr', v.rr === undefined ? 'missing' : judge(within(v.rr, r.rrMin, r.rrMax)), v.rr?.toString());
  add(
    'hydrated',
    v.hydrated === undefined ? 'missing' : judge(v.hydrated),
    v.hydrated === undefined ? undefined : v.hydrated ? '已補水' : '未補水',
  );

  // 離開照護區須經救護人員確認；從未進入照護區的初次進場不適用
  if (ctx.rounds <= 0) add('medic', 'exempt');
  else {
    add(
      'medic',
      v.medicOk === undefined ? 'missing' : judge(v.medicOk),
      v.medicOk === undefined ? undefined : v.medicOk ? '已確認' : '未恢復',
    );
  }

  const failed = items.filter((i) => i.state === 'fail');
  const missing = items.filter((i) => i.state === 'missing');
  const reasons = [
    ...failed.map((i) => `${i.label} ${i.value}（須 ${i.criterion}）`),
    ...missing.map((i) => `缺少${i.label}`),
  ];
  if (ctx.locked) reasons.unshift('熱急症未解除或已送醫，不可入室');
  return {
    passed: !ctx.locked && failed.length === 0 && missing.length === 0,
    items,
    failed,
    missing,
    reasons,
  };
}
