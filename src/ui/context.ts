import { createContext, useContext } from 'react';
import type { PersonInfo } from '../engine/people';
import type { Snapshot } from '../engine/types';
import type { View, WakeState } from './hooks';

export interface ConfirmOptions { title: string; body?: string; ok: string; danger?: boolean }

export interface AppCtx {
  snap: Snapshot;
  people: PersonInfo[];
  /** 人員 id → 頭盔照片 */
  photos: Record<string, string>;
  now: number;
  wake: WakeState;
  go: (v: View, replace?: boolean) => void;
  back: () => void;
  /** 執行操作並處理錯誤；給 undoText 時顯示可復原的提示 */
  run: <T>(fn: () => Promise<T>, undoText?: string) => Promise<T | undefined>;
  /** 顯示提示；帶事件 id 時可復原 */
  notify: (text: string, undoIds?: string[]) => void;
  confirm: (o: ConfirmOptions) => Promise<boolean>;
  openEmergency: (id: string) => void;
}

export const Ctx = createContext<AppCtx | null>(null);
export function useApp(): AppCtx {
  const c = useContext(Ctx);
  if (!c) throw new Error('缺少 AppCtx');
  return c;
}
