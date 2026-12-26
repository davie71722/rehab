import type { Protocol } from '../config/protocol';
import { ENTRY_ROLE, FRONTLINE_ROLES } from '../config/units';
import { isLocked } from './assess';
import { requiredRestMin, restRounds } from './release';
import { byRound, elapsed, MIN } from './time';
import type { Assessment, Person, Snapshot, Status, WorkRound } from './types';

/** 由紀錄推導的人員資訊 */
export interface PersonInfo {
  person: Person;
  /** 套用 READY 時效後的狀態。畫面與規則一律看這個，不看 person.status。 */
  status: Status;
  completedRounds: number;
  openRound?: WorkRound;
  /** 累積作業時間 */
  workMs: number;
  lastAssessedAt?: number;
  /** 作業中或剛出場的這一輪有殘壓早響 */
  lowAir: boolean;
  /** 開站前已在火場內補登，還沒量過 */
  backfilled: boolean;
  dueAt?: number;
  overdue: boolean;
  /** 數字越小越急 */
  urgency: number;
}

/** READY 滿有效時間即退回 UNASSESSED（§3.2） */
export function effectiveStatus(person: Person, now: number, p: Protocol): Status {
  if (person.status !== 'READY') return person.status;
  const since = person.readyAt ?? person.statusSince;
  return elapsed(since, now) >= p.timing.readyValidMin * MIN ? 'UNASSESSED' : 'READY';
}

export const readyExpiresAt = (person: Person, p: Protocol) =>
  (person.readyAt ?? person.statusSince) + p.timing.readyValidMin * MIN;

/** 排除已被更正取代的評估，依時間排序 */
export function effectiveAssessments(list: readonly Assessment[]): Assessment[] {
  const replaced = new Set(list.map((a) => a.correctedFrom).filter(Boolean));
  return list.filter((a) => !replaced.has(a.id)).sort((a, b) => a.at - b.at);
}

/** 某時間之前最近一次量到的心率 */
export const prevHrOf = (list: readonly Assessment[], personId: string, before: number, excludeId?: string) =>
  effectiveAssessments(list.filter((a) => a.personId === personId))
    .filter((a) => a.hr !== undefined && a.at < before && a.id !== excludeId)
    .at(-1)?.hr;

export const workLimitMin = (roundNo: number, p: Protocol) => byRound(p.work.limitMinByRound, roundNo);

/** 非入室人員下次應評估時間：到場或上次評估起算（§3.2） */
function nonEntryDueAt(person: Person, lastAssessedAt: number | undefined, p: Protocol) {
  const every = p.timing.nonEntryAssessEveryMin;
  if (every === null || person.role === ENTRY_ROLE) return undefined;
  return Math.max(person.arrivedSceneAt, lastAssessedAt ?? 0) + every * MIN;
}

export function isNonEntryOverdue(i: Pick<PersonInfo, 'person' | 'status' | 'lastAssessedAt'>, now: number, p: Protocol) {
  if (!['UNASSESSED', 'READY', 'RESTING'].includes(i.status)) return false;
  const due = nonEntryDueAt(i.person, i.lastAssessedAt, p);
  return due !== undefined && now >= due;
}

function dueAtOf(i: PersonInfo, p: Protocol): number | undefined {
  const { person } = i;
  switch (i.status) {
    case 'WORKING':
      return i.openRound && i.openRound.inAt + workLimitMin(i.openRound.no, p) * MIN;
    case 'ARRIVED':
      return person.statusSince + p.timing.arrivedOverdueMin * MIN;
    case 'COOLING':
      return (person.coolingRoundStartAt ?? person.statusSince) + p.cooling.roundMin * MIN;
    case 'MEDICAL':
      return Math.max(person.statusSince, i.lastAssessedAt ?? 0) + p.medical.monitorMaxMin * MIN;
    case 'RESTING':
      return person.recheckAt ?? (person.restStartedAt ?? person.statusSince) + requiredRestMin(restRounds(i.completedRounds, person.restStartedAt), p) * MIN;
    case 'UNASSESSED':
      return person.recheckAt ?? nonEntryDueAt(person, i.lastAssessedAt, p);
    default:
      return undefined;
  }
}

