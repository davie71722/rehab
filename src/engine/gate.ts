/** 入室判定三級：✓ 可入室、⏸ 暫緩、✕ 不可入室。只把規則引擎的結果分級，不另訂切點。 */
import type { AssessOutcome } from './assess';
import type { PersonInfo } from './people';
import type { Status } from './types';

export type Gate = 'GO' | 'HOLD' | 'NO';
export const GATE: Record<Gate, { mark: string; label: string }> = {
  GO: { mark: '✓', label: '可入室' },
  HOLD: { mark: '⏸', label: '暫緩' },
  NO: { mark: '✕', label: '不可入室' },
};

/** 需要處置的狀態：降溫、醫療、熱急症、停止出勤 */
const STOPPED: readonly Status[] = ['COOLING', 'MEDICAL', 'EMERGENCY', 'OUT'];

/** 一次量測的判定；undefined = 還沒量完 */
export function gateOf(o: AssessOutcome): Gate | undefined {
  if (o.result === 'INCOMPLETE') return undefined;
  if (STOPPED.includes(o.toStatus)) return 'NO';
  return o.result === 'PASS' ? 'GO' : 'HOLD';
}

/** 名單上每個人目前的判定；undefined = 待量測，或已在火場內、剛出來 */
export function gateOfPerson(i: Pick<PersonInfo, 'status' | 'person'>): Gate | undefined {
  if (i.status === 'READY') return 'GO';
  if (STOPPED.includes(i.status)) return 'NO';
  if (i.status === 'RESTING' || (i.status === 'UNASSESSED' && i.person.recheckAt !== undefined)) return 'HOLD';
  return undefined;
}

/** 指揮官只能改判得更嚴，不能放行系統判定不符合的人 */
const RANK: Record<Gate, number> = { GO: 0, HOLD: 1, NO: 2 };
export const canDecide = (suggested: Gate | undefined, to: Gate) =>
  suggested === undefined ? to !== 'GO' : RANK[to] >= RANK[suggested];
