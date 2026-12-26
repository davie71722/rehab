import type { Protocol } from '../config/protocol';
import { effectiveAssessments } from './people';
import { t1 } from './text';
import { elapsed, hhmm, MIN, wholeMin } from './time';
import type { Assessment, Cooling, Emergency, Person, Snapshot } from './types';

/** 屬於這一次熱急症的紀錄。同一人解除後再次發生時，不混入前一次的體溫與降溫。 */
export function emergencyRecords(e: Emergency, s: Pick<Snapshot, 'emergencies' | 'assessments' | 'coolings'>) {
  const earlier = s.emergencies.filter((x) => x.id !== e.id && x.personId === e.personId && x.endedAt !== undefined);
  const since = Math.max(0, ...earlier.map((x) => x.endedAt!).filter((t) => t <= e.startedAt));
  return {
    assessments: s.assessments.filter((a) => a.personId === e.personId && a.toStatus === 'EMERGENCY' && a.at >= since),
    coolings: s.coolings.filter(
      (c) => c.personId === e.personId && c.startAt >= since && (c.endAt === undefined || c.endAt >= e.startedAt),
    ),
  };
}

export type StopLevel = 'STOP' | 'PREPARE' | 'NOT_VALID' | 'NONE';

export interface StopAdvice {
  level: StopLevel;
  text?: string;
  /** 沒有肛溫且冰浴已達討論時間 */
  discuss?: string;
}

/**
 * §5.1 停止提示：只看肛溫。耳溫、額溫一律不產生停止提示。
 * assessments 為此人在紅色流程中的有效紀錄。
 */
export function stopAdvice(
  assessments: readonly Assessment[],
  coolings: readonly Cooling[],
  now: number,
  p: Protocol,
): StopAdvice {
  const temps = effectiveAssessments(assessments).filter((a) => a.temp !== undefined);
  const rectal = temps.filter((a) => a.tempMethod === '肛溫').at(-1);
  if (rectal) {
    if (rectal.temp! <= p.emergency.rectalStopC) {
      return { level: 'STOP', text: `肛溫 ${t1(rectal.temp!)}°C：停止冰浴、擦乾、送醫` };
    }
    if (rectal.temp! <= p.emergency.rectalPrepareStopC) {
      return { level: 'PREPARE', text: `肛溫 ${t1(rectal.temp!)}°C：準備停止` };
    }
    return { level: 'NONE' };
  }

  const bath = coolings.filter((c) => c.method === '冰浴').sort((a, b) => a.startAt - b.startAt);
  const bathMs = bath.reduce((sum, c) => sum + elapsed(c.startAt, c.endAt ?? now), 0);
  const discuss =
    bathMs >= p.emergency.noRectalDiscussMin * MIN
      ? `沒有肛溫，已冰浴 ${wholeMin(bathMs)} 分鐘：與醫療指導醫師討論送醫（${p.emergency.noRectalDiscussMin}–${p.emergency.noRectalDiscussMax} 分鐘）`
      : undefined;
  const last = temps.at(-1);
  if (!last) return { level: 'NONE', discuss };
  return { level: 'NOT_VALID', text: `${last.tempMethod ?? '此體溫'}不可作為停止依據`, discuss };
}

/** §5.1-5 下次應記錄體溫與意識的時間 */
export function nextRecordAt(e: Emergency, assessments: readonly Assessment[], p: Protocol): number {
  const last = effectiveAssessments(assessments).at(-1);
  return Math.max(e.startedAt, last?.at ?? 0) + p.emergency.recordEveryMin * MIN;
}

export const mentalText = (a: Assessment) => (a.mentalNormal === undefined ? '未記錄' : a.mentalNormal ? '正常' : '異常');

const vitalsText = (a: Assessment) =>
  [
    a.hr !== undefined && `心率 ${a.hr}`,
    (a.sbp !== undefined || a.dbp !== undefined) && `血壓 ${a.sbp ?? '—'}/${a.dbp ?? '—'}`,
    a.rr !== undefined && `呼吸 ${a.rr}`,
    a.spo2 !== undefined && `SpO₂ ${a.spo2}%`,
    a.spco !== undefined && `SpCO ${a.spco}%`,
  ].filter(Boolean).join('、');

/** §5.1 交班文字。只含代號，不含姓名。 */
export function handoverText(
  person: Person,
  e: Emergency,
  assessments: readonly Assessment[],
  coolings: readonly Cooling[],
  now: number,
): string {
  const list = effectiveAssessments(assessments);
  const temps = list.filter((a) => a.temp !== undefined);
  const max = temps.reduce<Assessment | undefined>((m, a) => (!m || a.temp! > m.temp! ? a : m), undefined);
  const last = temps.at(-1);
  const temp = (a: Assessment) => `${t1(a.temp!)}°C（${a.tempMethod ?? '方式未記錄'}，${hhmm(a.at)}）`;
  const vit = list.filter((a) => vitalsText(a));
  const cool = [...coolings].sort((a, b) => a.startAt - b.startAt);
  const end = e.endedAt ?? now;
  return [
    `【熱急症交班】${hhmm(end)}`,
    `代號：${person.code}`,
    `倒下時間：${hhmm(e.startedAt)}（已 ${wholeMin(end - e.startedAt)} 分鐘）`,
    `最高體溫：${max ? temp(max) : '未量測'}`,
    `最近體溫：${last ? temp(last) : '未量測'}`,
    `降溫：${cool.length ? cool.map((c) => `${c.method} ${hhmm(c.startAt)}–${c.endAt ? hhmm(c.endAt) : '進行中'}`).join('；') : '未記錄'}`,
    `意識：${list.length ? list.map((a) => `${hhmm(a.at)} ${mentalText(a)}`).join('；') : '未記錄'}`,
    `生命徵象：${vit.length ? vit.map((a) => `${hhmm(a.at)} ${vitalsText(a)}`).join('；') : '未記錄'}`,
    ...(e.dangerSigns.length ? [`危急徵象：${e.dangerSigns.map((d) => `${hhmm(d.at)} ${d.sign}`).join('；')}`] : []),
  ].join('\n');
}
