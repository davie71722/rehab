import type { Protocol } from '../config/protocol';
import { isAssessDue, isNonEntryOverdue, readyExpiresAt, type PersonInfo } from './people';
import { codesText } from './scale';
import { MIN, wholeMin } from './time';
import type { Emergency } from './types';

export type AlertKind = 'EMERGENCY' | 'WORK_OVERTIME' | 'ARRIVED_OVERDUE' | 'COOLING_OVERDUE' | 'MEDICAL_OVERDUE' | 'ASSESS_DUE' | 'SUPPLY_RED' | 'STATION_REVIEW' | 'SUPPLY_LOW' | 'NON_ENTRY_OVERDUE' | 'READY_EXPIRING';

export interface Alert {
  kind: AlertKind;
  /** §10 的順位；5、6、8 見 logistics.ts */
  level: number;
  /** 聲音與震動 */
  loud: boolean;
  text: string;
  personIds: string[];
}

const names = (list: PersonInfo[]) => {
  // 人多時以分隊縮寫，例如「湖口-01～05；新豐-02 等」
  const units = [...new Set(list.map((i) => i.person.unit))];
  const head = codesText(list.filter((i) => units.slice(0, 3).includes(i.person.unit)).map((i) => i.person.code));
  return units.length > 3 ? `${head} 等` : head;
};

/** §10 警示，同類合併成一列，依順位排序 */
export function buildAlerts(
  people: readonly PersonInfo[],
  emergencies: readonly Emergency[],
  now: number,
  p: Protocol,
): Alert[] {
  const alerts: Alert[] = [];
  const add = (level: number, kind: AlertKind, list: PersonInfo[], text: string, loud = false) => {
    if (list.length) alerts.push({ level, kind, loud, text, personIds: list.map((i) => i.person.id) });
  };

  const active = emergencies.filter((e) => e.endedAt === undefined);
  if (active.length) {
    const longest = Math.max(...active.map((e) => now - e.startedAt));
    const over = longest >= p.emergency.goalMin * MIN ? `，已超過 ${p.emergency.goalMin} 分鐘目標` : '';
    alerts.push({
      level: 1,
      kind: 'EMERGENCY',
      loud: true,
      text: `熱急症進行中 ${active.length} 人，已 ${wholeMin(longest)} 分鐘${over}`,
      personIds: active.map((e) => e.personId),
    });
  }

  const pick = (status: PersonInfo['status']) => people.filter((i) => i.status === status && i.overdue);
  const work = pick('WORKING');
  add(2, 'WORK_OVERTIME', work, `${work.length} 人作業逾時未出場：${names(work)}`, true);
  const arrived = pick('ARRIVED');
  add(3, 'ARRIVED_OVERDUE', arrived, `${arrived.length} 人待篩檢超過 ${p.timing.arrivedOverdueMin} 分鐘：${names(arrived)}`);
  const cooling = pick('COOLING');
  add(4, 'COOLING_OVERDUE', cooling, `${cooling.length} 人降溫滿 ${p.cooling.roundMin} 分鐘未重測：${names(cooling)}`);
  const medical = pick('MEDICAL');
  add(4, 'MEDICAL_OVERDUE', medical, `${medical.length} 人醫療評估中，滿 ${p.medical.monitorMaxMin} 分鐘未監測：${names(medical)}`);
  const due = people.filter(isAssessDue);
  add(4, 'ASSESS_DUE', due, `${due.length} 人時間到，請重新量測：${names(due)}`);
  const ending = people.filter((i) => i.status === 'READY' && readyExpiresAt(i.person, p) - now <= p.ui.expireSoonMin * MIN);
  add(4, 'READY_EXPIRING', ending, `${ending.length} 人的可入室資格 ${p.ui.expireSoonMin} 分鐘內到期：${names(ending)}`);
  const nonEntry = people.filter((i) => isNonEntryOverdue(i, now, p));
  add(7, 'NON_ENTRY_OVERDUE', nonEntry, `${nonEntry.length} 位非入室人員逾時未評估：${names(nonEntry)}`);
  return alerts.sort((a, b) => a.level - b.level);
}
