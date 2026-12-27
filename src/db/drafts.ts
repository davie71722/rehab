/** 量測填到一半的內容。存在這台裝置，App 被系統關掉或重新整理也不會不見；放太久的數值不沿用 */
import { useSyncExternalStore } from 'react';
import { PROTOCOL as P } from '../config/protocol';
import { MIN } from '../engine/time';
import type { TempMethod } from '../engine/types';
import type { Digits, VitalField } from '../ui/form';

export interface Draft {
  mental?: boolean; digits: Digits; method?: TempMethod; symptoms?: string[]; hydrated?: boolean; medicOk?: boolean;
  /** 照片讀到但沒把握、還沒核對的欄位 */
  unseen?: VitalField[];
  /** 最後一次輸入或讀到數值的時間 */
  at: number;
}
const KEY = 'rehab.drafts';
let drafts: Record<string, Draft> = {};
try { drafts = JSON.parse(localStorage.getItem(KEY) ?? '{}') as Record<string, Draft>; } catch { /* 沒有就從空的開始 */ }
/** 還在讀照片的人 → 這次讀取的編號 */
const reading = new Map<string, number>();
let turn = 0;
let version = 0;
const listeners = new Set<() => void>();
const live = (d?: Draft) => (d && Date.now() - d.at < P.ui.draftKeepMin * MIN ? d : undefined);
function changed() {
  drafts = Object.fromEntries(Object.entries(drafts).filter(([, d]) => live(d)));
  localStorage.setItem(KEY, JSON.stringify(drafts));
  version++;
  listeners.forEach((f) => f());
}
/** 名單需要知道誰有未判定的數值時使用 */
export const useDrafts = () => useSyncExternalStore((f) => { listeners.add(f); return () => listeners.delete(f); }, () => version);

export const getDraft = (id: string) => live(drafts[id]);
export function setDraft(id: string, d: Omit<Draft, 'at'>) {
  const old = getDraft(id);
  const { at, ...rest } = old ?? { at: 0 };
  if (old && JSON.stringify(rest) === JSON.stringify(d)) return;
  // 只改症狀、補水時不延長數值的有效時間
  drafts[id] = { ...d, at: old && JSON.stringify(old.digits) === JSON.stringify(d.digits) ? at : Date.now() };
  changed();
}
export function dropDraft(id: string) { reading.delete(id); delete drafts[id]; changed(); }
export function clearDrafts() { reading.clear(); drafts = {}; changed(); }

export const isReading = (id: string) => reading.has(id);
/** 開始讀照片；回傳的函式把結果併入草稿。已判定或又拍了新的一張時，舊結果作廢 */
export function beginReading(id: string) {
  const mine = ++turn;
  reading.set(id, mine);
  changed();
  return (values?: Digits, unsure: VitalField[] = [], method?: TempMethod): boolean => {
    if (reading.get(id) !== mine) return false;
    reading.delete(id);
    const got = Object.keys(values ?? {}).filter((k) => values![k as VitalField] !== undefined) as VitalField[];
    if (got.length) {
      const d = getDraft(id) ?? { digits: {}, method, at: 0 };
      drafts[id] = { ...d, digits: { ...d.digits, ...Object.fromEntries(got.map((k) => [k, values![k]])) }, unseen: [...(d.unseen ?? []).filter((k) => !got.includes(k)), ...unsure], at: Date.now() };
    }
    changed();
    return true;
  };
}
