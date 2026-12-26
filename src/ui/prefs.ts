/** 日間／夜間、文字大小：與大傷後送小幫手相同的切換，記在這台裝置 */
import { useSyncExternalStore } from 'react';

export type Theme = 'night' | 'day';
export type TextSize = 'normal' | 'large' | 'xl';
interface Prefs { theme: Theme; size: TextSize }
export const SIZE_NAME: Record<TextSize, string> = { normal: '標準', large: '大字', xl: '特大' };
const KEY = 'rehab.prefs';
const BAR: Record<Theme, string> = { day: '#ffffff', night: '#000000' };

let prefs: Prefs = { theme: 'night', size: 'normal' };
try { prefs = { ...prefs, ...(JSON.parse(localStorage.getItem(KEY) ?? '{}') as Partial<Prefs>) }; } catch { /* 讀不到就用預設 */ }
const listeners = new Set<() => void>();
function apply() {
  document.documentElement.dataset.theme = prefs.theme;
  document.documentElement.dataset.size = prefs.size;
  document.querySelector('meta[name=theme-color]')?.setAttribute('content', BAR[prefs.theme]);
}
apply();
export function setPrefs(p: Partial<Prefs>) {
  prefs = { ...prefs, ...p };
  localStorage.setItem(KEY, JSON.stringify(prefs));
  apply();
  listeners.forEach((f) => f());
}
export const usePrefs = () => useSyncExternalStore((f) => { listeners.add(f); return () => listeners.delete(f); }, () => prefs);
