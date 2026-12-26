/** 量測填到一半被打斷時保留內容；放太久的數值不沿用 */
import { PROTOCOL as P } from '../config/protocol';
import { MIN } from '../engine/time';
import type { TempMethod } from '../engine/types';
import type { Digits, VitalField } from './form';

export interface Draft {
  mental?: boolean; digits: Digits; method?: TempMethod; symptoms?: string[]; hydrated?: boolean; medicOk?: boolean;
  /** 照片讀到但沒把握、還沒核對的欄位 */
  unseen?: VitalField[];
  at: number;
}
const drafts = new Map<string, Draft>();
export const getDraft = (id: string): Draft | undefined => {
  const d = drafts.get(id);
  return d && Date.now() - d.at < P.ui.draftKeepMin * MIN ? d : undefined;
};
export const setDraft = (id: string, d: Omit<Draft, 'at'>) => { drafts.set(id, { ...d, at: Date.now() }); };
export const dropDraft = (id: string) => { drafts.delete(id); };