function urgencyOf(i: PersonInfo, now: number, p: Protocol): number {
  switch (i.status) {
    case 'EMERGENCY': return 0;
    case 'WORKING': return i.overdue ? 1 : i.lowAir ? 4 : 12;
    case 'ARRIVED': return i.lowAir ? 2 : i.overdue ? 2.5 : 3;
    case 'COOLING': return i.overdue ? 5 : 9;
    case 'MEDICAL': return i.overdue ? 4.5 : 6;
    case 'RESTING': return i.overdue || isNonEntryOverdue(i, now, p) ? 7 : 11;
    case 'UNASSESSED': return i.overdue ? 8 : 10;
    case 'READY': return isNonEntryOverdue(i, now, p) ? 8 : 13;
    case 'OUT': return 14;
  }
}

export function buildPeople(s: Snapshot, now: number, p: Protocol): PersonInfo[] {
  return s.persons
    .filter((x) => !x.mergedInto)
    .map((person) => {
      const rounds = s.rounds.filter((r) => r.personId === person.id).sort((a, b) => a.no - b.no);
      const openRound = rounds.find((r) => r.outAt === undefined);
      const mine = effectiveAssessments(s.assessments.filter((a) => a.personId === person.id));
      const status = effectiveStatus(person, now, p);
      const info: PersonInfo = {
        person,
        status,
        completedRounds: rounds.filter((r) => r.outAt !== undefined).length,
        openRound,
        workMs: rounds.reduce((sum, r) => sum + elapsed(r.inAt, r.outAt ?? now), 0),
        lastAssessedAt: mine.at(-1)?.at,
        lowAir: (status === 'WORKING' || status === 'ARRIVED') && Boolean(rounds.at(-1)?.earlyLowAirAlarm),
        backfilled: (status === 'WORKING' || status === 'ARRIVED') && Boolean(rounds.at(-1)?.backfilled),
        overdue: false,
        urgency: 0,
      };
      info.dueAt = dueAtOf(info, p);
      info.overdue = info.dueAt !== undefined && now >= info.dueAt;
      info.urgency = urgencyOf(info, now, p);
      return info;
    });
}

export const byUrgency = (a: PersonInfo, b: PersonInfo) =>
  a.urgency - b.urgency ||
  (a.dueAt ?? Infinity) - (b.dueAt ?? Infinity) ||
  a.person.code.localeCompare(b.person.code, 'zh-Hant');

/** 該做放行評估或重測的人：休息滿，或重測時間到 */
export const isAssessDue = (i: PersonInfo) =>
  i.overdue && (i.status === 'RESTING' || (i.status === 'UNASSESSED' && i.person.recheckAt !== undefined));

/** 連續評估的名單：時間到的人在前，接著是還沒量過的第一線人員 */
export const assessQueue = (people: readonly PersonInfo[]) => [
  ...people.filter(isAssessDue).sort(byUrgency),
  ...people
    .filter((i) => i.status === 'UNASSESSED' && i.person.recheckAt === undefined && FRONTLINE_ROLES.includes(i.person.role))
    .sort(byUrgency),
];

export interface Team { key: string; unit: string; no: number; members: PersonInfo[]; ready: boolean }
/** 小組：全員可入室才算可整組入室。已停止出勤者不計。 */
export function teamsOf(people: readonly PersonInfo[]): Team[] {
  const map = new Map<string, Team>();
  for (const i of people) {
    const no = i.person.team;
    if (!no || i.status === 'OUT') continue;
    const key = `${i.person.unit}|${no}`;
    const t = map.get(key) ?? { key, unit: i.person.unit, no, members: [], ready: false };
    t.members.push(i);
    map.set(key, t);
  }
  return [...map.values()]
    .map((t) => ({ ...t, ready: t.members.every(canDispatch) }))
    .sort((a, b) => a.unit.localeCompare(b.unit, 'zh-Hant') || a.no - b.no);
}

export const canDispatch = (i: PersonInfo) => i.status === 'READY' && !isLocked(i.person);

/** 可入室名單：輪次少 → 累積作業時間短 → 休息時間長（§4.3） */
export function dispatchList(people: readonly PersonInfo[], now: number): PersonInfo[] {
  const rest = (i: PersonInfo) => elapsed(i.person.restStartedAt ?? i.person.arrivedSceneAt, now);
  return people
    .filter(canDispatch)
    .sort(
      (a, b) =>
        a.completedRounds - b.completedRounds ||
        a.workMs - b.workMs ||
        rest(b) - rest(a) ||
        a.person.code.localeCompare(b.person.code, 'zh-Hant'),
    );
}
