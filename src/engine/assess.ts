import type { Protocol } from '../config/protocol';
import { evaluateRelease, requiredRestMin, restRounds, type ReleaseResult } from './release';
import { MIN, minutesBetween } from './time';
import { forcedTransfer, redReasons, screen } from './triage';
import type { AssessmentKind, CommanderDecision, Person, PriorState, Status, Vitals } from './types';

export interface AssessInput {
  kind: AssessmentKind;
  vitals: Vitals;
  prior: PriorState;
  /** 熱急症尚未解除或已送醫，見 isLocked() */
  locked: boolean;
  /** 已完成的作業輪次 */
  rounds: number;
  /** 前一次量到的心率 */
  prevHr?: number;
  at: number;
}

export interface AssessOutcome {
  result: 'RED' | 'MEDICAL' | 'ORANGE' | 'GREEN' | 'PASS' | 'FAIL' | 'INCOMPLETE' | 'RECORDED';
  reasons: string[];
  toStatus: Status;
  /** 套用到 Person 的欄位；INCOMPLETE、RECORDED 時為空物件 */
  patch: Partial<Person>;
  release?: ReleaseResult;
  /** 強制轉送（胸悶胸痛、體溫過高） */
  forced?: boolean;
  /** 未達強制轉送，但符合 §4.1 的醫療或橙色條件：由指揮官決定是否轉送，不自動改變狀態 */
  referral?: 'MEDICAL' | 'COOLING';
}

/** 熱急症鎖定：進過 EMERGENCY 且未經解除者不得回到 READY */
export const isLocked = (p: Pick<Person, 'hadEmergency' | 'emergencyClearedAt'>) =>
  p.hadEmergency && p.emergencyClearedAt === undefined;

export function priorOf(person: Person): PriorState {
  const { status, statusSince, readyAt, restStartedAt, coolingRoundStartAt, coolingFails, recheckAt } = person;
  return { status, statusSince, readyAt, restStartedAt, coolingRoundStartAt, coolingFails, recheckAt };
}

const CLEARED = {
  readyAt: undefined,
  coolingRoundStartAt: undefined,
  coolingFails: 0,
  recheckAt: undefined,
} satisfies Partial<Person>;

/** 進入某狀態時應有的欄位 */
export function enter(status: Status, at: number): Partial<Person> {
  const base: Partial<Person> = { ...CLEARED, status, statusSince: at };
  switch (status) {
    case 'RESTING':
      return { ...base, restStartedAt: at };
    case 'COOLING':
      return { ...base, restStartedAt: undefined, coolingRoundStartAt: at };
    case 'READY':
      return { ...base, readyAt: at };
    case 'EMERGENCY':
      return { ...base, restStartedAt: undefined, hadEmergency: true, emergencyClearedAt: undefined };
    case 'UNASSESSED':
      return base;
    default:
      return { ...base, restStartedAt: undefined };
  }
}

/**
 * 指揮官改判：只能比系統更嚴。暫緩＝隔一段時間重測；不可入室＝交給救護人員評估。
 * 系統已判定須處置（降溫、醫療、紅色）時不受影響。
 */
export function applyDecision(o: AssessOutcome, decision: CommanderDecision | undefined, prior: PriorState, at: number, p: Protocol): AssessOutcome {
  if (!decision || !['PASS', 'FAIL', 'INCOMPLETE'].includes(o.result) || o.toStatus === 'MEDICAL') return o;
  const reasons = o.result === 'INCOMPLETE' ? [] : o.reasons;
  if (decision === 'NO') return { ...o, result: 'FAIL', reasons: [...reasons, '指揮官判定不可入室'], toStatus: 'MEDICAL', patch: enter('MEDICAL', at) };
  if (o.result === 'FAIL') return o;
  const recheckAt = at + p.release.recheckMin * MIN;
  const hold = { ...o, result: 'FAIL' as const, reasons: [...reasons, '指揮官判定暫緩'] };
  return prior.status === 'READY'
    ? { ...hold, toStatus: 'UNASSESSED', patch: { ...enter('UNASSESSED', at), recheckAt } }
    : { ...hold, toStatus: prior.status, patch: { recheckAt } };
}

