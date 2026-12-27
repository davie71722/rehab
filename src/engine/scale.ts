/** 多人入室時用到的整理與估計 */
import type { Protocol } from '../config/protocol';
import { assessQueue, readyExpiresAt, workLimitMin, type PersonInfo } from './people';
import { MIN } from './time';
import type { Assessment, Claim } from './types';

/** 代號縮寫：湖口-01～05、07；新豐-02。人多時回報與分享才不會太長 */
export function codesText(codes: readonly string[]): string {
  const groups = new Map<string, number[]>();
  const rest: string[] = [];
  for (const c of codes) {
    const m = c.match(/^(.*)-(\d+)$/);
    if (m) groups.set(m[1]!, [...(groups.get(m[1]!) ?? []), Number(m[2])]);
    else rest.push(c);
  }
  const two = (n: number) => String(n).padStart(2, '0');
  const parts = [...groups].map(([unit, list]) => {
    const ns = [...new Set(list)].sort((a, b) => a - b);
    const out: string[] = [];
    for (let i = 0; i < ns.length;) {
      let j = i;
      while (ns[j + 1] === ns[j]! + 1) j++;
      out.push(j - i >= 2 ? `${two(ns[i]!)}～${two(ns[j]!)}` : ns.slice(i, j + 1).map(two).join('、'));
      i = j + 1;
    }
    return `${unit}-${out.join('、')}`;
  });
  return [...parts, ...rest].join('；');
}

export interface Pace {
  waiting: number;
  /** 每人約幾毫秒（所有裝置合計） */
  each: number;
  /** 全部量完的預估時間 */
  doneAt: number;
  /** 目前可入室者最早到期的時間 */
  firstExpiry?: number;
  /** 還沒量完，最早的人就會到期 */
  tooSlow: boolean;
}

/** 依最近的量測間隔，估計剩下的人何時量完。樣本太少或中斷過就不估 */
export function gatherPace(assessments: readonly Assessment[], people: readonly PersonInfo[], now: number, p: Protocol): Pace | undefined {
  const waiting = assessQueue(people).length;
  const at = assessments
    .filter((a) => (a.kind === 'ENTRY' || a.kind === 'RELEASE') && !a.correctedFrom && a.at <= now && now - a.at < p.ui.paceWindowMin * MIN)
    .map((a) => a.at).sort((a, b) => a - b);
  if (!waiting || at.length < 3) return undefined;
  const each = (at.at(-1)! - at[0]!) / (at.length - 1);
  const doneAt = now + waiting * each;
  const expiries = people.filter((i) => i.status === 'READY').map((i) => readyExpiresAt(i.person, p));
  const firstExpiry = expiries.length ? Math.min(...expiries) : undefined;
  return { waiting, each, doneAt, firstExpiry, tooSlow: firstExpiry !== undefined && doneAt > firstExpiry };
}

export interface InsideTeam { key: string; unit: string; no: number; members: PersonInfo[]; inAt: number; dueAt: number; overdue: boolean }
/** 火場內依小組整理，最早該出來的在前。未編組者以分隊為一組 */
export function insideTeams(people: readonly PersonInfo[], now: number, p: Protocol): InsideTeam[] {
  const map = new Map<string, InsideTeam>();
  for (const i of people) {
    if (i.status !== 'WORKING') continue;
    const no = i.person.team ?? 0;
    const key = `${i.person.unit}|${no}`;
    const inAt = i.openRound?.inAt ?? i.person.statusSince;
    const dueAt = inAt + workLimitMin(i.openRound?.no ?? 1, p) * MIN;
    const t = map.get(key) ?? { key, unit: i.person.unit, no, members: [], inAt, dueAt, overdue: false };
    t.members.push(i);
    t.inAt = Math.min(t.inAt, inAt);
    t.dueAt = Math.min(t.dueAt, dueAt);
    t.overdue = now >= t.dueAt;
    map.set(key, t);
  }
  return [...map.values()].sort((a, b) => a.dueAt - b.dueAt || a.key.localeCompare(b.key, 'zh-Hant'));
}

/** 別台正在量測、還在有效時間內 */
export const claimedBy = (claims: readonly Claim[] | undefined, personId: string, dev: string, now: number, p: Protocol) =>
  claims?.find((c) => c.id === personId && c.dev !== dev && now - c.at < p.ui.claimMin * MIN);

/** 逐一量測的下一位：跳過別台正在量的；多台一起開始時，各台從不同的人開始 */
export function nextFor<T extends { person: { id: string } }>(queue: readonly T[], claims: readonly Claim[] | undefined, dev: string, spread: number, now: number, p: Protocol): T | undefined {
  const free = queue.filter((i) => !claimedBy(claims, i.person.id, dev, now, p));
  return free[spread % Math.min(4, free.length || 1)] ?? queue[0];
}

/** 另一人在短時間內有完全相同的血壓：可能拍到監視器上一位殘留的數字 */
export const sameBpAs = (assessments: readonly Assessment[], personId: string, sbp: number | undefined, dbp: number | undefined, now: number, p: Protocol) =>
  sbp === undefined || dbp === undefined ? undefined
    : assessments.filter((a) => a.personId !== personId && a.sbp === sbp && a.dbp === dbp && now - a.at < p.ui.sameBpMin * MIN).sort((a, b) => b.at - a.at)[0];