/** 一次評估之後，人員應該變成什麼狀態（§3.2、§4、§5.2）。 */
export function assess(input: AssessInput, p: Protocol): AssessOutcome {
  const { kind, vitals, prior, at } = input;
  const go = (result: AssessOutcome['result'], reasons: string[], to: Status, extra = {}): AssessOutcome => ({
    result,
    reasons,
    toStatus: to,
    patch: enter(to, at),
    ...extra,
  });
  const stay = (result: AssessOutcome['result'], reasons: string[], patch: Partial<Person> = {}, extra = {}) => ({
    result,
    reasons,
    toStatus: prior.status,
    patch,
    ...extra,
  });

  // 紅色流程中的紀錄只留值，不改狀態；熱急症不會因數值正常而自動解除。
  if (input.locked || prior.status === 'EMERGENCY' || prior.status === 'OUT') {
    return stay('RECORDED', []);
  }

  const red = redReasons(vitals, p);
  if (red.length) return go('RED', red, 'EMERGENCY');

  // 醫療評估中的定時監測：只留紀錄，去留由救護人員決定
  if (kind === 'RECHECK' && prior.status === 'MEDICAL') return stay('RECORDED', []);

  if (kind === 'SCREEN' || kind === 'RECHECK') {
    const s = screen(vitals, p);
    if (s.result === 'INCOMPLETE') return stay('INCOMPLETE', s.reasons);
    if (s.result === 'MEDICAL') return go('MEDICAL', s.reasons, 'MEDICAL');
    if (s.result === 'GREEN') return go('GREEN', [], 'RESTING');
    if (kind === 'SCREEN') return go('ORANGE', s.reasons, 'COOLING');

    // 主動降溫後重測未達標：滿一輪才計次；提早重測只留紀錄，計時繼續。
    const start = prior.coolingRoundStartAt ?? prior.statusSince;
    if (at < start + p.cooling.roundMin * MIN) return stay('ORANGE', s.reasons);
    const fails = prior.coolingFails + 1;
    if (fails >= p.cooling.maxFailedRounds) {
      return go('MEDICAL', [...s.reasons, `連續 ${fails} 輪降溫未達標`], 'MEDICAL');
    }
    return stay('ORANGE', s.reasons, { coolingFails: fails, coolingRoundStartAt: at });
  }

  // ENTRY / RELEASE
  const forced = forcedTransfer(vitals, p, input.prevHr);
  if (forced) return go(forced.to === 'MEDICAL' ? 'MEDICAL' : 'ORANGE', forced.reasons, forced.to, { forced: true });

  const rounds = restRounds(input.rounds, prior.restStartedAt);
  const restMin = prior.restStartedAt === undefined ? 0 : minutesBetween(prior.restStartedAt, at);
  const release = evaluateRelease(vitals, { rounds, restMin, locked: false }, p);
  if (release.passed) return go('PASS', [], 'READY', { release, patch: { ...enter('READY', at) } });
  // 還沒量完、只有休息時間不足時，沒有可記錄的量測結果，視為未完成。
  const measuredFail = release.failed.some((i) => i.key !== 'rest');
  if (release.missing.length > 0 && !measuredFail) return stay('INCOMPLETE', release.reasons, {}, { release });

  // 休息滿後第一次不符合：先降溫、隔一段時間重測。前一次不符合也在休息滿之後，才轉醫療評估。
  const restedAt = (prior.restStartedAt ?? at) + p.release.toMedicalAfterRestMin * MIN;
  const failedAt = prior.recheckAt === undefined ? undefined : prior.recheckAt - p.release.recheckMin * MIN;
  if (prior.status === 'RESTING' && failedAt !== undefined && failedAt >= restedAt) {
    return go('FAIL', [...release.reasons, `已休息 ${Math.floor(restMin)} 分鐘，重測仍不符合`], 'MEDICAL', { release });
  }

  const triage = screen(vitals, p).result;
  const referral = triage === 'MEDICAL' ? 'MEDICAL' : triage === 'ORANGE' ? 'COOLING' : undefined;
  // 只差休息時間時，等休息滿即可再評估；其他情形依重測間隔。
  const onlyRest = !measuredFail;
  const recheckAt =
    onlyRest && prior.restStartedAt !== undefined
      ? prior.restStartedAt + requiredRestMin(rounds, p) * MIN
      : at + p.release.recheckMin * MIN;
  // 可入室者重新評估不符合：立即撤回可入室。
  if (prior.status === 'READY') {
    return go('FAIL', release.reasons, 'UNASSESSED', { release, referral, patch: { ...enter('UNASSESSED', at), recheckAt } });
  }
  return stay('FAIL', release.reasons, { recheckAt }, { release, referral });
}
